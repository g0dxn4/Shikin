import { homedir } from 'node:os'
import {
  chmodSync,
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, win32 } from 'node:path'
const SHIKIN_APP_ID = 'com.asf.shikin'
const PRIVATE_DIR_MODE = 448
const PRIVATE_FILE_MODE = 384
const DB_FILE_NAME = 'shikin.db'
const SQLITE_SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal']
const SQLITE_FILE_SUFFIXES = [...SQLITE_SIDECAR_SUFFIXES, '']
const ENABLED_FLAG_VALUE = '1'
const COORDINATION_FILES = new Set(['.shikin-web.pid', `${DB_FILE_NAME}.restore.lock`])
function isAbsolutePath(path, platform) {
  return platform === 'win32' ? win32.isAbsolute(path) : isAbsolute(path)
}
function joinPath(platform, ...parts) {
  return platform === 'win32' ? win32.join(...parts) : join(...parts)
}
function dirnamePath(platform, path) {
  return platform === 'win32' ? win32.dirname(path) : dirname(path)
}
function resolvePath(platform, path) {
  return platform === 'win32' ? win32.resolve(path) : resolve(path)
}
function getHomeDir(env, platform = process.platform) {
  const configuredHome = platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME
  if (configuredHome && isAbsolutePath(configuredHome, platform)) return configuredHome
  return homedir()
}
function getXdgDataHome(env = process.env) {
  const configuredDataHome = env.XDG_DATA_HOME
  if (configuredDataHome && isAbsolutePath(configuredDataHome, 'linux')) return configuredDataHome
  return joinPath('linux', getHomeDir(env, 'linux'), '.local', 'share')
}
function getXdgConfigHome(env = process.env) {
  const configuredConfigHome = env.XDG_CONFIG_HOME
  if (configuredConfigHome && isAbsolutePath(configuredConfigHome, 'linux')) {
    return configuredConfigHome
  }
  return joinPath('linux', getHomeDir(env, 'linux'), '.config')
}
function getPlatformDataHome(env, platform = process.platform) {
  if (platform === 'darwin') {
    return joinPath(platform, getHomeDir(env, platform), 'Library', 'Application Support')
  }
  if (platform === 'win32') {
    const configuredAppData = env.APPDATA
    if (configuredAppData && isAbsolutePath(configuredAppData, platform)) return configuredAppData
    return joinPath(platform, getHomeDir(env, platform), 'AppData', 'Roaming')
  }
  return getXdgDataHome(env)
}
function getAppDataDir(env = process.env, platform = process.platform) {
  return joinPath(platform, getPlatformDataHome(env, platform), SHIKIN_APP_ID)
}
function parseBooleanFlag(name, value) {
  if (value === void 0 || value === '' || value === '0') return false
  if (value === ENABLED_FLAG_VALUE) return true
  throw new Error(`${name} must be unset, empty, "0", or "1"; received ${JSON.stringify(value)}`)
}
function validateExplicitXdgDataHomeIsolation(env, platform, requested) {
  if (!requested) return
  if (platform === 'darwin' || platform === 'win32') {
    throw new Error(
      `SHIKIN_RESPECT_XDG_DATA_HOME=1 is supported only on XDG platforms; received platform ${platform}`
    )
  }
  const configuredDataHome = env.XDG_DATA_HOME
  if (!configuredDataHome || !isAbsolutePath(configuredDataHome, 'linux')) {
    throw new Error(
      'SHIKIN_RESPECT_XDG_DATA_HOME=1 requires XDG_DATA_HOME to be a nonempty absolute path'
    )
  }
}
function getPlatformConfigHome(env, platform) {
  if (platform === 'darwin' || platform === 'win32') return getPlatformDataHome(env, platform)
  return getXdgConfigHome(env)
}
function isSamePath(left, right, platform) {
  const resolvedLeft = resolvePath(platform, left)
  const resolvedRight = resolvePath(platform, right)
  return platform === 'win32'
    ? resolvedLeft.toLowerCase() === resolvedRight.toLowerCase()
    : resolvedLeft === resolvedRight
}
function pathsReferToSameEntry(left, right) {
  const leftStat = statSync(left, { bigint: true, throwIfNoEntry: false })
  const rightStat = statSync(right, { bigint: true, throwIfNoEntry: false })
  if (!leftStat || !rightStat) return false
  return leftStat.ino && rightStat.ino
    ? leftStat.dev === rightStat.dev && leftStat.ino === rightStat.ino
    : realpathSync.native(left) === realpathSync.native(right)
}
function hasCustomDataRoot(env, platform) {
  if (platform === 'darwin') return false
  const home = getHomeDir(env, platform)
  if (platform === 'win32') {
    const appData = env.APPDATA
    if (!appData || !isAbsolutePath(appData, platform)) return false
    const normalAppData = joinPath(platform, home, 'AppData', 'Roaming')
    return !isSamePath(appData, normalAppData, platform)
  }
  const xdgDataHome = env.XDG_DATA_HOME
  if (!xdgDataHome || !isAbsolutePath(xdgDataHome, 'linux')) return false
  const normalDataHome = joinPath('linux', home, '.local', 'share')
  return !isSamePath(xdgDataHome, normalDataHome, platform)
}
function createStorageContext(env = process.env, platform = process.platform) {
  const explicitIsolation = parseBooleanFlag(
    'SHIKIN_RESPECT_XDG_DATA_HOME',
    env.SHIKIN_RESPECT_XDG_DATA_HOME
  )
  const legacyMigrationApproved = parseBooleanFlag(
    'SHIKIN_MIGRATE_LEGACY_DATA',
    env.SHIKIN_MIGRATE_LEGACY_DATA
  )
  if (explicitIsolation && legacyMigrationApproved) {
    throw new Error('SHIKIN_RESPECT_XDG_DATA_HOME=1 conflicts with SHIKIN_MIGRATE_LEGACY_DATA=1')
  }
  validateExplicitXdgDataHomeIsolation(env, platform, explicitIsolation)
  const appDataDir = getAppDataDir(env, platform)
  const appConfigDir = explicitIsolation
    ? appDataDir
    : joinPath(platform, getPlatformConfigHome(env, platform), SHIKIN_APP_ID)
  const legacyAppDataDir = explicitIsolation
    ? appDataDir
    : joinPath(platform, getHomeDir(env, platform), '.local', 'share', SHIKIN_APP_ID)
  const isCustomDataRoot = explicitIsolation || hasCustomDataRoot(env, platform)
  return Object.freeze({
    platform,
    appDataDir,
    appConfigDir,
    legacyAppDataDir,
    databasePath: joinPath(platform, appDataDir, DB_FILE_NAME),
    backupDir: joinPath(platform, appDataDir, 'backups'),
    restoreLockPath: joinPath(platform, appDataDir, `${DB_FILE_NAME}.restore.lock`),
    isCustomDataRoot,
    explicitIsolation,
    legacyMigrationApproved,
    allowLegacyMigration: !explicitIsolation && (!isCustomDataRoot || legacyMigrationApproved),
  })
}
function isMissingOrEmptyDirectory(path) {
  if (!existsSync(path)) return true
  const stats = lstatSync(path)
  return stats.isDirectory() && !stats.isSymbolicLink() && readdirSync(path).length === 0
}
function formatMigrationError(error) {
  return error instanceof Error ? error.message : String(error)
}
function moveDirectory(source, target) {
  try {
    renameSync(source, target)
    return
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EXDEV')) throw error
  }
  const tempTarget = `${target}.tmp-${process.pid}-${Date.now()}`
  try {
    cpSync(source, tempTarget, { recursive: true, errorOnExist: true })
    renameSync(tempTarget, target)
    rmSync(source, { recursive: true, force: true })
  } catch (error) {
    rmSync(tempTarget, { recursive: true, force: true })
    throw error
  }
}

