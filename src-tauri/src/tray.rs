use crate::state::SharedDesktopState;
use crate::window::{apply_always_on_top, show_main_window, toggle_main_window};
use tauri::{
    menu::{CheckMenuItemBuilder, MenuBuilder, MenuItemBuilder, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, Runtime,
};

pub const TRAY_ID: &str = "fishflow-tray";

pub fn setup_tray<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("FishFlow")
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_main_window(tray.app_handle());
            }
        })
        .build(app)?;

    if let Some(icon) = app.default_window_icon() {
        let _ = tray.set_icon(Some(icon.clone()));
    }

    let always_on_top = app
        .state::<SharedDesktopState>()
        .lock()
        .map(|s| s.always_on_top)
        .unwrap_or(false);

    let language = app
        .state::<SharedDesktopState>()
        .lock()
        .map(|s| s.language.clone())
        .unwrap_or_else(|_| "id".to_string());

    let menu = build_tray_menu(app, always_on_top, &language)?;
    tray.set_menu(Some(menu))?;
    Ok(())
}

pub fn build_tray_menu<R: Runtime>(
    app: &AppHandle<R>,
    always_on_top: bool,
    language: &str,
) -> tauri::Result<tauri::menu::Menu<R>> {
    let is_en = language == "en";
    let show_label = if is_en { "Show / Hide FishFlow" } else { "Tampilkan / Sembunyikan FishFlow" };
    let new_label = if is_en { "New Task" } else { "Tugas Baru" };
    let top_label = if is_en { "Always on Top" } else { "Selalu di Atas (Always on Top)" };
    let quit_label = if is_en { "Quit FishFlow" } else { "Keluar FishFlow" };

    let show_item = MenuItemBuilder::with_id("show", show_label).build(app)?;
    let new_task_item = MenuItemBuilder::with_id("new_task", new_label).build(app)?;
    let always_top_item = CheckMenuItemBuilder::with_id("always_on_top", top_label)
        .checked(always_on_top)
        .build(app)?;
    let quit_item = MenuItemBuilder::with_id("quit", quit_label).build(app)?;

    MenuBuilder::new(app)
        .items(&[
            &show_item,
            &PredefinedMenuItem::separator(app)?,
            &new_task_item,
            &always_top_item,
            &PredefinedMenuItem::separator(app)?,
            &quit_item,
        ])
        .build()
}

pub fn refresh_tray_menu<R: Runtime>(app: &AppHandle<R>, always_on_top: bool) {
    let language = app
        .state::<SharedDesktopState>()
        .lock()
        .map(|s| s.language.clone())
        .unwrap_or_else(|_| "id".to_string());
    if let Ok(menu) = build_tray_menu(app, always_on_top, &language) {
        if let Some(tray) = app.tray_by_id(TRAY_ID) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

pub fn refresh_tray_menu_for_language<R: Runtime>(app: &AppHandle<R>) {
    let (always_on_top, language) = app
        .state::<SharedDesktopState>()
        .lock()
        .map(|s| (s.always_on_top, s.language.clone()))
        .unwrap_or((false, "id".to_string()));
    if let Ok(menu) = build_tray_menu(app, always_on_top, &language) {
        if let Some(tray) = app.tray_by_id(TRAY_ID) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

#[tauri::command]
pub fn set_tray_language(app: AppHandle, language: String) -> Result<(), String> {
    {
        let state = app.state::<SharedDesktopState>();
        let mut guard = state.lock().map_err(|e| e.to_string())?;
        guard.language = if language == "en" { "en".to_string() } else { "id".to_string() };
    }
    refresh_tray_menu_for_language(&app);
    Ok(())
}

pub fn handle_menu_event<R: Runtime>(app: &AppHandle<R>, event_id: &str) {
    match event_id {
        "show" => toggle_main_window(app),
        "new_task" => {
            show_main_window(app);
            let _ = app.emit("tray://new-task", ());
        }
        "always_on_top" => {
            let current = app
                .state::<SharedDesktopState>()
                .lock()
                .map(|s| s.always_on_top)
                .unwrap_or(false);
            if let Some(window) = app.get_webview_window("main") {
                let _ = apply_always_on_top(app, &window, !current);
            }
        }
        "quit" => {
            if let Ok(mut guard) = app.state::<SharedDesktopState>().lock() {
                guard.allow_quit = true;
                guard.close_to_tray = false;
            }
            app.exit(0);
        }
        _ => {}
    }
}
