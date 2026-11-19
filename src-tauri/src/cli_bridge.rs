use std::{
    ffi::{OsStr, OsString},
    fs, io,
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus},
};

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use super::APP_IDENTIFIER;

const CLI_SUPPORT_DIR: &str = "cli-support";
const CLI_BRIDGE_BIN: &str = "shikin-bridge";
const MCP_BRIDGE_BIN: &str = "shikin-mcp";
const NODE_PATH_FILE_NAME: &str = "node-path";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum BridgeKind {
    Cli,
    Mcp,
}

impl BridgeKind {
    fn bin_name(self) -> &'static str {
        match self {
            Self::Cli => CLI_BRIDGE_BIN,
            Self::Mcp => MCP_BRIDGE_BIN,
        }
    }

    fn source_script_name(self) -> &'static str {
        match self {
            Self::Cli => "cli.js",
            Self::Mcp => "mcp-server.js",
        }
    }
}

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum EntrypointMode {
    Gui,
    Bridge {
        kind: BridgeKind,
        args: Vec<OsString>,
    },
}

pub(crate) fn classify_entrypoint_args<I, S>(args: I) -> EntrypointMode
where
    I: IntoIterator<Item = S>,
    S: Into<OsString>,
{
    let mut args = args.into_iter().map(Into::into);
    let _program = args.next();
    let mut command_args: Vec<OsString> = args.collect();

    if command_args.is_empty() {
        return EntrypointMode::Gui;
    }

    if command_args
        .first()
        .is_some_and(|arg| arg == OsStr::new("mcp"))
    {
        command_args.remove(0);
        return EntrypointMode::Bridge {
            kind: BridgeKind::Mcp,
            args: command_args,
        };
    }

    EntrypointMode::Bridge {
        kind: BridgeKind::Cli,
        args: command_args,
    }
}

fn status_code(status: ExitStatus) -> i32 {
    status.code().unwrap_or(1)
}

fn source_bridge_script(kind: BridgeKind) -> Option<PathBuf> {
    let script_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../cli/dist")
        .join(kind.source_script_name());

    script_path.is_file().then_some(script_path)
}

fn installed_bridge_script(kind: BridgeKind) -> io::Result<Option<PathBuf>> {
    let Some(data_dir) = dirs::data_dir() else {
        return Ok(None);
    };
    let support_dir = data_dir.join(APP_IDENTIFIER).join(CLI_SUPPORT_DIR);
    let script_path = support_dir.join("dist").join(kind.source_script_name());
    if !script_path.is_file() {
        return Ok(None);
    }

    let package_path = support_dir.join("package.json");
    let package_contents = fs::read_to_string(&package_path).map_err(|error| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!(
                "installed Shikin automation support has no readable package metadata ({error}); reinstall it"
            ),
        )
    })?;
    let package: serde_json::Value = serde_json::from_str(&package_contents).map_err(|error| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!(
                "installed Shikin automation support has invalid package metadata ({error}); reinstall it"
            ),
        )
    })?;
    let installed_version = package
        .get("version")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default();
    let expected_version = env!("CARGO_PKG_VERSION");
    if installed_version != expected_version {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!(
                "installed Shikin automation support version {installed_version:?} is incompatible with desktop version {expected_version}; reinstall automation support"
            ),
        ));
    }

    Ok(Some(script_path))
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(metadata) = fs::metadata(path) else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }

    #[cfg(unix)]
    {
        metadata.permissions().mode() & 0o111 != 0
    }

    #[cfg(not(unix))]
    {
        true
    }
}

fn installed_node_executable(script_path: &Path) -> Option<PathBuf> {
    let support_dir = script_path.parent()?.parent()?;
    let configured_path = fs::read_to_string(support_dir.join(NODE_PATH_FILE_NAME)).ok()?;
    let configured_path = PathBuf::from(configured_path.trim());
    (configured_path.is_absolute() && is_executable_file(&configured_path))
        .then_some(configured_path)
}

fn node_executable(script_path: &Path) -> OsString {
    if let Some(configured_path) = installed_node_executable(script_path) {
        return configured_path.into_os_string();
    }

    #[cfg(target_os = "macos")]
    for candidate in ["/opt/homebrew/bin/node", "/usr/local/bin/node"] {
        let path = Path::new(candidate);
        if is_executable_file(path) {
            return path.as_os_str().to_owned();
        }
    }

    OsString::from("node")
}

fn node_script_command(script_path: &Path, args: &[OsString]) -> Command {
    let mut command = Command::new(node_executable(script_path));
    command.arg(script_path).args(args);
    command
}

fn run_node_script(script_path: &Path, args: &[OsString]) -> io::Result<i32> {
    node_script_command(script_path, args)
        .status()
        .map(status_code)
}

