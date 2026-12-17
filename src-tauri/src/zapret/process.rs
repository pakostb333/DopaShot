use std::{
    env,
    ffi::{OsStr, OsString},
    mem::size_of,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use windows::{
    Win32::{
        Foundation::{
            DUPLICATE_HANDLE_OPTIONS, DuplicateHandle, ERROR_CANCELLED, ERROR_NO_MORE_FILES,
            FILETIME, HANDLE, HWND, WAIT_ABANDONED, WAIT_OBJECT_0, WAIT_TIMEOUT,
        },
        System::{
            Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize},
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
                TH32CS_SNAPPROCESS,
            },
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, IsProcessInJob,
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
                JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectBasicAccountingInformation,
                JobObjectExtendedLimitInformation, QueryInformationJobObject,
                SetInformationJobObject, TerminateJobObject,
            },
            SystemInformation::GetSystemDirectoryW,
            Threading::{
                CREATE_NO_WINDOW, CREATE_SUSPENDED, CreateEventW, CreateMutexW, CreateProcessW,
                EVENT_MODIFY_STATE, GetCurrentProcess, GetExitCodeProcess, GetProcessTimes,
                OpenProcess, PROCESS_DUP_HANDLE, PROCESS_INFORMATION,
                PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, ResumeThread, STARTUPINFOW,
                SetEvent, TerminateProcess, WaitForMultipleObjects, WaitForSingleObject,
            },
        },
        UI::{
            Shell::{
                SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
                ShellExecuteExW,
            },
            WindowsAndMessaging::SW_HIDE,
        },
    },
    core::{BOOL, PCWSTR, PWSTR, w},
};

use super::{Issue, Phase, profile_name, supported_folder};

const STARTUP_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Debug)]
#[repr(i32)]
enum WorkerExit {
    Failed = 10,
    InUse = 11,
    EngineExited = 12,
}

pub(super) struct Worker {
    process: OwnedHandle,
    stop: OwnedHandle,
    ready: OwnedHandle,
    stopping: bool,
}

impl Worker {
    pub(super) fn launch(script: &Path, owner: HWND) -> Result<Self, Issue> {
        let exe = env::current_exe().map_err(|_| Issue::LaunchFailed)?;
        let exe = wide(exe.as_os_str());
        let stop = event().map_err(|_| Issue::LaunchFailed)?;
        let ready = event().map_err(|_| Issue::LaunchFailed)?;
        let parent_time =
            creation_time(unsafe { GetCurrentProcess() }).map_err(|_| Issue::LaunchFailed)?;
        let mut args = OsString::from(format!(
            "--zapret-worker {} {parent_time} {} {} \"",
            std::process::id(),
            stop.as_raw_handle() as usize,
            ready.as_raw_handle() as usize,
        ));
        args.push(script);
        args.push("\"");
        let args = wide(&args);
        let mut launch = SHELLEXECUTEINFOW {
            cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
            hwnd: owner,
            lpVerb: w!("runas"),
            lpFile: PCWSTR(exe.as_ptr()),
            lpParameters: PCWSTR(args.as_ptr()),
            nShow: SW_HIDE.0,
            ..Default::default()
        };
        let initialized = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok();
        let launched = unsafe { ShellExecuteExW(&mut launch) };
        if initialized {
            unsafe { CoUninitialize() };
        }
        launched.map_err(|error| {
            if error.code() == ERROR_CANCELLED.to_hresult() {
                Issue::Cancelled
            } else {
                Issue::LaunchFailed
            }
        })?;
        if launch.hProcess.is_invalid() {
            return Err(Issue::LaunchFailed);
        }
        Ok(Self {
            process: own(launch.hProcess),
            stop,
            ready,
            stopping: false,
        })
    }

