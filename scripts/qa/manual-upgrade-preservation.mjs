#!/usr/bin/env node
/**
 * manual-upgrade-preservation.mjs — prove that a manual app-bundle replacement
 * (1.1.24 → 1.1.25 style) leaves the user's local VizShows, config, credentials
 * and desktop state byte-for-byte intact.
 *
 * The harness is deliberately paranoid and hermetic:
 *   - every write happens under a fresh mkdtemp workspace: a synthetic HOME,
 *     an Applications-like directory, a synthetic user-data dir and a marker;
 *   - the real `~`, the real `/Applications` and the app bundles are never
 *     written to (the bundles are read-only sources, copied into the workspace);
 *   - representative user data is seeded, hashed (SHA-256 + bytes), the old app
 *     is installed, removed, and the new app installed exactly as a human would
 *     replace a bundle by hand;
 *   - the new app is launched once with the isolated HOME, an explicit
 *     --user-data-dir and the documented --packaged-smoke marker (with a bounded
 *     timeout fallback), then stopped;
 *   - every seeded root is re-hashed, and any byte/hash difference, deletion or
 *     unexpected additional file fails the run.
 *
 * Usage:
 *   node scripts/qa/manual-upgrade-preservation.mjs \
 *     --old-app /path/to/VizMaster-1.1.24.app \
 *     --new-app /path/to/VizMaster-1.1.25.app \
 *     [--old-dmg /path/to/VizMaster-1.1.24.dmg] \
 *     [--new-dmg /path/to/VizMaster-1.1.25.dmg]
 *
 * Options:
 *   --old-app <path>     installed 1.1.24 bundle (a .app, or a directory with one)
 *   --new-app <path>     replacement bundle; required unless --new-dmg is given
 *   --old-dmg <path>     optional old DMG; its bundle version must match --old-app
 *   --new-dmg <path>     optional new DMG; its bundle is the replacement actually copied
 *                        (when both --new-app and --new-dmg are given the versions must match)
 *   --timeout-ms <n>     bounded launch wait for the readiness marker (default 60000)
 *   --keep               keep the isolated workspace and print its path
 *   -h, --help           print this help
 *
 * Exit codes: 0 preserved + launch passed, 1 any failure, 2 usage error.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

export const PACKAGED_SMOKE_FLAG = '--packaged-smoke='
export const PACKAGED_SMOKE_READY_EVENT = 'vclaw-packaged-smoke-ready'
export const DEFAULT_LAUNCH_TIMEOUT_MS = 60_000
export const WORKSPACE_PREFIX = 'vizmaster-manual-upgrade-'
/** Deterministic build id the seeded VizShow lives under. */
export const SEEDED_BUILD_ID = 'manual-upgrade-fixture'
const MAX_LOG_BYTES = 64 * 1024
const STOP_GRACE_MS = 5_000

/**
 * @typedef {Object} FileFingerprint
 * @property {string} path
 * @property {string} sha256
 * @property {number} bytes
 */

/**
 * @typedef {Object} BundleMetadata
 * @property {string} path real app bundle path
 * @property {string} version CFBundleShortVersionString
 * @property {string} bundleId CFBundleIdentifier
 * @property {string} executable Contents/MacOS/<CFBundleExecutable>
 */

/**
 * @typedef {Object} Failure
 * @property {string} kind
 * @property {string} message
 * @property {string} [path]
 * @property {string} [expected]
 * @property {string} [actual]
 */

// ── CLI ───────────────────────────────────────────────────────────────────────

export function usage() {
  return `Manual app-bundle upgrade preservation check

Usage:
  node scripts/qa/manual-upgrade-preservation.mjs --old-app <path> --new-app <path> [options]

Options:
  --old-app <path>     installed old bundle (.app or directory containing one)
  --new-app <path>     replacement bundle (.app or directory containing one)
  --old-dmg <path>     optional old DMG; its version must match --old-app
  --new-dmg <path>     optional new DMG; its bundle is copied instead of --new-app
  --timeout-ms <n>     bounded readiness-marker wait (default ${DEFAULT_LAUNCH_TIMEOUT_MS})
  --keep               keep the isolated workspace
  -h, --help           print this help`
}

