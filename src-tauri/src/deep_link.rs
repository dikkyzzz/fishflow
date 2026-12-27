use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

pub const DEEP_LINK_EVENT: &str = "fishflow://deep-link";

#[derive(Default)]
pub struct PendingDeepLinks(pub Mutex<Vec<String>>);

pub fn extract_deep_links_from_args(args: &[String]) -> Vec<String> {
    args.iter()
        .filter(|arg| {
            let lower = arg.to_ascii_lowercase();
            lower.starts_with("fishflow://")
                || lower.starts_with("fishflow:join")
                || lower.starts_with("https://realfish.biz.id/join")
                || lower.starts_with("https://www.realfish.biz.id/join")
        })
        .cloned()
        .collect()
}

pub fn dispatch_urls<R: Runtime>(app: &AppHandle<R>, urls: Vec<String>) {
    if urls.is_empty() {
        return;
    }
    crate::window::show_main_window(app);
    if let Some(pending) = app.try_state::<PendingDeepLinks>() {
        if let Ok(mut guard) = pending.0.lock() {
            for url in &urls {
                if !guard.contains(url) {
                    guard.push(url.clone());
                }
            }
            // Bound queue to avoid unbounded growth if frontend never consumes
            let len = guard.len();
            if len > 20 {
                guard.drain(0..(len - 20));
            }
        }
    }
    let _ = app.emit(DEEP_LINK_EVENT, urls);
}

#[tauri::command]
pub fn get_pending_deep_links(state: State<'_, PendingDeepLinks>) -> Vec<String> {
    if let Ok(mut guard) = state.0.lock() {
        let drained: Vec<String> = guard.drain(..).collect();
        return drained;
    }
    Vec::new()
}

#[cfg(windows)]
pub fn register_protocol() {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
    use winreg::RegKey;

    let exe_path = match std::env::current_exe() {
        Ok(p) => p.to_string_lossy().to_string(),
        Err(_) => return,
    };
    // Avoid clobbering a different registered executable (e.g. NSIS-installed copy) unless
    // that exe no longer exists or is this exact binary.
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let classes_path = r"Software\Classes\fishflow";
    if let Ok((existing, _)) = hkcu.create_subkey_with_flags(classes_path, KEY_READ | KEY_WRITE) {
        let expected_cmd = format!("\"{}\" \"%1\"", exe_path);
        let shell_cmd = existing
            .open_subkey_with_flags(r"shell\open\command", KEY_READ)
            .and_then(|k| k.get_value::<String, _>(""))
            .unwrap_or_default();
        if shell_cmd != expected_cmd {
            // Always point to the most recently launched binary; record ours.
            let _ = hkcu.create_subkey(classes_path).map(|(k, _)| {
                let _ = k.set_value("", &"URL:FishFlow Protocol");
                let _ = k.set_value("URL Protocol", &"");
            });
            if let Ok((cmd_key, _)) = hkcu.create_subkey(r"Software\Classes\fishflow\shell\open\command") {
                let _ = cmd_key.set_value("", &expected_cmd);
            }
        } else if let Ok((k, _)) = hkcu.create_subkey(classes_path) {
            let _ = k.set_value("", &"URL:FishFlow Protocol");
            let _ = k.set_value("URL Protocol", &"");
        }
    }
}

#[cfg(not(windows))]
pub fn register_protocol() {}
