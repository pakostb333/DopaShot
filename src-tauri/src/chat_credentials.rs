#[cfg(windows)]
mod platform {
    use windows::{
        Win32::{
            Foundation::ERROR_NOT_FOUND,
            Security::Credentials::{
                CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW, CredDeleteW, CredFree,
                CredReadW, CredWriteW,
            },
        },
        core::{HRESULT, PCWSTR, PWSTR},
    };

    fn target(provider: &str) -> Vec<u16> {
        format!("com.xest2.nico/{provider}")
            .encode_utf16()
            .chain([0])
            .collect()
    }

    pub fn read(provider: &str) -> Result<Option<String>, String> {
        let target = target(provider);
        let mut credential = std::ptr::null_mut();
        unsafe {
            match CredReadW(
                PCWSTR(target.as_ptr()),
                CRED_TYPE_GENERIC,
                None,
                &mut credential,
            ) {
                Ok(()) => {}
                Err(error) if error.code() == HRESULT::from_win32(ERROR_NOT_FOUND.0) => {
                    return Ok(None);
                }
                Err(_) => return Err("Не удалось прочитать ключ из хранилища Windows.".into()),
            }
            let entry = &*credential;
            let key = if entry.CredentialBlobSize == 0 {
                Ok(None)
            } else {
                let bytes = std::slice::from_raw_parts(
                    entry.CredentialBlob,
                    entry.CredentialBlobSize as usize,
                );
                std::str::from_utf8(bytes)
                    .map(|value| Some(value.to_owned()))
                    .map_err(|_| "Сохранённый ключ повреждён. Замени его.".to_string())
            };
            CredFree(credential.cast());
            key
        }
    }

    pub fn save(provider: &str, key: &str) -> Result<(), String> {
        let mut target = target(provider);
        let mut bytes = key.as_bytes().to_vec();
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: PWSTR(target.as_mut_ptr()),
            CredentialBlobSize: bytes.len() as u32,
            CredentialBlob: bytes.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        unsafe { CredWriteW(&credential, 0) }
            .map_err(|_| "Не удалось сохранить ключ в хранилище Windows.".into())
    }

    pub fn remove(provider: &str) -> Result<(), String> {
        let target = target(provider);
        match unsafe { CredDeleteW(PCWSTR(target.as_ptr()), CRED_TYPE_GENERIC, None) } {
            Ok(()) => Ok(()),
            Err(error) if error.code() == HRESULT::from_win32(ERROR_NOT_FOUND.0) => Ok(()),
            Err(_) => Err("Не удалось удалить ключ из хранилища Windows.".into()),
        }
    }
}

#[cfg(not(windows))]
mod platform {
    pub fn read(_: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    pub fn save(_: &str, _: &str) -> Result<(), String> {
        Err("Системное хранилище ключей пока доступно только на Windows.".into())
    }
    pub fn remove(_: &str) -> Result<(), String> {
        Ok(())
    }
}

pub use platform::{read, remove, save};