function ownsOnlyCoordinationEntries(path) {
  if (!lstatSync(path).isDirectory()) return false
  const entries = readdirSync(path)
  return (
    entries.every((entry) => COORDINATION_FILES.has(entry)) &&
    entries.some((entry) => {
      try {
        return JSON.parse(readFileSync(join(path, entry), 'utf8'))?.pid === process.pid
      } catch {
        return false
      }
    })
  )
}

function syncMigrationPath(path, directory = false) {
  if (directory && process.platform === 'win32') return
  const fd = openSync(path, directory ? 'r' : 'r+')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function moveDirectoryWithoutReplacingMarkers(source, target) {
  const entries = readdirSync(source)
  if (entries.some((entry) => COORDINATION_FILES.has(entry))) {
    throw new Error('Legacy data directory has a database coordination marker')
  }
  const staging = mkdtempSync(join(dirname(target), '.shikin-legacy-'))
  const promoted = []
  try {
    // Keep the original intact until all the entries are copied. Publish the
    // main database last so it cannot precede its committed WAL pages.
    entries.sort((left, right) => Number(left === DB_FILE_NAME) - Number(right === DB_FILE_NAME))
    for (const entry of entries) {
      cpSync(join(source, entry), join(staging, entry), { recursive: true, errorOnExist: true })
    }
    for (const entry of entries) {
      const destination = join(target, entry)
      if (existsSync(destination))
        throw new Error(`Legacy migration target already exists: ${destination}`)
      renameSync(join(staging, entry), destination)
      promoted.push(destination)
    }
  } catch (error) {
    for (const path of promoted) rmSync(path, { recursive: true, force: true })
    throw error
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  rmSync(source, { recursive: true, force: true })
}
function sqliteFamilyMembers(sourceDir, targetDir, targetName) {
  return SQLITE_FILE_SUFFIXES.map((suffix) => ({
    source: join(sourceDir, `${DB_FILE_NAME}${suffix}`),
    target: join(targetDir, `${targetName}${suffix}`),
  })).filter((member) => existsSync(member.source))
}
function removeSqliteSidecars(dir, fileName) {
  for (const suffix of SQLITE_SIDECAR_SUFFIXES)
    rmSync(join(dir, `${fileName}${suffix}`), { force: true })
}
function moveSqliteFamily(sourceDir, targetDir, targetName) {
  const sourceDb = join(sourceDir, DB_FILE_NAME)
  if (!existsSync(sourceDb)) return
  const targetDb = join(targetDir, targetName)
  const members = sqliteFamilyMembers(sourceDir, targetDir, targetName)
  for (const suffix of SQLITE_FILE_SUFFIXES) {
    const destination = `${targetDb}${suffix}`
    if (existsSync(destination))
      throw new Error(`target SQLite file already exists: ${destination}`)
  }
  const staging = mkdtempSync(join(targetDir, '.shikin-legacy-'))
  const stagedMembers = members.map((member) => ({
    ...member,
    temp: join(staging, basename(member.target)),
  }))
  const promotedTargets = []
  try {
    for (const member of stagedMembers) {
      copyFileSync(member.source, member.temp)
      hardenPathMode(member.temp, PRIVATE_FILE_MODE)
      syncMigrationPath(member.temp)
    }
    for (const member of stagedMembers) {
      // The base name is the commit point: do not publish it before all sidecars are durable.
      if (member.target === targetDb) syncMigrationPath(targetDir, true)
      if (existsSync(member.target))
        throw new Error(`target SQLite file already exists: ${member.target}`)
      renameSync(member.temp, member.target)
      promotedTargets.push(member.target)
    }
  } catch (error) {
    for (const promotedTarget of promotedTargets) rmSync(promotedTarget, { force: true })
    throw error
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  syncMigrationPath(targetDir, true)
  // Remove the source base first, so an interrupted cleanup cannot leave a legacy base without its WAL.
  rmSync(sourceDb, { force: true })
  syncMigrationPath(sourceDir, true)
  for (const member of stagedMembers) {
    if (member.source === sourceDb) continue
    try {
      rmSync(member.source, { force: true })
    } catch (error) {
      console.warn(
        `[storage] Migrated ${member.source}, but could not remove the legacy source file: ${formatMigrationError(error)}`
      )
    }
  }
}
function migrateLegacySqliteFamily(legacyAppDataDir, appDataDir) {
  const legacyDbPath = join(legacyAppDataDir, DB_FILE_NAME)
  if (!existsSync(legacyDbPath)) return
  ensurePrivateDirectory(appDataDir)
  const dbPath = join(appDataDir, DB_FILE_NAME)
  if (existsSync(dbPath)) {
    if (pathsReferToSameEntry(legacyDbPath, dbPath)) return
    const backupName = `${DB_FILE_NAME}.legacy-backup-${Date.now()}`
    console.warn(
      `[storage] Both legacy and app data databases exist; preserving legacy database as ${backupName}`
    )
    moveSqliteFamily(legacyAppDataDir, appDataDir, backupName)
    return
  }
  removeSqliteSidecars(appDataDir, DB_FILE_NAME)
  moveSqliteFamily(legacyAppDataDir, appDataDir, DB_FILE_NAME)
}
function migrateLegacyAppDataDir(context) {
  const { appDataDir, legacyAppDataDir, platform } = context
  if (isSamePath(appDataDir, legacyAppDataDir, platform) || !existsSync(legacyAppDataDir)) return
  try {
    if (pathsReferToSameEntry(legacyAppDataDir, appDataDir)) return
    mkdirSync(dirnamePath(platform, appDataDir), { recursive: true, mode: PRIVATE_DIR_MODE })
    if (isMissingOrEmptyDirectory(appDataDir)) {
      if (existsSync(appDataDir)) rmdirSync(appDataDir)
      moveDirectory(legacyAppDataDir, appDataDir)
    } else if (ownsOnlyCoordinationEntries(appDataDir)) {
      moveDirectoryWithoutReplacingMarkers(legacyAppDataDir, appDataDir)
    } else {
      migrateLegacySqliteFamily(legacyAppDataDir, appDataDir)
    }
  } catch (error) {
    console.warn(
      `[storage] Could not migrate legacy app data directory to app data: ${formatMigrationError(error)}`
    )
  }
}
function migrateAppConfigSqliteFamily(context) {
  const { appConfigDir, appDataDir, platform } = context
  if (isSamePath(appConfigDir, appDataDir, platform)) return
  const configDbPath = join(appConfigDir, DB_FILE_NAME)
  if (!existsSync(configDbPath)) return
  try {
    if (pathsReferToSameEntry(appConfigDir, appDataDir)) return
    ensurePrivateDirectory(appDataDir)
    const dbPath = join(appDataDir, DB_FILE_NAME)
    if (existsSync(dbPath)) {
      if (pathsReferToSameEntry(configDbPath, dbPath)) return
      const backupName = `${DB_FILE_NAME}.app-config-backup-${Date.now()}`
      console.warn(
        `[storage] Both AppConfig and app data databases exist; preserving AppConfig database as ${backupName}`
      )
      moveSqliteFamily(appConfigDir, appDataDir, backupName)
      return
    }
    removeSqliteSidecars(appDataDir, DB_FILE_NAME)
    moveSqliteFamily(appConfigDir, appDataDir, DB_FILE_NAME)
  } catch (error) {
    console.warn(
      `[storage] Could not migrate AppConfig database to app data: ${formatMigrationError(error)}`
    )
  }
}
function hardenPathMode(path, mode) {
  try {
    chmodSync(path, mode)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return
    if (process.platform !== 'win32') throw error
  }
}
function ensurePrivateDirectory(path) {
  try {
    mkdirSync(path, { recursive: true, mode: PRIVATE_DIR_MODE })
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
  }
  const stats = lstatSync(path)
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new Error(`Refusing to use non-directory app data path: ${path}`)
  }
  hardenPathMode(path, PRIVATE_DIR_MODE)
}
function prepareStorageContext(context) {
  if (context.allowLegacyMigration) {
    migrateLegacyAppDataDir(context)
    migrateAppConfigSqliteFamily(context)
  }
  ensurePrivateDirectory(context.appDataDir)
  return context.appDataDir
}
function prepareAppDataDir(env = process.env, platform = process.platform) {
  return prepareStorageContext(createStorageContext(env, platform))
}
export {
  PRIVATE_FILE_MODE,
  createStorageContext,
  getAppDataDir,
  hardenPathMode,
  prepareAppDataDir,
  prepareStorageContext,
}