/** @param {readonly string[]} argv */
export function parseArguments(argv) {
  const options = {
    oldApp: '',
    newApp: '',
    oldDmg: '',
    newDmg: '',
    timeoutMs: DEFAULT_LAUNCH_TIMEOUT_MS,
    keep: false,
    help: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '-h' || argument === '--help') {
      options.help = true
      continue
    }
    if (argument === '--keep') {
      options.keep = true
      continue
    }
    const equals = argument.indexOf('=')
    const name = equals === -1 ? argument : argument.slice(0, equals)
    const inlineValue = equals === -1 ? undefined : argument.slice(equals + 1)
    const takeValue = () => {
      if (inlineValue !== undefined) return inlineValue
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('--')) throw new Error(`${name} requires a value`)
      index += 1
      return value
    }
    switch (name) {
      case '--old-app':
        options.oldApp = takeValue()
        break
      case '--new-app':
        options.newApp = takeValue()
        break
      case '--old-dmg':
        options.oldDmg = takeValue()
        break
      case '--new-dmg':
        options.newDmg = takeValue()
        break
      case '--timeout-ms': {
        const raw = takeValue()
        const parsed = Number(raw)
        if (!Number.isFinite(parsed) || parsed <= 0) throw new Error('--timeout-ms must be a positive integer')
        options.timeoutMs = Math.trunc(parsed)
        break
      }
      default:
        throw new Error(`unknown argument: ${argument}`)
    }
  }
  if (!options.help) {
    if (!options.oldApp) throw new Error('--old-app is required')
    if (!options.newApp && !options.newDmg) throw new Error('--new-app or --new-dmg is required')
  }
  return options
}

// ── Hashing and fingerprints ─────────────────────────────────────────────────

/** @param {string} path */
export function hashFile(path) {
  const buffer = readFileSync(path)
  return { sha256: createHash('sha256').update(buffer).digest('hex'), bytes: buffer.length }
}

/** @param {string} root */
function walkFiles(root) {
  /** @type {string[]} */
  const files = []
  const stack = [root]
  while (stack.length > 0) {
    const directory = stack.pop()
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) stack.push(path)
      else files.push(path)
    }
  }
  return files.sort()
}

/**
 * Hash every file under the given roots. Symlinks are fingerprinted by their
 * link text (the seeded data contains none; a swapped symlink is still a change).
 * @param {readonly string[]} roots
 * @returns {FileFingerprint[]}
 */
export function snapshotRoots(roots) {
  /** @type {FileFingerprint[]} */
  const fingerprints = []
  for (const root of roots) {
    if (!existsSync(root)) continue
    const stat = lstatSync(root)
    const files = stat.isDirectory() ? walkFiles(root) : [root]
    for (const path of files) {
      const entry = lstatSync(path)
      if (entry.isSymbolicLink()) {
        const target = readlinkSync(path)
        fingerprints.push({
          path,
          sha256: createHash('sha256').update(target).digest('hex'),
          bytes: Buffer.byteLength(target),
        })
        continue
      }
      const { sha256, bytes } = hashFile(path)
      fingerprints.push({ path, sha256, bytes })
    }
  }
  fingerprints.sort((left, right) => left.path.localeCompare(right.path))
  return fingerprints
}

/**
 * Compare the current tree against the seed manifest. ANY content change,
 * deletion, or new file inside a seeded root is a failure: the upgrade must not
 * touch local user data at all.
 * @param {readonly FileFingerprint[]} expected
 * @param {readonly string[]} roots
 * @returns {Failure[]}
 */
export function compareSnapshot(expected, roots) {
  /** @type {Failure[]} */
  const failures = []
  const expectedByPath = new Map(expected.map((entry) => /** @type {[string, FileFingerprint]} */ ([entry.path, entry])))
  for (const entry of expected) {
    if (!existsSync(entry.path)) {
      failures.push({
        kind: 'deleted',
        path: entry.path,
        expected: entry.sha256,
        message: `seeded file was DELETED: ${entry.path}`,
      })
      continue
    }
    const actual = hashFile(entry.path)
    if (actual.sha256 !== entry.sha256 || actual.bytes !== entry.bytes) {
      failures.push({
        kind: 'changed',
        path: entry.path,
        expected: `${entry.sha256} (${entry.bytes} bytes)`,
        actual: `${actual.sha256} (${actual.bytes} bytes)`,
        message: `seeded file CHANGED: ${entry.path}`,
      })
    }
  }
  for (const actual of snapshotRoots(roots)) {
    if (!expectedByPath.has(actual.path)) {
      failures.push({
        kind: 'added',
        path: actual.path,
        actual: actual.sha256,
        message: `unexpected file ADDED under seeded data: ${actual.path}`,
      })
    }
  }
  return failures
}

