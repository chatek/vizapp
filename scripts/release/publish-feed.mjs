#!/usr/bin/env node
/**
 * Publish the electron-updater feeds for a released version.
 *
 * WHY A SEPARATE STEP (measured 2026-11-30): the app bakes `build.publish.url` into
 * `app-update.yml` and polls `<url>/latest.yml` (win) / `latest-mac.yml` (mac). Those URLs
 * answered 404 on the legacy host, so no install had ever been offered an update; and the
 * per-arch build output is a single-arch `latest-mac.yml`, so publishing the build directory
 * would strand one architecture. This script copies the referenced artefacts to the feed
 * prefix, computes sha512 (base64) + size by streaming the PUBLIC url (what users download),
 * and writes both feeds with scripts/release/feed.mjs.
 *
 * The CLI wrapper at the bottom is thin; everything else is exported for the test suite.
 *
 * Usage (workstation; R2 creds from .env.d/cf_r2.env):
 *   node scripts/release/publish-feed.mjs --version 1.1.22 \
 *        --public-base https://assets.vizmaster.app --bucket <bucket> --endpoint <host-only> \
 *        --mac-zip VizMaster-1.1.22-vizmaster-arm64.zip --mac-zip VizMaster-1.1.22-vizmaster-x64.zip \
 *        --win-exe VizMaster-1.1.22-vizmaster-win-x64.exe [--release-prefix releases] [--feed-prefix vizmaster-desktop]
 *
 * The artefacts are expected under `<bucket>/<release-prefix>/<name>`; they are copied with
 * copy-object (no re-upload) into `<feed-prefix>/<name>` before the feeds go out.
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildFeed, FEED_NAMES } from './feed.mjs'

/**
 * @param {string[]} argv
 * @returns {{ version?: string, publicBase?: string, bucket?: string, endpoint?: string,
 *   mac: string[], winExe?: string, releasePrefix: string, feedPrefix: string }}
 */
export function parseArgs(argv) {
  const out = { mac: [], releasePrefix: 'releases', feedPrefix: 'vizmaster-desktop' }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    const next = () => {
      i += 1
      if (i >= argv.length) throw new Error(`${a} needs a value`)
      return argv[i]
    }
    if (a === '--version') out.version = next()
    else if (a === '--public-base') out.publicBase = next().replace(/\/+$/, '')
    else if (a === '--bucket') out.bucket = next()
    else if (a === '--endpoint') out.endpoint = next().replace(/^https?:\/\//, '')
    else if (a === '--mac-zip') out.mac.push(next())
    else if (a === '--win-exe') out.winExe = next()
    else if (a === '--release-prefix') out.releasePrefix = next()
    else if (a === '--feed-prefix') out.feedPrefix = next()
    else throw new Error(`unknown argument: ${a}`)
  }
  for (const k of ['version', 'publicBase', 'bucket', 'endpoint']) if (!out[k]) throw new Error(`--${k} is required`)
  if (out.mac.length === 0) throw new Error('at least one --mac-zip is required')
  return out
}

/**
 * @typedef {{ command: string, args: string[], options?: { encoding?: string } }} SpawnCall
 * @typedef {(command: string, args: string[], options?: { encoding?: string }) => { status: number | null, stderr?: string, stdout?: string }} SyncRunner
 */

/**
 * Streams the public artefact URL and returns { sha512 (base64), size } — the bytes users download.
 * @param {string} url
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ sha512: string, size: number }>}
 */
export async function digestOf(url, fetchImpl = fetch) {
  const hash = createHash('sha512')
  const res = await fetchImpl(url)
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`)
  let size = 0
  for await (const chunk of res.body) {
    hash.update(chunk)
    size += chunk.byteLength
  }
  return { sha512: hash.digest('base64'), size }
}

/** @param {{ bucket: string, endpoint: string, feedPrefix: string, releasePrefix?: string }} options */
export function aws(options, argv, runner = /** @type {SyncRunner} */ (spawnSync)) {
  const r = runner('aws', [...argv, '--endpoint-url', `https://${options.endpoint}`], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`aws ${argv[0]} failed: ${(r.stderr || '').trim().slice(0, 400)}`)
}

