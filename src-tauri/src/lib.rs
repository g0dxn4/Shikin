mod app_data_migration;
mod cli_bridge;
mod database_snapshot;
mod database_transactions;
mod runtime_identity;
mod web_server;

use std::{
    ffi::OsString,
    fs, io,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::SystemTime,
};

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use tauri::Manager;

use app_data_migration::prepare_app_data_db;
use cli_bridge::{classify_entrypoint_args, print_bridge_error, run_bridge, EntrypointMode};
use database_transactions::ShikinDbState;
use web_server::{
    apply_web_server_settings_to_state, stop_web_server_on_exit, web_server_settings,
    WebServerState,
};

const DB_FILE_NAME: &str = "shikin.db";
const APP_IDENTIFIER: &str = "com.asf.shikin";
const SETTINGS_FILE_NAME: &str = "settings.json";
const CLOSE_TO_TRAY_KEY: &str = "close_to_tray_enabled";
const DEFAULT_CLOSE_TO_TRAY_ENABLED: bool = true;
const MAIN_WINDOW_LABEL: &str = "main";
const TRAY_MENU_SHOW_ID: &str = "show_shikin";
const TRAY_MENU_QUIT_ID: &str = "quit_shikin";

static TRAY_AVAILABLE: AtomicBool = AtomicBool::new(false);

fn settings_file_path(identifier: &str) -> Option<PathBuf> {
    Some(dirs::data_dir()?.join(identifier).join(SETTINGS_FILE_NAME))
}

fn close_to_tray_setting_from_json(settings: &serde_json::Value) -> bool {
    settings
        .get(CLOSE_TO_TRAY_KEY)
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(DEFAULT_CLOSE_TO_TRAY_ENABLED)
}

fn close_to_tray_enabled(identifier: &str) -> bool {
    let Some(settings_path) = settings_file_path(identifier) else {
        return DEFAULT_CLOSE_TO_TRAY_ENABLED;
    };

    let Ok(contents) = fs::read_to_string(settings_path) else {
        return DEFAULT_CLOSE_TO_TRAY_ENABLED;
    };

    serde_json::from_str::<serde_json::Value>(&contents)
        .map(|settings| close_to_tray_setting_from_json(&settings))
        .unwrap_or(DEFAULT_CLOSE_TO_TRAY_ENABLED)
}

pub fn run_entrypoint<I, S>(args: I) -> i32
where
    I: IntoIterator<Item = S>,
    S: Into<OsString>,
{
    match classify_entrypoint_args(args) {
        EntrypointMode::Gui => {
            run();
            0
        }
        EntrypointMode::Bridge { kind, args } => match run_bridge(kind, &args) {
            Ok(code) => code,
            Err(error) => {
                print_bridge_error(kind, &error);
                1
            }
        },
    }
}

fn ensure_private_dir(path: &Path) -> io::Result<()> {
    fs::create_dir_all(path)?;

    let metadata = fs::symlink_metadata(path)?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!(
                "refusing to use non-directory app data path {}",
                path.display()
            ),
        ));
    }

    #[cfg(unix)]
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;

    Ok(())
}

fn set_private_file_mode(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;

    Ok(())
}

fn backup_suffix() -> String {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|duration| duration.as_millis().to_string())
        .unwrap_or_else(|_| "unknown-time".into())
}

fn show_main_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let window = app
        .get_webview_window(MAIN_WINDOW_LABEL)
        .or_else(|| app.webview_windows().into_values().next());

    if let Some(window) = window {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn setup_tray(app: &mut tauri::App) -> tauri::Result<()> {
    use tauri::{
        menu::{Menu, MenuItem},
        tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    };

    let show_item = MenuItem::with_id(app, TRAY_MENU_SHOW_ID, "Show Shikin", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, TRAY_MENU_QUIT_ID, "Quit Shikin", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &quit_item])?;
    let mut tray = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("Shikin")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            TRAY_MENU_SHOW_ID => show_main_window(app),
            TRAY_MENU_QUIT_ID => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        tray = tray.icon(icon);
    }

    tray.build(app)?;
    TRAY_AVAILABLE.store(true, Ordering::Relaxed);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    if let Err(error) = prepare_app_data_db(&context.config().identifier) {
        eprintln!("error: could not prepare the Shikin app data database: {error}");
        std::process::exit(1);
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(ShikinDbState::default())
        .manage(WebServerState::default())
        .invoke_handler(tauri::generate_handler![
            database_transactions::shikin_db_tx_begin,
            database_transactions::shikin_db_tx_execute,
            database_transactions::shikin_db_tx_query,
            database_transactions::shikin_db_tx_commit,
            database_transactions::shikin_db_tx_rollback,
            database_snapshot::shikin_db_create_snapshot,
            database_snapshot::shikin_db_check_access,
            database_snapshot::shikin_db_restore_begin,
            database_snapshot::shikin_db_restore_finalize,
            runtime_identity::initialize_runtime_identity,
            runtime_identity::read_runtime_diagnostics,
            web_server::get_web_server_status,
            web_server::apply_web_server_settings,
        ])
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            if let Err(error) = setup_tray(app) {
                eprintln!("warning: could not start Shikin tray support: {error}");
            }

            let settings = web_server_settings(APP_IDENTIFIER);
            if settings.enabled {
                let status = apply_web_server_settings_to_state(
                    app.state::<WebServerState>().inner(),
                    settings.enabled,
                    settings.port.into(),
                );
                if let Some(error) = status.error {
                    eprintln!("warning: could not start hosted web server: {error}");
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != MAIN_WINDOW_LABEL {
                return;
            }

            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if TRAY_AVAILABLE.load(Ordering::Relaxed) && close_to_tray_enabled(APP_IDENTIFIER) {
                    api.prevent_close();
                    if let Err(error) = window.hide() {
                        eprintln!("warning: could not hide Shikin window to tray: {error}");
                    }
                }
            }
        })
        .build(context)
        .expect("error while building Tauri application")
        .run(|app_handle, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                stop_web_server_on_exit(app_handle.state::<WebServerState>().inner());
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_close_to_tray_setting_to_enabled() {
        assert!(close_to_tray_setting_from_json(&serde_json::json!({})));
        assert!(close_to_tray_setting_from_json(&serde_json::json!({
            CLOSE_TO_TRAY_KEY: "invalid"
        })));
    }

    #[test]
    fn reads_close_to_tray_setting_boolean() {
        assert!(close_to_tray_setting_from_json(&serde_json::json!({
            CLOSE_TO_TRAY_KEY: true
        })));
        assert!(!close_to_tray_setting_from_json(&serde_json::json!({
            CLOSE_TO_TRAY_KEY: false
        })));
    }
}