// ── Seeding ──────────────────────────────────────────────────────────────────

/**
 * Representative user data for a real install. Every value is synthetic: no
 * real credentials, seeds or identity keys are ever read or written.
 * @param {string} home isolated HOME
 */
export function seedUserData(home) {
  const vizmaster = join(home, '.vizmaster')
  const buildDir = join(vizmaster, 'vizshow', SEEDED_BUILD_ID)
  const configDir = join(vizmaster, 'config')
  const legacyVclaw = join(home, '.config', 'vclaw')
  const appSupport = join(home, 'Library', 'Application Support', 'vizmaster')

  const buildJson = {
    id: SEEDED_BUILD_ID,
    status: 'done',
    entry: 'index.html',
    prompt: 'Pinned local VizShow that a manual app replacement must not touch',
    createdAt: '2026-12-09T00:00:00.000Z',
    intent: {
      tutorialId: 'manual-upgrade-preservation',
      kind: 'three',
      params: { camera: 'orbit', background: '#0b0f14' },
    },
  }
  const indexHtml = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Preservation fixture</title></head>
<body><main id="scene" data-fixture="manual-upgrade-preservation">immutable local show</main></body>
</html>
`
  const humanJson = {
    identity: {
      handle: 'manual-upgrade-fixture',
      display_name: 'Manual Upgrade Fixture',
      tenant: 'fixture',
    },
    public_key: 'U_SYNTHETIC_MANUAL_UPGRADE_FIXTURE',
    created_at: '2026-12-09T00:00:00.000Z',
  }
  const credentialsJson = {
    agent_nkey: 'U_SYNTHETIC_MANUAL_UPGRADE_FIXTURE',
    public_key: 'U_SYNTHETIC_MANUAL_UPGRADE_FIXTURE',
    name: 'manual-upgrade-fixture',
    created_at: '2026-12-09T00:00:00.000Z',
    steward: 'local',
  }
  const legacyCredentialsJson = {
    public_key: 'U_SYNTHETIC_LEGACY_MANUAL_UPGRADE_FIXTURE',
    created_at: '2026-12-08T00:00:00.000Z',
    name: 'manual-upgrade-legacy-fixture',
  }
  const desktopState = {
    version: 1,
    projects: [],
    settings: { fixture: 'manual-upgrade-preservation' },
    archivedSessions: [],
    removedSessions: [],
    dismissedProjectPaths: [],
    schedules: [],
  }
  const signingKey = 'synthetic-manual-upgrade-signing-key-not-a-secret'

  /** @type {Array<[string, string]>} */
  const files = [
    [join(buildDir, 'BUILD.json'), `${JSON.stringify(buildJson, null, 2)}\n`],
    [join(buildDir, 'index.html'), indexHtml],
    [join(configDir, 'human.json'), `${JSON.stringify(humanJson, null, 2)}\n`],
    [join(configDir, 'credentials.json'), `${JSON.stringify(credentialsJson, null, 2)}\n`],
    [join(legacyVclaw, 'credentials.json'), `${JSON.stringify(legacyCredentialsJson, null, 2)}\n`],
    [join(appSupport, 'prime-work-state-v4.json'), `${JSON.stringify(desktopState, null, 2)}\n`],
    [join(appSupport, 'agent-message-signing.key'), `${signingKey}\n`],
  ]
  for (const [path, body] of files) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, body, { encoding: 'utf8', mode: 0o600 })
  }

  return {
    home,
    buildDir,
    configDir,
    legacyVclaw,
    appSupport,
    roots: [buildDir, configDir, legacyVclaw, appSupport],
    files,
    manifest: snapshotRoots([buildDir, configDir, legacyVclaw, appSupport]),
  }
}

// ── Bundle metadata, copying and DMGs ────────────────────────────────────────

/** @param {string} infoPlist */
function readInfoPlist(infoPlist) {
  const converted = spawnSync('plutil', ['-convert', 'json', '-o', '-', infoPlist], { encoding: 'utf8' })
  if (converted.status === 0 && converted.stdout.trim()) return JSON.parse(converted.stdout)
  // XML plists are readable even when plutil is unavailable (e.g. a test host).
  const xml = readFileSync(infoPlist, 'utf8')
  /** @param {string} key */
  const stringValue = (key) => {
    const match = xml.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`))
    return match ? match[1] : undefined
  }
  const fallback = {
    CFBundleShortVersionString: stringValue('CFBundleShortVersionString'),
    CFBundleIdentifier: stringValue('CFBundleIdentifier'),
    CFBundleExecutable: stringValue('CFBundleExecutable'),
  }
  if (!fallback.CFBundleShortVersionString) throw new Error(`${infoPlist}: could not read CFBundleShortVersionString`)
  return fallback
}

