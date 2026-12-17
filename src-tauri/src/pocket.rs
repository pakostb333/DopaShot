use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::Serialize;
#[cfg(windows)]
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Emitter, Manager, State, WebviewWindow};

#[cfg(windows)]
mod windows_drag;

const DROP_AGAIN: &str = "Перетащите файл заново.";
const NOT_AVAILABLE: &str = "Карман недоступен.";
const FILE_MISSING: &str = "Файл перемещён или удалён.";
const NO_FILES: &str = "Нужны файлы, не папки.";
const DRAG_FAILED: &str = "Не удалось перетащить файлы.";

#[derive(Default)]
pub struct Pocket {
    last_drop: Mutex<Vec<PathBuf>>,
    shelf: Mutex<Shelf>,
    #[cfg(windows)]
    dragging: AtomicBool,
}

impl Pocket {
    pub fn remember_drop(&self, paths: &[PathBuf]) {
        *self.last_drop.lock().unwrap() = paths.to_vec();
    }

    fn take_drop(&self, paths: &[PathBuf]) -> Result<Vec<PathBuf>, &'static str> {
        let mut last = self.last_drop.lock().unwrap();
        if paths.is_empty() || *last != paths {
            return Err(DROP_AGAIN);
        }
        Ok(std::mem::take(&mut *last))
    }
}

#[derive(Default)]
struct Shelf {
    next_id: u32,
    files: Vec<FileRef>,
}

#[derive(Clone)]
struct FileRef {
    id: u32,
    path: PathBuf,
}

#[derive(Serialize)]
pub struct PocketFile {
    id: u32,
    name: String,
    path: String,
    missing: bool,
}

impl FileRef {
    fn describe(self) -> PocketFile {
        PocketFile {
            id: self.id,
            name: self
                .path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into(),
            path: self.path.to_string_lossy().into(),
            missing: !self.path.is_file(),
        }
    }
}

#[derive(Default, Serialize)]
pub struct Added {
    added: usize,
    skipped: usize,
}

impl Shelf {
    fn add(&mut self, files: Vec<PathBuf>, skipped: usize) -> Added {
        let mut added = 0;
        for path in files {
            if self.files.iter().any(|entry| entry.path == path) {
                continue;
            }
            self.next_id += 1;
            self.files.push(FileRef {
                id: self.next_id,
                path,
            });
            added += 1;
        }
        Added { added, skipped }
    }

    fn pick(&self, ids: &[u32]) -> Result<Vec<PathBuf>, &'static str> {
        if ids.is_empty() {
            return Err(NO_FILES);
        }
        let mut paths = Vec::new();
        for id in ids {
            let file = self
                .files
                .iter()
                .find(|file| file.id == *id)
                .ok_or(FILE_MISSING)?;
            if !paths.contains(&file.path) {
                paths.push(file.path.clone());
            }
        }
        Ok(paths)
    }
}

fn existing_file(path: &Path) -> bool {
    path.is_absolute() && path.is_file()
}

fn require_panel(window: &WebviewWindow) -> Result<(), &'static str> {
    if window.label() == "tools"
        && window
            .state::<crate::tool_panels::ToolPanels>()
            .pocket_is_open()
    {
        Ok(())
    } else {
        Err(NOT_AVAILABLE)
    }
}

fn update_count(window: &WebviewWindow, count: usize) {
    let _ = window.emit_to("main", "nico-pocket-count", count);
}

#[tauri::command]
pub fn pocket_count(pocket: State<'_, Pocket>) -> usize {
    pocket.shelf.lock().unwrap().files.len()
}

#[tauri::command]
pub async fn pocket_files(window: WebviewWindow) -> Result<Vec<PocketFile>, &'static str> {
    require_panel(&window)?;
    let snapshot = window.state::<Pocket>().shelf.lock().unwrap().files.clone();
    tauri::async_runtime::spawn_blocking(move || {
        snapshot.into_iter().map(FileRef::describe).collect()
    })
    .await
    .map_err(|_| NOT_AVAILABLE)
}

#[tauri::command]
pub async fn add_to_pocket(
    window: WebviewWindow,
    paths: Vec<PathBuf>,
) -> Result<Added, &'static str> {
    if window.label() != "main" || !cfg!(windows) {
        return Err(NOT_AVAILABLE);
    }
    let paths = window.state::<Pocket>().take_drop(&paths)?;
    tauri::async_runtime::spawn_blocking(move || {
        let total = paths.len();
        let files: Vec<_> = paths
            .into_iter()
            .filter(|path| existing_file(path))
            .collect();
        if files.is_empty() {
            return Err(NO_FILES);
        }
        let skipped = total - files.len();
        let pocket = window.state::<Pocket>();
        let mut shelf = pocket.shelf.lock().unwrap();
        let result = shelf.add(files, skipped);
        update_count(&window, shelf.files.len());
        Ok(result)
    })
    .await
    .map_err(|_| NOT_AVAILABLE)?
}

#[tauri::command]
pub fn remove_from_pocket(window: WebviewWindow, id: u32) -> Result<(), &'static str> {
    require_panel(&window)?;
    let pocket = window.state::<Pocket>();
    let mut shelf = pocket.shelf.lock().unwrap();
    shelf.files.retain(|file| file.id != id);
    update_count(&window, shelf.files.len());
    Ok(())
}

#[tauri::command]
pub async fn drag_pocket_files(window: WebviewWindow, ids: Vec<u32>) -> Result<bool, &'static str> {
    require_panel(&window)?;
    let paths = window.state::<Pocket>().shelf.lock().unwrap().pick(&ids)?;
    let paths = tauri::async_runtime::spawn_blocking(move || {
        // Check the whole selection before starting; never silently drop just part of it.
        paths
            .iter()
            .all(|path| existing_file(path))
            .then_some(paths)
            .ok_or(FILE_MISSING)
    })
    .await
    .map_err(|_| DRAG_FAILED)??;

    #[cfg(windows)]
    {
        let (send, receive) = tokio::sync::oneshot::channel();
        let source = window.clone();
        window
            .run_on_main_thread(move || {
                let result = (|| {
                    require_panel(&source)?;
                    let pocket = source.state::<Pocket>();
                    if pocket.dragging.swap(true, Ordering::AcqRel) {
                        return Ok(false);
                    }
                    let result = windows_drag::start(&paths).map_err(|_| DRAG_FAILED);
                    pocket.dragging.store(false, Ordering::Release);
                    result
                })();
                let _ = send.send(result);
            })
            .map_err(|_| DRAG_FAILED)?;
        receive.await.map_err(|_| DRAG_FAILED)?
    }
    #[cfg(not(windows))]
    {
        let _ = paths;
        Err(NOT_AVAILABLE)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pocket_uses_actual_drop_paths_and_unique_references() {
        let pocket = Pocket::default();
        let paths = [PathBuf::from("a"), PathBuf::from("b")];
        pocket.remember_drop(&paths);
        assert!(pocket.take_drop(&[PathBuf::from("other")]).is_err());
        let accepted = pocket.take_drop(&paths).unwrap();
        assert!(pocket.take_drop(&paths).is_err());

        let mut shelf = pocket.shelf.lock().unwrap();
        assert_eq!(shelf.add(accepted, 0).added, 2);
        assert_eq!(shelf.add(paths.to_vec(), 0).added, 0);
        assert_eq!(
            shelf.pick(&[2, 1, 2]).unwrap(),
            vec![paths[1].clone(), paths[0].clone()]
        );
        assert!(shelf.pick(&[1, 3]).is_err());
    }
}
