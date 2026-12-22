mod audio;

mod chat;
mod chat_credentials;
mod conversion;
mod cursor_run;
mod downloads;
mod indicators;
mod pet_menu;
mod pocket;
mod tool_panels;
#[cfg(windows)]
mod zapret;

#[cfg(windows)]
pub use zapret::run_worker as run_zapret_worker;

use tauri::{
    DragDropEvent, Emitter, Manager, State, WebviewWindow, WindowEvent,
    image::Image,
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
};

struct TrayLabels {
    center: MenuItem<tauri::Wry>,
    quit: MenuItem<tauri::Wry>,
}

fn add_tray(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let sprite = image::load_from_memory(include_bytes!("../../public/Niko.png"))?
        .resize_exact(32, 32, image::imageops::FilterType::Nearest)
        .into_rgba8();
    let center = MenuItem::with_id(app, "center", "Вернуть в центр", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Выход", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&center, &quit])?;

    TrayIconBuilder::with_id("nico")
        .icon(Image::new_owned(sprite.into_raw(), 32, 32))
        .tooltip("Нико")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "center" => {
                let _ = pet_menu::close(app);
                let _ = tool_panels::close(app);
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.emit("nico-center", ());
                }
            }
            "quit" => request_farewell(app),
            _ => {}
        })
        .build(app)?;
    app.manage(TrayLabels { center, quit });
    Ok(())
}

fn request_farewell(app: &tauri::AppHandle) {
    let _ = pet_menu::close(app);
    let _ = tool_panels::close(app);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        if window.emit("nico-farewell", ()).is_ok() {
            return;
        }
    }
    app.exit(0);
}

#[tauri::command]
fn set_ui_language(window: WebviewWindow, labels: State<'_, TrayLabels>, english: bool) -> Result<(), String> {
    if window.label() != "main" {
        return Ok(());
    }
    let update = || -> tauri::Result<()> {
        labels.center.set_text(if english { "Center Niko" } else { "Вернуть в центр" })?;
        labels.quit.set_text(if english { "Quit" } else { "Выход" })?;
        if let Some(tray) = window.app_handle().tray_by_id("nico") {
            tray.set_tooltip(Some(if english { "Niko" } else { "Нико" }))?;
        }
        for (label, title) in [
            ("tools", if english { "Nico — Tools" } else { "Nico — Панели" }),
            ("chat", if english { "Nico — Console" } else { "Nico — Консоль" }),
            ("menu", if english { "Nico — Menu" } else { "Nico — Меню" }),
        ] {
            if let Some(panel) = window.app_handle().get_webview_window(label) {
                panel.set_title(title)?;
            }
        }
        Ok(())
    };
    update().map_err(|error| error.to_string())
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn account_name() -> Option<String> {
    #[cfg(windows)]
    {
        use windows::{Win32::System::WindowsProgramming::GetUserNameW, core::PWSTR};

        // Windows UNLEN (256 UTF-16 code units), plus the terminating null.
        let mut buffer = [0u16; 257];
        let mut length = buffer.len() as u32;
        unsafe { GetUserNameW(Some(PWSTR(buffer.as_mut_ptr())), &mut length) }.ok()?;
        let name = String::from_utf16_lossy(&buffer[..length.saturating_sub(1) as usize]);
        (!name.is_empty()).then_some(name)
    }
    #[cfg(not(windows))]
    {
        None
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_dialog::init());

    builder
        .manage(indicators::Latest::default())
        .manage(indicators::PerformanceHistory::default())
        .manage(tool_panels::ToolPanels::default())
        .manage(pet_menu::PetMenu::default())
        .manage(pocket::Pocket::default())
        .manage(downloads::Downloads::default())
        .manage(chat::ChatState::default())
        .setup(|app| {
            add_tray(app.handle())?;
            #[cfg(windows)]
            {
                zapret::setup(app.handle());
                indicators::start(app.handle().clone());
            }
            Ok(())
        })
        .manage(conversion::DroppedImage::default())
        .on_window_event(|window, event| {
            if window.label() == "main"
                && let WindowEvent::CloseRequested { api, .. } = event
            {
                api.prevent_close();
                request_farewell(window.app_handle());
                return;
            }
            if window.label() == "main" && matches!(event, WindowEvent::Destroyed) {
                window.app_handle().exit(0);
                return;
            }
            if window.label() == "main"
                && let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event
            {
                window.state::<conversion::DroppedImage>().remember(paths);
                window.state::<pocket::Pocket>().remember_drop(paths);
            }
        })
        .invoke_handler(tauri::generate_handler![
            audio::external_audio_playing,
            audio::music_playing,
            indicators::system_indicators,
            indicators::system_performance,
            tool_panels::tool_panel_state,
            tool_panels::open_tool_panel,
            tool_panels::close_tool_panel,
            #[cfg(windows)]
            zapret::zapret_state,
            #[cfg(windows)]
            zapret::zapret_choose_folder,
            #[cfg(windows)]
            zapret::zapret_forget_folder,
            #[cfg(windows)]
            zapret::zapret_start,
            #[cfg(windows)]
            zapret::zapret_stop,
            pet_menu::open_pet_menu,
            pet_menu::pet_menu_layout,
            pet_menu::finish_pet_menu,
            pocket::pocket_count,
            pocket::pocket_files,
            pocket::add_to_pocket,
            pocket::remove_from_pocket,
            pocket::drag_pocket_files,
            downloads::scan_downloads,
            downloads::organize_downloads,
            chat::open_chat,
            chat::chat_connection,
            chat::set_chat_connection,
            chat::chat_has_key,
            chat::chat_save_key,
            chat::chat_remove_key,
            chat::chat_send,
            chat::chat_stop,
            set_ui_language,
            conversion::inspect_dropped_image,
            conversion::convert_dropped_image,
            conversion::inspect_photo_metadata,
            conversion::save_clean_photo,
            cursor_run::carry_pet_cursor,
            cursor_run::pet_pointer,
            quit_app,
            account_name
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