/**
 * @param {string} appPath
 * @returns {BundleMetadata}
 */
export function readBundleMetadata(appPath) {
  if (!appPath.endsWith('.app')) throw new Error(`not an .app bundle: ${appPath}`)
  const realPath = realpathSync(appPath)
  const infoPlist = join(realPath, 'Contents', 'Info.plist')
  if (!existsSync(infoPlist)) throw new Error(`bundle has no Contents/Info.plist: ${realPath}`)
  const plist = readInfoPlist(infoPlist)
  const version = typeof plist.CFBundleShortVersionString === 'string' ? plist.CFBundleShortVersionString.trim() : ''
  if (!version) throw new Error(`${infoPlist}: missing CFBundleShortVersionString`)
  const bundleId = typeof plist.CFBundleIdentifier === 'string' ? plist.CFBundleIdentifier.trim() : ''
  const executableName = typeof plist.CFBundleExecutable === 'string' && plist.CFBundleExecutable.trim()
    ? plist.CFBundleExecutable.trim()
    : basename(realPath, '.app')
  const executable = join(realPath, 'Contents', 'MacOS', executableName)
  if (!existsSync(executable)) throw new Error(`bundle executable missing: ${executable}`)
  return { path: realPath, version, bundleId, executable }
}

/** @param {string} root */
export function findSingleApp(root) {
  /** @type {string[]} */
  const apps = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.endsWith('.app')) apps.push(join(root, entry.name))
  }
  if (apps.length !== 1) throw new Error(`expected exactly one .app under ${root}, found ${apps.length}`)
  return apps[0]
}

/**
 * Accept either a bundle path or a directory holding exactly one bundle.
 * @param {string} input
 */
export function resolveAppBundle(input) {
  const absolute = resolve(input)
  if (!existsSync(absolute)) throw new Error(`app bundle path does not exist: ${absolute}`)
  if (absolute.endsWith('.app')) return realpathSync(absolute)
  return findSingleApp(absolute)
}

/**
 * A faithful bundle copy: symlinks stay symlinks with their original link
 * text, which is what Electron framework helpers require.
 * @param {string} source
 * @param {string} destination
 */
export function copyAppBundle(source, destination) {
  if (!source.endsWith('.app')) throw new Error(`source is not an .app bundle: ${source}`)
  rmSync(destination, { recursive: true, force: true })
  mkdirSync(dirname(destination), { recursive: true })
  cpSync(source, destination, { recursive: true, dereference: false, verbatimSymlinks: true })
  if (!existsSync(join(destination, 'Contents', 'Info.plist'))) {
    throw new Error(`copied bundle is incomplete (no Contents/Info.plist): ${destination}`)
  }
}

/**
 * Mount a read-only DMG at a workspace mount point. The caller owns detach.
 * @param {string} dmgPath
 * @param {string} mountPoint
 * @returns {{ mountPoint: string, detach: () => void }}
 */
export function mountDmg(dmgPath, mountPoint) {
  if (!existsSync(dmgPath)) throw new Error(`DMG does not exist: ${dmgPath}`)
  mkdirSync(mountPoint, { recursive: true })
  const attached = spawnSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-noverify', '-mountpoint', mountPoint, dmgPath], {
    encoding: 'utf8',
  })
  if (attached.status !== 0) {
    throw new Error(`hdiutil attach failed for ${dmgPath}: ${(attached.stderr || attached.stdout || '').trim()}`)
  }
  let detached = false
  return {
    mountPoint,
    detach: () => {
      if (detached) return
      detached = true
      const result = spawnSync('hdiutil', ['detach', mountPoint], { encoding: 'utf8' })
      if (result.status !== 0) {
        const forced = spawnSync('hdiutil', ['detach', '-force', mountPoint], { encoding: 'utf8' })
        if (forced.status !== 0) throw new Error(`hdiutil detach failed for ${mountPoint}: ${(result.stderr || forced.stderr || '').trim()}`)
      }
    },
  }
}

