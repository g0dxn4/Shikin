// @vitest-environment node
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const versions = [
  { version: '22.12.0', supported: false },
  { version: '22.13.0', supported: true },
  { version: '24.0.0', supported: true },
]

function runInstaller(onTestFinished, script, version, args) {
  const home = mkdtempSync(join(tmpdir(), 'shikin-installer-'))
  onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  const bin = join(home, 'bin')
  mkdirSync(bin)

  // Put only local utilities and fixtures on PATH. No package managers, launcher,
  // or live curl can be run, even if the caller's environment is configured for them.
  for (const name of ['chmod', 'head', 'mkdir', 'mktemp', 'rm', 'sed', 'sh', 'tar', 'tr']) {
    const path = `/usr/bin/${name}`
    symlinkSync(existsSync(path) ? path : `/bin/${name}`, join(bin, name))
  }
  function executable(name, body) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 })
  }
  executable('uname', `case "$1" in -s) echo Linux;; -m) echo x86_64;; *) exit 1;; esac`)
  executable('sha256sum', 'exit 1')
  executable(
    'curl',
    `case "$2" in
      https://fixture.invalid/release)
        printf '%s\\n' '{"tag_name":"v0.0.0","assets":[{"browser_download_url":"https://fixture.invalid/shikin_amd64.AppImage"}]}' > "$4";;
      https://fixture.invalid/shikin_amd64.AppImage)
        printf '%s\\n' 'fixture desktop asset' > "$4";;
      https://fixture.invalid/install-cli.sh)
        printf '%s\\n' 'printf "%s\\n" "$SHIKIN_VERSION" > "$HOME/cli-install-ran"' > "$4";;
      */shikin-cli-source-v0.0.0.tar.gz)
        printf '%s\\n' 'reached CLI source download' >&2
        exit 70;;
      *) printf 'Unexpected curl request: %s\\n' "$2" >&2; exit 71;;
    esac`
  )
  if (version) {
    // Evaluate the installer's actual program with only the reported version changed.
    symlinkSync(process.execPath, join(bin, 'node'))
    writeFileSync(
      join(home, 'node-version.cjs'),
      `Object.defineProperty(process.versions, 'node', { value: ${JSON.stringify(version)} })\n`
    )
    executable('npm', 'exit 1')
  }
  const result = spawnSync('/bin/sh', [fileURLToPath(new URL(script, import.meta.url)), ...args], {
    cwd: home,
    encoding: 'utf8',
    env: {
      HOME: home,
      PATH: bin,
      TMPDIR: home,
      ...(version && { NODE_OPTIONS: '--require=./node-version.cjs' }),
      SHIKIN_OS_RELEASE_FILE: join(home, 'os-release'),
      SHIKIN_RELEASE_API: 'https://fixture.invalid/release',
      SHIKIN_CLI_INSTALLER_URL: 'https://fixture.invalid/install-cli.sh',
    },
  })
  if (result.error) throw result.error
  return { ...result, home }
}

it.for(versions)(
  'gates CLI source downloads on Node.js $version',
  ({ version, supported }, { onTestFinished }) => {
    const result = runInstaller(onTestFinished, './install-cli.sh', version, ['--version', '0.0.0'])

    if (supported) {
      expect(result.status, result.stderr).toBe(70)
      expect(result.stderr).toContain('reached CLI source download')
    } else {
      expect(result.status, result.stderr).toBe(1)
      expect(result.stderr).toContain('Node.js >= 22.13 is required')
      expect(result.stderr).not.toContain('reached CLI source download')
    }
  }
)

function expectDesktopInstalled(result) {
  expect(result.status, result.stderr).toBe(0)
  expect(readFileSync(join(result.home, 'Applications/Shikin.AppImage'), 'utf8')).toBe(
    'fixture desktop asset\n'
  )
}

it.for(versions)(
  'handles optional CLI support on Node.js $version',
  ({ version, supported }, { onTestFinished }) => {
    const result = runInstaller(onTestFinished, './install-linux.sh', version, [
      '--appimage',
      '--no-sudo',
      '--with-cli',
    ])

    expectDesktopInstalled(result)
    const cliMarker = join(result.home, 'cli-install-ran')
    if (supported) {
      expect(readFileSync(cliMarker, 'utf8')).toBe('v0.0.0\n')
    } else {
      expect(existsSync(cliMarker)).toBe(false)
      expect(result.stderr).toContain('Node.js >= 22.13 and npm are required')
    }
  }
)

it('installs just the desktop app without Node.js and npm when CLI is disabled', ({
  onTestFinished,
}) => {
  const result = runInstaller(onTestFinished, './install-linux.sh', undefined, [
    '--appimage',
    '--no-sudo',
    '--no-cli',
  ])

  expectDesktopInstalled(result)
  expect(existsSync(join(result.home, 'cli-install-ran'))).toBe(false)
})
