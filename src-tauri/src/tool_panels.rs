use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, PhysicalSize, State};

use crate::pet_menu::{Bounds, side_position};

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PanelKind {
    Player,
    Performance,
    Settings,
    Downloads,
    Zapret,
    Pocket,
    Album,
    Camera,
    Startup,
    Developer,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelRequest {
    kind: PanelKind,
    pet_x: f64,
    pet_y: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<PathBuf>,
}

#[derive(Default)]
pub struct ToolPanels(Mutex<Option<PanelRequest>>);

impl ToolPanels {
    pub(crate) fn pocket_is_open(&self) -> bool {
        self.0
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|request| matches!(request.kind, PanelKind::Pocket))
    }

    #[cfg(windows)]
    pub(crate) fn zapret_is_open(&self) -> bool {
        self.0
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|request| matches!(request.kind, PanelKind::Zapret))
    }

    pub(crate) fn check_photo(&self, source: &Path) -> Result<(), String> {
        let panel = self.0.lock().unwrap();
        if panel.as_ref().and_then(|request| request.source.as_deref()) != Some(source) {
            return Err("Откройте фото через кнопку камеры.".into());
        }
        Ok(())
    }
}

#[tauri::command]
pub fn tool_panel_state(panels: State<'_, ToolPanels>) -> Option<PanelRequest> {
    panels.0.lock().unwrap().clone()
}

#[tauri::command]
pub fn open_tool_panel(
    app: AppHandle,
    kind: PanelKind,
    pet_x: f64,
    pet_y: f64,
    source: Option<PathBuf>,
) -> Result<(), String> {
    let source = if matches!(kind, PanelKind::Camera) {
        let source = source.ok_or("Перетащите фото на Нико.")?;
        app.state::<crate::conversion::DroppedImage>()
            .check(&source)?;
        Some(source)
    } else {
        None
    };
    open(&app, kind, pet_x, pet_y, source).map_err(|error| error.to_string())
}

fn open(
    app: &AppHandle,
    kind: PanelKind,
    pet_x: f64,
    pet_y: f64,
    source: Option<PathBuf>,
) -> tauri::Result<()> {
    let main = app
        .get_webview_window("main")
        .ok_or(tauri::Error::WindowNotFound)?;
    let tools = app
        .get_webview_window("tools")
        .ok_or(tauri::Error::WindowNotFound)?;
    let origin = main.inner_position()?;
    let size = main.inner_size()?;
    let scale = main.scale_factor()?;
    let (width, height) = match kind {
        PanelKind::Player => (348.0, 528.0),
        PanelKind::Performance => (600.0, 454.0),
        PanelKind::Settings => (448.0, 542.0),
        PanelKind::Downloads => (520.0, 434.0),
        PanelKind::Zapret => (448.0, 262.0),
        PanelKind::Pocket => (344.0, 304.0),
        PanelKind::Album => (344.0, 278.0),
        PanelKind::Camera => (520.0, 312.0),
        PanelKind::Startup => (760.0, 420.0),
        PanelKind::Developer => (266.0, 426.0),
    };
    let mut width = (width * scale).round() as u32;
    let mut height = (height * scale).round() as u32;
    let mut position = origin;
    if let Some(monitor) = main.current_monitor()? {
        let area = monitor.work_area();
        width = width.min(area.size.width);
        height = height.min(area.size.height);
        let (center_x, center_y) = if matches!(kind, PanelKind::Startup) {
            (
                area.position.x + (area.size.width - width) as i32 / 2,
                area.position.y + (area.size.height - height) as i32 / 2,
            )
        } else if matches!(kind, PanelKind::Developer) {
            let left = f64::from(area.position.x);
            let top = f64::from(area.position.y);
            let pet_left = f64::from(origin.x);
            let pet_top = f64::from(origin.y);
            let (x, y) = side_position(
                Bounds {
                    left: pet_left,
                    top: pet_top,
                    right: pet_left + f64::from(size.width),
                    bottom: pet_top + f64::from(size.height),
                },
                Bounds {
                    left,
                    top,
                    right: left + f64::from(area.size.width),
                    bottom: top + f64::from(area.size.height),
                },
                f64::from(width),
                f64::from(height),
                8.0 * scale,
            );
            (x.round() as i32, y.round() as i32)
        } else {
            (
                origin.x + (size.width as i32 - width as i32) / 2,
                origin.y + (size.height as i32 - height as i32) / 2,
            )
        };
        position.x = center_x.clamp(
            area.position.x,
            area.position.x + (area.size.width - width) as i32,
        );
        position.y = center_y.clamp(
            area.position.y,
            area.position.y + (area.size.height - height) as i32,
        );
    }

    tools.set_position(position)?;
    tools.set_size(PhysicalSize::new(width, height))?;
    let request = PanelRequest {
        kind,
        pet_x: f64::from(origin.x) + pet_x * scale,
        pet_y: f64::from(origin.y) + pet_y * scale,
        source,
    };
    tools.show()?;
    *app.state::<ToolPanels>().0.lock().unwrap() = Some(request.clone());
    app.emit_to("tools", "nico-tool-panel", Some(request))?;
    let _ = tools.set_focus();
    Ok(())
}

#[tauri::command]
pub fn close_tool_panel(app: AppHandle) -> Result<(), String> {
    close(&app).map_err(|error| error.to_string())
}

pub fn close(app: &AppHandle) -> tauri::Result<()> {
    let panels = app.state::<ToolPanels>();
    let mut active = panels.0.lock().unwrap();
    if active.is_none() {
        return Ok(());
    }
    let tools = app
        .get_webview_window("tools")
        .ok_or(tauri::Error::WindowNotFound)?;
    tools.hide()?;
    *active = None;
    drop(active);
    app.emit_to("tools", "nico-tool-panel", Option::<PanelRequest>::None)?;
    app.emit_to("main", "nico-tool-panel-closed", ())?;
    Ok(())
}
