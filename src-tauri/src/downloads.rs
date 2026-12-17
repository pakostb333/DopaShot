use std::{
    collections::{HashMap, HashSet, hash_map::Entry},
    fs::{self, File, Metadata},
    io::{self, Read},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, SystemTime},
};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{Manager, WebviewWindow};

const INSTALLER_AGE: Duration = Duration::from_secs(90 * 24 * 60 * 60);
const BUFFER_SIZE: usize = 64 * 1024;
const SCAN_ERROR: &str = "downloads_scan";
const STALE_PLAN: &str = "downloads_stale";

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
enum Category {
    Duplicate,
    Installer,
    Image,
    Document,
    Archive,
}

impl Category {
    fn folder(self) -> &'static str {
        match self {
            Self::Duplicate => "Duplicates",
            Self::Installer => "Installers",
            Self::Image => "Images",
            Self::Document => "Documents",
            Self::Archive => "Archives",
        }
    }

    fn classify(path: &Path, age: Duration) -> Option<Self> {
        match extension(path).as_str() {
            "exe" | "msi" | "msix" | "msixbundle" | "appx" | "appxbundle"
                if age >= INSTALLER_AGE =>
            {
                Some(Self::Installer)
            }
            "png" | "jpg" | "jpeg" | "webp" | "avif" | "heic" | "gif" | "bmp" | "svg" | "tif"
            | "tiff" | "ico" => Some(Self::Image),
            "pdf" | "doc" | "docx" | "odt" | "txt" | "rtf" | "xlsx" | "xls" | "ods" | "csv"
            | "ppt" | "pptx" | "odp" => Some(Self::Document),
            "zip" | "rar" | "7z" | "tar" | "gz" | "bz2" | "xz" => Some(Self::Archive),
            _ => None,
        }
    }
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

#[derive(Clone)]
struct Source {
    path: PathBuf,
    bytes: u64,
    modified: SystemTime,
    created: Option<SystemTime>,
}

impl Source {
    fn read(path: PathBuf) -> io::Result<Self> {
        let metadata = fs::symlink_metadata(&path)?;
        if !metadata.is_file() || is_link(&metadata) || is_hidden(&metadata) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        Ok(Self {
            path,
            bytes: metadata.len(),
            modified: metadata.modified()?,
            created: metadata.created().ok(),
        })
    }

    fn unchanged(&self) -> bool {
        Self::read(self.path.clone()).is_ok_and(|current| {
            self.bytes == current.bytes
                && self.modified == current.modified
                && self.created == current.created
        })
    }

    fn name(&self) -> String {
        self.path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into()
    }
}

fn is_link(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
    }
    #[cfg(not(windows))]
    metadata.is_symlink()
}

fn is_hidden(_metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_SYSTEM};
        _metadata.file_attributes() & (FILE_ATTRIBUTE_HIDDEN.0 | FILE_ATTRIBUTE_SYSTEM.0) != 0
    }
    #[cfg(not(windows))]
    false
}

struct Move {
    source: Source,
    target: PathBuf,
    category: Category,
    original: Option<Source>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Suggestion {
    id: usize,
    name: String,
    target: String,
    category: Category,
    original: Option<String>,
}

#[derive(Serialize)]
pub struct Preview {
    revision: u32,
    items: Vec<Suggestion>,
}

#[derive(Serialize, Default)]
pub struct Outcome {
    moved: usize,
    skipped: Vec<String>,
}

#[derive(Default)]
struct Plan {
    revision: u32,
    moves: Vec<Move>,
}

#[derive(Default)]
pub struct Downloads(Mutex<Plan>);

#[tauri::command]
pub async fn scan_downloads(window: WebviewWindow) -> Result<Preview, &'static str> {
    if window.label() != "tools" || !cfg!(windows) {
        return Err(SCAN_ERROR);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<Downloads>();
        let mut plan = state.0.lock().map_err(|_| SCAN_ERROR)?;
        plan.moves.clear();
        plan.revision = plan.revision.wrapping_add(1);
        let root = window.path().download_dir().map_err(|_| SCAN_ERROR)?;
        let root = root.canonicalize().map_err(|_| SCAN_ERROR)?;
        plan.moves = scan(&root).map_err(|_| SCAN_ERROR)?;
        let items = plan
            .moves
            .iter()
            .enumerate()
            .map(|(id, item)| Suggestion {
                id,
                name: item.source.name(),
                target: format!(
                    "{}/{}",
                    item.category.folder(),
                    item.target
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                ),
                category: item.category,
                original: item.original.as_ref().map(Source::name),
            })
            .collect();
        Ok(Preview {
            revision: plan.revision,
            items,
        })
    })
    .await
    .map_err(|_| SCAN_ERROR)?
}

