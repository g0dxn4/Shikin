use std::{
    env,
    ffi::OsStr,
    fs, io,
    path::{Path, PathBuf},
};

use super::{backup_suffix, ensure_private_dir, set_private_file_mode, DB_FILE_NAME};

const SQLITE_SIDECARS: [&str; 3] = ["-wal", "-shm", "-journal"];

fn sync_migration_directory(path: &Path) -> io::Result<()> {
    if cfg!(unix) {
        fs::File::open(path)?.sync_all()?;
    }
    Ok(())
}

fn sqlite_family_members(
    source_dir: &Path,
    target_dir: &Path,
    target_name: &str,
) -> io::Result<Vec<(PathBuf, PathBuf)>> {
    let mut members = Vec::new();
    for suffix in SQLITE_SIDECARS.into_iter().chain([""]) {
        let source_path = source_dir.join(format!("{DB_FILE_NAME}{suffix}"));
        let Some(metadata) = sqlite_entry_metadata(&source_path)? else {
            continue;
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;

            if metadata.nlink() > 1 {
                return Err(invalid_sqlite_source(&source_path));
            }
        }
        if !metadata.is_file() {
            return Err(invalid_sqlite_source(&source_path));
        }
        members.push((
            source_path,
            target_dir.join(format!("{target_name}{suffix}")),
        ));
    }
    Ok(members)
}

fn invalid_sqlite_source(path: &Path) -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidInput,
        format!(
            "Expected an unlinked regular database file at {}",
            path.display()
        ),
    )
}

fn sqlite_entry_metadata(path: &Path) -> io::Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn remove_orphaned_app_data_sidecars(app_data_dir: &Path) -> io::Result<()> {
    if sqlite_entry_metadata(&app_data_dir.join(DB_FILE_NAME))?.is_some() {
        return Ok(());
    }

    for suffix in SQLITE_SIDECARS {
        match fs::remove_file(app_data_dir.join(format!("{DB_FILE_NAME}{suffix}"))) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

fn cleanup_paths(paths: &[PathBuf]) {
    for path in paths {
        if let Err(error) = fs::remove_file(path) {
            if error.kind() != io::ErrorKind::NotFound {
                eprintln!("warning: could not clean up {}: {error}", path.display());
            }
        }
    }
}

fn move_sqlite_family(source_dir: &Path, target_dir: &Path, target_name: &str) -> io::Result<()> {
    move_sqlite_family_with(source_dir, target_dir, target_name, |from, to| {
        fs::rename(from, to)
    })
}

fn move_sqlite_family_with(
    source_dir: &Path,
    target_dir: &Path,
    target_name: &str,
    rename: impl Fn(&Path, &Path) -> io::Result<()>,
) -> io::Result<()> {
    let source_db_path = source_dir.join(DB_FILE_NAME);
    if sqlite_entry_metadata(&source_db_path)?.is_none() {
        return Ok(());
    }

    let members = sqlite_family_members(source_dir, target_dir, target_name)?;
    let target_db_path = target_dir.join(target_name);
    if target_name == DB_FILE_NAME {
        remove_orphaned_app_data_sidecars(target_dir)?;
    }
    if let Some(target_path) = SQLITE_SIDECARS
        .into_iter()
        .chain([""])
        .map(|suffix| target_dir.join(format!("{target_name}{suffix}")))
        .find(|path| path.exists())
    {
        return Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            format!(
                "target SQLite file already exists: {}",
                target_path.display()
            ),
        ));
    }

    let stamp = backup_suffix();
    let mut staged_members: Vec<(PathBuf, PathBuf, PathBuf)> = Vec::new();
    let mut promoted_targets: Vec<PathBuf> = Vec::new();

    let result: io::Result<()> = (|| {
        for (source_path, target_path) in members {
            let target_file_name = target_path.file_name().ok_or_else(|| {
                io::Error::new(io::ErrorKind::InvalidInput, "invalid SQLite target path")
            })?;
            let temp_path = target_path.with_file_name(format!(
                "{}.tmp-{stamp}",
                target_file_name.to_string_lossy()
            ));

            let staged = (|| {
                fs::copy(&source_path, &temp_path)?;
                set_private_file_mode(&temp_path)?;
                fs::OpenOptions::new()
                    .write(true)
                    .open(&temp_path)?
                    .sync_all()
            })();
            staged_members.push((source_path, temp_path, target_path));
            staged?;
        }

        for (_, temp_path, target_path) in &staged_members {
            // The base name is the commit point; its sidecars must be durable first.
            if *target_path == target_db_path {
                sync_migration_directory(target_dir)?;
            }
            if target_path.exists() {
                return Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    format!(
                        "target SQLite file already exists: {}",
                        target_path.display()
                    ),
                ));
            }
            rename(temp_path, target_path)?;
            promoted_targets.push(target_path.clone());
        }

        Ok(())
    })();

    if let Err(error) = result {
        let temp_paths: Vec<PathBuf> = staged_members
            .iter()
            .map(|(_, temp_path, _)| temp_path.clone())
            .collect();
        cleanup_paths(&temp_paths);
        cleanup_paths(&promoted_targets);
        return Err(error);
    }

    sync_migration_directory(target_dir)?;
    // An interrupted cleanup must not leave a source base that lost its WAL.
    fs::remove_file(&source_db_path)?;
    sync_migration_directory(source_dir)?;
    for (source_path, _, _) in &staged_members {
        if *source_path == source_db_path {
            continue;
        }
        if let Err(error) = fs::remove_file(source_path) {
            eprintln!(
                "warning: migrated {}, but could not remove the legacy source file: {error}",
                source_path.display()
            );
        }
    }

    Ok(())
}