    pub(super) fn phase(&self) -> Result<Phase, Issue> {
        if signalled(handle(&self.process)) {
            let mut code = 0;
            unsafe { GetExitCodeProcess(handle(&self.process), &mut code) }
                .map_err(|_| Issue::LaunchFailed)?;
            return match code as i32 {
                0 => Ok(Phase::Off),
                code if code == WorkerExit::InUse as i32 => Err(Issue::InUse),
                code if code == WorkerExit::EngineExited as i32 => Err(Issue::UnexpectedExit),
                _ => Err(Issue::LaunchFailed),
            };
        }
        if self.stopping {
            Ok(Phase::Stopping)
        } else if signalled(handle(&self.ready)) {
            Ok(Phase::Running)
        } else {
            Ok(Phase::Starting)
        }
    }

    pub(super) fn stop(&mut self) -> Result<(), Issue> {
        unsafe { SetEvent(handle(&self.stop)) }.map_err(|_| Issue::StopFailed)?;
        self.stopping = true;
        Ok(())
    }
}

pub fn run_worker(args: &[OsString]) -> i32 {
    match worker(args) {
        Ok(()) => 0,
        Err(code) => code as i32,
    }
}

fn worker(args: &[OsString]) -> Result<(), WorkerExit> {
    let [parent, timestamp, stop, ready, script] = args else {
        return Err(WorkerExit::Failed);
    };
    let pid = parent
        .to_str()
        .and_then(|value| value.parse::<u32>().ok())
        .ok_or(WorkerExit::Failed)?;
    let timestamp = timestamp
        .to_str()
        .and_then(|value| value.parse::<u64>().ok())
        .ok_or(WorkerExit::Failed)?;
    let parent = own(unsafe {
        OpenProcess(
            PROCESS_DUP_HANDLE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            false,
            pid,
        )
    }
    .map_err(|_| WorkerExit::Failed)?);
    if creation_time(handle(&parent)).map_err(|_| WorkerExit::Failed)? != timestamp {
        return Err(WorkerExit::Failed);
    }
    let stop = parent_event(handle(&parent), stop, PROCESS_SYNCHRONIZE.0)?;
    let ready = parent_event(handle(&parent), ready, EVENT_MODIFY_STATE.0)?;
    let controls = [handle(&stop), handle(&parent)];
    if unsafe { WaitForMultipleObjects(&controls, false, 0) } != WAIT_TIMEOUT {
        return Ok(());
    }

    let instance = own(
        unsafe { CreateMutexW(None, false, w!("Local\\com.xest2.nico.zapret")) }
            .map_err(|_| WorkerExit::Failed)?,
    );
    let acquired = unsafe { WaitForSingleObject(handle(&instance), 0) };
    if acquired != WAIT_OBJECT_0 && acquired != WAIT_ABANDONED {
        return Err(WorkerExit::InUse);
    }
    if !engines().map_err(|_| WorkerExit::Failed)?.is_empty() {
        return Err(WorkerExit::InUse);
    }

    let job = job().map_err(|_| WorkerExit::Failed)?;
    spawn_profile(Path::new(script), handle(&job))?;
    let deadline = Instant::now() + STARTUP_TIMEOUT;
    loop {
        match unsafe { WaitForMultipleObjects(&controls, false, 100) } {
            WAIT_OBJECT_0 | windows::Win32::Foundation::WAIT_EVENT(1) => return Ok(()),
            WAIT_TIMEOUT => {}
            _ => return Err(WorkerExit::Failed),
        }
        if let Some(engine) = owned_engine(handle(&job)).map_err(|_| WorkerExit::Failed)? {
            unsafe { SetEvent(handle(&ready)) }.map_err(|_| WorkerExit::Failed)?;
            let handles = [controls[0], controls[1], handle(&engine)];
            let result = unsafe { WaitForMultipleObjects(&handles, false, u32::MAX) };
            if result.0 < 2 {
                unsafe {
                    TerminateJobObject(handle(&job), 0).map_err(|_| WorkerExit::Failed)?;
                    WaitForSingleObject(handle(&engine), 2000);
                }
                return Ok(());
            }
            return Err(WorkerExit::EngineExited);
        }
        if Instant::now() >= deadline
            || !job_has_processes(handle(&job)).map_err(|_| WorkerExit::Failed)?
        {
            return Err(WorkerExit::Failed);
        }
    }
}

