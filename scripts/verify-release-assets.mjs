#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { isUtf8 } from 'node:buffer'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { createReadStream, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { isDirectExecution } from './is-direct-execution.mjs'

export const REQUIRED_PLATFORMS = [
  'darwin-aarch64',
  'darwin-x86_64',
  'linux-x86_64',
  'windows-x86_64',
]

function fail(message) {
  console.error(`❌ ${message}`)
}

function decodeBase64(value) {
  if (typeof value !== 'string') return null
  const bytes = Buffer.from(value, 'base64')
  return bytes.toString('base64') === value ? bytes : null
}

function decodeMinisignLines(value) {
  const bytes = decodeBase64(value)
  return bytes && isUtf8(bytes) ? bytes.toString('utf8').split(/\r?\n/) : []
}

// Tauri wraps the Minisign text format in a second layer of base64.
// https://jedisct1.github.io/minisign/#signature-format
export function parseUpdaterPublicKey(pubkey) {
  const [, body] = decodeMinisignLines(pubkey)
  const bytes = decodeBase64(body)
  if (bytes?.length !== 42 || bytes.toString('latin1', 0, 2) !== 'Ed') {
    throw new Error('src-tauri/tauri.conf.json plugins.updater.pubkey is not a Minisign public key')
  }

  const keyId = bytes.subarray(2, 10)
  const x = bytes.subarray(10).toString('base64url')
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' })
  return { keyId, key }
}

async function hashFile(file, algorithm) {
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest()
}

async function verifyUpdaterSignature(file, encodedSignature, { key, keyId }) {
  const [, body, comment, global] = decodeMinisignLines(encodedSignature)
  const bytes = decodeBase64(body)
  const globalSignature = decodeBase64(global)
  const commentPrefix = 'trusted comment: '
  if (
    bytes?.length !== 74 ||
    globalSignature?.length !== 64 ||
    !comment?.startsWith(commentPrefix) ||
    !keyId.equals(bytes.subarray(2, 10))
  ) {
    return false
  }

  const algorithm = bytes.toString('latin1', 0, 2)
  if (algorithm !== 'ED' && algorithm !== 'Ed') return false
  const signature = bytes.subarray(10)
  const trustedComment = Buffer.from(comment.slice(commentPrefix.length))
  if (!verify(null, Buffer.concat([signature, trustedComment]), key, globalSignature)) return false

  const payload = algorithm === 'ED' ? await hashFile(file, 'blake2b512') : readFileSync(file)
  return verify(null, payload, key, signature)
}

export function normalizeReleaseVersion(tagOrVersion) {
  const value = String(tagOrVersion ?? '').trim()
  if (!value) {
    throw new Error('Release tag/version is required')
  }

  return value.startsWith('v') ? value.slice(1) : value
}

function asAssetNameSet(assetNames) {
  return new Set(
    (assetNames ?? [])
      .map((asset) => (typeof asset === 'string' ? asset : asset?.name))
      .filter(Boolean)
  )
}

export function parseReleaseAssetUrl(url, { repo, tag }) {
  if (typeof url !== 'string' || url.trim() === '') {
    return { error: 'Asset URL is empty' }
  }

  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return { error: `Asset URL is invalid: ${url}` }
  }

  if (parsed.protocol !== 'https:') {
    return { error: `Asset URL must use HTTPS: ${url}` }
  }

  if (parsed.username || parsed.password) {
    return { error: `Asset URL must not include credentials: ${url}` }
  }

  if (parsed.origin.toLowerCase() !== 'https://github.com') {
    return { error: `Asset URL must be on github.com for ${repo}: ${url}` }
  }

  const expectedPathPrefix = `/${repo}/releases/download/${tag}/`
  if (!parsed.pathname.toLowerCase().startsWith(expectedPathPrefix.toLowerCase())) {
    return { error: `Asset URL must point at ${repo} tag ${tag}: ${url}` }
  }

  let filename
  try {
    filename = decodeURIComponent(parsed.pathname.slice(expectedPathPrefix.length))
  } catch {
    return { error: `Asset URL has an invalid filename: ${url}` }
  }

  if (
    !filename ||
    filename.includes('/') ||
    filename.includes('\\') ||
    filename === '.' ||
    filename === '..'
  ) {
    return { error: `Asset URL must point at an uploaded release file for ${tag}: ${url}` }
  }

  return { filename }
}

function validatePlatformEntry(platform, entry, { repo, tag, assetNames }) {
  const errors = []
  const label = `latest.json platforms.${platform}`

  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return [`${label} must be an object with signature and url`]
  }

  const signature = typeof entry.signature === 'string' ? entry.signature.trim() : ''
  if (!signature) {
    errors.push(`${label} is missing a non-empty signature`)
  }

  const parsedUrl = parseReleaseAssetUrl(entry.url, { repo, tag })
  if (parsedUrl.error) {
    errors.push(`${label} ${parsedUrl.error}`)
    return errors
  }

  if (!assetNames.has(parsedUrl.filename)) {
    errors.push(`${label} URL points at missing uploaded asset: ${parsedUrl.filename}`)
  }

  if (!assetNames.has(`${parsedUrl.filename}.sig`)) {
    errors.push(`${label} is missing uploaded signature asset: ${parsedUrl.filename}.sig`)
  }

  return errors
}