fn paths_refer_to_same_entry(left: &Path, right: &Path) -> io::Result<bool> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;

        let left = fs::metadata(left)?;
        let right = fs::metadata(right)?;
        Ok(left.dev() == right.dev() && left.ino() == right.ino())
    }
    #[cfg(not(unix))]
    {
        Ok(fs::canonicalize(left)? == fs::canonicalize(right)?)
    }
}

fn migrate_app_config_db_to_app_data(app_config_dir: &Path, app_data_dir: &Path) -> io::Result<()> {
    if app_config_dir == app_data_dir {
        return Ok(());
    }

    let old_db_path = app_config_dir.join(DB_FILE_NAME);
    let new_db_path = app_data_dir.join(DB_FILE_NAME);

    if sqlite_entry_metadata(&old_db_path)?.is_none()
        || paths_refer_to_same_entry(app_config_dir, app_data_dir)?
    {
        return Ok(());
    }

    if new_db_path.exists()
        && old_db_path.exists()
        && paths_refer_to_same_entry(&old_db_path, &new_db_path)?
    {
        return Ok(());
    }

    // Moving a legacy SQLite family is also file replacement. Use the same
    // exclusion marker before touching either family, including orphan sidecars.
    use super::database_snapshot::{
        acquire_restore_operation_lock, assert_hosted_web_stopped, assert_no_active_sqlite_handles,
    };
    let _lock = acquire_restore_operation_lock(app_data_dir).map_err(io::Error::other)?;
    if sqlite_entry_metadata(&old_db_path)?.is_none() {
        return Ok(());
    }

    if let Some(metadata) = sqlite_entry_metadata(&new_db_path)? {
        if !metadata.is_file() {
            return Err(invalid_sqlite_source(&new_db_path));
        }
        if old_db_path.exists() && paths_refer_to_same_entry(&old_db_path, &new_db_path)? {
            return Ok(());
        }
        let backup_name = format!("{DB_FILE_NAME}.app-config-backup-{}", backup_suffix());
        eprintln!(
            "warning: both AppConfig and AppData databases exist; keeping AppData and moving the legacy AppConfig database to {}",
            app_data_dir.join(&backup_name).display()
        );
        let archival = assert_hosted_web_stopped(app_data_dir)
            .and_then(|()| assert_no_active_sqlite_handles(&old_db_path))
            .map_err(io::Error::other)
            .and_then(|()| move_sqlite_family(app_config_dir, app_data_dir, &backup_name));
        if let Err(error) = archival {
            eprintln!("warning: could not preserve the legacy AppConfig database backup: {error}");
        }
        return Ok(());
    }

    assert_hosted_web_stopped(app_data_dir).map_err(io::Error::other)?;
    assert_no_active_sqlite_handles(&old_db_path).map_err(io::Error::other)?;
    assert_no_active_sqlite_handles(&new_db_path).map_err(io::Error::other)?;
    move_sqlite_family(app_config_dir, app_data_dir, DB_FILE_NAME)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum StoragePlatform {
    Xdg,
    Macos,
    Windows,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ConfiguredDataRoot {
    DefaultOrUnconfigured,
    Relative,
    StandardAbsolute,
    CustomAbsolute,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum LegacyMigrationPolicy {
    Allow,
    Skip,
}

fn parse_storage_flag(name: &str, value: Option<&OsStr>) -> io::Result<bool> {
    match value {
        None => Ok(false),
        Some(value) if value.is_empty() || value == OsStr::new("0") => Ok(false),
        Some(value) if value == OsStr::new("1") => Ok(true),
        Some(value) => Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("{name} must be unset, empty, \"0\", or \"1\"; received {value:?}"),
        )),
    }
}

fn decide_legacy_migration_policy(
    platform: StoragePlatform,
    configured_root: ConfiguredDataRoot,
    respect_xdg: Option<&OsStr>,
    migrate_legacy: Option<&OsStr>,
) -> io::Result<LegacyMigrationPolicy> {
    let isolated = parse_storage_flag("SHIKIN_RESPECT_XDG_DATA_HOME", respect_xdg)?;
    let migration_approved = parse_storage_flag("SHIKIN_MIGRATE_LEGACY_DATA", migrate_legacy)?;

    if isolated && migration_approved {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "SHIKIN_RESPECT_XDG_DATA_HOME=1 conflicts with SHIKIN_MIGRATE_LEGACY_DATA=1",
        ));
    }
    if isolated && platform != StoragePlatform::Xdg {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "SHIKIN_RESPECT_XDG_DATA_HOME=1 is supported only on XDG platforms",
        ));
    }
    if isolated
        && !matches!(
            configured_root,
            ConfiguredDataRoot::StandardAbsolute | ConfiguredDataRoot::CustomAbsolute
        )
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "SHIKIN_RESPECT_XDG_DATA_HOME=1 requires XDG_DATA_HOME to be a nonempty absolute path",
        ));
    }

    if isolated || (configured_root == ConfiguredDataRoot::CustomAbsolute && !migration_approved) {
        Ok(LegacyMigrationPolicy::Skip)
    } else {
        Ok(LegacyMigrationPolicy::Allow)
    }
}

