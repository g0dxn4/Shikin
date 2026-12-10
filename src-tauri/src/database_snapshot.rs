use std::{
    ffi::{CStr, CString},
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    process::Command,
    thread,
    time::Duration,
};

#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;

use libsqlite3_sys::{
    sqlite3, sqlite3_backup_finish, sqlite3_backup_init, sqlite3_backup_step, sqlite3_errmsg,
    SQLITE_BUSY, SQLITE_DONE, SQLITE_LOCKED, SQLITE_OK,
};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteConnection},
    ConnectOptions, Connection, Executor,
};
use tauri::Manager;

use super::database_transactions::open_sqlite_connection_at_path;
use super::{backup_suffix, ensure_private_dir, set_private_file_mode};

const BACKUP_BUSY_RETRIES: usize = 100;
const BACKUP_BUSY_DELAY: Duration = Duration::from_millis(25);
const HOSTED_PROCESS_FILE_NAME: &str = ".shikin-web.pid";
const RESTORE_LOCK_FILE_NAME: &str = "shikin.db.restore.lock";
const SIDECARS: [&str; 3] = ["-wal", "-shm", "-journal"];
const RESTORE_BUSY: &str = "A database restore is in progress or requires recovery.";

pub(crate) struct RestoreOperationLock {
    path: PathBuf,
    preserve: bool,
}

pub(crate) fn assert_restore_lock_absent(app_data_dir: &Path) -> Result<(), String> {
    match fs::symlink_metadata(app_data_dir.join(RESTORE_LOCK_FILE_NAME)) {
        Ok(_) => Err(RESTORE_BUSY.into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("Could not check database restore lock: {error}")),
    }
}

impl RestoreOperationLock {
    fn record_recovery(&self, rollback: Option<&Path>, candidate: &Path) -> Result<(), String> {
        let mut file = OpenOptions::new()
            .write(true)
            .truncate(true)
            .open(&self.path)
            .map_err(|error| error.to_string())?;
        serde_json::to_writer(
            &mut file,
            &serde_json::json!({
                "pid": std::process::id(),
                "stage": "ready-to-restore",
                "rollbackPath": rollback,
                "candidatePath": candidate,
            }),
        )
        .map_err(|error| error.to_string())?;
        file.sync_all().map_err(|error| error.to_string())?;
        sync_directory(self.path.parent().expect("restore lock has parent"))
    }
}
impl Drop for RestoreOperationLock {
    fn drop(&mut self) {
        if !self.preserve {
            let _ = fs::remove_file(&self.path);
        }
    }
}

pub(crate) fn acquire_restore_operation_lock(
    app_data_dir: &Path,
) -> Result<RestoreOperationLock, String> {
    let path = app_data_dir.join(RESTORE_LOCK_FILE_NAME);
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);

    let mut file = options.open(&path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            format!(
                "Another database restore appears to be in progress ({}).",
                path.display()
            )
        } else {
            format!("Could not acquire database restore lock: {error}")
        }
    })?;
    if let Err(error) = write!(file, "{{\"pid\":{}}}", std::process::id()) {
        drop(file);
        let _ = fs::remove_file(&path);
        return Err(format!("Could not write database restore lock: {error}"));
    }
    drop(file);
    set_private_file_mode(&path).map_err(|error| {
        let _ = fs::remove_file(&path);
        error.to_string()
    })?;

    Ok(RestoreOperationLock {
        path,
        preserve: false,
    })
}

#[cfg(unix)]
fn process_is_running(pid: u32) -> bool {
    Command::new("/bin/kill")
        .args(["-0", &pid.to_string()])
        .env("LC_ALL", "C")
        .output()
        .map(|output| {
            output.status.success()
                || !String::from_utf8_lossy(&output.stderr).contains("No such process")
        })
        .unwrap_or(true)
}