fn bridge_command(kind: BridgeKind) -> Command {
    #[cfg(windows)]
    {
        let mut command = Command::new("cmd");
        command.arg("/C").arg(kind.bin_name());
        command
    }

    #[cfg(not(windows))]
    {
        Command::new(kind.bin_name())
    }
}

pub(crate) fn run_bridge(kind: BridgeKind, args: &[OsString]) -> io::Result<i32> {
    if let Some(script_path) = source_bridge_script(kind) {
        match run_node_script(&script_path, args) {
            Ok(code) => return Ok(code),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }

    if let Some(script_path) = installed_bridge_script(kind)? {
        match run_node_script(&script_path, args) {
            Ok(code) => return Ok(code),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }

    let mut command = bridge_command(kind);
    command.args(args);
    command.status().map(status_code)
}

fn web_server_args(port: u16) -> Vec<OsString> {
    vec![
        OsString::from("web"),
        OsString::from("--port"),
        OsString::from(port.to_string()),
    ]
}

pub(crate) fn spawn_web_server(port: u16) -> io::Result<Child> {
    let args = web_server_args(port);

    if let Some(script_path) = source_bridge_script(BridgeKind::Cli) {
        match node_script_command(&script_path, &args).spawn() {
            Ok(child) => return Ok(child),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }

    if let Some(script_path) = installed_bridge_script(BridgeKind::Cli)? {
        match node_script_command(&script_path, &args).spawn() {
            Ok(child) => return Ok(child),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }

    let mut command = bridge_command(BridgeKind::Cli);
    command.args(args);
    command.spawn()
}

pub(crate) fn print_bridge_error(kind: BridgeKind, error: &io::Error) {
    eprintln!(
        "error: could not start Shikin {} support: {error}",
        match kind {
            BridgeKind::Cli => "command-line",
            BridgeKind::Mcp => "MCP",
        }
    );
    eprintln!();
    eprintln!("Install the local automation support:");
    eprintln!(
        "  curl -fsSL https://raw.githubusercontent.com/g0dxn4/Shikin/main/scripts/install-cli.sh | sh"
    );
    eprintln!();

    match kind {
        BridgeKind::Cli => {
            eprintln!("Then run commands with `shikin <command>`.");
        }
        BridgeKind::Mcp => {
            eprintln!("Then start MCP with `shikin mcp`.");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::backup_suffix;
    use std::{env, process};

    fn temp_test_dir(name: &str) -> PathBuf {
        let path = env::temp_dir().join(format!(
            "shikin-{name}-{}-{}",
            process::id(),
            backup_suffix()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn os_args(args: &[&str]) -> Vec<OsString> {
        args.iter().map(OsString::from).collect()
    }

    #[test]
    fn classifies_empty_invocation_as_gui() {
        assert_eq!(
            classify_entrypoint_args(os_args(&["shikin"])),
            EntrypointMode::Gui
        );
    }

    #[test]
    fn classifies_finance_args_as_cli_bridge() {
        assert_eq!(
            classify_entrypoint_args(os_args(&["shikin", "list-accounts", "--json"])),
            EntrypointMode::Bridge {
                kind: BridgeKind::Cli,
                args: os_args(&["list-accounts", "--json"]),
            }
        );
    }

    #[test]
    fn classifies_mcp_subcommand_as_mcp_bridge() {
        assert_eq!(
            classify_entrypoint_args(os_args(&["shikin", "mcp", "--verbose"])),
            EntrypointMode::Bridge {
                kind: BridgeKind::Mcp,
                args: os_args(&["--verbose"]),
            }
        );
    }

    #[test]
    fn builds_web_server_cli_argument_shape() {
        assert_eq!(web_server_args(8480), os_args(&["web", "--port", "8480"]));
    }

    #[test]
    fn uses_the_node_executable_recorded_with_installed_support() {
        let root = temp_test_dir("installed-node-path");
        let support_dir = root.join("cli-support");
        let dist_dir = support_dir.join("dist");
        let script_path = dist_dir.join("cli.js");
        let node_path = root.join("node");
        fs::create_dir_all(&dist_dir).unwrap();
        fs::write(&script_path, "").unwrap();
        fs::write(&node_path, "").unwrap();

        #[cfg(unix)]
        fs::set_permissions(&node_path, fs::Permissions::from_mode(0o700)).unwrap();

        fs::write(
            support_dir.join(NODE_PATH_FILE_NAME),
            format!("{}\n", node_path.display()),
        )
        .unwrap();

        let command = node_script_command(&script_path, &web_server_args(8480));
        assert_eq!(command.get_program(), node_path.as_os_str());
        fs::remove_dir_all(root).unwrap();
    }
}