/** @param {{ bucket: string, endpoint: string, feedPrefix: string, releasePrefix?: string }} options
 *  @param {string} name
 *  @param {SyncRunner} runner */
export function copyArtefact(options, name, runner) {
  aws(
    options,
    [
      's3api',
      'copy-object',
      '--bucket',
      options.bucket,
      '--copy-source',
      `${options.bucket}/${options.releasePrefix}/${name}`,
      '--key',
      `${options.feedPrefix}/${name}`,
      '--metadata-directive',
      'COPY',
    ],
    runner,
  )
}

/** Writes one feed file to a temp dir via the injected writer, then uploads it via the runner.
 *  @param {{ bucket: string, endpoint: string, feedPrefix: string }} options
 *  @param {string} name
 *  @param {string} body
 *  @param {SyncRunner} [runner]
 *  @param {() => { dir: string, cleanup: () => void }} [tempFactory] */
export function uploadFeed(
  options,
  name,
  body,
  runner = spawnSync,
  tempFactory = () => {
    const dir = mkdtempSync(join(tmpdir(), 'feeds.'))
    return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
  },
) {
  const { dir, cleanup } = tempFactory()
  try {
    const path = join(dir, name)
    writeFileSync(path, body)
    aws(options, ['s3api', 'put-object', '--bucket', options.bucket, '--key', `${options.feedPrefix}/${name}`, '--body', path, '--content-type', 'text/yaml', '--cache-control', 'no-cache'], runner)
  } finally {
    cleanup()
  }
}

/**
 * @param {string[]} argv
 * @param {{ runner?: SyncRunner, digestOf?: (url: string) => Promise<{ sha512: string, size: number }>, fetchImpl?: (url: string) => Promise<{ ok: boolean, status: number, text: () => Promise<string> }>, tempFactory?: () => { dir: string, cleanup: () => void } }} [deps]
 * @returns {Promise<{ feeds: string[], macFiles: Array<{ url: string, sha512: string, size: number }>, winFile?: { url: string, sha512: string, size: number } }> }}
 */
export async function runPublish(argv, deps = {}) {
  // parseArgs throws for every missing required field; the cast tells TS what
  // the validation already guarantees (JS has no type narrowing across calls).
  const options = /** @type {{ version: string, publicBase: string, bucket: string, endpoint: string, mac: string[], winExe: string, releasePrefix: string, feedPrefix: string }} */ (parseArgs(argv))
  const digestOfImpl = deps.digestOf ?? digestOf
  const runner = deps.runner ?? spawnSync
  const fetchImpl = deps.fetchImpl ?? fetch
  const feedBase = `${options.publicBase}/${options.feedPrefix}`

  const macFiles = []
  for (const name of options.mac) {
    copyArtefact(options, name, runner)
    const { sha512, size } = await digestOfImpl(`${feedBase}/${name}`)
    macFiles.push({ url: name, sha512, size })
    console.log('mac  ', name, size, sha512.slice(0, 12))
  }
  const feeds = [
    { name: FEED_NAMES.mac, body: buildFeed({ version: options.version, platform: 'mac', files: macFiles }) },
  ]
  let winFile
  if (options.winExe) {
    copyArtefact(options, options.winExe, runner)
    const winDigest = await digestOfImpl(`${feedBase}/${options.winExe}`)
    console.log('win  ', options.winExe, winDigest.size, winDigest.sha512.slice(0, 12))
    winFile = { url: options.winExe, sha512: winDigest.sha512, size: winDigest.size }
    feeds.push({ name: FEED_NAMES.win, body: buildFeed({ version: options.version, platform: 'win', files: [winFile] }) })
  }
  for (const f of feeds) uploadFeed(options, f.name, f.body, runner)

  // Prove the public surface, cache-busted exactly like electron-updater requests it.
  // A mac-only release must not probe or overwrite the Windows feed.
  for (const { name } of feeds) {
    const res = await fetchImpl(`${feedBase}/${name}?noCache=${Date.now()}`)
    const text = await res.text()
    if (!res.ok || !text.includes(`version: ${options.version}`)) throw new Error(`feed ${name} not served correctly (${res.status})`)
    console.log('served', name, res.status)
  }
  return { feeds: feeds.map((f) => f.name), macFiles, winFile }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  runPublish(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