#[cfg(windows)]
fn process_is_running(pid: u32) -> bool {
    let output = Command::new("tasklist")
        .args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"])
        .output();
    match output {
        Ok(output) if output.status.success() => {
            String::from_utf8_lossy(&output.stdout).contains(&format!("\",\"{pid}\",\""))
        }
        _ => true,
    }
}

#[cfg(not(any(unix, windows)))]
fn process_is_running(_pid: u32) -> bool {
    true
}

pub(crate) fn assert_hosted_web_stopped(app_data_dir: &Path) -> Result<(), String> {
    let marker_path = app_data_dir.join(HOSTED_PROCESS_FILE_NAME);
    match fs::symlink_metadata(&marker_path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => {
            return Err(format!(
                "Could not check hosted web process marker: {error}"
            ))
        }
        Ok(_) => {}
    }
    let contents = fs::read_to_string(marker_path)
        .map_err(|error| format!("Could not read hosted web process marker: {error}"))?;
    let marker: serde_json::Value = serde_json::from_str(&contents).map_err(|error| {
        format!("Hosted web access may be starting; process marker is not valid: {error}")
    })?;
    let pid = marker
        .get("pid")
        .and_then(serde_json::Value::as_u64)
        .and_then(|pid| u32::try_from(pid).ok())
        .filter(|pid| *pid > 0 && *pid <= i32::MAX as u32)
        .ok_or_else(|| "Hosted web process marker has no valid process id.".to_string())?;

    if process_is_running(pid) {
        return Err(
            "Stop hosted web access before restoring the database. This prevents concurrent financial writes from being lost."
                .to_string(),
        );
    }

    Ok(())
}

fn sqlite_message(handle: *mut sqlite3, context: &str) -> String {
    let message = unsafe {
        let pointer = sqlite3_errmsg(handle);
        if pointer.is_null() {
            "unknown SQLite error".to_string()
        } else {
            CStr::from_ptr(pointer).to_string_lossy().into_owned()
        }
    };
    format!("{context}: {message}")
}

async fn copy_sqlite_database(source_path: &Path, destination_path: &Path) -> Result<(), String> {
    if !source_path.is_file() {
        return Err(format!(
            "SQLite backup source does not exist: {}",
            source_path.display()
        ));
    }

    if let Some(parent) = destination_path.parent() {
        ensure_private_dir(parent).map_err(|error| error.to_string())?;
    }

    let mut source = SqliteConnectOptions::new()
        .filename(source_path)
        .read_only(true)
        .connect()
        .await
        .map_err(|error| error.to_string())?;
    let mut destination = open_sqlite_connection_at_path(destination_path).await?;

    let copy_result = {
        let mut source_handle = source
            .lock_handle()
            .await
            .map_err(|error| error.to_string())?;
        let mut destination_handle = destination
            .lock_handle()
            .await
            .map_err(|error| error.to_string())?;
        let source_raw = source_handle.as_raw_handle().as_ptr();
        let destination_raw = destination_handle.as_raw_handle().as_ptr();
        let main = CString::new("main").expect("main contains no nul bytes");

        unsafe {
            let backup =
                sqlite3_backup_init(destination_raw, main.as_ptr(), source_raw, main.as_ptr());
            if backup.is_null() {
                Err(sqlite_message(
                    destination_raw,
                    "Could not initialize SQLite online backup",
                ))
            } else {
                let mut retries = 0usize;
                let step_code = loop {
                    let code = sqlite3_backup_step(backup, 256);
                    match code {
                        SQLITE_DONE => break SQLITE_DONE,
                        SQLITE_OK => continue,
                        SQLITE_BUSY | SQLITE_LOCKED if retries < BACKUP_BUSY_RETRIES => {
                            retries += 1;
                            thread::sleep(BACKUP_BUSY_DELAY);
                        }
                        other => break other,
                    }
                };
                let finish_code = sqlite3_backup_finish(backup);

                if step_code != SQLITE_DONE {
                    Err(sqlite_message(
                        destination_raw,
                        "SQLite online backup did not complete",
                    ))
                } else if finish_code != SQLITE_OK {
                    Err(sqlite_message(
                        destination_raw,
                        "Could not finalize SQLite online backup",
                    ))
                } else {
                    Ok(())
                }
            }
        }
    };

    copy_result?;
    complete_checkpoint(&mut destination)
        .await
        .map_err(|error| error.to_string())?;
    destination
        .execute("PRAGMA journal_mode = DELETE")
        .await
        .map_err(|error| error.to_string())?;
    destination
        .close()
        .await
        .map_err(|error| error.to_string())?;
    source.close().await.map_err(|error| error.to_string())?;
    set_private_file_mode(destination_path).map_err(|error| error.to_string())?;
    Ok(())
}

