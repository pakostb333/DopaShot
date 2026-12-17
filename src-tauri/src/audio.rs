#[tauri::command]
pub async fn external_audio_playing() -> bool {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(|| active_playback().unwrap_or(false))
            .await
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[cfg(windows)]
use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize};

#[cfg(windows)]
struct ComInitialized;

#[cfg(windows)]
impl ComInitialized {
    fn new() -> windows::core::Result<Self> {
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.ok()?;
        Ok(Self)
    }
}

#[cfg(windows)]
impl Drop for ComInitialized {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

#[tauri::command]
pub async fn music_playing() -> bool {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(|| active_music().unwrap_or(false))
            .await
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[cfg(windows)]
fn active_music() -> windows::core::Result<bool> {
    use windows::Media::{
        Control::{
            GlobalSystemMediaTransportControlsSessionManager as MediaSessions,
            GlobalSystemMediaTransportControlsSessionPlaybackStatus as PlaybackStatus,
        },
        MediaPlaybackType,
    };

    let _com = ComInitialized::new()?;
    let sessions = MediaSessions::RequestAsync()?.join()?.GetSessions()?;

    // Audio meters can't tell a song apart from a video or notification.
    Ok(sessions
        .into_iter()
        .filter_map(|session| session.GetPlaybackInfo().ok())
        .any(|playback| {
            playback.PlaybackStatus().ok() == Some(PlaybackStatus::Playing)
                && playback.PlaybackType().and_then(|kind| kind.Value()).ok()
                    == Some(MediaPlaybackType::Music)
        }))
}

#[cfg(windows)]
pub fn microphone_active() -> bool {
    use windows::Win32::{
        Media::Audio::{
            AudioSessionStateActive, DEVICE_STATE_ACTIVE, IAudioSessionManager2,
            IMMDeviceEnumerator, MMDeviceEnumerator, eCapture,
        },
        System::Com::{CLSCTX_ALL, CoCreateInstance},
    };

    // Enumerate capture session states, not audio levels: a stream can be in use in silence.
    let Ok(_com) = ComInitialized::new() else {
        return false;
    };
    unsafe {
        let Ok(devices) =
            CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
        else {
            return false;
        };
        let Ok(inputs) = devices.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE) else {
            return false;
        };
        (0..inputs.GetCount().unwrap_or(0)).any(|i| {
            let sessions = inputs
                .Item(i)
                .and_then(|input| input.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None))
                .and_then(|manager| manager.GetSessionEnumerator());
            let Ok(sessions) = sessions else { return false };
            (0..sessions.GetCount().unwrap_or(0)).any(|j| {
                sessions.GetSession(j).and_then(|s| s.GetState()).ok()
                    == Some(AudioSessionStateActive)
            })
        })
    }
}

#[cfg(windows)]
fn active_playback() -> windows::core::Result<bool> {
    use windows::{
        Win32::{
            Foundation::S_OK,
            Media::Audio::{
                AudioSessionStateActive,
                Endpoints::{IAudioEndpointVolume, IAudioMeterInformation},
                IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator,
                ISimpleAudioVolume, MMDeviceEnumerator, eMultimedia, eRender,
            },
            System::Com::{CLSCTX_ALL, CoCreateInstance},
        },
        core::Interface,
    };

    // Sample the output meters only; no recording or browser access.
    let _com = ComInitialized::new()?;
    unsafe {
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let output = devices.GetDefaultAudioEndpoint(eRender, eMultimedia)?;
        let endpoint_volume: IAudioEndpointVolume = output.Activate(CLSCTX_ALL, None)?;
        if endpoint_volume.GetMute()?.as_bool()
            || endpoint_volume.GetMasterVolumeLevelScalar()? == 0.0
        {
            return Ok(false);
        }
        let manager: IAudioSessionManager2 = output.Activate(CLSCTX_ALL, None)?;
        let sessions = manager.GetSessionEnumerator()?;
        let own_pid = std::process::id();

        for index in 0..sessions.GetCount()? {
            let Ok(session) = sessions.GetSession(index) else {
                continue;
            };
            if session.GetState().ok() != Some(AudioSessionStateActive) {
                continue;
            }
            let Ok(info) = session.cast::<IAudioSessionControl2>() else {
                continue;
            };
            if info.GetProcessId().ok() == Some(own_pid) || info.IsSystemSoundsSession() == S_OK {
                continue;
            }
            let Ok(volume) = session.cast::<ISimpleAudioVolume>() else {
                continue;
            };
            if volume.GetMute().is_ok_and(|muted| muted.as_bool()) {
                continue;
            }
            let Ok(meter) = session.cast::<IAudioMeterInformation>() else {
                continue;
            };
            let peak = meter.GetPeakValue().unwrap_or(0.0);
            if peak * volume.GetMasterVolume().unwrap_or(1.0) > 0.001 {
                return Ok(true);
            }
        }
        Ok(false)
    }
}