fn spawn_profile(script: &Path, job: HANDLE) -> Result<(), WorkerExit> {
    let name = script
        .file_name()
        .and_then(OsStr::to_str)
        .filter(|name| profile_name(name))
        .ok_or(WorkerExit::Failed)?;
    let directory = script
        .parent()
        .filter(|folder| supported_folder(folder))
        .ok_or(WorkerExit::Failed)?;
    if !script.is_file() {
        return Err(WorkerExit::Failed);
    }

    let cmd = system_cmd()?;
    // The folder is passed separately. Only the validated profile basename reaches cmd.exe.
    let mut line = wide(OsStr::new(&format!(
        "\"{}\" /D /V:OFF /S /C \"set \"NO_UPDATE_CHECK=1\" & \".\\{name}\"\"",
        cmd.display(),
    )));
    let cmd = wide(cmd.as_os_str());
    let directory = wide(directory.as_os_str());
    let startup = STARTUPINFOW {
        cb: size_of::<STARTUPINFOW>() as u32,
        ..Default::default()
    };
    let mut child = PROCESS_INFORMATION::default();
    unsafe {
        CreateProcessW(
            PCWSTR(cmd.as_ptr()),
            Some(PWSTR(line.as_mut_ptr())),
            None,
            None,
            false,
            CREATE_SUSPENDED | CREATE_NO_WINDOW,
            None,
            PCWSTR(directory.as_ptr()),
            &startup,
            &mut child,
        )
        .map_err(|_| WorkerExit::Failed)?;
    }
    let process = own(child.hProcess);
    let thread = own(child.hThread);
    // Assign before running the batch file so its detached child is tracked too.
    if unsafe { AssignProcessToJobObject(job, handle(&process)) }.is_err()
        || unsafe { ResumeThread(handle(&thread)) } == u32::MAX
    {
        let _ = unsafe { TerminateProcess(handle(&process), 1) };
        return Err(WorkerExit::Failed);
    }
    Ok(())
}

fn job() -> windows::core::Result<OwnedHandle> {
    let job = own(unsafe { CreateJobObjectW(None, PCWSTR::null()) }?);
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    unsafe {
        SetInformationJobObject(
            handle(&job),
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
    }?;
    Ok(job)
}

fn job_has_processes(job: HANDLE) -> windows::core::Result<bool> {
    let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
    unsafe {
        QueryInformationJobObject(
            Some(job),
            JobObjectBasicAccountingInformation,
            (&mut info as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
            size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
            None,
        )
    }?;
    Ok(info.ActiveProcesses > 0)
}

fn engines() -> windows::core::Result<Vec<u32>> {
    let snapshot = own(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }?);
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut next = unsafe { Process32FirstW(handle(&snapshot), &mut entry) };
    let mut ids = Vec::new();
    while next.is_ok() {
        let length = entry
            .szExeFile
            .iter()
            .position(|&ch| ch == 0)
            .unwrap_or(entry.szExeFile.len());
        let name = String::from_utf16_lossy(&entry.szExeFile[..length]);
        if name.eq_ignore_ascii_case("winws2.exe") || name.eq_ignore_ascii_case("winws.exe") {
            ids.push(entry.th32ProcessID);
        }
        next = unsafe { Process32NextW(handle(&snapshot), &mut entry) };
    }
    match next {
        Err(error) if error.code() != ERROR_NO_MORE_FILES.to_hresult() => Err(error),
        _ => Ok(ids),
    }
}

fn owned_engine(job: HANDLE) -> windows::core::Result<Option<OwnedHandle>> {
    for pid in engines()? {
        let Ok(process) = (unsafe {
            OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                false,
                pid,
            )
        }) else {
            continue;
        };
        let process = own(process);
        let mut belongs = BOOL(0);
        if unsafe { IsProcessInJob(handle(&process), Some(job), &mut belongs) }.is_ok()
            && belongs.as_bool()
        {
            return Ok(Some(process));
        }
    }
    Ok(None)
}