#[tauri::command]
pub async fn organize_downloads(
    window: WebviewWindow,
    revision: u32,
    ids: Vec<usize>,
) -> Result<Outcome, &'static str> {
    if window.label() != "tools" || !cfg!(windows) {
        return Err(STALE_PLAN);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<Downloads>();
        let mut plan = state.0.lock().map_err(|_| STALE_PLAN)?;
        if revision != plan.revision || ids.iter().any(|id| *id >= plan.moves.len()) {
            return Err(STALE_PLAN);
        }
        let selected: HashSet<_> = ids.into_iter().collect();
        let mut outcome = Outcome::default();
        // Move copies before any of the originals can be sorted into other folders.
        for (id, item) in std::mem::take(&mut plan.moves).into_iter().enumerate() {
            if selected.contains(&id) {
                if apply(&item).is_ok() {
                    outcome.moved += 1;
                } else {
                    outcome.skipped.push(item.source.name());
                }
            }
        }
        Ok(outcome)
    })
    .await
    .map_err(|_| STALE_PLAN)?
}

fn scan(root: &Path) -> io::Result<Vec<Move>> {
    let now = SystemTime::now();
    let mut files = Vec::new();
    let mut sizes = HashMap::new();
    for entry in fs::read_dir(root)?.filter_map(Result::ok) {
        let path = entry.path();
        if entry.file_name().to_string_lossy().starts_with('.')
            || matches!(
                extension(&path).as_str(),
                "part" | "crdownload" | "download" | "tmp"
            )
        {
            continue;
        }
        if let Ok(source) = Source::read(path) {
            *sizes.entry(source.bytes).or_insert(0usize) += 1;
            files.push(source);
        }
    }
    files.sort_unstable_by(|a, b| {
        a.created
            .unwrap_or(a.modified)
            .cmp(&b.created.unwrap_or(b.modified))
            .then_with(|| a.path.cmp(&b.path))
    });

    let mut originals: HashMap<_, Source> = HashMap::new();
    let mut reserved = HashSet::new();
    let mut moves = Vec::new();
    for source in files {
        let mut original = None;
        if sizes[&source.bytes] > 1 {
            let Ok(key) = digest(&source.path) else {
                continue;
            };
            if !source.unchanged() {
                continue;
            }
            match originals.entry((source.bytes, key)) {
                Entry::Occupied(entry) => original = Some(entry.get().clone()),
                Entry::Vacant(entry) => {
                    entry.insert(source.clone());
                }
            }
        }
        let category = if original.is_some() {
            Some(Category::Duplicate)
        } else {
            let last_use = source
                .modified
                .max(source.created.unwrap_or(source.modified));
            Category::classify(
                &source.path,
                now.duration_since(last_use).unwrap_or_default(),
            )
        };
        let Some(category) = category else { continue };
        if let Ok(target) =
            reserve_target(&root.join(category.folder()), &source.path, &mut reserved)
        {
            moves.push(Move {
                source,
                target,
                category,
                original,
            });
        }
    }
    moves.sort_unstable_by(|a, b| {
        a.category
            .cmp(&b.category)
            .then_with(|| a.source.path.cmp(&b.source.path))
    });
    Ok(moves)
}

fn reserve_target(
    dir: &Path,
    source: &Path,
    reserved: &mut HashSet<PathBuf>,
) -> io::Result<PathBuf> {
    match fs::symlink_metadata(dir) {
        Ok(metadata) if !metadata.is_dir() || is_link(&metadata) => {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    let name = source.file_name().ok_or(io::ErrorKind::InvalidInput)?;
    for number in 1.. {
        let mut candidate = name.to_os_string();
        if number > 1 {
            candidate = source.file_stem().unwrap_or(name).to_os_string();
            candidate.push(format!(" ({number})"));
            if let Some(ext) = source.extension() {
                candidate.push(".");
                candidate.push(ext);
            }
        }
        let target = dir.join(candidate);
        if reserved.contains(&target) {
            continue;
        }
        match fs::symlink_metadata(&target) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                reserved.insert(target.clone());
                return Ok(target);
            }
            Err(error) => return Err(error),
            Ok(_) => {}
        }
    }
    unreachable!()
}