async fn validate_database(path: &Path) -> Result<(), String> {
    let mut connection = SqliteConnectOptions::new()
        .filename(path)
        .read_only(true)
        .connect()
        .await
        .map_err(|error| error.to_string())?;
    let result = validate_shikin_source(&mut connection).await;
    let closed = connection.close().await.map_err(|error| error.to_string());
    result.and(closed)
}

async fn integrity_ok(connection: &mut SqliteConnection) -> Result<bool, sqlx::Error> {
    let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
        .fetch_one(&mut *connection)
        .await?;
    Ok(integrity == "ok"
        && sqlx::query("PRAGMA foreign_key_check")
            .fetch_optional(connection)
            .await?
            .is_none())
}

async fn validate_shikin_source(connection: &mut SqliteConnection) -> Result<(), String> {
    if !integrity_ok(connection)
        .await
        .map_err(|error| error.to_string())?
    {
        return Err("SQLite integrity or foreign-key check failed".into());
    }

    for table in ["_migrations", "accounts", "categories", "transactions"] {
        let exists: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?",
        )
        .bind(table)
        .fetch_one(&mut *connection)
        .await
        .map_err(|error| error.to_string())?;
        if exists != 1 {
            return Err(format!(
                "Imported database is missing required table {table}"
            ));
        }
    }

    let core_migration = sqlx::query("SELECT 1 FROM _migrations WHERE name = ? LIMIT 1")
        .bind("001_core_tables")
        .fetch_optional(connection)
        .await
        .map_err(|error| error.to_string())?;
    if core_migration.is_none() {
        return Err("Imported database is missing required migration metadata".to_string());
    }

    Ok(())
}

fn app_data_database_path(app: &tauri::AppHandle) -> Result<(PathBuf, PathBuf), String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    ensure_private_dir(&app_data_dir).map_err(|error| error.to_string())?;
    Ok((app_data_dir.clone(), app_data_dir.join(super::DB_FILE_NAME)))
}

fn require_app_data_file(app_data_dir: &Path, candidate_path: &str) -> Result<PathBuf, String> {
    let candidate = PathBuf::from(candidate_path);
    let canonical_candidate = candidate
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let canonical_app_data = app_data_dir
        .canonicalize()
        .map_err(|error| error.to_string())?;

    let expected_prefix = format!("{}.import-check-", super::DB_FILE_NAME);
    if canonical_candidate.parent() != Some(&canonical_app_data)
        || !canonical_candidate
            .file_name()
            .is_some_and(|name| name.to_string_lossy().starts_with(&expected_prefix))
    {
        return Err("Restore candidate must be a private staged upload".into());
    }
    let metadata = fs::symlink_metadata(&candidate).map_err(|error| error.to_string())?;
    if !metadata.is_file() {
        return Err("Restore candidate must be a regular file".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.nlink() != 1 {
            return Err("Restore candidate must not be linked to another file".into());
        }
    }
    Ok(canonical_candidate)
}

#[tauri::command]
pub(crate) async fn shikin_db_create_snapshot(app: tauri::AppHandle) -> Result<String, String> {
    let (app_data_dir, database_path) = app_data_database_path(&app)?;
    assert_restore_lock_absent(&app_data_dir)?;
    let snapshot_path = app_data_dir.join(format!(".shikin-export-{}.db", backup_suffix()));
    let _ = fs::remove_file(&snapshot_path);

    let result = async {
        copy_sqlite_database(&database_path, &snapshot_path).await?;
        validate_database(&snapshot_path).await?;
        Ok(snapshot_path.to_string_lossy().into_owned())
    }
    .await;

    if result.is_err() {
        let _ = fs::remove_file(&snapshot_path);
    }
    result
}

#[tauri::command]
pub(crate) fn shikin_db_check_access(app: tauri::AppHandle) -> Result<(), String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    assert_restore_lock_absent(&app_data_dir)
}

