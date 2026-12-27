mod auth;
mod state;
mod tray;
mod window;

use state::{DesktopState, SharedDesktopState};
use tauri::{Manager, WindowEvent};

pub fn run() {
    let migrations = vec![
        tauri_plugin_sql::Migration {
            version: 1,
            description: "create_initial_tables",
            sql: include_str!("../migrations/001_init.sql"),
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 2,
            description: "create_activity_logs",
            sql: include_str!("../migrations/002_activity_logs.sql"),
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 3,
            description: "add_task_assignee_and_comments",
            sql: include_str!("../migrations/003_task_team_fields.sql"),
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
    ];

    let data_dir_override = std::env::var("TASKFLOW_DATA_DIR").ok().filter(|s| !s.trim().is_empty());

    let mut builder = tauri::Builder::default();

    // In multi-instance mode (explicitly enabled for parallel users on one PC or tests), skip single-instance lock.
    if data_dir_override.is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            window::show_main_window(app);
        }));
    }

    let app = builder
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations("sqlite:taskflow.db", migrations)
                .build(),
        )
        .manage::<SharedDesktopState>(std::sync::Mutex::new(DesktopState::default()))
        .invoke_handler(tauri::generate_handler![
            auth::start_google_oauth,
            auth::cancel_google_oauth,
            window::set_close_to_tray,
            window::set_always_on_top_command,
            window::hide_to_tray,
            window::show_window,
            window::quit_app,
            tray::set_tray_language,
        ])
        .on_menu_event(|app, event| {
            tray::handle_menu_event(app, event.id().as_ref());
        })
        .setup(|app| {
            tray::setup_tray(app.handle())?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                let should_close_to_tray = app
                    .state::<SharedDesktopState>()
                    .lock()
                    .map(|s| s.close_to_tray && !s.allow_quit)
                    .unwrap_or(false);

                if should_close_to_tray {
                    api.prevent_close();
                    window::hide_main_window(app);
                }
            }
        });

    let mut context = tauri::generate_context!();
    if let Some(dir) = data_dir_override {
        context.config_mut().app.app_directories_override = Some(
            tauri::utils::config::AppDirectoriesOverride::Root(std::path::PathBuf::from(dir)),
        );
    }

    app.build(context)
        .expect("error while building FishFlow application")
        .run(|_app_handle, _event| {});
}