/** Numeric version comparison; accepts an optional suffix build tag. */
export function compareVersions(left, right) {
  const parse = (value) => {
    const match = value.match(/^(\d+)\.(\d+)\.(\d+)/)
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
  }
  const a = parse(left)
  const b = parse(right)
  if (!a || !b) return left === right ? 0 : left.localeCompare(right)
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index]
  }
  return 0
}

// ── Isolation guards ─────────────────────────────────────────────────────────

/** @param {string} parent @param {string} child */
function isInside(parent, child) {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !rel.startsWith(sep))
}

/**
 * Refuse any workspace/seed path that is the real home, lies inside the real
 * home, or resolves inside either app bundle being tested.
 * @param {string} workspace
 * @param {readonly string[]} seedRoots
 * @param {readonly string[]} bundles
 */
export function assertIsolatedPaths(workspace, seedRoots, bundles) {
  const realWorkspace = realpathSync(workspace)
  const realTmp = realpathSync(tmpdir())
  const realHome = realpathSync(homedir())
  if (!isInside(realTmp, realWorkspace)) throw new Error(`workspace is outside ${realTmp}: ${realWorkspace}`)
  if (realHome === realWorkspace || isInside(realHome, realWorkspace)) {
    throw new Error(`workspace must not be the real home or inside it: ${realWorkspace}`)
  }
  const realBundles = bundles.filter(Boolean).map((bundle) => realpathSync(bundle))
  const candidates = [realWorkspace, ...seedRoots.map((root) => (existsSync(root) ? realpathSync(root) : resolve(root)))]
  for (const candidate of candidates) {
    if (realHome === candidate || isInside(realHome, candidate)) {
      throw new Error(`refusing to touch a path inside the real home: ${candidate}`)
    }
    for (const bundle of realBundles) {
      if (isInside(bundle, candidate)) throw new Error(`user-data path resolves inside an app bundle: ${candidate} (${bundle})`)
    }
  }
  return realWorkspace
}

// ── Launch ───────────────────────────────────────────────────────────────────

/** @param {unknown[]} chunks */
function boundedLog(chunks) {
  let text = chunks.join('')
  if (Buffer.byteLength(text, 'utf8') <= MAX_LOG_BYTES) return text
  const buffer = Buffer.from(text, 'utf8')
  text = buffer.subarray(buffer.length - MAX_LOG_BYTES).toString('utf8')
  while (text.length > 0 && Buffer.byteLength(text, 'utf8') > MAX_LOG_BYTES) text = text.slice(1)
  return text
}

/** @param {import('node:child_process').ChildProcess} child @param {NodeJS.Signals} signal */
function signalTree(child, signal) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  try {
    if (process.platform === 'win32') child.kill(signal)
    else process.kill(-child.pid, signal)
  } catch {
    try {
      child.kill(signal)
    } catch {
      /* already gone */
    }
  }
}

/** @param {import('node:child_process').ChildProcess} child @param {number} timeoutMs */
function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true)
  return new Promise((resolvePromise) => {
    const timer = setTimeout(() => resolvePromise(false), timeoutMs)
    child.once('exit', () => {
      clearTimeout(timer)
      resolvePromise(true)
    })
  })
}

async function stopProcessTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  signalTree(child, 'SIGTERM')
  const exited = await waitForExit(child, STOP_GRACE_MS)
  if (!exited) {
    signalTree(child, 'SIGKILL')
    await waitForExit(child, STOP_GRACE_MS)
  }
}

/** @param {string} markerPath */
function readMarker(markerPath) {
  const raw = readFileSync(markerPath, 'utf8')
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`readiness marker is not valid JSON: ${markerPath}`)
  }
  if (!parsed || typeof parsed !== 'object' || parsed.event !== PACKAGED_SMOKE_READY_EVENT) {
    throw new Error(`readiness marker reported an unexpected event: ${String(parsed?.event)}`)
  }
  return parsed
}

/**
 * Launch the installed bundle exactly once with the isolated HOME, the explicit
 * user-data dir and the packaged-smoke marker. The marker is preferred; if the
 * bounded deadline expires while the process is alive, the run records the
 * timeout fallback, stops the app and continues to the preservation check.
 *
 * @param {Object} input
 * @param {string} input.appPath installed new bundle
 * @param {string} input.home isolated HOME
 * @param {string} input.userDataDir isolated Chromium user-data dir
 * @param {string} input.markerPath readiness marker path
 * @param {string} input.logPath captured stdout/stderr
 * @param {number} input.timeoutMs
 */