fn member_path(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    name.into()
}

fn file_metadata(path: &Path) -> Result<Option<fs::Metadata>, String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() => Ok(Some(metadata)),
        Ok(_) => Err(format!(
            "Expected a regular database file at {}",
            path.display()
        )),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

fn sqlite_family(path: &Path) -> impl Iterator<Item = PathBuf> + '_ {
    std::iter::once(path.to_path_buf()).chain(SIDECARS.map(|suffix| member_path(path, suffix)))
}

fn active_handle_error() -> String {
    "Close the Shikin app, browser data server, MCP and CLI sessions before restoring the database."
        .into()
}

#[cfg(target_os = "linux")]
pub(crate) fn assert_no_active_sqlite_handles(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::MetadataExt;

    let mut identities = Vec::new();
    let mut paths = Vec::new();
    for member in sqlite_family(path) {
        if let Some(metadata) = file_metadata(&member)? {
            identities.push((metadata.dev(), metadata.ino()));
            paths.push(member.canonicalize().map_err(|error| error.to_string())?);
        }
    }
    if identities.is_empty() {
        return Ok(());
    }
    let processes = fs::read_dir("/proc").map_err(|error| error.to_string())?;
    for process in processes.flatten() {
        if process
            .file_name()
            .to_string_lossy()
            .parse::<u32>()
            .is_err()
        {
            continue;
        }
        let Ok(fds) = fs::read_dir(process.path().join("fd")) else {
            continue;
        };
        for fd in fds.flatten() {
            let descriptor = fd.path();
            if let Ok(target) = fs::read_link(&descriptor) {
                if paths.iter().any(|path| path == &target)
                    || fs::metadata(&descriptor).is_ok_and(|metadata| {
                        identities.contains(&(metadata.dev(), metadata.ino()))
                    })
                {
                    return Err(active_handle_error());
                }
            }
        }
    }
    Ok(())
}

