use std::{
    fs,
    net::{TcpListener, TcpStream},
    process::{Child, ExitStatus},
    sync::Mutex as StdMutex,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use tauri::State;

use super::{cli_bridge::spawn_web_server, settings_file_path};

const WEB_SERVER_ENABLED_KEY: &str = "web_server_enabled";
const WEB_SERVER_PORT_KEY: &str = "web_server_port";
const DEFAULT_WEB_SERVER_ENABLED: bool = false;
const DEFAULT_WEB_SERVER_PORT: u16 = 8480;
const WEB_SERVER_STARTUP_TIMEOUT: Duration = Duration::from_secs(5);
const WEB_SERVER_STARTUP_POLL_INTERVAL: Duration = Duration::from_millis(50);

#[derive(Default)]
pub(crate) struct WebServerState {
    inner: StdMutex<WebServerInner>,
}

#[derive(Default)]
struct WebServerInner {
    child: Option<Child>,
    port: Option<u16>,
    last_error: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WebServerStatus {
    running: bool,
    port: Option<u16>,
    pub(crate) error: Option<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct WebServerSettings {
    pub(crate) enabled: bool,
    pub(crate) port: u16,
}

fn valid_web_server_port(port: u64) -> Option<u16> {
    (1024..=u16::MAX as u64)
        .contains(&port)
        .then_some(port as u16)
}

fn web_server_settings_from_json(settings: &serde_json::Value) -> WebServerSettings {
    let enabled = settings
        .get(WEB_SERVER_ENABLED_KEY)
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(DEFAULT_WEB_SERVER_ENABLED);
    let port = settings
        .get(WEB_SERVER_PORT_KEY)
        .and_then(serde_json::Value::as_u64)
        .and_then(valid_web_server_port)
        .unwrap_or(DEFAULT_WEB_SERVER_PORT);

    WebServerSettings { enabled, port }
}

pub(crate) fn web_server_settings(identifier: &str) -> WebServerSettings {
    let Some(settings_path) = settings_file_path(identifier) else {
        return WebServerSettings {
            enabled: DEFAULT_WEB_SERVER_ENABLED,
            port: DEFAULT_WEB_SERVER_PORT,
        };
    };

    let Ok(contents) = fs::read_to_string(settings_path) else {
        return WebServerSettings {
            enabled: DEFAULT_WEB_SERVER_ENABLED,
            port: DEFAULT_WEB_SERVER_PORT,
        };
    };

    serde_json::from_str::<serde_json::Value>(&contents)
        .map(|settings| web_server_settings_from_json(&settings))
        .unwrap_or(WebServerSettings {
            enabled: DEFAULT_WEB_SERVER_ENABLED,
            port: DEFAULT_WEB_SERVER_PORT,
        })
}

fn validate_web_server_port(port: u64) -> Result<u16, String> {
    valid_web_server_port(port)
        .ok_or_else(|| "Hosted web server port must be between 1024 and 65535.".into())
}

fn preflight_web_server_port(port: u16) -> Result<(), String> {
    TcpListener::bind(("127.0.0.1", port))
        .map(drop)
        .map_err(|error| format!("Port {port} is unavailable on 127.0.0.1: {error}"))
}

fn web_server_exit_message(status: ExitStatus) -> String {
    match status.code() {
        Some(78) => serde_json::json!({
            "code": "HOSTED_REAP_UNVERIFIED",
            "path": ".shikin-web.pid.reap",
            "message": "Shikin could not verify who started hosted web access. Quit Shikin and stop all Shikin hosted web processes. In Shikin's data folder, rename only .shikin-web.pid.reap to .shikin-web.pid.reap.saved, then try again. Do not delete any data files.",
        })
        .to_string(),
        Some(code) => format!("Hosted web server exited during startup with exit code {code}."),
        None => "Hosted web server exited during startup.".into(),
    }
}

fn web_server_status(inner: &mut WebServerInner) -> WebServerStatus {
    if let Some(wait_result) = inner.child.as_mut().map(Child::try_wait) {
        match wait_result {
            Ok(None) => {
                return WebServerStatus {
                    running: true,
                    port: inner.port,
                    error: inner.last_error.clone(),
                };
            }
            Ok(Some(status)) => {
                inner.child = None;
                inner.port = None;
                inner.last_error = Some(match status.code() {
                    Some(code) => format!("Hosted web server exited with exit code {code}."),
                    None => "Hosted web server exited.".into(),
                });
            }
            Err(error) => {
                inner.last_error =
                    Some(format!("Could not read hosted web server status: {error}"));
                return WebServerStatus {
                    running: true,
                    port: inner.port,
                    error: inner.last_error.clone(),
                };
            }
        }
    }

    WebServerStatus {
        running: false,
        port: None,
        error: inner.last_error.clone(),
    }
}

fn stop_web_server(inner: &mut WebServerInner) -> Result<(), String> {
    let Some(mut child) = inner.child.take() else {
        inner.port = None;
        return Ok(());
    };
    let port = inner.port.take();

    let stopped = match child.try_wait() {
        Ok(Some(_)) => Ok(()),
        Ok(None) => match child.kill() {
            Ok(()) => child.wait().map(|_| ()),
            Err(error) => match child.try_wait() {
                Ok(Some(_)) => Ok(()),
                Ok(None) | Err(_) => Err(error),
            },
        },
        Err(error) => Err(error),
    };

    match stopped {
        Ok(()) => Ok(()),
        Err(error) => {
            inner.child = Some(child);
            inner.port = port;
            Err(format!("Could not stop hosted web server: {error}"))
        }
    }
}

fn start_web_server(inner: &mut WebServerInner, port: u16) -> Result<(), String> {
    let mut child = spawn_web_server(port)
        .map_err(|error| format!("Could not start hosted web server: {error}"))?;
    let deadline = Instant::now() + WEB_SERVER_STARTUP_TIMEOUT;

    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Err(web_server_exit_message(status)),
            Ok(None) => {}
            Err(error) => {
                inner.child = Some(child);
                inner.port = Some(port);
                return Err(format!(
                    "Could not verify hosted web server startup: {error}"
                ));
            }
        }

        if TcpStream::connect(("127.0.0.1", port)).is_ok() {
            inner.child = Some(child);
            inner.port = Some(port);
            inner.last_error = None;
            return Ok(());
        }

        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "Hosted web server did not listen on 127.0.0.1:{port} within {} seconds.",
                WEB_SERVER_STARTUP_TIMEOUT.as_secs()
            ));
        }

        std::thread::sleep(WEB_SERVER_STARTUP_POLL_INTERVAL);
    }
}

