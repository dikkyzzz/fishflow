use std::sync::Mutex;

#[derive(Debug)]
pub struct DesktopState {
    pub close_to_tray: bool,
    pub allow_quit: bool,
    pub always_on_top: bool,
    pub language: String,
}

impl Default for DesktopState {
    fn default() -> Self {
        Self {
            close_to_tray: true,
            allow_quit: false,
            always_on_top: false,
            language: "id".to_string(),
        }
    }
}

pub type SharedDesktopState = Mutex<DesktopState>;
