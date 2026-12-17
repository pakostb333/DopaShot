use super::{Indicators, MemoryUsage, NetworkRate, PerformanceSample, gpu::GpuLoad};
use std::{
    collections::HashMap,
    mem::size_of,
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::FILETIME,
    NetworkManagement::{
        IpHelper::{
            FreeMibTable, GetIfTable2, IF_TYPE_SOFTWARE_LOOPBACK, IF_TYPE_TUNNEL, MIB_IF_ROW2,
        },
        Ndis::IfOperStatusUp,
    },
    System::{
        Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS},
        SystemInformation::{
            GetSystemTimeAsFileTime, GetTickCount, GetTickCount64, GlobalMemoryStatusEx,
            MEMORYSTATUSEX,
        },
        Threading::GetSystemTimes,
    },
    UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
};
use winreg::{
    RegKey,
    enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE},
};

pub(super) fn idle_ms() -> Option<u32> {
    let mut input = LASTINPUTINFO {
        cbSize: size_of::<LASTINPUTINFO>() as u32,
        ..Default::default()
    };
    unsafe {
        GetLastInputInfo(&mut input)
            .as_bool()
            .then(|| GetTickCount().wrapping_sub(input.dwTime))
    }
}

fn ticks(time: FILETIME) -> u64 {
    (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime)
}

#[derive(Clone, Copy)]
struct CpuTime {
    idle: u64,
    total: u64,
}

impl CpuTime {
    fn read() -> Option<Self> {
        let (mut idle, mut kernel, mut user) = Default::default();
        unsafe { GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user)) }.ok()?;
        // Windows includes idle time in kernel time.
        Some(Self {
            idle: ticks(idle),
            total: ticks(kernel) + ticks(user),
        })
    }

    fn percent_since(self, previous: Self) -> Option<f64> {
        let total = self.total.checked_sub(previous.total)?;
        let idle = self.idle.checked_sub(previous.idle)?;
        (total > 0).then(|| 100.0 * total.saturating_sub(idle) as f64 / total as f64)
    }
}