fn parent_event(parent: HANDLE, value: &OsStr, access: u32) -> Result<OwnedHandle, WorkerExit> {
    let value = value
        .to_str()
        .and_then(|value| value.parse::<usize>().ok())
        .ok_or(WorkerExit::Failed)?;
    let mut copied = HANDLE::default();
    unsafe {
        DuplicateHandle(
            parent,
            HANDLE(value as _),
            GetCurrentProcess(),
            &mut copied,
            access,
            false,
            DUPLICATE_HANDLE_OPTIONS(0),
        )
    }
    .map_err(|_| WorkerExit::Failed)?;
    Ok(own(copied))
}

fn creation_time(process: HANDLE) -> windows::core::Result<u64> {
    let (mut created, mut exited, mut kernel, mut user) = (
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
    );
    unsafe { GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user) }?;
    Ok(u64::from(created.dwHighDateTime) << 32 | u64::from(created.dwLowDateTime))
}

fn event() -> windows::core::Result<OwnedHandle> {
    unsafe { CreateEventW(None, true, false, PCWSTR::null()) }.map(own)
}

fn signalled(handle: HANDLE) -> bool {
    unsafe { WaitForSingleObject(handle, 0) == WAIT_OBJECT_0 }
}

fn wide(text: &OsStr) -> Vec<u16> {
    text.encode_wide().chain([0]).collect()
}

fn system_cmd() -> Result<PathBuf, WorkerExit> {
    let mut system = [0u16; 260];
    let length = unsafe { GetSystemDirectoryW(Some(&mut system)) } as usize;
    if length == 0 || length >= system.len() {
        return Err(WorkerExit::Failed);
    }
    Ok(PathBuf::from(OsString::from_wide(&system[..length])).join("cmd.exe"))
}

fn handle(owned: &OwnedHandle) -> HANDLE {
    HANDLE(owned.as_raw_handle())
}

fn own(handle: HANDLE) -> OwnedHandle {
    // Callers pass only valid handles returned to us by Win32.
    unsafe { OwnedHandle::from_raw_handle(handle.0) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, thread};

    #[test]
    fn runs_profile_with_spaces_and_cleans_up_its_detached_child() {
        let fixture = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
        let root = fixture.path();
        for directory in ["bin", "lists", "lua"] {
            fs::create_dir(root.join(directory)).unwrap();
        }
        fs::copy(system_cmd().unwrap(), root.join("bin/winws2.exe")).unwrap();
        fs::write(root.join("service.bat"), "").unwrap();
        fs::write(
            root.join("hold.bat"),
            "@echo off\r\n>ready.txt echo %NO_UPDATE_CHECK%\r\n:wait\r\ngoto wait\r\n",
        )
        .unwrap();
        let profile = root.join("general (Test).bat");
        fs::write(
            &profile,
            "@echo off\r\nstart \"\" /b \".\\bin\\winws2.exe\" /D /C hold.bat\r\n",
        )
        .unwrap();

        let job = job().unwrap();
        spawn_profile(&profile, handle(&job)).unwrap();
        let deadline = Instant::now() + Duration::from_secs(3);
        let probe = root.join("ready.txt");
        while !probe.is_file() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(fs::read_to_string(probe).unwrap().trim(), "1");
        let engine = owned_engine(handle(&job)).unwrap().unwrap();
        drop(job);
        assert_eq!(
            unsafe { WaitForSingleObject(handle(&engine), 3000) },
            WAIT_OBJECT_0
        );
    }
}
