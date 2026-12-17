use std::{collections::VecDeque, sync::Mutex};

#[derive(Clone, Copy, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PerformanceSample {
    cpu_percent: Option<f64>,
    memory: Option<MemoryUsage>,
    gpu_percent: Option<f64>,
    network: Option<NetworkRate>,
}

#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct MemoryUsage {
    percent: u32,
    used_bytes: u64,
    total_bytes: u64,
}

#[derive(Clone, Copy, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct NetworkRate {
    receive_bytes_per_second: f64,
    send_bytes_per_second: f64,
}

#[derive(Default)]
pub struct PerformanceHistory(Mutex<VecDeque<PerformanceSample>>);

#[tauri::command]
pub fn system_performance(history: tauri::State<'_, PerformanceHistory>) -> Vec<PerformanceSample> {
    history.0.lock().unwrap().iter().copied().collect()
}

#[derive(Clone, Copy, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Indicators {
    sleeping: bool,
    idle_for_walk: bool,
    on_air: bool,
    hot: bool,
    low_battery: bool,
    charge_flash: bool,
    downloading: bool,
}

#[derive(Default)]
pub struct Latest(Mutex<Indicators>);

#[tauri::command]
pub fn system_indicators(latest: tauri::State<'_, Latest>) -> Indicators {
    *latest.0.lock().unwrap()
}

#[cfg(windows)]
mod gpu;
#[cfg(windows)]
mod sensors;

#[cfg(windows)]
pub fn start(app: tauri::AppHandle) {
    use std::time::{Duration, Instant};
    use tauri::{Emitter, Manager};

    // Sample outside both the webview and the UI thread, even when another app has focus.
    let worker = std::thread::Builder::new()
        .name("nico-indicators".into())
        .spawn(move || {
            let latest = app.state::<Latest>();
            let performance = app.state::<PerformanceHistory>();
            let mut sampler = sensors::Sampler::default();
            let mut state = Indicators::default();
            let mut next_sample = Instant::now();
            let mut flash_end = None;
            loop {
                let previous = state;
                if Instant::now() >= next_sample {
                    let (plugged_in, sample) = sampler.sample(&mut state);
                    if plugged_in {
                        flash_end = Some(Instant::now() + Duration::from_millis(750));
                    }
                    {
                        let mut history = performance.0.lock().unwrap();
                        // Samples are two seconds apart: 31 points span one minute.
                        if history.len() >= 31 {
                            history.pop_front();
                        }
                        history.push_back(sample);
                    }
                    next_sample = Instant::now() + Duration::from_secs(2);
                }
                let now = Instant::now();
                state.charge_flash = flash_end.is_some_and(|end| now < end);
                let idle_ms = sensors::idle_ms().unwrap_or_default();
                state.idle_for_walk = idle_ms >= 3 * 60 * 1000;
                state.sleeping = idle_ms >= 12 * 60 * 1000;
                if previous != state {
                    *latest.0.lock().unwrap() = state;
                    let _ = app.emit_to("main", "nico-indicators", state);
                }
                let mut delay = next_sample.saturating_duration_since(now);
                if let Some(end) = flash_end.filter(|_| state.charge_flash) {
                    delay = delay.min(end - now);
                }
                if state.idle_for_walk {
                    delay = delay.min(Duration::from_millis(90));
                }
                std::thread::sleep(delay);
            }
        });
    if let Err(error) = worker {
        eprintln!("Nico system indicators: {error}");
    }
}
