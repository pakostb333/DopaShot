mod process;

use std::{
    fs,
    io::Write,
    path::{Component, Path, PathBuf, Prefix},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use self::process::Worker;
pub use self::process::run_worker;

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Issue {
    Unavailable,
    Busy,
    InvalidFolder,
    InvalidProfile,
    InUse,
    Cancelled,
    LaunchFailed,
    UnexpectedExit,
    StopFailed,
    SaveFailed,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    Off,
    Starting,
    Running,
    Stopping,
}

#[derive(Serialize, Deserialize)]
struct Preferences {
    folder: PathBuf,
    profile: String,
}

#[derive(Serialize)]
pub struct Snapshot {
    folder: Option<PathBuf>,
    profiles: Vec<String>,
    profile: Option<String>,
    phase: Phase,
    issue: Option<Issue>,
}

struct Zapret(Mutex<Session>);

struct Session {
    preference_file: Option<PathBuf>,
    preferences: Option<Preferences>,
    worker: Option<Worker>,
    issue: Option<Issue>,
}

pub fn setup(app: &AppHandle) {
    let preference_file = app
        .path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("zapret.json"));
    let preferences = preference_file
        .as_ref()
        .and_then(|path| fs::read(path).ok())
        .and_then(|data| serde_json::from_slice(&data).ok().flatten());
    app.manage(Zapret(Mutex::new(Session {
        preference_file,
        preferences,
        worker: None,
        issue: None,
    })));
}

fn is_local_folder(folder: &Path) -> bool {
    folder.is_absolute()
        && matches!(folder.components().next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_)))
}

fn supported_folder(folder: &Path) -> bool {
    is_local_folder(folder)
        && folder.join("bin/winws2.exe").is_file()
        && folder.join("service.bat").is_file()
        && folder.join("lua").is_dir()
        && folder.join("lists").is_dir()
}

fn profile_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with("general")
        && lower.ends_with(".bat")
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || " ()._-+[]".contains(c))
}

fn profiles(folder: &Path) -> Result<Vec<String>, Issue> {
    if !supported_folder(folder) {
        return Err(Issue::InvalidFolder);
    }
    let mut names: Vec<_> = fs::read_dir(folder)
        .map_err(|_| Issue::InvalidFolder)?
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| profile_name(name))
        .collect();
    if names.is_empty() {
        return Err(Issue::InvalidFolder);
    }
    names.sort_by_key(|name| {
        (
            !name.eq_ignore_ascii_case("general.bat"),
            name.to_ascii_lowercase(),
        )
    });
    Ok(names)
}

impl Session {
    fn save(&mut self, preferences: Option<Preferences>) -> Result<(), Issue> {
        let file = self.preference_file.as_ref().ok_or(Issue::SaveFailed)?;
        let directory = file.parent().ok_or(Issue::SaveFailed)?;
        let save = || -> Result<(), Box<dyn std::error::Error>> {
            fs::create_dir_all(directory)?;
            let mut temporary = tempfile::NamedTempFile::new_in(directory)?;
            serde_json::to_writer(&mut temporary, &preferences)?;
            temporary.flush()?;
            temporary.persist(file)?;
            Ok(())
        };
        save().map_err(|_| Issue::SaveFailed)?;
        self.preferences = preferences;
        Ok(())
    }

    fn phase(&mut self) -> Phase {
        if let Some(worker) = &self.worker {
            match worker.phase() {
                Ok(Phase::Off) => self.worker = None,
                Ok(phase) => return phase,
                Err(issue) => {
                    self.worker = None;
                    self.issue = Some(issue);
                }
            }
        }
        Phase::Off
    }

    fn snapshot(&mut self) -> Snapshot {
        let phase = self.phase();
        let mut snapshot = Snapshot {
            folder: None,
            profiles: Vec::new(),
            profile: None,
            phase,
            issue: self.issue,
        };
        if let Some(saved) = &self.preferences {
            snapshot.folder = Some(saved.folder.clone());
            match profiles(&saved.folder) {
                Ok(names) => {
                    snapshot.profile = names
                        .iter()
                        .find(|name| **name == saved.profile)
                        .or_else(|| names.first())
                        .cloned();
                    snapshot.profiles = names;
                }
                Err(issue) => snapshot.issue = snapshot.issue.or(Some(issue)),
            }
        }
        snapshot
    }
}