pub(crate) fn apply_web_server_settings_to_state(
    state: &WebServerState,
    enabled: bool,
    port: u64,
) -> WebServerStatus {
    let Ok(mut inner) = state.inner.lock() else {
        return WebServerStatus {
            running: false,
            port: None,
            error: Some("Hosted web server state is unavailable.".into()),
        };
    };

    let port = match validate_web_server_port(port) {
        Ok(port) => port,
        Err(error) => {
            inner.last_error = Some(error);
            return web_server_status(&mut inner);
        }
    };

    let current_status = web_server_status(&mut inner);
    if !enabled {
        if let Err(error) = stop_web_server(&mut inner) {
            inner.last_error = Some(error);
        } else {
            inner.last_error = None;
        }
        return web_server_status(&mut inner);
    }

    if current_status.running && current_status.port == Some(port) {
        inner.last_error = None;
        return web_server_status(&mut inner);
    }

    if let Err(error) = preflight_web_server_port(port) {
        inner.last_error = Some(error);
        return web_server_status(&mut inner);
    }

    if let Err(error) = stop_web_server(&mut inner) {
        inner.last_error = Some(error);
        return web_server_status(&mut inner);
    }

    if let Err(error) = start_web_server(&mut inner, port) {
        inner.last_error = Some(error);
    }

    web_server_status(&mut inner)
}

pub(crate) fn stop_web_server_on_exit(state: &WebServerState) {
    let Ok(mut inner) = state.inner.lock() else {
        eprintln!("warning: hosted web server state was unavailable during shutdown");
        return;
    };

    if let Err(error) = stop_web_server(&mut inner) {
        eprintln!("warning: {error}");
    }
}

#[tauri::command]
pub(crate) fn get_web_server_status(state: State<WebServerState>) -> WebServerStatus {
    let Ok(mut inner) = state.inner.lock() else {
        return WebServerStatus {
            running: false,
            port: None,
            error: Some("Hosted web server state is unavailable.".into()),
        };
    };

    web_server_status(&mut inner)
}

#[tauri::command]
pub(crate) fn apply_web_server_settings(
    enabled: bool,
    port: u64,
    state: State<WebServerState>,
) -> WebServerStatus {
    apply_web_server_settings_to_state(&state, enabled, port)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn legacy_hosted_marker_exit_has_specific_recovery_guidance() {
        use std::os::unix::process::ExitStatusExt;
        let error = web_server_exit_message(ExitStatus::from_raw(78 << 8));
        let details: serde_json::Value = serde_json::from_str(&error).unwrap();
        assert_eq!(details["code"], "HOSTED_REAP_UNVERIFIED");
        assert_eq!(details["path"], ".shikin-web.pid.reap");

        assert_eq!(
            web_server_exit_message(ExitStatus::from_raw(1 << 8)),
            "Hosted web server exited during startup with exit code 1."
        );
    }

    #[test]
    fn defaults_web_server_settings_when_values_are_missing_or_invalid() {
        assert_eq!(
            web_server_settings_from_json(&serde_json::json!({})),
            WebServerSettings {
                enabled: false,
                port: 8480,
            }
        );
        assert_eq!(
            web_server_settings_from_json(&serde_json::json!({
                WEB_SERVER_ENABLED_KEY: "invalid",
                WEB_SERVER_PORT_KEY: 1023,
            })),
            WebServerSettings {
                enabled: false,
                port: 8480,
            }
        );
    }

    #[test]
    fn reads_web_server_settings_from_json() {
        assert_eq!(
            web_server_settings_from_json(&serde_json::json!({
                WEB_SERVER_ENABLED_KEY: true,
                WEB_SERVER_PORT_KEY: 9000,
            })),
            WebServerSettings {
                enabled: true,
                port: 9000,
            }
        );
    }

    #[test]
    fn validates_web_server_port_range() {
        assert_eq!(validate_web_server_port(1024), Ok(1024));
        assert_eq!(validate_web_server_port(65535), Ok(65535));
        assert!(validate_web_server_port(1023).is_err());
        assert!(validate_web_server_port(65536).is_err());
    }

    #[test]
    fn web_server_state_helpers_report_stopped_and_reject_invalid_ports() {
        let state = WebServerState::default();

        assert_eq!(
            apply_web_server_settings_to_state(&state, false, 8480),
            WebServerStatus {
                running: false,
                port: None,
                error: None,
            }
        );
        let invalid_port = apply_web_server_settings_to_state(&state, false, 1023);
        assert!(!invalid_port.running);
        assert_eq!(invalid_port.port, None);
        assert_eq!(
            invalid_port.error.as_deref(),
            Some("Hosted web server port must be between 1024 and 65535.")
        );
    }
}