export function validateReleaseAssets({ tag, repo, isDraft, assetNames, manifest } = {}) {
  const errors = []

  if (!tag || !String(tag).trim()) {
    errors.push('Release tag is required')
  }

  if (!repo || !String(repo).trim()) {
    errors.push('GitHub repository is required')
  }

  if (isDraft !== true) {
    errors.push('Release is already published before finalization step.')
  }

  if (!String(tag ?? '').trim() || !String(repo ?? '').trim()) {
    return { errors }
  }

  const version = normalizeReleaseVersion(tag)
  const names = asAssetNameSet(assetNames)
  const sourceAsset = `shikin-cli-source-${tag}.tar.gz`
  const requiredAssets = ['latest.json', sourceAsset, `${sourceAsset}.sha256`]
  const missingAssets = requiredAssets.filter((name) => !names.has(name)).sort()

  if (missingAssets.length > 0) {
    errors.push(`Missing expected release assets before publish: ${missingAssets.join(', ')}`)
  }

  if (manifest == null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    if (names.has('latest.json')) {
      errors.push('latest.json is present but could not be read as JSON')
    }
    return { errors }
  }

  if (manifest.version !== version) {
    errors.push(`latest.json version "${manifest.version}" does not match tag version "${version}"`)
  }

  const platforms = manifest.platforms
  if (!platforms || typeof platforms !== 'object' || Array.isArray(platforms)) {
    errors.push('latest.json is missing platforms')
    return { errors }
  }

  for (const platform of REQUIRED_PLATFORMS) {
    if (!Object.hasOwn(platforms, platform)) {
      errors.push(`latest.json is missing required platform: ${platform}`)
    }
  }

  for (const [platform, entry] of Object.entries(platforms)) {
    errors.push(...validatePlatformEntry(platform, entry, { repo, tag, assetNames: names }))
  }

  return { errors }
}

export async function verifyDraftRelease(release, { pubkey, downloadDir, downloadAssets }) {
  const { errors } = validateReleaseAssets(release)
  if (errors.length > 0) return { errors }

  const { tag, repo, manifest } = release
  const publicKey = parseUpdaterPublicKey(pubkey)
  const sourceAsset = `shikin-cli-source-${tag}.tar.gz`
  const checksumAsset = `${sourceAsset}.sha256`
  const updaterAssets = new Map()
  for (const [platform, entry] of Object.entries(manifest.platforms)) {
    const { filename } = parseReleaseAssetUrl(entry.url, { repo, tag })
    const entries = updaterAssets.get(filename) ?? []
    entries.push([platform, entry.signature])
    updaterAssets.set(filename, entries)
  }
  await downloadAssets([
    sourceAsset,
    checksumAsset,
    ...Array.from(updaterAssets.keys(), (name) => [name, `${name}.sig`]).flat(),
  ])

  for (const [filename, entries] of updaterAssets) {
    const signatureAsset = `${filename}.sig`
    const signature = readFileSync(path.join(downloadDir, signatureAsset), 'utf8')
    for (const [platform, manifestSignature] of entries) {
      if (manifestSignature !== signature) {
        errors.push(`latest.json platforms.${platform} signature does not match ${signatureAsset}`)
      }
    }
    if (!(await verifyUpdaterSignature(path.join(downloadDir, filename), signature, publicKey))) {
      errors.push(`Invalid updater signature for ${filename}`)
    }
  }

  const checksum = readFileSync(path.join(downloadDir, checksumAsset), 'utf8')
  const match = /^([0-9a-f]{64}) [ *](.+)\r?\n?$/i.exec(checksum)
  if (match?.[2] !== sourceAsset) {
    errors.push(`Invalid SHA-256 checksum file: ${checksumAsset}`)
  } else {
    const actual = (await hashFile(path.join(downloadDir, sourceAsset), 'sha256')).toString('hex')
    if (actual !== match[1].toLowerCase()) {
      errors.push(`SHA-256 checksum does not match ${sourceAsset}`)
    }
  }

  return { errors }
}

async function main() {
  const tag = process.env.GITHUB_REF_NAME
  const repo = process.env.GITHUB_REPOSITORY

  if (!tag || !repo) {
    throw new Error('GITHUB_REF_NAME and GITHUB_REPOSITORY are required')
  }

  const downloadDir = mkdtempSync(path.join(tmpdir(), 'shikin-verify-release-'))
  function downloadAssets(names) {
    // gh --pattern takes a glob, not a literal asset name.
    const patterns = names.flatMap((name) => ['--pattern', name.replace(/[*?[]/g, '[$&]')])
    execFileSync('gh', [
      'release',
      'download',
      tag,
      '--repo',
      repo,
      '--dir',
      downloadDir,
      ...patterns,
    ])
  }

  try {
    const release = JSON.parse(
      execFileSync('gh', ['release', 'view', tag, '--repo', repo, '--json', 'isDraft,assets'], {
        encoding: 'utf8',
      })
    )
    const assetNames = (release.assets ?? []).map((asset) => asset.name)
    let manifest = null

    if (assetNames.includes('latest.json')) {
      downloadAssets(['latest.json'])
      try {
        manifest = JSON.parse(readFileSync(path.join(downloadDir, 'latest.json'), 'utf8'))
      } catch {
        manifest = null
      }
    }

    const tauriConfig = JSON.parse(
      readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8')
    )
    const { errors } = await verifyDraftRelease(
      { tag, repo, isDraft: release.isDraft, assetNames, manifest },
      { pubkey: tauriConfig.plugins?.updater?.pubkey, downloadDir, downloadAssets }
    )

    if (errors.length > 0) {
      for (const error of errors) {
        fail(error)
      }
      process.exitCode = 1
      return
    }

    console.log('Draft release metadata, updater signatures, and CLI source checksum passed.')
  } finally {
    rmSync(downloadDir, { recursive: true, force: true })
  }
}

if (isDirectExecution(import.meta.url)) {
  main().catch((error) => {
    fail(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
