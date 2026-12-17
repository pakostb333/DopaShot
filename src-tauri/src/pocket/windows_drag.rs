use std::{mem::size_of, os::windows::ffi::OsStrExt, path::PathBuf};

use windows::{
    Win32::{
        Foundation::{GlobalFree, POINT},
        System::{
            Com::{
                DVASPECT_CONTENT, FORMATETC, IDataObject, STGMEDIUM, STGMEDIUM_0, TYMED_HGLOBAL,
            },
            Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock},
            Ole::{CF_HDROP, DROPEFFECT_COPY, IDropSource, OleInitialize, OleUninitialize},
        },
        UI::{
            Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON},
            Shell::{DROPFILES, SHCreateDataObject, SHDoDragDrop},
        },
    },
    core::{BOOL, Error, Result},
};

struct Ole;

impl Ole {
    fn init() -> Result<Self> {
        unsafe { OleInitialize(None)? };
        Ok(Self)
    }
}

impl Drop for Ole {
    fn drop(&mut self) {
        unsafe { OleUninitialize() };
    }
}

fn file_drop_format() -> FORMATETC {
    FORMATETC {
        cfFormat: CF_HDROP.0,
        ptd: std::ptr::null_mut(),
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as u32,
    }
}

fn file_data(paths: &[PathBuf]) -> Result<IDataObject> {
    // Let the Shell implement format discovery and transfer; only supply the file list.
    let data: IDataObject = unsafe { SHCreateDataObject(None, None, None::<&IDataObject>)? };
    let names: Vec<u16> = paths
        .iter()
        .flat_map(|path| path.as_os_str().encode_wide().chain([0]))
        .chain([0])
        .collect();
    let bytes = size_of::<DROPFILES>() + std::mem::size_of_val(names.as_slice());

    // CF_HDROP is a DROPFILES header followed by double-NUL-terminated UTF-16 paths.
    unsafe {
        let memory = GlobalAlloc(GMEM_MOVEABLE, bytes)?;
        let buffer = GlobalLock(memory).cast::<u8>();
        if buffer.is_null() {
            let error = Error::from_thread();
            let _ = GlobalFree(Some(memory));
            return Err(error);
        }
        buffer.cast::<DROPFILES>().write(DROPFILES {
            pFiles: size_of::<DROPFILES>() as u32,
            pt: POINT::default(),
            fNC: BOOL(0),
            fWide: BOOL(1),
        });
        buffer
            .add(size_of::<DROPFILES>())
            .cast::<u16>()
            .copy_from_nonoverlapping(names.as_ptr(), names.len());
        let _ = GlobalUnlock(memory);

        let medium = STGMEDIUM {
            tymed: TYMED_HGLOBAL.0 as u32,
            u: STGMEDIUM_0 { hGlobal: memory },
            ..Default::default()
        };
        if let Err(error) = data.SetData(&file_drop_format(), &medium, true) {
            let _ = GlobalFree(Some(memory));
            return Err(error);
        }
    }
    Ok(data)
}

pub(super) fn start(paths: &[PathBuf]) -> Result<bool> {
    let _ole = Ole::init()?;
    let data = file_data(paths)?;
    // IPC can arrive after a quick release. Do not start a drag in that case.
    if unsafe { GetAsyncKeyState(i32::from(VK_LBUTTON.0)) } >= 0
        && unsafe { GetAsyncKeyState(i32::from(VK_RBUTTON.0)) } >= 0
    {
        return Ok(false);
    }
    // A copy-only drop leaves the original intact even when the target is Explorer.
    let effect = unsafe { SHDoDragDrop(None, &data, None::<&IDropSource>, DROPEFFECT_COPY)? };
    Ok(effect == DROPEFFECT_COPY)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{ffi::OsString, os::windows::ffi::OsStringExt};
    use windows::Win32::{
        System::Ole::ReleaseStgMedium,
        UI::Shell::{DragQueryFileW, HDROP},
    };

    #[test]
    fn shell_reads_every_unicode_path_from_the_drag_data()
    -> std::result::Result<(), Box<dyn std::error::Error>> {
        let _ole = Ole::init()?;
        let files = [
            PathBuf::from(r"C:\Снимки\кадр.png"),
            PathBuf::from(r"D:\Разное\paper.pdf"),
            PathBuf::from(r"D:\Разное\ещё файл.zip"),
        ];
        let data = file_data(&files)?;
        let received = unsafe {
            let format = file_drop_format();
            data.QueryGetData(&format).ok()?;
            let mut medium = data.GetData(&format)?;
            let drop = HDROP(medium.u.hGlobal.0);
            let count = DragQueryFileW(drop, u32::MAX, None);
            let received: Vec<_> = (0..count)
                .map(|i| {
                    let len = DragQueryFileW(drop, i, None) as usize;
                    let mut path = vec![0; len + 1];
                    let read = DragQueryFileW(drop, i, Some(&mut path)) as usize;
                    PathBuf::from(OsString::from_wide(&path[..read]))
                })
                .collect();
            ReleaseStgMedium(&mut medium);
            received
        };
        assert_eq!(received, files);
        Ok(())
    }
}