#[cfg(windows)]
pub(crate) fn assert_no_active_sqlite_handles(path: &Path) -> Result<(), String> {
    use std::os::windows::fs::OpenOptionsExt;
    let mut handles = Vec::new();
    for member in sqlite_family(path) {
        if file_metadata(&member)?.is_some() {
            handles.push(
                OpenOptions::new()
                    .read(true)
                    .share_mode(0)
                    .open(member)
                    .map_err(|error| format!("{} ({error})", active_handle_error()))?,
            );
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub(crate) fn assert_no_active_sqlite_handles(path: &Path) -> Result<(), String> {
    let mut files = Vec::new();
    for member in sqlite_family(path) {
        if file_metadata(&member)?.is_some() {
            files.push(member);
        }
    }
    if files.is_empty() {
        return Ok(());
    }
    let output = Command::new("/usr/sbin/lsof")
        .arg("-t")
        .arg("--")
        .args(files)
        .output()
        .map_err(|error| error.to_string())?;
    if output.status.code() == Some(1) && output.stdout.is_empty() && output.stderr.is_empty() {
        return Ok(());
    }
    Err(active_handle_error())
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
pub(crate) fn assert_no_active_sqlite_handles(_path: &Path) -> Result<(), String> {
    Err("Cannot verify active database handles on this platform.".into())
}

fn sync_file(path: &Path) -> Result<(), String> {
    OpenOptions::new()
        .write(true)
        .open(path)
        .and_then(|file| file.sync_all())
        .map_err(|error| error.to_string())
}

#[cfg(unix)]
fn sync_directory(path: &Path) -> Result<(), String> {
    File::open(path)
        .and_then(|file| file.sync_all())
        .map_err(|error| error.to_string())
}

#[cfg(not(unix))]
fn sync_directory(_path: &Path) -> Result<(), String> {
    // Rust does not expose durable directory handles on Windows. Files are
    // individually flushed and moved with the native same-volume rename.
    Ok(())
}

fn remove_optional_file(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error.to_string()),
        _ => Ok(()),
    }
}

fn copy_family(source: &Path, destination: &Path) -> Result<(), String> {
    for (from, to) in sqlite_family(source).zip(sqlite_family(destination)) {
        if file_metadata(&from)?.is_none() {
            continue;
        }
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        options.mode(0o600);
        let mut output = options.open(to).map_err(|error| error.to_string())?;
        let mut input = File::open(from).map_err(|error| error.to_string())?;
        io::copy(&mut input, &mut output).map_err(|error| error.to_string())?;
        output.sync_all().map_err(|error| error.to_string())?;
    }
    sync_directory(destination.parent().expect("database has parent"))
}

fn sqlite_corruption(error: &sqlx::Error) -> bool {
    error
        .as_database_error()
        .and_then(|error| error.code())
        .and_then(|code| code.parse::<i32>().ok())
        .is_some_and(|code| {
            matches!(
                code & 0xff,
                libsqlite3_sys::SQLITE_CORRUPT | libsqlite3_sys::SQLITE_NOTADB
            )
        })
}

async fn complete_checkpoint(connection: &mut SqliteConnection) -> Result<(), sqlx::Error> {
    let (busy, log, checkpointed): (i64, i64, i64) =
        sqlx::query_as("PRAGMA wal_checkpoint(TRUNCATE)")
            .fetch_one(connection)
            .await?;
    if busy != 0 || log != checkpointed {
        return Err(sqlx::Error::Protocol(
            "Could not fully checkpoint the database WAL".into(),
        ));
    }
    Ok(())
}

async fn drain_and_check_live(path: &Path) -> Result<bool, sqlx::Error> {
    let mut live = SqliteConnectOptions::new().filename(path).connect().await?;
    let inspection = async {
        live.execute("BEGIN IMMEDIATE").await?;
        live.execute("COMMIT").await?;
        let healthy = integrity_ok(&mut live).await?;
        if healthy {
            complete_checkpoint(&mut live).await?;
        }
        Ok(healthy)
    }
    .await;
    let close = live.close().await;
    inspection.and_then(|healthy| close.map(|()| healthy))
}

async fn capture_rollback(app_data_dir: &Path, live: &Path) -> Result<Option<PathBuf>, String> {
    let has_main = file_metadata(live)?.is_some();
    let mut has_sidecars = false;
    for suffix in SIDECARS {
        has_sidecars |= file_metadata(&member_path(live, suffix))?.is_some();
    }
    if !has_main && !has_sidecars {
        return Ok(None);
    }

    let backup_dir = app_data_dir.join("backups");
    ensure_private_dir(&backup_dir).map_err(|error| error.to_string())?;
    let suffix = format!("{}-{}", std::process::id(), backup_suffix());
    let raw = backup_dir.join(format!("recovery-shikin-{suffix}.db"));
    // SQLite may recover a hot journal even during inspection. Save the
    // original family first whenever it could change on open.
    if has_sidecars {
        copy_family(live, &raw)?;
    }
    let healthy = if has_main {
        match drain_and_check_live(live).await {
            Ok(healthy) => healthy,
            Err(error) if sqlite_corruption(&error) => false,
            Err(error) => return Err(error.to_string()),
        }
    } else {
        false
    };
    if !healthy {
        if !has_sidecars {
            copy_family(live, &raw)?;
        }
        return Ok(Some(raw));
    }

    let snapshot = backup_dir.join(format!("rollback-shikin-{suffix}.db"));
    copy_sqlite_database(live, &snapshot).await?;
    sync_file(&snapshot)?;
    sync_directory(&backup_dir)?;
    if has_sidecars {
        for member in sqlite_family(&raw) {
            remove_optional_file(&member)?;
        }
    }
    Ok(Some(snapshot))
}

fn reinstall_family(live: &Path, rollback: Option<&Path>, staging: &Path) -> Result<(), String> {
    if let Some(rollback) = rollback {
        copy_family(rollback, staging)?;
    }
    let result = (|| {
        for suffix in SIDECARS.into_iter().chain([""]) {
            let replacement = member_path(staging, suffix);
            let destination = member_path(live, suffix);
            if file_metadata(&replacement)?.is_some() {
                fs::rename(replacement, destination).map_err(|error| error.to_string())?;
            } else {
                remove_optional_file(&destination)?;
            }
        }
        sync_directory(live.parent().expect("database has parent"))
    })();
    for member in sqlite_family(staging) {
        let _ = remove_optional_file(&member);
    }
    result
}

async fn publish_candidate(
    lock: &mut RestoreOperationLock,
    root: &Path,
    live: &Path,
    candidate: &Path,
) -> Result<(), String> {
    assert_hosted_web_stopped(root)?;
    assert_no_active_sqlite_handles(live)?;
    let rollback = capture_rollback(root, live).await?;
    sync_file(candidate)?;
    assert_hosted_web_stopped(root)?;
    assert_no_active_sqlite_handles(live)?;
    lock.record_recovery(rollback.as_deref(), candidate)?;
    let replaced = async {
        for suffix in SIDECARS {
            remove_optional_file(&member_path(live, suffix))?;
        }
        fs::rename(candidate, live).map_err(|error| error.to_string())?;
        sync_directory(root)?;
        validate_database(live).await
    }
    .await;
    if let Err(error) = replaced {
        if let Err(rollback_error) = reinstall_family(
            live,
            rollback.as_deref(),
            &member_path(candidate, ".rollback"),
        ) {
            lock.preserve = true;
            return Err(format!(
                "Restore failed ({error}) and automatic rollback failed ({rollback_error}). Keep Shikin closed and inspect the recovery path in {}.",
                lock.path.display()
            ));
        }
        return Err(format!("Restore failed: {error}"));
    }
    Ok(())
}

pub(crate) struct StagedRestore {
    id: String,
    candidate: PathBuf,
    connection: SqliteConnection,
    lock: RestoreOperationLock,
}

impl StagedRestore {
    pub(crate) fn connection(&mut self, id: &str) -> Result<&mut SqliteConnection, String> {
        if self.id != id {
            return Err("database restore belongs to another operation".into());
        }
        Ok(&mut self.connection)
    }
}

#[tauri::command]
pub(crate) async fn shikin_db_restore_begin(
    app: tauri::AppHandle,
    state: tauri::State<'_, super::database_transactions::ShikinDbState>,
    restore_id: String,
    candidate_path: String,
) -> Result<(), String> {
    let mut guard = state.inner.lock().await;
    if guard.active_transaction_id.is_some() || guard.staged_restore.is_some() {
        return Err("Cannot restore while another database operation is active".into());
    }
    let (root, _) = app_data_database_path(&app)?;
    let lock = acquire_restore_operation_lock(&root)?;
    assert_hosted_web_stopped(&root)?;
    let candidate = require_app_data_file(&root, &candidate_path)?;
    let mut connection = SqliteConnectOptions::new()
        .filename(&candidate)
        .connect()
        .await
        .map_err(|error| error.to_string())?;
    if let Err(error) = validate_shikin_source(&mut connection).await {
        let _ = connection.close().await;
        return Err(error);
    }
    guard.staged_restore = Some(StagedRestore {
        id: restore_id,
        candidate,
        connection,
        lock,
    });
    Ok(())
}

#[tauri::command]
pub(crate) async fn shikin_db_restore_finalize(
    app: tauri::AppHandle,
    state: tauri::State<'_, super::database_transactions::ShikinDbState>,
    restore_id: String,
    apply: bool,
) -> Result<(), String> {
    let mut guard = state.inner.lock().await;
    let restore = guard
        .staged_restore
        .as_ref()
        .ok_or("no database restore is active")?;
    if restore.id != restore_id {
        return Err("database restore belongs to another operation".into());
    }
    let StagedRestore {
        candidate,
        mut connection,
        mut lock,
        ..
    } = guard.staged_restore.take().expect("checked restore owner");
    let result = async {
        let validated = if apply {
            async {
                validate_shikin_source(&mut connection).await?;
                complete_checkpoint(&mut connection)
                    .await
                    .map_err(|error| error.to_string())?;
                connection
                    .execute("PRAGMA journal_mode = DELETE")
                    .await
                    .map_err(|error| error.to_string())?;
                Ok::<_, String>(())
            }
            .await
        } else {
            Ok(())
        };
        let close = connection.close().await.map_err(|error| error.to_string());
        validated.and(close)?;
        if apply {
            for suffix in SIDECARS {
                if file_metadata(&member_path(&candidate, suffix))?.is_some() {
                    return Err("Staged database was not closed as a standalone file".into());
                }
            }
            let (root, live) = app_data_database_path(&app)?;
            publish_candidate(&mut lock, &root, &live, &candidate).await?;
        }
        Ok(())
    }
    .await;
    if !lock.preserve {
        for member in sqlite_family(&candidate) {
            let _ = remove_optional_file(&member);
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::Row;
    use std::{env, process};

    fn temp_snapshot_dir(name: &str) -> PathBuf {
        let root = env::temp_dir().join(format!(
            "shikin-snapshot-{name}-{}-{}",
            process::id(),
            super::super::backup_suffix()
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn restore_lock_is_exclusive_and_released_on_drop() {
        let root = temp_snapshot_dir("restore-lock");
        let lock = acquire_restore_operation_lock(&root).unwrap();
        assert!(acquire_restore_operation_lock(&root).is_err());
        drop(lock);
        assert!(acquire_restore_operation_lock(&root).is_ok());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn restore_refuses_a_running_hosted_web_process() {
        let root = temp_snapshot_dir("hosted-process");
        fs::write(
            root.join(HOSTED_PROCESS_FILE_NAME),
            format!("{{\"pid\":{}}}", process::id()),
        )
        .unwrap();

        let error = assert_hosted_web_stopped(&root).unwrap_err();
        assert!(error.contains("Stop hosted web access"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn restore_refuses_an_unpublished_hosted_pid() {
        let root = temp_snapshot_dir("starting-hosted-process");
        fs::write(root.join(HOSTED_PROCESS_FILE_NAME), "").unwrap();
        let error = assert_hosted_web_stopped(&root).unwrap_err();
        assert!(error.contains("may be starting"));
        fs::remove_dir_all(root).unwrap();
    }

    async fn create_restore_source(path: &Path) {
        let mut database = open_sqlite_connection_at_path(path).await.unwrap();
        database
            .execute(
                "CREATE TABLE _migrations (name TEXT);
             INSERT INTO _migrations VALUES ('001_core_tables');
             CREATE TABLE accounts (name TEXT);
             INSERT INTO accounts VALUES ('restored account');
             CREATE TABLE categories (name TEXT);
             CREATE TABLE transactions (amount INTEGER);",
            )
            .await
            .unwrap();
        database.close().await.unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn restore_preserves_a_corrupt_sqlite_family_before_replacing_it() {
        tauri::async_runtime::block_on(async {
            let root = temp_snapshot_dir("corrupt-recovery");
            let live = root.join(super::super::DB_FILE_NAME);
            let candidate = root.join("candidate.db");
            let exact_family = [
                ("", "damaged ledger"),
                ("-wal", "prior wal"),
                ("-shm", "prior shm"),
                ("-journal", "prior journal"),
            ];
            for (suffix, bytes) in exact_family {
                fs::write(member_path(&live, suffix), bytes).unwrap();
            }
            create_restore_source(&candidate).await;

            let mut lock = acquire_restore_operation_lock(&root).unwrap();
            publish_candidate(&mut lock, &root, &live, &candidate)
                .await
                .unwrap();
            let state: serde_json::Value =
                serde_json::from_slice(&fs::read(&lock.path).unwrap()).unwrap();
            let recovery = PathBuf::from(state["rollbackPath"].as_str().unwrap());
            for (suffix, bytes) in exact_family {
                assert_eq!(
                    fs::read(member_path(&recovery, suffix)).unwrap(),
                    bytes.as_bytes()
                );
            }
            let mut restored = open_sqlite_connection_at_path(&live).await.unwrap();
            let name: String = sqlx::query_scalar("SELECT name FROM accounts")
                .fetch_one(&mut restored)
                .await
                .unwrap();
            assert_eq!(name, "restored account");
            restored.close().await.unwrap();
            drop(lock);
            fs::remove_dir_all(root).unwrap();
        });
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn restore_refuses_an_open_connection_even_under_a_hard_link() {
        tauri::async_runtime::block_on(async {
            let root = temp_snapshot_dir("open-handle");
            let live = root.join(super::super::DB_FILE_NAME);
            let alias = root.join("alias.db");
            let candidate = root.join("candidate.db");
            create_restore_source(&live).await;
            create_restore_source(&candidate).await;
            fs::hard_link(&live, &alias).unwrap();
            let reader = SqliteConnectOptions::new()
                .filename(&alias)
                .read_only(true)
                .connect()
                .await
                .unwrap();

            let mut lock = acquire_restore_operation_lock(&root).unwrap();
            let refused = publish_candidate(&mut lock, &root, &live, &candidate)
                .await
                .unwrap_err();
            assert!(refused.contains("Close the Shikin app"));
            assert!(candidate.exists());
            reader.close().await.unwrap();
            drop(lock);
            fs::remove_dir_all(root).unwrap();
        });
    }

    #[test]
    fn sqlite_online_backup_copies_wal_content() {
        tauri::async_runtime::block_on(async {
            let root = env::temp_dir().join(format!(
                "shikin-snapshot-test-{}-{}",
                process::id(),
                super::super::backup_suffix()
            ));
            fs::create_dir_all(&root).unwrap();
            let source = root.join("source.db");
            let destination = root.join("destination.db");

            let mut source_db = open_sqlite_connection_at_path(&source).await.unwrap();
            source_db
                .execute("PRAGMA journal_mode = WAL")
                .await
                .unwrap();
            source_db
                .execute("CREATE TABLE values_table (value TEXT NOT NULL)")
                .await
                .unwrap();
            source_db
                .execute("INSERT INTO values_table (value) VALUES ('copied')")
                .await
                .unwrap();

            copy_sqlite_database(&source, &destination).await.unwrap();
            let mut copied = open_sqlite_connection_at_path(&destination).await.unwrap();
            let row = sqlx::query("SELECT value FROM values_table")
                .fetch_one(&mut copied)
                .await
                .unwrap();
            assert_eq!(row.get::<String, _>("value"), "copied");

            copied.close().await.unwrap();
            source_db.close().await.unwrap();
            fs::remove_dir_all(root).unwrap();
        });
    }
}