fn memory_usage() -> Option<MemoryUsage> {
    let mut memory = MEMORYSTATUSEX {
        dwLength: size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    unsafe { GlobalMemoryStatusEx(&mut memory) }.ok()?;
    Some(MemoryUsage {
        percent: memory.dwMemoryLoad,
        used_bytes: memory.ullTotalPhys.saturating_sub(memory.ullAvailPhys),
        total_bytes: memory.ullTotalPhys,
    })
}

fn capability_active(key: &RegKey, boot_time: u64) -> bool {
    key.enum_keys().filter_map(Result::ok).any(|name| {
        let Ok(app) = key.open_subkey(&name) else {
            return false;
        };
        if name == "NonPackaged" {
            return capability_active(&app, boot_time);
        }
        let Ok(start) = app.get_value::<u64, _>("LastUsedTimeStart") else {
            return false;
        };
        let stop = app.get_value::<u64, _>("LastUsedTimeStop").unwrap_or(0);
        start > boot_time && start > stop
    })
}

fn capture_active() -> bool {
    if crate::audio::microphone_active() {
        return true;
    }
    // The Windows privacy broker tracks camera and mic usage for packaged and classic apps.
    // Ignore sessions left open across a reboot. Only the combined boolean leaves this thread.
    let boot_time =
        unsafe { ticks(GetSystemTimeAsFileTime()).saturating_sub(GetTickCount64() * 10_000) };
    [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE]
        .into_iter()
        .any(|hive| {
            let Ok(store) = RegKey::predef(hive).open_subkey(
                r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore",
            ) else {
                return false;
            };
            ["webcam", "microphone"].into_iter().any(|capability| {
                store
                    .open_subkey(capability)
                    .is_ok_and(|key| capability_active(&key, boot_time))
            })
        })
}

#[derive(Clone, Copy, Default)]
struct InterfaceBytes {
    received: u64,
    sent: u64,
}

type Counters = HashMap<u64, InterfaceBytes>;

fn interface_counters() -> Option<Counters> {
    let mut table = std::ptr::null_mut();
    unsafe {
        GetIfTable2(&mut table).ok().ok()?;
        // Windows allocates NumEntries contiguous rows after the count.
        let rows = std::slice::from_raw_parts(
            std::ptr::addr_of!((*table).Table).cast::<MIB_IF_ROW2>(),
            (*table).NumEntries as usize,
        );
        let counters = rows
            .iter()
            .filter(|row| {
                row.OperStatus == IfOperStatusUp
                    && row.Type != IF_TYPE_SOFTWARE_LOOPBACK
                    && row.Type != IF_TYPE_TUNNEL
            })
            .map(|row| {
                (
                    row.InterfaceLuid.Value,
                    InterfaceBytes {
                        received: row.InOctets,
                        sent: row.OutOctets,
                    },
                )
            })
            .collect();
        FreeMibTable(table.cast());
        Some(counters)
    }
}

#[derive(Default)]
struct Download {
    previous: Option<(Instant, Counters)>,
    busy_for: Duration,
}

impl Download {
    fn update(
        &mut self,
        now: Instant,
        counters: Option<Counters>,
        was_busy: bool,
    ) -> (bool, Option<NetworkRate>) {
        let previous = std::mem::replace(&mut self.previous, counters.map(|c| (now, c)));
        let rate =
            previous
                .zip(self.previous.as_ref())
                .and_then(|((then, previous), (_, current))| {
                    let elapsed = now.duration_since(then);
                    if elapsed.is_zero() || elapsed > Duration::from_secs(6) {
                        return None;
                    }
                    // A VPN and its physical adapter may count the very same packet. Take the busiest
                    // link rather than adding them. New/reset adapters have no usable delta yet.
                    let mut receive = None;
                    let mut send = None;
                    for (id, current) in current {
                        let Some(before) = previous.get(id) else {
                            continue;
                        };
                        receive = receive.max(current.received.checked_sub(before.received));
                        send = send.max(current.sent.checked_sub(before.sent));
                    }
                    if receive.is_none() && send.is_none() {
                        return None;
                    }
                    let seconds = elapsed.as_secs_f64();
                    Some((
                        elapsed,
                        NetworkRate {
                            receive_bytes_per_second: receive.unwrap_or(0) as f64 / seconds,
                            send_bytes_per_second: send.unwrap_or(0) as f64 / seconds,
                        },
                    ))
                });
        if let Some((elapsed, rate)) = rate {
            let threshold = if was_busy { 512 * 1024 } else { 1024 * 1024 };
            if rate.receive_bytes_per_second >= f64::from(threshold) {
                self.busy_for += elapsed;
            } else {
                self.busy_for = Duration::ZERO;
            }
            return (self.busy_for >= Duration::from_secs(4), Some(rate));
        }
        self.busy_for = Duration::ZERO;
        (false, None)
    }
}

#[derive(Default)]
pub(super) struct Sampler {
    cpu: Option<CpuTime>,
    gpu: Option<GpuLoad>,
    download: Download,
    previous_ac: Option<bool>,
}

impl Sampler {
    fn power(&mut self, status: SYSTEM_POWER_STATUS, state: &mut Indicators) -> bool {
        if status.BatteryFlag == 128 {
            self.previous_ac = None;
            state.low_battery = false;
            return false;
        }
        let ac = match status.ACLineStatus {
            0 => Some(false),
            1 => Some(true),
            _ => None,
        };
        state.low_battery = ac == Some(false) && status.BatteryLifePercent < 15;
        // No flash when starting on AC, or when Windows cannot determine the power source.
        ac.is_some_and(|connected| self.previous_ac.replace(connected) == Some(false) && connected)
    }

    pub(super) fn sample(&mut self, state: &mut Indicators) -> (bool, PerformanceSample) {
        let cpu = CpuTime::read();
        let cpu_percent = cpu
            .zip(self.cpu)
            .and_then(|(now, previous)| now.percent_since(previous));
        self.cpu = cpu;
        if self.gpu.is_none() {
            self.gpu = GpuLoad::open();
        }
        let gpu_percent = self.gpu.as_ref().and_then(GpuLoad::percent);
        state.hot = gpu_percent.is_some_and(|percent| percent >= 90.0);
        let (downloading, network) =
            self.download
                .update(Instant::now(), interface_counters(), state.downloading);
        state.downloading = downloading;
        let sample = PerformanceSample {
            cpu_percent,
            memory: memory_usage(),
            gpu_percent,
            network,
        };
        state.on_air = capture_active();
        let mut power = SYSTEM_POWER_STATUS::default();
        if unsafe { GetSystemPowerStatus(&mut power) }.is_ok() {
            return (self.power(power, state), sample);
        }
        state.low_battery = false;
        (false, sample)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn incoming_traffic_needs_a_sustained_delta_on_the_same_link() {
        let start = Instant::now();
        let mib = 1024 * 1024;
        let mut download = Download::default();
        let mut busy = false;
        let mut sample = |seconds, links: &[(u64, u64)]| {
            (busy, _) = download.update(
                start + Duration::from_secs(seconds),
                Some(
                    links
                        .iter()
                        .map(|&(id, received)| (id, InterfaceBytes { received, sent: 0 }))
                        .collect(),
                ),
                busy,
            );
            busy
        };
        assert!(!sample(0, &[(1, 200 * mib)]));
        assert!(!sample(2, &[(1, 204 * mib)])); // A burst isn't a download.
        assert!(!sample(4, &[(1, 204 * mib), (2, 900 * mib)])); // Hot-plug, not traffic.
        assert!(!sample(6, &[(2, 904 * mib)]));
        assert!(sample(8, &[(2, 908 * mib)]));
        assert!(sample(10, &[(2, 909 * mib)])); // Lower release threshold.
        assert!(!sample(12, &[(2, 909 * mib)]));
        assert!(!sample(25, &[(2, 999 * mib)])); // Suspend/resume gap.
        assert!(!sample(27, &[(2, 0)])); // Counter reset.
    }

    #[test]
    fn battery_is_a_modifier_and_ac_flash_requires_a_real_transition() {
        let mut sampler = Sampler::default();
        let mut state = Indicators::default();
        let mut power = |ac, charge, flag| {
            let status = SYSTEM_POWER_STATUS {
                ACLineStatus: ac,
                BatteryLifePercent: charge,
                BatteryFlag: flag,
                ..Default::default()
            };
            (sampler.power(status, &mut state), state.low_battery)
        };
        assert_eq!(power(1, 10, 0), (false, false));
        assert_eq!(power(0, 15, 0), (false, false));
        assert_eq!(power(0, 14, 0), (false, true));
        assert_eq!(power(255, 255, 255), (false, false));
        assert_eq!(power(1, 14, 0), (true, false));
        assert_eq!(power(1, 14, 0), (false, false));
        assert_eq!(power(0, 0, 128), (false, false));
    }

    #[test]
    fn network_rates_use_per_direction_peaks_and_ignore_new_interfaces() {
        let start = Instant::now();
        let mut download = Download::default();
        let counters = |entries: &[(u64, u64, u64)]| {
            Some(
                entries
                    .iter()
                    .map(|&(id, received, sent)| (id, InterfaceBytes { received, sent }))
                    .collect(),
            )
        };
        assert!(
            download
                .update(start, counters(&[(1, 200, 300), (2, 0, 0)]), false)
                .1
                .is_none()
        );
        let (_, rate) = download.update(
            start + Duration::from_secs(2),
            counters(&[(1, 600, 400), (2, 300, 600), (3, 10_000, 10_000)]),
            false,
        );
        let rate = rate.unwrap();
        assert_eq!(rate.receive_bytes_per_second, 200.0);
        assert_eq!(rate.send_bytes_per_second, 300.0);
    }

    #[test]
    fn first_windows_sample_does_not_invent_transitions() {
        let mut state = Indicators::default();
        let (plugged_in, sample) = Sampler::default().sample(&mut state);
        assert!(!plugged_in);
        assert!(sample.cpu_percent.is_none());
        assert!(sample.network.is_none());
        assert!(!state.downloading);
    }
}