fn current_storage_platform() -> StoragePlatform {
    if cfg!(target_os = "macos") {
        StoragePlatform::Macos
    } else if cfg!(target_os = "windows") {
        StoragePlatform::Windows
    } else {
        StoragePlatform::Xdg
    }
}

fn classify_configured_data_root(platform: StoragePlatform) -> ConfiguredDataRoot {
    let (configured, normal) = match platform {
        StoragePlatform::Macos => return ConfiguredDataRoot::DefaultOrUnconfigured,
        StoragePlatform::Windows => {
            let configured = env::var_os("APPDATA");
            let home = env::var_os("USERPROFILE").or_else(|| env::var_os("HOME"));
            let normal = home
                .map(PathBuf::from)
                .map(|path| path.join("AppData").join("Roaming"));
            (configured, normal)
        }
        StoragePlatform::Xdg => {
            let configured = env::var_os("XDG_DATA_HOME");
            let normal = env::var_os("HOME")
                .map(PathBuf::from)
                .map(|path| path.join(".local").join("share"));
            (configured, normal)
        }
    };

    let Some(configured) = configured else {
        return ConfiguredDataRoot::DefaultOrUnconfigured;
    };
    if configured.is_empty() {
        return ConfiguredDataRoot::DefaultOrUnconfigured;
    }
    let configured = PathBuf::from(configured);
    if !configured.is_absolute() {
        return ConfiguredDataRoot::Relative;
    }
    let is_standard = normal.as_deref().is_some_and(|normal| {
        if platform == StoragePlatform::Windows {
            configured
                .to_string_lossy()
                .eq_ignore_ascii_case(&normal.to_string_lossy())
        } else {
            configured == normal
        }
    });
    if is_standard {
        ConfiguredDataRoot::StandardAbsolute
    } else {
        ConfiguredDataRoot::CustomAbsolute
    }
}

