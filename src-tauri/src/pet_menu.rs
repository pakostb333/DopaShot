use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

const MENU_SIDE: f64 = 432.0;

#[derive(Default)]
pub struct PetMenu {
    open: AtomicBool,
    layout: Mutex<Option<MenuLayout>>,
}

#[derive(Clone, Copy, Serialize)]
pub struct MenuLayout {
    x: f64,
    y: f64,
    size: f64,
    width: f64,
    height: f64,
}

#[tauri::command]
pub fn pet_menu_layout(window: WebviewWindow) -> Result<Option<MenuLayout>, String> {
    if window.label() != "menu" {
        return Err("Invalid pet menu window".into());
    }
    let menu = window.state::<PetMenu>();
    let layout = menu.layout.lock().map_err(|e| e.to_string())?;
    Ok(*layout)
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MenuAction {
    Player,
    Performance,
    Downloads,
    Zapret,
    Settings,
    Confirming,
    Developer,
    Pixel,
    Illustrated,
    Sh4wz1,
    LowPoly,
}

#[derive(Clone, Copy, Deserialize)]
pub struct Bounds {
    pub(crate) left: f64,
    pub(crate) top: f64,
    pub(crate) right: f64,
    pub(crate) bottom: f64,
}

pub(crate) fn side_position(
    pet: Bounds,
    area: Bounds,
    width: f64,
    height: f64,
    gap: f64,
) -> (f64, f64) {
    let left_space = pet.left - area.left;
    let right_space = area.right - pet.right;
    let above = pet.top - area.top;
    let below = area.bottom - pet.bottom;
    let center_x = (pet.left + pet.right - width) / 2.0;
    let center_y = (pet.top + pet.bottom - height) / 2.0;

    let (x, y) = if right_space.max(left_space) >= width + gap {
        let x = if right_space >= left_space {
            pet.right + gap
        } else {
            pet.left - gap - width
        };
        (x, center_y)
    } else if above.max(below) >= height + gap {
        let y = if above >= below {
            pet.top - gap - height
        } else {
            pet.bottom + gap
        };
        (center_x, y)
    } else {
        (pet.right + gap, center_y)
    };

    (
        x.clamp(area.left, area.right - width),
        y.clamp(area.top, area.bottom - height),
    )
}

#[tauri::command]
pub fn open_pet_menu(window: WebviewWindow, anchor: Bounds) -> Result<(), String> {
    if window.label() != "main"
        || ![anchor.left, anchor.top, anchor.right, anchor.bottom]
            .into_iter()
            .all(f64::is_finite)
    {
        return Err("Invalid pet menu anchor".into());
    }

    open(&window, anchor).map_err(|error| error.to_string())
}

fn open(main: &WebviewWindow, anchor: Bounds) -> tauri::Result<()> {
    let app = main.app_handle();
    let menu = app
        .get_webview_window("menu")
        .ok_or(tauri::Error::WindowNotFound)?;
    let origin = main.inner_position()?;
    let scale = main.scale_factor()?;
    let pet = Bounds {
        left: f64::from(origin.x) + anchor.left * scale,
        top: f64::from(origin.y) + anchor.top * scale,
        right: f64::from(origin.x) + anchor.right * scale,
        bottom: f64::from(origin.y) + anchor.bottom * scale,
    };
    let monitor = app
        .monitor_from_point((pet.left + pet.right) / 2.0, (pet.top + pet.bottom) / 2.0)?
        .or(main.current_monitor()?)
        .ok_or(tauri::Error::WindowNotFound)?;
    let area = monitor.work_area();
    let left = f64::from(area.position.x);
    let top = f64::from(area.position.y);
    let dpi = monitor.scale_factor();
    let side = (MENU_SIDE * dpi).round();
    let width = side.min(f64::from(area.size.width));
    let height = side.min(f64::from(area.size.height));
    let cx = (pet.left + pet.right) / 2.0;
    let cy = (pet.top + pet.bottom) / 2.0;
    let x = (cx - width / 2.0)
        .clamp(left, left + f64::from(area.size.width) - width)
        .round();
    let y = (cy - height / 2.0)
        .clamp(top, top + f64::from(area.size.height) - height)
        .round();
    let layout = MenuLayout {
        x: (cx - x) / dpi,
        y: (cy - y) / dpi,
        size: (pet.bottom - pet.top) / dpi,
        width: width / dpi,
        height: height / dpi,
    };
    menu.set_position(PhysicalPosition::new(x as i32, y as i32))?;
    menu.set_size(PhysicalSize::new(width as u32, height as u32))?;
    let state = app.state::<PetMenu>();
    *state.layout.lock().unwrap_or_else(|e| e.into_inner()) = Some(layout);
    menu.emit_to("menu", "nico-pet-menu-layout", layout)?;
    menu.show()?;
    app.state::<PetMenu>().open.store(true, Ordering::SeqCst);
    if let Err(error) = menu.set_focus() {
        let _ = close(app);
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
pub fn finish_pet_menu(window: WebviewWindow, action: Option<MenuAction>) -> Result<(), String> {
    if window.label() != "menu" && !(window.label() == "main" && action.is_none()) {
        return Err("Invalid pet menu action".into());
    }
    let app = window.app_handle();
    let finish = || -> tauri::Result<()> {
        if matches!(
            action,
            Some(MenuAction::Pixel | MenuAction::Illustrated | MenuAction::Sh4wz1 | MenuAction::LowPoly)
        ) {
            if app.state::<PetMenu>().open.load(Ordering::SeqCst) {
                app.emit_to("main", "nico-pet-menu-action", action)?;
            }
        } else {
            // An outside click has already put focus where the user wanted it.
            let restore_focus = window.label() == "menu" && window.is_focused().unwrap_or(false);
            if !hide(app)? {
                return Ok(());
            }
            if restore_focus && let Some(main) = app.get_webview_window("main") {
                let _ = main.set_focus();
            }
            app.emit_to("main", "nico-pet-menu-action", action)?;
        }
        Ok(())
    };
    finish().map_err(|error| error.to_string())
}

fn hide(app: &AppHandle) -> tauri::Result<bool> {
    // Hiding emits another focus event; only the first caller should dismiss the menu.
    let open = &app.state::<PetMenu>().open;
    if !open.swap(false, Ordering::SeqCst) {
        return Ok(false);
    }
    let menu = app
        .get_webview_window("menu")
        .ok_or(tauri::Error::WindowNotFound)?;
    if let Err(error) = menu.hide() {
        open.store(true, Ordering::SeqCst);
        return Err(error);
    }
    Ok(true)
}

pub fn close(app: &AppHandle) -> tauri::Result<()> {
    if hide(app)? {
        app.emit_to("main", "nico-pet-menu-action", Option::<MenuAction>::None)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn places_menu_beside_pet_and_keeps_it_above_the_taskbar() {
        let area = Bounds {
            left: -1000.0,
            top: 0.0,
            right: 0.0,
            bottom: 700.0,
        };
        let left = Bounds {
            left: -980.0,
            top: 15.0,
            right: -880.0,
            bottom: 115.0,
        };
        let right = Bounds {
            left: -115.0,
            top: 597.0,
            right: -15.0,
            bottom: 697.0,
        };
        assert_eq!(side_position(left, area, 165.0, 200.0, 10.0), (-870.0, 0.0));
        assert_eq!(
            side_position(right, area, 165.0, 200.0, 10.0),
            (-290.0, 500.0)
        );
    }
}
