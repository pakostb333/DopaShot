use std::{collections::HashMap, mem::MaybeUninit};
use windows::{
    Win32::System::Performance::{
        PDH_CSTATUS_NEW_DATA, PDH_CSTATUS_VALID_DATA, PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE,
        PDH_HCOUNTER, PDH_HQUERY, PDH_MORE_DATA, PdhAddEnglishCounterW, PdhCloseQuery,
        PdhCollectQueryData, PdhGetFormattedCounterArrayW, PdhOpenQueryW,
    },
    core::{PCWSTR, w},
};

pub(super) struct GpuLoad {
    query: PDH_HQUERY,
    counter: PDH_HCOUNTER,
}

impl GpuLoad {
    pub(super) fn open() -> Option<Self> {
        let mut query = PDH_HQUERY::default();
        if unsafe { PdhOpenQueryW(PCWSTR::null(), 0, &mut query) } != 0 {
            return None;
        }
        let mut gpu = Self {
            query,
            counter: PDH_HCOUNTER::default(),
        };
        let path = w!("\\GPU Engine(*)\\Utilization Percentage");
        let status = unsafe { PdhAddEnglishCounterW(query, path, 0, &mut gpu.counter) };
        (status == 0).then_some(gpu)
    }

    pub(super) fn percent(&self) -> Option<f64> {
        if unsafe { PdhCollectQueryData(self.query) } != 0 {
            return None;
        }

        let (mut bytes, mut count) = (0, 0);
        let status = unsafe {
            PdhGetFormattedCounterArrayW(self.counter, PDH_FMT_DOUBLE, &mut bytes, &mut count, None)
        };
        if status != PDH_MORE_DATA || bytes == 0 {
            return None;
        }

        // PDH writes both the aligned entries and their UTF-16 names into this buffer.
        let slots = (bytes as usize).div_ceil(size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>());
        let mut buffer = vec![MaybeUninit::<PDH_FMT_COUNTERVALUE_ITEM_W>::uninit(); slots];
        let entries = buffer.as_mut_ptr().cast::<PDH_FMT_COUNTERVALUE_ITEM_W>();
        let status = unsafe {
            PdhGetFormattedCounterArrayW(
                self.counter,
                PDH_FMT_DOUBLE,
                &mut bytes,
                &mut count,
                Some(entries),
            )
        };
        if status != 0 || count as usize > slots {
            return None;
        }
        // On success PDH initialized count entries; name pointers remain valid while buffer lives.
        let entries = unsafe { std::slice::from_raw_parts(entries, count as usize) };
        let mut engine_load = HashMap::<String, f64>::new();
        for entry in entries {
            if !matches!(
                entry.FmtValue.CStatus,
                PDH_CSTATUS_VALID_DATA | PDH_CSTATUS_NEW_DATA
            ) || entry.szName.is_null()
            {
                continue;
            }
            let Ok(name) = (unsafe { entry.szName.to_string() }) else {
                continue;
            };
            // Drop the PID, keeping the adapter LUID, physical device, and engine.
            let Some((_, engine)) = name.split_once("_luid_") else {
                continue;
            };
            let percent = unsafe { entry.FmtValue.Anonymous.doubleValue };
            if (0.0..=100.0).contains(&percent) {
                *engine_load.entry(engine.to_owned()).or_default() += percent;
            }
        }

        // Use the busiest engine rather than adding unrelated engines or GPU adapters.
        engine_load
            .into_values()
            .reduce(f64::max)
            .map(|p| p.min(100.0))
    }
}

impl Drop for GpuLoad {
    fn drop(&mut self) {
        unsafe { PdhCloseQuery(self.query) };
    }
}