fn check_panel(window: &WebviewWindow) -> Result<(), Issue> {
    if window.label() == "tools"
        && window
            .state::<crate::tool_panels::ToolPanels>()
            .zapret_is_open()
    {
        Ok(())
    } else {
        Err(Issue::Unavailable)
    }
}

async fn access(
    window: WebviewWindow,
    action: impl FnOnce(&WebviewWindow, &mut Session) -> Result<(), Issue> + Send + 'static,
) -> Result<Snapshot, Issue> {
    tauri::async_runtime::spawn_blocking(move || {
        check_panel(&window)?;
        let state = window.state::<Zapret>();
        let mut session = state.0.lock().map_err(|_| Issue::Unavailable)?;
        action(&window, &mut session)?;
        Ok(session.snapshot())
    })
    .await
    .map_err(|_| Issue::Unavailable)?
}

#[tauri::command]
pub async fn zapret_state(window: WebviewWindow) -> Result<Snapshot, Issue> {
    access(window, |_, _| Ok(())).await
}

#[tauri::command]
pub async fn zapret_choose_folder(window: WebviewWindow) -> Result<Snapshot, Issue> {
    let snapshot = zapret_state(window.clone()).await?;
    if snapshot.phase != Phase::Off {
        return Err(Issue::Busy);
    }
    let mut dialog = window.dialog().file().set_parent(&window);
    if let Some(folder) = snapshot.folder {
        dialog = dialog.set_directory(folder);
    }
    let folder = tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_folder())
        .await
        .map_err(|_| Issue::Unavailable)?;
    access(window, |_, session| {
        let Some(folder) = folder else { return Ok(()) };
        if session.phase() != Phase::Off {
            return Err(Issue::Busy);
        }
        let folder = folder.into_path().map_err(|_| Issue::InvalidFolder)?;
        let names = profiles(&folder)?;
        let profile = session
            .preferences
            .as_ref()
            .filter(|saved| saved.folder == folder && names.contains(&saved.profile))
            .map_or_else(|| names[0].clone(), |saved| saved.profile.clone());
        session.save(Some(Preferences { folder, profile }))?;
        session.issue = None;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn zapret_forget_folder(window: WebviewWindow) -> Result<Snapshot, Issue> {
    access(window, |_, session| {
        if session.preferences.is_some() {
            session.save(None)?;
        }
        session.issue = None;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn zapret_start(window: WebviewWindow, profile: String) -> Result<Snapshot, Issue> {
    access(window, |window, session| {
        if session.phase() != Phase::Off {
            return Err(Issue::Busy);
        }
        let folder = session
            .preferences
            .as_ref()
            .ok_or(Issue::InvalidFolder)?
            .folder
            .clone();
        if !profiles(&folder)?.contains(&profile) {
            return Err(Issue::InvalidProfile);
        }
        let script = folder.join(&profile);
        let hwnd = window.hwnd().map_err(|_| Issue::LaunchFailed)?;
        session.save(Some(Preferences { folder, profile }))?;
        session.issue = None;
        session.worker = Some(Worker::launch(&script, hwnd)?);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn zapret_stop(window: WebviewWindow) -> Result<Snapshot, Issue> {
    access(window, |_, session| {
        session.phase();
        if let Some(worker) = &mut session.worker {
            worker.stop()?;
        }
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forgetting_preferences_leaves_the_selected_folder_untouched() {
        let temporary = tempfile::tempdir().unwrap();
        let folder = temporary.path().join("Flowseal");
        fs::create_dir(&folder).unwrap();
        let profile = folder.join("general.bat");
        fs::write(&profile, b"@echo off").unwrap();

        let file = temporary.path().join("zapret.json");
        let mut session = Session {
            preference_file: Some(file.clone()),
            preferences: None,
            worker: None,
            issue: None,
        };
        assert!(
            session
                .save(Some(Preferences {
                    folder,
                    profile: "general.bat".into()
                }))
                .is_ok()
        );
        assert!(session.save(None).is_ok());
        assert!(session.snapshot().folder.is_none());
        assert_eq!(fs::read_to_string(file).unwrap(), "null");
        assert_eq!(fs::read(profile).unwrap(), b"@echo off");
    }
}