export async function launchInstalledApp({ appPath, home, userDataDir, markerPath, logPath, timeoutMs }) {
  const metadata = readBundleMetadata(appPath)
  rmSync(markerPath, { force: true })
  mkdirSync(userDataDir, { recursive: true })
  /** @type {string[]} */
  const chunks = []
  const startedAt = Date.now()
  const child = spawn(metadata.executable, [`${PACKAGED_SMOKE_FLAG}${markerPath}`, `--user-data-dir=${userDataDir}`], {
    cwd: appPath,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HOME: home, ELECTRON_ENABLE_LOGGING: '1' },
  })
  child.stdout?.on('data', (chunk) => {
    chunks.push(String(chunk))
    if (chunks.length > 512) chunks.splice(0, chunks.length - 512)
  })
  child.stderr?.on('data', (chunk) => {
    chunks.push(String(chunk))
    if (chunks.length > 512) chunks.splice(0, chunks.length - 512)
  })
  let spawnError = null
  child.once('error', (error) => {
    spawnError = error
  })

  let marker = null
  let markerError = null
  let timedOut = false
  let exitedEarly = false
  while (Date.now() - startedAt <= timeoutMs) {
    if (existsSync(markerPath) && statSync(markerPath).size > 0) {
      try {
        marker = readMarker(markerPath)
      } catch (error) {
        markerError = error instanceof Error ? error.message : String(error)
      }
      break
    }
    if (spawnError) break
    if (child.exitCode !== null || child.signalCode !== null) {
      exitedEarly = true
      break
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100))
  }
  if (!marker && !markerError && !spawnError && !exitedEarly && child.exitCode === null && child.signalCode === null) timedOut = true

  await stopProcessTree(child)
  const durationMs = Date.now() - startedAt
  try {
    mkdirSync(dirname(logPath), { recursive: true })
    writeFileSync(logPath, boundedLog(chunks), 'utf8')
  } catch {
    /* diagnostics are best-effort; the preservation verdict never depends on the log */
  }
  return {
    metadata,
    marker,
    markerError,
    timedOut,
    exitedEarly,
    spawnError: spawnError ? String(spawnError.message ?? spawnError) : null,
    exitCode: child.exitCode,
    signal: child.signalCode,
    durationMs,
    diagnostics: boundedLog(chunks),
  }
}

// ── Orchestration ────────────────────────────────────────────────────────────

/**
 * @typedef {Object} RunOptions
 * @property {string} oldApp
 * @property {string} newApp
 * @property {string} [oldDmg]
 * @property {string} [newDmg]
 * @property {number} timeoutMs
 * @property {boolean} keep
 */

/**
 * @param {RunOptions} options
 */
