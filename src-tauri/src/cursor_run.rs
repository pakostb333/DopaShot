use tauri::{PhysicalPosition, WebviewWindow};

#[tauri::command]
pub fn carry_pet_cursor(
    window: WebviewWindow,
    expected: PhysicalPosition<i32>,
    offset: PhysicalPosition<i32>,
    position: PhysicalPosition<i32>,
) -> Result<Option<PhysicalPosition<i32>>, String> {
    #[cfg(windows)]
    {
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            GetAsyncKeyState, VK_ESCAPE, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON, VK_XBUTTON1,
            VK_XBUTTON2,
        };

        if window.label() != "main" {
            return Ok(None);
        }
        let carry = || -> tauri::Result<Option<PhysicalPosition<i32>>> {
            let size = window.inner_size()?;
            if offset.x < 0
                || offset.y < 0
                || offset.x as u32 >= size.width
                || offset.y as u32 >= size.height
            {
                return Ok(None);
            }

            let scale = window.scale_factor()?;
            let current = window.outer_position()?;
            if distance(current, position) > 24.0 * scale {
                return Ok(None);
            }

            let interrupted = [
                VK_ESCAPE,
                VK_LBUTTON,
                VK_MBUTTON,
                VK_RBUTTON,
                VK_XBUTTON1,
                VK_XBUTTON2,
            ]
            .iter()
            .any(|key| unsafe { GetAsyncKeyState(i32::from(key.0)) < 0 });
            let pointer_is_near = || -> tauri::Result<bool> {
                let cursor = window.cursor_position()?;
                Ok(
                    (cursor.x - f64::from(expected.x)).hypot(cursor.y - f64::from(expected.y))
                        <= 3.0 * scale,
                )
            };
            if interrupted || !pointer_is_near()? {
                return Ok(None);
            }

            // Move both in one native command instead of relying on two webview requests.
            if current != position {
                window.set_position(position)?;
            }
            let origin = window.inner_position()?;
            let target = PhysicalPosition::new(
                origin.x.saturating_add(offset.x),
                origin.y.saturating_add(offset.y),
            );
            if distance(expected, target) > 24.0 * scale || !pointer_is_near()? {
                return Ok(None);
            }
            if target != expected {
                window.set_cursor_position(offset)?;
                let actual = window.cursor_position()?;
                if actual.x != f64::from(target.x) || actual.y != f64::from(target.y) {
                    return Ok(None);
                }
            }
            Ok(Some(target))
        };
        carry().map_err(|error| error.to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = (window, expected, offset, position);
        Ok(None)
    }
}

#[cfg(windows)]
fn distance(a: PhysicalPosition<i32>, b: PhysicalPosition<i32>) -> f64 {
    f64::from(a.x.abs_diff(b.x)).hypot(f64::from(a.y.abs_diff(b.y)))
}

/// Sample the pointer relative to the main webview. Only check the button
/// for nearby clicks outside the sprite, where DOM events cannot reach it.
#[tauri::command]
pub fn pet_pointer(
    window: WebviewWindow,
    center: [f64; 2],
    size: f64,
) -> Result<(f64, f64, bool), String> {
    if window.label() != "main" || !(1.0..=2048.0).contains(&size) {
        return Err("Invalid pet bounds".into());
    }
    let origin = window.inner_position().map_err(|e| e.to_string())?;
    let cursor = window.cursor_position().map_err(|e| e.to_string())?;
    let x = (cursor.x - f64::from(origin.x) - center[0]) / size;
    let y = (cursor.y - f64::from(origin.y) - center[1]) / size;
    #[cfg(windows)]
    let pressed = {
        use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
        (0.5..=2.5).contains(&x.abs())
            && y.abs() <= 1.5
            && unsafe { GetAsyncKeyState(i32::from(VK_LBUTTON.0)) < 0 }
    };
    #[cfg(not(windows))]
    let pressed = false;
    Ok((x, y, pressed))
}