pub(crate) fn prepare_app_data_db(identifier: &str) -> io::Result<()> {
    // Validate policy before dirs path resolution, directory creation, or any
    // legacy source inspection/migration.
    let platform = current_storage_platform();
    let migration_policy = decide_legacy_migration_policy(
        platform,
        classify_configured_data_root(platform),
        env::var_os("SHIKIN_RESPECT_XDG_DATA_HOME").as_deref(),
        env::var_os("SHIKIN_MIGRATE_LEGACY_DATA").as_deref(),
    )?;

    let app_data_dir = dirs::data_dir()
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "no app data path was found"))?
        .join(identifier);
    ensure_private_dir(&app_data_dir)?;

    if migration_policy == LegacyMigrationPolicy::Allow {
        if let Some(config_dir) = dirs::config_dir() {
            migrate_app_config_db_to_app_data(&config_dir.join(identifier), &app_data_dir)?;
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process;

    fn temp_test_dir(name: &str) -> PathBuf {
        let path = env::temp_dir().join(format!(
            "shikin-{name}-{}-{}",
            process::id(),
            backup_suffix()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn storage_policy_skips_unapproved_custom_roots_and_allows_explicit_migration() {
        assert_eq!(
            decide_legacy_migration_policy(
                StoragePlatform::Xdg,
                ConfiguredDataRoot::CustomAbsolute,
                None,
                None,
            )
            .unwrap(),
            LegacyMigrationPolicy::Skip
        );
        assert_eq!(
            decide_legacy_migration_policy(
                StoragePlatform::Windows,
                ConfiguredDataRoot::CustomAbsolute,
                None,
                Some(OsStr::new("1")),
            )
            .unwrap(),
            LegacyMigrationPolicy::Allow
        );
        assert_eq!(
            decide_legacy_migration_policy(
                StoragePlatform::Macos,
                ConfiguredDataRoot::DefaultOrUnconfigured,
                None,
                None,
            )
            .unwrap(),
            LegacyMigrationPolicy::Allow
        );
    }

    #[test]
    fn storage_policy_rejects_invalid_flags_conflicts_and_unsupported_isolation() {
        let invalid = decide_legacy_migration_policy(
            StoragePlatform::Xdg,
            ConfiguredDataRoot::CustomAbsolute,
            None,
            Some(OsStr::new("true")),
        )
        .unwrap_err();
        assert!(invalid.to_string().contains("SHIKIN_MIGRATE_LEGACY_DATA"));

        let conflict = decide_legacy_migration_policy(
            StoragePlatform::Xdg,
            ConfiguredDataRoot::CustomAbsolute,
            Some(OsStr::new("1")),
            Some(OsStr::new("1")),
        )
        .unwrap_err();
        assert!(conflict.to_string().contains("conflicts"));

        for platform in [StoragePlatform::Macos, StoragePlatform::Windows] {
            let unsupported = decide_legacy_migration_policy(
                platform,
                ConfiguredDataRoot::CustomAbsolute,
                Some(OsStr::new("1")),
                None,
            )
            .unwrap_err();
            assert!(unsupported.to_string().contains("only on XDG platforms"));
        }

        let relative = decide_legacy_migration_policy(
            StoragePlatform::Xdg,
            ConfiguredDataRoot::Relative,
            Some(OsStr::new("1")),
            None,
        )
        .unwrap_err();
        assert!(relative.to_string().contains("absolute path"));
    }

    #[test]
    fn storage_policy_preserves_standard_root_upgrade_migration() {
        for root in [
            ConfiguredDataRoot::DefaultOrUnconfigured,
            ConfiguredDataRoot::Relative,
            ConfiguredDataRoot::StandardAbsolute,
        ] {
            assert_eq!(
                decide_legacy_migration_policy(StoragePlatform::Xdg, root, None, None).unwrap(),
                LegacyMigrationPolicy::Allow
            );
        }
    }

    #[test]
    fn migrates_app_config_sqlite_family_to_app_data() {
        let root = temp_test_dir("app-config-migration");
        let app_config_dir = root.join("config");
        let app_data_dir = root.join("data");
        fs::create_dir_all(&app_config_dir).unwrap();
        fs::create_dir_all(&app_data_dir).unwrap();
        fs::write(app_config_dir.join(DB_FILE_NAME), "legacy-db").unwrap();
        fs::write(
            app_config_dir.join(format!("{DB_FILE_NAME}-wal")),
            "legacy-wal",
        )
        .unwrap();
        fs::write(
            app_config_dir.join(format!("{DB_FILE_NAME}-journal")),
            "legacy-journal",
        )
        .unwrap();

        migrate_app_config_db_to_app_data(&app_config_dir, &app_data_dir).unwrap();

        assert_eq!(
            fs::read_to_string(app_data_dir.join(DB_FILE_NAME)).unwrap(),
            "legacy-db"
        );
        assert_eq!(
            fs::read_to_string(app_data_dir.join(format!("{DB_FILE_NAME}-wal"))).unwrap(),
            "legacy-wal"
        );
        assert_eq!(
            fs::read_to_string(app_data_dir.join(format!("{DB_FILE_NAME}-journal"))).unwrap(),
            "legacy-journal"
        );
        assert!(!app_config_dir.join(DB_FILE_NAME).exists());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn keeps_database_unpublished_if_wal_promotion_is_interrupted() {
        let root = temp_test_dir("interrupt-app-data-promotion");
        let config = root.join("config");
        let data = root.join("data");
        fs::create_dir(&config).unwrap();
        fs::create_dir(&data).unwrap();
        let wal = format!("{DB_FILE_NAME}-wal");
        fs::write(config.join(DB_FILE_NAME), "legacy-db").unwrap();
        fs::write(config.join(&wal), "legacy-wal").unwrap();

        let fail_before_wal = |from: &Path, to: &Path| {
            if to == data.join(&wal) {
                assert!(!data.join(DB_FILE_NAME).exists());
                assert_eq!(fs::read_to_string(config.join(&wal))?, "legacy-wal");
                return Err(io::Error::new(
                    io::ErrorKind::Interrupted,
                    "promotion interrupted",
                ));
            }
            fs::rename(from, to)
        };
        assert_eq!(
            move_sqlite_family_with(&config, &data, DB_FILE_NAME, fail_before_wal)
                .unwrap_err()
                .kind(),
            io::ErrorKind::Interrupted
        );
        assert!(!data.join(DB_FILE_NAME).exists());
        migrate_app_config_db_to_app_data(&config, &data).unwrap();
        assert_eq!(
            fs::read_to_string(data.join(DB_FILE_NAME)).unwrap(),
            "legacy-db"
        );
        assert_eq!(fs::read_to_string(data.join(&wal)).unwrap(), "legacy-wal");

        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn rejects_legacy_file_links_before_touching_the_target_family() {
        let root = temp_test_dir("legacy-file-link");
        let config = root.join("config");
        let data = root.join("data");
        fs::create_dir(&config).unwrap();
        fs::create_dir(&data).unwrap();
        let external_db = root.join("other.db");
        let legacy_db = config.join(DB_FILE_NAME);
        let orphan = data.join(format!("{DB_FILE_NAME}-wal"));
        fs::write(&orphan, "target sidecar").unwrap();
        std::os::unix::fs::symlink(&external_db, &legacy_db).unwrap();

        for dangling in [true, false] {
            if !dangling {
                fs::write(&external_db, "different SQLite family").unwrap();
            }
            let error = migrate_app_config_db_to_app_data(&config, &data).unwrap_err();
            assert!(error.to_string().contains("regular database file"));
            assert!(!data.join(DB_FILE_NAME).exists());
            assert_eq!(fs::read_to_string(&orphan).unwrap(), "target sidecar");
            assert_eq!(fs::read_link(&legacy_db).unwrap(), external_db);
        }

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn hosted_startup_fences_native_orphan_wal_cleanup() {
        let root = temp_test_dir("hosted-startup-wal");
        let config = root.join("config");
        let data = root.join("data");
        fs::create_dir(&config).unwrap();
        fs::create_dir(&data).unwrap();
        let legacy_db = config.join(DB_FILE_NAME);
        let wal = data.join(format!("{DB_FILE_NAME}-wal"));
        fs::write(&legacy_db, "legacy ledger").unwrap();
        fs::write(&wal, "published hosted WAL").unwrap();
        fs::write(
            data.join(".shikin-web.pid"),
            format!("{{\"pid\":{}}}", process::id()),
        )
        .unwrap();

        let error = migrate_app_config_db_to_app_data(&config, &data).unwrap_err();
        assert!(error.to_string().contains("RESTORE_HOSTED_ACTIVE"));
        assert_eq!(fs::read_to_string(&wal).unwrap(), "published hosted WAL");
        assert!(legacy_db.exists());
        assert!(!data.join(DB_FILE_NAME).exists());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn removes_orphaned_app_data_sidecars_before_migration() {
        let root = temp_test_dir("orphan-sidecars");
        let app_config_dir = root.join("config");
        let app_data_dir = root.join("data");
        fs::create_dir_all(&app_config_dir).unwrap();
        fs::create_dir_all(&app_data_dir).unwrap();
        fs::write(app_config_dir.join(DB_FILE_NAME), "legacy-db").unwrap();
        fs::write(
            app_data_dir.join(format!("{DB_FILE_NAME}-wal")),
            "orphaned-wal",
        )
        .unwrap();
        fs::write(
            app_data_dir.join(format!("{DB_FILE_NAME}-journal")),
            "orphaned-journal",
        )
        .unwrap();

        migrate_app_config_db_to_app_data(&app_config_dir, &app_data_dir).unwrap();

        assert_eq!(
            fs::read_to_string(app_data_dir.join(DB_FILE_NAME)).unwrap(),
            "legacy-db"
        );
        assert!(!app_data_dir.join(format!("{DB_FILE_NAME}-wal")).exists());
        assert!(!app_data_dir
            .join(format!("{DB_FILE_NAME}-journal"))
            .exists());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn preserves_app_config_database_as_backup_when_app_data_db_exists() {
        let root = temp_test_dir("app-config-conflict");
        let app_config_dir = root.join("config");
        let app_data_dir = root.join("data");
        fs::create_dir_all(&app_config_dir).unwrap();
        fs::create_dir_all(&app_data_dir).unwrap();
        fs::write(app_config_dir.join(DB_FILE_NAME), "legacy-db").unwrap();
        fs::write(app_data_dir.join(DB_FILE_NAME), "current-db").unwrap();

        migrate_app_config_db_to_app_data(&app_config_dir, &app_data_dir).unwrap();

        assert_eq!(
            fs::read_to_string(app_data_dir.join(DB_FILE_NAME)).unwrap(),
            "current-db"
        );
        let backup_path = fs::read_dir(&app_data_dir)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .find(|path| {
                path.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("shikin.db.app-config-backup-")
            })
            .expect("expected app-config backup database");
        assert_eq!(fs::read_to_string(backup_path).unwrap(), "legacy-db");

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn skips_migration_when_app_config_and_app_data_dirs_match() {
        let root = temp_test_dir("same-config-data-dir");
        let app_dir = root.join("same");
        fs::create_dir_all(&app_dir).unwrap();
        fs::write(app_dir.join(DB_FILE_NAME), "current-db").unwrap();

        migrate_app_config_db_to_app_data(&app_dir, &app_dir).unwrap();

        assert_eq!(
            fs::read_to_string(app_dir.join(DB_FILE_NAME)).unwrap(),
            "current-db"
        );
        assert!(fs::read_dir(&app_dir).unwrap().all(|entry| {
            !entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with("shikin.db.app-config-backup-")
        }));

        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn keeps_active_current_ledger_open_while_archiving_legacy_ledger() {
        let root = temp_test_dir("active-current-ledger");
        let config = root.join("config");
        let data = root.join("data");
        fs::create_dir(&config).unwrap();
        fs::create_dir(&data).unwrap();
        fs::write(config.join(DB_FILE_NAME), "legacy ledger").unwrap();
        fs::write(data.join(DB_FILE_NAME), "current ledger").unwrap();
        let current_reader = fs::File::open(data.join(DB_FILE_NAME)).unwrap();

        migrate_app_config_db_to_app_data(&config, &data).unwrap();

        assert_eq!(
            fs::read_to_string(data.join(DB_FILE_NAME)).unwrap(),
            "current ledger"
        );
        assert!(!config.join(DB_FILE_NAME).exists());
        let backup = fs::read_dir(&data)
            .unwrap()
            .map(Result::unwrap)
            .find(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("shikin.db.app-config-backup-")
            })
            .unwrap();
        assert_eq!(fs::read_to_string(backup.path()).unwrap(), "legacy ledger");
        drop(current_reader);
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn keeps_live_sqlite_family_when_legacy_directory_is_an_alias() {
        let root = temp_test_dir("app-config-alias");
        let app_config_dir = root.join("config");
        let app_data_dir = root.join("data");
        fs::create_dir(&app_data_dir).unwrap();
        std::os::unix::fs::symlink(&app_data_dir, &app_config_dir).unwrap();
        let db_path = app_data_dir.join(DB_FILE_NAME);
        let wal_path = app_data_dir.join(format!("{DB_FILE_NAME}-wal"));
        fs::write(&db_path, "current-db").unwrap();
        fs::write(&wal_path, "current-wal").unwrap();

        let migration = migrate_app_config_db_to_app_data(&app_config_dir, &app_data_dir);
        let db = fs::read_to_string(db_path);
        let wal = fs::read_to_string(wal_path);
        let file_count = fs::read_dir(&app_data_dir).unwrap().count();
        fs::remove_dir_all(root).unwrap();

        migration.unwrap();
        assert_eq!(db.unwrap(), "current-db");
        assert_eq!(wal.unwrap(), "current-wal");
        assert_eq!(file_count, 2);
    }

    #[cfg(unix)]
    #[test]
    fn keeps_legacy_entry_when_databases_are_hard_links() {
        let root = temp_test_dir("app-config-hard-link");
        let app_config_dir = root.join("config");
        let app_data_dir = root.join("data");
        fs::create_dir(&app_config_dir).unwrap();
        fs::create_dir(&app_data_dir).unwrap();
        let config_db = app_config_dir.join(DB_FILE_NAME);
        let data_db = app_data_dir.join(DB_FILE_NAME);
        fs::write(&data_db, "current-db").unwrap();
        fs::hard_link(&data_db, &config_db).unwrap();

        let migration = migrate_app_config_db_to_app_data(&app_config_dir, &app_data_dir);
        let legacy = fs::read_to_string(config_db);
        let file_count = fs::read_dir(&app_data_dir).unwrap().count();
        fs::remove_dir_all(root).unwrap();

        migration.unwrap();
        assert_eq!(legacy.unwrap(), "current-db");
        assert_eq!(file_count, 1);
    }
}