export async function runManualUpgradePreservation(options) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), WORKSPACE_PREFIX)))
  const home = join(workspace, 'home')
  const applications = join(workspace, 'Applications')
  const userDataDir = join(workspace, 'ud')
  const markerPath = join(workspace, 'ready.json')
  const logPath = join(workspace, 'launch.log')
  const installedApp = join(applications, 'VizMaster.app')
  const seeded = seedUserData(home)
  mkdirSync(applications, { recursive: true })

  /** @type {Failure[]} */
  const failures = []
  /** @type {BundleMetadata | null} */
  let oldMetadata = null
  /** @type {BundleMetadata | null} */
  let newMetadata = null
  let installRecord = null
  /** @type {Awaited<ReturnType<typeof launchInstalledApp>> | null} */
  let launch = null
  let newDmgMount = null
  let oldDmgMount = null
  let oldSource = ''
  let newSource = ''

  try {
    oldSource = resolveAppBundle(options.oldApp)
    oldMetadata = readBundleMetadata(oldSource)
    if (options.newDmg || options.newApp) {
      const dmgPath = options.newDmg || ''
      const appPath = options.newApp || ''
      if (dmgPath) {
        newDmgMount = mountDmg(dmgPath, join(workspace, 'dmg-new'))
        newSource = resolveAppBundle(findSingleApp(newDmgMount.mountPoint))
      } else {
        newSource = resolveAppBundle(appPath)
      }
      newMetadata = readBundleMetadata(newSource)
      if (dmgPath && appPath) {
        const appMetadata = readBundleMetadata(resolveAppBundle(appPath))
        if (appMetadata.version !== newMetadata.version) {
          throw new Error(`--new-app version ${appMetadata.version} does not match --new-dmg version ${newMetadata.version}`)
        }
      }
    }
    if (options.oldDmg) {
      oldDmgMount = mountDmg(options.oldDmg, join(workspace, 'dmg-old'))
      const dmgMetadata = readBundleMetadata(resolveAppBundle(findSingleApp(oldDmgMount.mountPoint)))
      if (dmgMetadata.version !== oldMetadata.version) {
        throw new Error(`--old-dmg version ${dmgMetadata.version} does not match --old-app version ${oldMetadata.version}`)
      }
    }
    if (!newMetadata) throw new Error('no replacement bundle resolved')
    if (oldMetadata.bundleId && newMetadata.bundleId && oldMetadata.bundleId !== newMetadata.bundleId) {
      throw new Error(`bundle identifiers differ: ${oldMetadata.bundleId} → ${newMetadata.bundleId}`)
    }
    if (compareVersions(newMetadata.version, oldMetadata.version) <= 0) {
      throw new Error(`replacement version ${newMetadata.version} is not newer than ${oldMetadata.version}`)
    }

    assertIsolatedPaths(workspace, seeded.roots, [oldSource, newSource])

    // Install the old bundle, then replace it by hand exactly as a user would.
    copyAppBundle(oldSource, installedApp)
    const installedOld = readBundleMetadata(installedApp)
    if (installedOld.version !== oldMetadata.version) {
      throw new Error(`installed old bundle reports ${installedOld.version}, expected ${oldMetadata.version}`)
    }
    rmSync(installedApp, { recursive: true, force: true })
    if (existsSync(installedApp)) throw new Error(`old bundle survived removal: ${installedApp}`)
    copyAppBundle(newSource, installedApp)
    const installedNew = readBundleMetadata(installedApp)
    if (installedNew.version !== newMetadata.version) {
      throw new Error(`installed new bundle reports ${installedNew.version}, expected ${newMetadata.version}`)
    }
    installRecord = {
      applications,
      installedApp,
      removedVersion: installedOld.version,
      installedVersion: installedNew.version,
      sourceApp: newSource,
    }

    launch = await launchInstalledApp({
      appPath: installedApp,
      home,
      userDataDir,
      markerPath,
      logPath,
      timeoutMs: options.timeoutMs,
    })
    if (launch.spawnError) {
      failures.push({ kind: 'launch', message: `launch failed: ${launch.spawnError}` })
    } else if (launch.markerError) {
      failures.push({ kind: 'launch', message: `readiness marker invalid: ${launch.markerError}` })
    } else if (launch.marker) {
      // Ready marker observed: the packaged app booted with the isolated HOME.
      const markerVersion = typeof launch.marker.version === 'string' ? launch.marker.version : ''
      if (markerVersion && markerVersion !== newMetadata.version) {
        failures.push({
          kind: 'launch',
          message: `readiness marker reports version ${markerVersion}, expected the installed ${newMetadata.version}`,
        })
      }
    } else if (launch.timedOut) {
      // Bounded timeout fallback: the app stayed alive but did not report ready.
    } else {
      failures.push({
        kind: 'launch',
        message: `app exited without the packaged-smoke marker (exit ${String(launch.exitCode)}, signal ${String(launch.signal)})`,
      })
    }
  } catch (error) {
    failures.push({ kind: 'setup', message: error instanceof Error ? error.message : String(error) })
  } finally {
    if (newDmgMount) {
      try {
        newDmgMount.detach()
      } catch (error) {
        failures.push({ kind: 'dmg', message: error instanceof Error ? error.message : String(error) })
      }
    }
    if (oldDmgMount) {
      try {
        oldDmgMount.detach()
      } catch (error) {
        failures.push({ kind: 'dmg', message: error instanceof Error ? error.message : String(error) })
      }
    }
  }

  let preservationFailures = []
  try {
    preservationFailures = compareSnapshot(seeded.manifest, seeded.roots)
  } catch (error) {
    preservationFailures.push({ kind: 'snapshot', message: error instanceof Error ? error.message : String(error) })
  }
  failures.push(...preservationFailures)

  const result = {
    ok: failures.length === 0,
    workspace,
    kept: options.keep,
    home,
    applications,
    userDataDir,
    markerPath,
    logPath,
    seeded,
    oldMetadata,
    newMetadata,
    installRecord,
    launch,
    failures,
  }

  if (!options.keep) {
    try {
      rmSync(workspace, { recursive: true, force: true })
    } catch (error) {
      failures.push({ kind: 'cleanup', message: `could not remove workspace: ${error instanceof Error ? error.message : String(error)}` })
      result.ok = false
    }
  }
  return result
}

