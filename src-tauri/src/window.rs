use crate::state::SharedDesktopState;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewWindow};

pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_skip_taskbar(false);
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn hide_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
        let _ = window.set_skip_taskbar(true);
    }
}

pub fn toggle_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let visible = window.is_visible().unwrap_or(false);
        let minimized = window.is_minimized().unwrap_or(false);
        if visible && !minimized {
            hide_main_window(app);
        } else {
            show_main_window(app);
        }
    }
}

pub fn apply_always_on_top<R: Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
    enabled: bool,
) -> Result<(), String> {
    window
        .set_always_on_top(enabled)
        .map_err(|e| format!("Failed to set Always on Top: {e}"))?;

    {
        let state = app.state::<SharedDesktopState>();
        let mut guard = state.lock().map_err(|e| e.to_string())?;
        guard.always_on_top = enabled;
    }

    crate::tray::refresh_tray_menu(app, enabled);
    let _ = app.emit("desktop://always-on-top-changed", enabled);
    Ok(())
}

#[tauri::command]
pub fn set_close_to_tray(app: AppHandle, enabled: bool) -> Result<(), String> {
    let state = app.state::<SharedDesktopState>();
    let mut guard = state.lock().map_err(|e| e.to_string())?;
    guard.close_to_tray = enabled;
    Ok(())
}

#[tauri::command]
pub fn set_always_on_top_command(app: AppHandle, enabled: bool) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Main window not found".to_string())?;
    apply_always_on_top(&app, &window, enabled)
}

#[tauri::command]
pub fn hide_to_tray(app: AppHandle) {
    hide_main_window(&app);
}

#[tauri::command]
pub fn show_window(app: AppHandle) {
    show_main_window(&app);
}

#[tauri::command]
pub fn quit_app(app: AppHandle) -> Result<(), String> {
    {
        let state = app.state::<SharedDesktopState>();
        let mut guard = state.lock().map_err(|e| e.to_string())?;
        guard.allow_quit = true;
        guard.close_to_tray = false;
    }
    app.exit(0);
    Ok(())
}