fn digest(path: &Path) -> io::Result<[u8; 32]> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0; BUFFER_SIZE];
    loop {
        let size = file.read(&mut buffer)?;
        if size == 0 {
            return Ok(hasher.finalize().into());
        }
        hasher.update(&buffer[..size]);
    }
}

fn same_contents(left: &Source, right: &Source) -> io::Result<bool> {
    if !left.unchanged() || !right.unchanged() || left.bytes != right.bytes {
        return Ok(false);
    }
    let mut left_file = File::open(&left.path)?;
    let mut right_file = File::open(&right.path)?;
    let mut left_buffer = [0; BUFFER_SIZE];
    let mut right_buffer = [0; BUFFER_SIZE];
    let mut remaining = left.bytes;
    while remaining > 0 {
        let size = remaining.min(BUFFER_SIZE as u64) as usize;
        left_file.read_exact(&mut left_buffer[..size])?;
        right_file.read_exact(&mut right_buffer[..size])?;
        if left_buffer[..size] != right_buffer[..size] {
            return Ok(false);
        }
        remaining -= size as u64;
    }
    Ok(left.unchanged() && right.unchanged())
}

fn apply(item: &Move) -> io::Result<()> {
    if !item.source.unchanged() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    if let Some(original) = &item.original
        && !same_contents(&item.source, original)?
    {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let dir = item.target.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let root = dir.parent().ok_or(io::ErrorKind::InvalidInput)?;
    if is_link(&fs::symlink_metadata(root)?) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    match fs::create_dir(dir) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }
    let metadata = fs::symlink_metadata(dir)?;
    if !metadata.is_dir() || is_link(&metadata) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    move_without_replacing(&item.source.path, &item.target)
}

#[cfg(windows)]
fn move_without_replacing(source: &Path, target: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{
        Win32::Storage::FileSystem::{MOVE_FILE_FLAGS, MoveFileExW},
        core::PCWSTR,
    };

    let source: Vec<_> = source.as_os_str().encode_wide().chain([0]).collect();
    let target: Vec<_> = target.as_os_str().encode_wide().chain([0]).collect();
    // No REPLACE_EXISTING or COPY_ALLOWED: rename only, without clobbering a file.
    unsafe {
        MoveFileExW(
            PCWSTR(source.as_ptr()),
            PCWSTR(target.as_ptr()),
            MOVE_FILE_FLAGS(0),
        )
    }
    .map_err(io::Error::other)
}

#[cfg(not(windows))]
fn move_without_replacing(_: &Path, _: &Path) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn groups_exact_copies_and_previews_renames() -> io::Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().canonicalize()?;
        fs::write(root.join("a.png"), b"one")?;
        fs::write(root.join("b.png"), b"one")?;
        fs::write(root.join("c.png"), b"two")?;
        fs::write(root.join("in-progress.crdownload"), b"two")?;
        fs::create_dir(root.join("Images"))?;
        fs::write(root.join("Images/c.png"), b"existing")?;

        let plan = scan(&root)?;
        assert_eq!(plan.len(), 3);
        assert!(plan[0].category == Category::Duplicate);
        let original = plan[0].original.as_ref().unwrap();
        assert!(same_contents(&plan[0].source, original)?);
        assert!(
            plan[1..]
                .iter()
                .all(|item| item.category == Category::Image)
        );
        let renamed = plan
            .iter()
            .find(|item| item.source.name() == "c.png")
            .unwrap();
        assert!(renamed.target.ends_with("Images/c (2).png"));
        assert!(
            Category::classify(Path::new("setup.msi"), INSTALLER_AGE) == Some(Category::Installer)
        );
        assert!(Category::classify(Path::new("setup.msi"), Duration::ZERO).is_none());
        Ok(())
    }

    #[test]
    fn moves_never_overwrite_and_reject_stale_files() -> io::Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().canonicalize()?;
        let source = root.join("image.png");
        fs::write(&source, b"source")?;
        let plan = scan(&root)?;
        let item = &plan[0];
        fs::create_dir(root.join("Images"))?;
        fs::write(&item.target, b"occupied")?;

        assert!(apply(item).is_err());
        assert_eq!(fs::read(&item.target)?, b"occupied");
        assert_eq!(fs::read(&source)?, b"source");
        fs::remove_file(&item.target)?;
        fs::write(&source, b"changed")?;
        assert!(apply(item).is_err());
        assert!(!item.target.exists());

        let updated = scan(&root)?;
        apply(&updated[0])?;
        assert_eq!(fs::read(&updated[0].target)?, b"changed");
        assert!(!source.exists());
        Ok(())
    }
}