// ── Report ───────────────────────────────────────────────────────────────────

/** @param {Awaited<ReturnType<typeof runManualUpgradePreservation>>} result */
export function formatReport(result) {
  const lines = []
  lines.push(`MANUAL UPGRADE PRESERVATION: ${result.ok ? 'PASS' : 'FAIL'}`)
  lines.push(`Workspace: ${result.workspace}${result.kept ? '' : ' (removed after run)'}`)
  lines.push(`Isolated HOME: ${result.home}`)
  lines.push(`Isolated Applications: ${result.applications}`)
  lines.push(`Isolated user-data: ${result.userDataDir}`)
  if (result.oldMetadata) {
    lines.push(`Old bundle: ${result.oldMetadata.path}`)
    lines.push(`  version ${result.oldMetadata.version}  bundle-id ${result.oldMetadata.bundleId || '(none)'}`)
  }
  if (result.newMetadata) {
    lines.push(`New bundle: ${result.newMetadata.path}`)
    lines.push(`  version ${result.newMetadata.version}  bundle-id ${result.newMetadata.bundleId || '(none)'}`)
  }
  if (result.installRecord) {
    lines.push(
      `Replacement: removed ${result.installRecord.installedApp} (${result.installRecord.removedVersion}), ` +
        `installed ${result.installRecord.installedVersion} from ${result.installRecord.sourceApp}`,
    )
  } else {
    lines.push('Replacement: NOT COMPLETED')
  }
  if (result.launch) {
    const launch = result.launch
    const readiness = launch.marker
      ? `ready marker (${PACKAGED_SMOKE_READY_EVENT}, version ${String(launch.marker.version ?? 'unknown')}) in ${launch.durationMs}ms`
      : launch.markerError
        ? `INVALID READY MARKER (${launch.markerError})`
        : launch.timedOut
        ? `bounded ${launch.durationMs}ms timeout fallback (app stayed alive; stopped)`
        : `NO READY MARKER (exit ${String(launch.exitCode)}, signal ${String(launch.signal)})`
    lines.push(`Launch: HOME=${result.home} --user-data-dir=${result.userDataDir} --packaged-smoke=${result.markerPath}`)
    lines.push(`  ${readiness}`)
    if (launch.diagnostics.trim()) {
      const tail = launch.diagnostics.trim().split('\n').slice(-5).join('\n    ')
      lines.push(`  launch log tail:\n    ${tail}`)
    }
  } else {
    lines.push('Launch: NOT RUN')
  }
  lines.push(`Seeded files (${result.seeded.manifest.length}, sha256 / bytes):`)
  const changed = new Set(result.failures.filter((failure) => failure.path).map((failure) => failure.path))
  for (const entry of result.seeded.manifest) {
    const status = changed.has(entry.path) ? 'FAILED' : 'UNCHANGED'
    lines.push(`  ${entry.sha256}  ${String(entry.bytes).padStart(8)}  ${entry.path}  ${status}`)
  }
  if (result.failures.length === 0) {
    lines.push(
      `PRESERVATION: PASS — ${result.seeded.manifest.length} seeded files unchanged, no deletion, no addition`,
    )
  } else {
    lines.push(`PRESERVATION: FAIL — ${result.failures.length} problem(s):`)
    for (const failure of result.failures) {
      const expected = failure.expected ? ` expected=${failure.expected}` : ''
      const actual = failure.actual ? ` actual=${failure.actual}` : ''
      lines.push(`  [${failure.kind}] ${failure.message}${expected}${actual}`)
    }
  }
  return `${lines.join('\n')}\n`
}

// ── Entry point ──────────────────────────────────────────────────────────────

async function main() {
  let options
  try {
    options = parseArguments(process.argv.slice(2))
  } catch (error) {
    console.error(`manual-upgrade-preservation: ${error instanceof Error ? error.message : String(error)}`)
    console.error(usage())
    process.exitCode = 2
    return
  }
  if (options.help) {
    console.log(usage())
    return
  }
  if (process.platform !== 'darwin') {
    console.error('manual-upgrade-preservation: this harness checks macOS .app bundles and only runs on macOS')
    process.exitCode = 2
    return
  }
  try {
    const result = await runManualUpgradePreservation(options)
    process.stdout.write(formatReport(result))
    if (!result.ok) process.exitCode = 1
  } catch (error) {
    console.error(`manual-upgrade-preservation: FATAL ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (invokedDirectly) {
  await main()
}
