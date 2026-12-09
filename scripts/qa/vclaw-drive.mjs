#!/usr/bin/env node
/*
 * vclaw-drive.mjs — drive the packaged VizMaster /vclaw panel over CDP.
 *
 * The hardened QA build has Electron fuses that make Playwright's
 * `_electron.launch` hang, so the only automated door is Chromium's Remote
 * Debugging Protocol. This driver launches a disposable packaged instance
 * through scripts/qa/vclaw-panel-launch.sh, connects with `connectOverCDP`,
 * and runs the six handoff probes, writing per-row evidence to a JSON report.
 *
 * It never touches the operator's default profile: the launch helper owns the
 * isolated HOME/user-data-dir rules and this script only passes explicit
 * --app/--profile-dir/--ud-dir/--port values through to it.
 *
 * B2 PER-ROW ISOLATION: every selected probe gets its own fresh launch/stop.
 * The base profile/ud dirs gain a `-row<N>-a<attempt>` suffix and the CDP port
 * is allocated from the supplied --port, so one row's dead window or crash can
 * never fail the next row. A row whose page/browser closes mid-probe is
 * relaunched once in a brand-new isolated instance; the failed attempt and the
 * per-attempt launch.log/lifecycle evidence stay in the report.
 *
 * Usage:
 *   node scripts/qa/vclaw-drive.mjs --app <VizMaster.app> [options]
 *
 * Options:
 *   --app <path>              packaged app bundle (default /Users/chance/Applications/VizMaster.app;
 *                             the run FAILS if the bundle or its VizMaster binary is missing)
 *   --profile-dir <dir>       throwaway HOME passed to the launch helper
 *                             (default /tmp/vizqa-drive-home-<port>)
 *   --ud-dir <dir>            throwaway Chromium user-data-dir
 *                             (default /tmp/vizqa-drive-ud-<port>)
 *   --port <n>                CDP port (default 9560; 14222 is refused by the helper)
 *   --probes <list|all>       comma-separated probe numbers (default 1,2,3,4,5,6
 *                             when --commands is absent; none when --commands is present)
 *   --commands "<a>|<b>"      additionally dispatch panel commands and record their rows
 *   --human-wait <seconds>    how long to wait for the human IdP sign-in + claim approval
 *                             in probes 4/5 (default 0: record the prerequisite and move on)
 *   --listener-timeout <s>    max wait for the loopback listener/panel line (default 60)
 *   --connect-timeout <s>     max wait for the auth URL after clicking Connect (default 60)
 *   --negative-timeout <s>    max wait for a `signin --wait 1` attempt to finish (default 120)
 *   --command-timeout <s>     max wait per extra --commands entry (default 180)
 *   --out <file>              JSON report path (default /tmp/vizqa-drive-report.json)
 *   --shots <dir>             screenshot directory (default /tmp/vizqa-shots)
 *   --no-launch               attach to an existing instance (requires --cdp)
 *   --cdp <url>               existing CDP endpoint, e.g. http://127.0.0.1:9560
 *   --keep                    leave the launched app running (and print the stop command)
 *   -h, --help                print this help
 *
 * The six probes (matrix rows in docs/lanes/2026-12-09-connect-agent-handoff-qa-build.md):
 *   1. Sign in quick action: panel listener line + 127.0.0.1:41720 listener, and the
 *      listener's owner PID must descend from this run's app (a foreign PID FAILS).
 *   2. Composer `signin` normalizes to `> /vclaw signin --wait 600000` in the command echo.
 *   3. Sign up / Sign in: auth URL in the pane/targets + an app-owned listener.
 *   4. Claim step: `https://login.vclawhub.com/a/<hash>` in the pane or the IPC step
 *      (needs the human IdP login; without --human-wait it is recorded BLOCKED).
 *   5. Identity refresh: inbox state flips to linked and the Sign up / Sign in button disappears
 *      after leaving the focus pane (again needs the human approval).
 *   6. Negative timeout/replay: `signin --wait 1` twice (the second replays the expired
 *      pending attempt); each must terminate with the verb's own text and never surface
 *      a claim URL.
 *
 * Exit codes: 0 every selected row PASS, 1 any FAIL/fatal, 2 no FAIL but BLOCKED/SKIP
 * rows (normally probes 4/5 without --human-wait).
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Renderer-side probe store. `page.evaluate` runs these functions in the page,
 * so the store lives on `window`; these typedefs keep that access typed without
 * pretending the real app's Window interface owns a QA-only field.
 * @typedef {Object} VclawDriveStep
 * @property {string} step
 * @property {string} [url]
 * @property {string} [message]
 * @property {number} at
 *
 * @typedef {Object} VclawDriveInbox
 * @property {string} [state]
 * @property {string | null} [identitySource]
 * @property {string} [spoolPath]
 * @property {number} [unread]
 * @property {boolean} [sessionOpen]
 * @property {string} [observedAt]
 * @property {number} at
 *
 * @typedef {Object} VclawDriveProbeStore
 * @property {VclawDriveStep[]} steps
 * @property {VclawDriveInbox | null} inbox
 * @property {number} installedAt
 *
 * @typedef {Window & { __vclawDriveProbe?: VclawDriveProbeStore }} VclawDriveWindow
 */

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(SCRIPT_DIR, '..', '..')
const LAUNCH_HELPER = join(SCRIPT_DIR, 'vclaw-panel-launch.sh')
const LISTENER_PORT = 41720
const LISTENER_LINE = /listening on https?:\/\/(?:localhost|127\.0\.0\.1):41720\/callback/
const AUTH_URL = /https:\/\/auth\.vclawhub\.com\/oauth2\/authorize/
const CLAIM_URL = /https:\/\/login\.vclawhub\.com\/a\//
const CONNECT_BUTTON_NAME = /Sign up or sign in to VClaw|注册或登录 VClaw/i
const CONNECT_BUTTON_SCOPE = '.title-toolbar'
const FOCUS_BACK_SELECTOR = 'button[aria-label="Back to VizShows (Esc)"]'
const VCLAW_TAB_SELECTOR = '#inspector-tab-vclaw'
const VCLAW_PANEL_SELECTOR = '.inspector-vclaw'
const COMPOSER_SELECTOR = 'textarea[aria-label="VClaw command"]'
const INSPECTOR_TOGGLE_SELECTOR = 'button[aria-label="Toggle inspector"]'

const PROBE_NAMES = {
  1: 'sign-in listener + owner PID',
  2: 'composer signin argv',
  3: 'Connect auth step',
  4: 'claim step',
  5: 'identity refresh + button disappearance',
  6: 'negative timeout/replay',
}

const USAGE = `vclaw-drive.mjs — drive the packaged VizMaster /vclaw panel over CDP.

Launches a disposable packaged instance through scripts/qa/vclaw-panel-launch.sh
and runs the six handoff probes with per-row evidence. Every selected probe gets
its own fresh launch/stop (profile/ud suffixed -row<N>-a<attempt>, port allocated
from --port); a row whose target closes mid-probe is relaunched once.

Usage:
  node scripts/qa/vclaw-drive.mjs --app <VizMaster.app> [options]

Options:
  --app <path>            packaged app bundle (default /Users/chance/Applications/VizMaster.app)
  --profile-dir <dir>     throwaway HOME (default /tmp/vizqa-drive-home-<port>)
  --ud-dir <dir>          throwaway Chromium user-data-dir (default /tmp/vizqa-drive-ud-<port>)
  --port <n>              CDP port (default 9560)
  --probes <list|all>     comma-separated probe numbers (default 1,2,3,4,5,6;
                          none when --commands is present)
  --commands "<a>|<b>"    additionally dispatch panel commands and record their rows
  --human-wait <seconds>  wait for the human IdP sign-in + claim approval in probes 4/5
                          (default 0: record the prerequisite and move on)
  --listener-timeout <s>  max wait for the listener/panel line (default 60)
  --connect-timeout <s>   max wait for the auth URL after clicking Connect (default 60)
  --negative-timeout <s>  max wait for a signin --wait 1 attempt (default 120)
  --command-timeout <s>   max wait per extra --commands entry (default 180)
  --out <file>            JSON report (default /tmp/vizqa-drive-report.json)
  --shots <dir>           screenshots (default /tmp/vizqa-shots)
  --no-launch             attach to an existing instance (requires --cdp)
  --cdp <url>             existing CDP endpoint, e.g. http://127.0.0.1:9560
  --keep                  leave each launched row app running
  -h, --help              print this help

Probes:
  1  Sign in quick action: listener line + 127.0.0.1:41720 listener owned by this app.
  2  Composer \`signin\` normalizes to \`> /vclaw signin --wait 600000\`.
  3  Sign up / Sign in: auth URL surfaced + app-owned loopback listener.
  4  Claim step: login.vclawhub.com/a/<hash> (needs the human IdP login).
  5  Identity refresh: inbox becomes linked and the Sign up / Sign in button disappears.
  6  Negative timeout/replay: two \`signin --wait 1\` attempts, no claim URL surfaced.

Exit codes: 0 all PASS, 1 any FAIL/fatal, 2 BLOCKED/SKIP rows and no FAIL.
`

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
const now = () => new Date().toISOString()
const log = (...parts) => console.error('[vclaw-drive]', ...parts)
const tail = (text, max = 2000) => (typeof text === 'string' && text.length > max ? `…${text.slice(-max)}` : text)

function usageError(message) {
  console.error(`vclaw-drive: ${message}\n`)
  console.error(USAGE)
  process.exit(64)
}

function parseArgs(argv) {
  const args = {
    app: '/Users/chance/Applications/VizMaster.app',
    profileDir: null,
    udDir: null,
    port: 9560,
    probes: null,
    commands: null,
    humanWait: 0,
    listenerTimeout: 60,
    connectTimeout: 60,
    negativeTimeout: 120,
    commandTimeout: 180,
    out: '/tmp/vizqa-drive-report.json',
    shots: '/tmp/vizqa-shots',
    noLaunch: false,
    cdp: null,
    keep: false,
  }
  const valueFlags = {
    app: 'app',
    'profile-dir': 'profileDir',
    'ud-dir': 'udDir',
    port: 'port',
    probes: 'probes',
    commands: 'commands',
    'human-wait': 'humanWait',
    'listener-timeout': 'listenerTimeout',
    'connect-timeout': 'connectTimeout',
    'negative-timeout': 'negativeTimeout',
    'command-timeout': 'commandTimeout',
    out: 'out',
    shots: 'shots',
    cdp: 'cdp',
  }
  const boolFlags = { 'no-launch': 'noLaunch', keep: 'keep' }

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '-h' || token === '--help') {
      console.log(USAGE)
      process.exit(0)
    }
    if (!token.startsWith('--')) usageError(`unexpected argument: ${token}`)
    const equals = token.indexOf('=')
    const name = equals >= 0 ? token.slice(2, equals) : token.slice(2)
    let value = equals >= 0 ? token.slice(equals + 1) : undefined
    if (Object.hasOwn(valueFlags, name)) {
      if (value === undefined) {
        value = argv[index + 1]
        index += 1
      }
      if (value === undefined) usageError(`--${name} needs a value`)
      args[valueFlags[name]] = value
      continue
    }
    if (Object.hasOwn(boolFlags, name)) {
      if (value !== undefined) usageError(`--${name} takes no value`)
      args[boolFlags[name]] = true
      continue
    }
    usageError(`unknown option: --${name}`)
  }

  const positiveInteger = (key, label, { min = 1, max = 86_400 } = {}) => {
    const value = Number(args[key])
    if (!Number.isInteger(value) || value < min || value > max) {
      usageError(`--${label} must be an integer ${min}..${max}, got '${args[key]}'`)
    }
    args[key] = value
  }

  if (args.port !== null) positiveInteger('port', 'port', { min: 1, max: 65_535 })
  if (args.port === 14_222) usageError('port 14222 is the operator NATS listener; pick a unique CDP port')
  positiveInteger('humanWait', 'human-wait', { min: 0, max: 3600 })
  positiveInteger('listenerTimeout', 'listener-timeout', { min: 1, max: 600 })
  positiveInteger('connectTimeout', 'connect-timeout', { min: 1, max: 600 })
  positiveInteger('negativeTimeout', 'negative-timeout', { min: 1, max: 600 })
  positiveInteger('commandTimeout', 'command-timeout', { min: 1, max: 1800 })

  if (!args.profileDir) args.profileDir = `/tmp/vizqa-drive-home-${args.port}`
  if (!args.udDir) args.udDir = `/tmp/vizqa-drive-ud-${args.port}`
  if (!args.noLaunch && args.cdp) usageError('--cdp requires --no-launch')
  if (args.noLaunch && !args.cdp) usageError('--no-launch requires --cdp <url>')

  const defaultProbes = args.commands === null ? '1,2,3,4,5,6' : ''
  const probeSpec = args.probes === null ? defaultProbes : args.probes
  if (probeSpec === '') {
    args.probeIds = []
  } else if (probeSpec === 'all') {
    args.probeIds = [1, 2, 3, 4, 5, 6]
  } else {
    const ids = probeSpec.split(',').map((part) => part.trim()).filter(Boolean).map((part) => Number(part))
    if (ids.some((id) => !Number.isInteger(id) || !Object.hasOwn(PROBE_NAMES, id))) {
      usageError(`--probes must be a subset of 1,2,3,4,5,6 or 'all', got '${probeSpec}'`)
    }
    args.probeIds = [...new Set(ids)].sort((a, b) => a - b)
  }
  if (args.probeIds.length === 0 && args.commands === null) {
    usageError('nothing to do: select --probes and/or --commands')
  }
  return args
}

function validateApp(args) {
  const bundle = resolve(args.app)
  if (!existsSync(bundle)) {
    throw new Error(`app bundle not found: ${bundle} (pass --app pointing at VizMaster.app)`)
  }
  let stat
  try {
    stat = statSync(bundle)
  } catch (error) {
    throw new Error(`cannot stat app bundle ${bundle}: ${error.message}`)
  }
  if (!stat.isDirectory()) throw new Error(`--app must be a .app bundle, got ${bundle}`)
  const binary = join(bundle, 'Contents', 'MacOS', 'VizMaster')
  if (!existsSync(binary)) throw new Error(`packaged app has no VizMaster binary at ${binary}`)
  const mode = statSync(binary).mode
  if ((mode & 0o111) === 0) throw new Error(`VizMaster binary is not executable: ${binary}`)
  args.app = bundle
  return binary
}

const report = {
  schema: 1,
  script: 'scripts/qa/vclaw-drive.mjs',
  startedAt: now(),
  launch: null,
  baseline: null,
  rows: {},
  commands: null,
  summary: null,
  endedAt: null,
  error: null,
}

/** Every opened row session, so a fatal error still stops what this driver launched. */
const activeSessions = new Set()

function writeReport(out) {
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`)
}

function runCapture(command, args, options = {}) {
  return spawnSync(command, args, { encoding: 'utf8', timeout: 180_000, ...options })
}

function parseEnv(text) {
  const values = {}
  for (const line of String(text || '').split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (match) values[match[1]] = match[2]
  }
  return values
}

function launchApp(args) {
  if (!existsSync(LAUNCH_HELPER)) throw new Error(`launch helper not found: ${LAUNCH_HELPER}`)
  const helperArgs = [
    '--app', args.app,
    '--port', String(args.port),
    '--profile-dir', args.profileDir,
    '--ud-dir', args.udDir,
  ]
  log(`launching ${args.app} on CDP port ${args.port}`)
  const result = runCapture('bash', [LAUNCH_HELPER, ...helperArgs], {
    timeout: 180_000,
    // The helper redirects the app's stdout+stderr to <profile>/launch.log.
    // Enable Electron/Chromium logging so a renderer or main-process exit is
    // visible in that per-row log instead of only in the system console.
    env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' },
  })
  if (result.error) throw new Error(`launch helper failed to run: ${result.error.message}`)
  if (result.status !== 0) {
    const cleanup = stopApp(args)
    throw new Error(
      `launch helper exited ${result.status}\n` +
        `stdout:\n${tail(result.stdout, 4000)}\n` +
        `stderr:\n${tail(result.stderr, 4000)}\n` +
        `cleanup: ${tail(JSON.stringify(cleanup), 1000)}`,
    )
  }
  const env = parseEnv(result.stdout)
  if (!env.CDP_URL || !env.APP_PID) {
    const cleanup = stopApp(args)
    throw new Error(
      `launch helper printed no ${env.CDP_URL ? 'APP_PID' : 'CDP_URL'} ` +
        `(cleanup: ${tail(JSON.stringify(cleanup), 1000)})\nstdout:\n${tail(result.stdout, 4000)}`,
    )
  }
  return {
    helper: LAUNCH_HELPER,
    helperArgs,
    cdpUrl: env.CDP_URL,
    appPid: Number(env.APP_PID),
    paneTargetUrl: env.PANE_TARGET_URL ?? null,
    stdout: tail(result.stdout, 4000),
    stderr: tail(result.stderr, 4000),
  }
}

function stopApp(args) {
  if (!existsSync(LAUNCH_HELPER)) return { status: null, stderr: 'launch helper missing' }
  const result = runCapture(
    'bash',
    [LAUNCH_HELPER, '--stop', '--port', String(args.port), '--profile-dir', args.profileDir, '--ud-dir', args.udDir],
    { timeout: 30_000 },
  )
  return { status: result.status, stdout: tail(result.stdout, 2000), stderr: tail(result.stderr, 2000) }
}

/* ── process / listener attribution ───────────────────────────────────────── */

const procCache = new Map()
function readProc(pid) {
  if (procCache.has(pid)) return procCache.get(pid)
  const result = runCapture('ps', ['-o', 'ppid=', '-o', 'command=', '-p', String(pid)], { timeout: 5000 })
  const line = result.status === 0 ? result.stdout.trim() : ''
  const match = /^(\d+)\s+([\s\S]*)$/.exec(line)
  const info = match ? { ppid: Number(match[1]), command: match[2] } : { ppid: null, command: '' }
  procCache.set(pid, info)
  return info
}

function ancestry(pid) {
  const chain = []
  let current = pid
  for (let depth = 0; depth < 40 && current > 1; depth += 1) {
    chain.push(current)
    const { ppid } = readProc(current)
    if (!ppid || ppid === current) break
    current = ppid
  }
  return chain
}

function resolveAppRoot(appPid, appBundle) {
  if (!appPid) return null
  const mainBinary = `${appBundle}/Contents/MacOS/VizMaster`
  const chain = ancestry(appPid)
  for (const pid of chain) {
    const { command } = readProc(pid)
    if (command.includes(mainBinary) && !command.includes('Helper') && !command.includes('--type=')) return pid
  }
  return chain[chain.length - 1] ?? appPid
}

function listenersOn(port) {
  const result = runCapture('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN'], { timeout: 10_000 })
  const lines = String(result.stdout || '').split('\n').filter(Boolean)
  const entries = []
  for (const line of lines.slice(1)) {
    const match = /^(\S+)\s+(\d+)\s+.*\s+TCP\s+(\S+)\s+\(LISTEN\)$/.exec(line)
    if (!match) continue
    entries.push({ command: match[1], pid: Number(match[2]), name: match[3], raw: line })
  }
  return { entries, raw: lines.slice(1) }
}

function attributeListener(entry, context) {
  const { command } = readProc(entry.pid)
  const chain = ancestry(entry.pid)
  const reasons = []
  if (context.appRootPid && chain.includes(context.appRootPid)) {
    reasons.push(`descends-from-app-root(${context.appRootPid})`)
  }
  if (command.includes(`--user-data-dir=${context.udDir}`)) reasons.push('command-carries-isolated-ud')
  if (command.includes(context.profileDir)) reasons.push('command-carries-isolated-home')
  const bundleMatch = command.includes(`${context.app}/Contents/`)
  if (bundleMatch) reasons.push('command-in-app-bundle (supplemental)')
  // The bundle match alone could be another instance of the same app. The row
  // assertion needs ownership by THIS launch: its process tree or its isolated
  // dirs. Attach mode has no launched PID, so the bundle match is the fallback.
  const owned = reasons.some((reason) => !reason.includes('supplemental')) || (!context.appRootPid && bundleMatch)
  return { ...entry, command, chain, owned, bundleMatch, ownership: reasons }
}

function checkListener(context) {
  const { entries, raw } = listenersOn(LISTENER_PORT)
  if (entries.length === 0) {
    return { present: false, ok: false, reason: `no listener on 127.0.0.1:${LISTENER_PORT}`, entries: [], raw }
  }
  const attributed = entries.map((entry) => attributeListener(entry, context))
  const foreign = attributed.filter((entry) => !entry.owned)
  if (foreign.length > 0) {
    return {
      present: true,
      ok: false,
      reason:
        `listener on 127.0.0.1:${LISTENER_PORT} is owned by foreign pid(s) ` +
        `${foreign.map((entry) => entry.pid).join(', ')} — not this run's app (${context.appRootPid ?? 'unknown root'})`,
      entries: attributed,
      foreign,
      raw,
    }
  }
  return {
    present: true,
    ok: true,
    ownerPid: attributed[0].pid,
    entries: attributed,
    raw,
  }
}

async function waitForListener(context, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let last = checkListener(context)
  while (Date.now() < deadline) {
    if (last.ok) {
      if (context.session) context.session.listenerPid = last.ownerPid
      return last
    }
    if (context.session?.lifecycle?.closeReason) {
      return {
        present: false,
        ok: false,
        closed: true,
        reason: `target closed (${context.session.lifecycle.closeReason}) while waiting for the listener`,
        entries: [],
        raw: [],
      }
    }
    await sleep(500)
    last = checkListener(context)
  }
  return last
}

/* ── CDP / DOM helpers ────────────────────────────────────────────────────── */

async function cdpTargets(cdpUrl) {
  try {
    const response = await fetch(`${cdpUrl}/json/list`, { signal: AbortSignal.timeout(3000) })
    if (!response.ok) return []
    return await response.json()
  } catch {
    return []
  }
}

async function collectUrls(browser, page, cdpUrl) {
  const urls = new Set()
  for (const context of browser.contexts()) {
    for (const candidate of context.pages()) {
      if (candidate.url()) urls.add(candidate.url())
    }
  }
  for (const target of await cdpTargets(cdpUrl)) {
    if (target?.url) urls.add(target.url)
  }
  if (page.url()) urls.add(page.url())
  return [...urls]
}

/** A pane/webview target is any observed URL that is not the host prime-work window. */
const isPaneTarget = (url) => typeof url === 'string' && url.length > 0 && !url.startsWith('prime-work://')

async function findPrimePage(browser) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const pages = browser.contexts().flatMap((context) => context.pages())
    const page = pages.find((candidate) => candidate.url().startsWith('prime-work://'))
    if (page) return page
    await sleep(500)
  }
  const pages = browser.contexts().flatMap((context) => context.pages())
  throw new Error(`no prime-work:// page; targets: ${pages.map((candidate) => candidate.url()).join(', ') || '(none)'}`)
}

async function panelText(page) {
  const panel = page.locator(VCLAW_PANEL_SELECTOR)
  if ((await panel.count()) === 0) return ''
  return (await panel.innerText()).trim()
}

async function commandRows(page) {
  return (await page.locator('.inspector-vclaw__command').allInnerTexts()).map((text) => text.trim())
}

async function outputRows(page) {
  return page.locator('.inspector-vclaw__row--output').evaluateAll((rows) =>
    rows.map((row) => ({
      verb: row.querySelector('.inspector-vclaw__verb')?.textContent?.trim() ?? '',
      chip: row.querySelector('[class*="__chip"]')?.textContent?.trim() ?? '',
      body: row.querySelector('.inspector-vclaw__body')?.textContent?.trim() ?? '',
    })),
  )
}

async function noticeRows(page) {
  return (await page.locator('.inspector-vclaw__notice').allInnerTexts()).map((text) => text.trim())
}

function snapshotOutputs(rows) {
  const last = rows.length > 0 ? JSON.stringify(rows[rows.length - 1]) : ''
  return { count: rows.length, last }
}

async function waitForNewOutput(page, baseline, timeoutMs, session = null) {
  const deadline = Date.now() + timeoutMs
  let rows = []
  while (Date.now() < deadline) {
    if (session?.lifecycle?.closeReason || page.isClosed()) {
      return { rows: [], last: null, seen: false, closed: true }
    }
    rows = await outputRows(page)
    if (rows.length > baseline.count) return { rows, last: rows[rows.length - 1], seen: true }
    if (rows.length > 0 && JSON.stringify(rows[rows.length - 1]) !== baseline.last) {
      return { rows, last: rows[rows.length - 1], seen: true }
    }
    await sleep(250)
  }
  rows = await outputRows(page)
  return { rows, last: rows[rows.length - 1] ?? null, seen: false }
}

async function exitFocusIfPresent(page) {
  const back = page.locator(FOCUS_BACK_SELECTOR)
  if ((await back.count()) === 0) return false
  await back.first().click()
  await sleep(400)
  return true
}

async function ensureVclawPanel(page) {
  // In the VizShow focus pane the inspector takes over the window and its tab
  // strip is CSS-hidden (tabs still mounted). Leave focus with the app's own
  // Back control before looking for the VClaw tab.
  await exitFocusIfPresent(page)
  if ((await page.locator(VCLAW_TAB_SELECTOR).count()) === 0) {
    const toggle = page.locator(INSPECTOR_TOGGLE_SELECTOR)
    if ((await toggle.count()) > 0) {
      await toggle.first().click()
      await sleep(500)
    }
  }
  const deadline = Date.now() + 10_000
  while ((await page.locator(VCLAW_TAB_SELECTOR).count()) === 0 && Date.now() < deadline) {
    await sleep(250)
  }
  const tab = page.locator(VCLAW_TAB_SELECTOR)
  if ((await tab.count()) === 0) throw new Error('VClaw inspector tab is not rendered (no project open?)')
  await tab.first().click()
  await page.locator(VCLAW_PANEL_SELECTOR).waitFor({ state: 'visible', timeout: 10_000 })
}

async function waitComposerReady(page, timeoutMs = 20_000) {
  const input = page.locator(COMPOSER_SELECTOR)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (page.isClosed()) throw targetClosedError('page closed while waiting for the VClaw composer')
    if ((await input.count()) > 0 && (await input.isVisible())) {
      const disabled = await input.isDisabled()
      const busy = (await page.locator('.inspector-vclaw__send[aria-busy="true"]').count()) > 0
      if (!disabled && !busy) return
      if (disabled) {
        const hint = (await page.locator('.inspector-vclaw__hint').allInnerTexts()).join(' ').trim()
        if (hint) throw new Error(`VClaw composer is disabled: ${hint}`)
      }
    }
    await sleep(250)
  }
  throw new Error('VClaw composer did not become ready')
}

function expectedEcho(input) {
  const trimmed = String(input).trim()
  if (!trimmed) return null
  let message = trimmed.startsWith('/') ? trimmed : `/vclaw ${trimmed}`
  if (/^\/vclaw\s+signin(?:\s|$)/.test(message) && !/(?:^|\s)--wait(?:=|\s|$)/.test(message)) {
    message = `${message} --wait 600000`
  }
  return `> ${message}`
}

async function waitForCommandEcho(page, expected, beforeCount, beforeLast, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (page.isClosed()) return false
    const rows = await commandRows(page)
    if (rows.length > beforeCount && rows.slice(beforeCount).includes(expected)) return true
    if (rows.length === beforeCount && rows[rows.length - 1] === expected && beforeLast !== expected) return true
    await sleep(200)
  }
  return false
}

async function dispatchPanelCommand(page, command, { timeoutMs = 20_000, echo = null } = {}) {
  await ensureVclawPanel(page)
  await waitComposerReady(page, timeoutMs)
  const input = page.locator(COMPOSER_SELECTOR)
  const beforeRows = await commandRows(page)
  const beforeCount = beforeRows.length
  const beforeLast = beforeRows[beforeRows.length - 1] ?? null
  const expected = echo ?? expectedEcho(command)
  await input.fill(command)
  await input.press('Enter')
  const echoed = await waitForCommandEcho(page, expected, beforeCount, beforeLast, timeoutMs)
  const commands = await commandRows(page)
  return {
    expected,
    echoed,
    commands,
    beforeCount,
    beforeLast,
    newRows: commands.length > beforeCount ? commands.slice(beforeCount) : [],
  }
}

async function installProbe(page) {
  await page.evaluate(() => {
    const probeWindow = /** @type {VclawDriveWindow} */ (window)
    if (!probeWindow.__vclawDriveProbe) {
      /** @type {VclawDriveProbeStore} */
      const store = { steps: [], inbox: null, installedAt: Date.now() }
      probeWindow.__vclawDriveProbe = store
      try {
        window.prime?.vclawIdentity?.onStep?.((step) => {
          store.steps.push({ ...step, at: Date.now() })
        })
      } catch {
        /* instrumentation is best-effort; probe rows report missing steps as evidence */
      }
      try {
        window.prime?.inbox?.onChanged?.((snapshot) => {
          store.inbox = {
            state: snapshot?.state,
            identitySource: snapshot?.identitySource ?? null,
            spoolPath: snapshot?.spoolPath ?? '',
            unread: snapshot?.unread,
            sessionOpen: snapshot?.sessionOpen,
            observedAt: snapshot?.observedAt,
            at: Date.now(),
          }
        })
      } catch {
        /* same */
      }
    }
  })
}

async function probeState(page) {
  return page.evaluate(() => {
    const probeWindow = /** @type {VclawDriveWindow} */ (window)
    return {
      steps: probeWindow.__vclawDriveProbe?.steps ?? [],
      inbox: probeWindow.__vclawDriveProbe?.inbox ?? null,
    }
  })
}

async function inboxSnapshot(page) {
  return page.evaluate(async () => {
    try {
      const snapshot = await window.prime?.inbox?.read?.()
      if (!snapshot) return null
      return {
        state: snapshot.state,
        identitySource: snapshot.identitySource ?? null,
        spoolPath: snapshot.spoolPath ?? '',
        unread: snapshot.unread,
        sessionOpen: snapshot.sessionOpen,
        observedAt: snapshot.observedAt,
      }
    } catch (error) {
      return { error: String(error) }
    }
  })
}

function isLinked(snapshot) {
  return Boolean(snapshot && typeof snapshot === 'object' && snapshot.state && snapshot.state !== 'unavailable')
}

function connectButtonLocator(page) {
  return page.locator(CONNECT_BUTTON_SCOPE).getByRole('button', { name: CONNECT_BUTTON_NAME })
}

async function connectButtonCount(page) {
  return connectButtonLocator(page).count()
}

async function waitForPanelListenerLine(page, timeoutMs, session = null) {
  const deadline = Date.now() + timeoutMs
  let text = ''
  while (Date.now() < deadline) {
    if (session?.lifecycle?.closeReason || page.isClosed()) {
      return { seen: false, line: null, text, closed: true }
    }
    text = await panelText(page)
    const match = LISTENER_LINE.exec(text)
    if (match) return { seen: true, line: match[0], text }
    await sleep(500)
  }
  return { seen: false, line: null, text }
}

async function screenshot(page, args, name) {
  try {
    const file = join(args.shots, name)
    await page.screenshot({ path: file })
    return file
  } catch (error) {
    return `screenshot failed: ${error.message}`
  }
}

const lastStep = (steps, name) => steps.filter((step) => step.step === name).at(-1) ?? null

async function waitForStep(page, name, timeoutMs, session = null) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (session?.lifecycle?.closeReason || page.isClosed()) return null
    const step = lastStep((await probeState(page)).steps, name)
    if (step) return step
    await sleep(500)
  }
  return null
}

/* ── per-row sessions (B2 isolation) ──────────────────────────────────────── */

const sessionLabel = (session) =>
  `${typeof session.id === 'number' ? `row${session.id}` : String(session.id)} attempt ${session.attempt}`

function pidAlive(pid) {
  if (!pid) return null
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

/** Collects close/crash boundaries and the renderer's last messages for each row. */
function attachLifecycle(browser, page) {
  const lifecycle = {
    closeReason: null,
    pageClosedAt: null,
    pageCrashAt: null,
    browserDisconnectedAt: null,
    console: [],
    pageErrors: [],
  }
  const mark = (reason) => {
    if (!lifecycle.closeReason) lifecycle.closeReason = reason
  }
  page.on('close', () => {
    lifecycle.pageClosedAt = now()
    mark('page-close')
  })
  page.on('crash', () => {
    lifecycle.pageCrashAt = now()
    mark('page-crash')
  })
  browser.on('disconnected', () => {
    lifecycle.browserDisconnectedAt = now()
    mark('browser-disconnected')
  })
  page.on('console', (message) => {
    if (lifecycle.console.length < 25) {
      lifecycle.console.push({ type: message.type(), text: tail(message.text(), 500), at: now() })
    }
  })
  page.on('pageerror', (error) => {
    if (lifecycle.pageErrors.length < 10) {
      lifecycle.pageErrors.push({ message: tail(String(error), 1000), at: now() })
    }
  })
  return lifecycle
}

function targetClosedError(reason) {
  const error = /** @type {Error & { code: string }} */ (new Error(`CDP target closed: ${reason}`))
  error.code = 'TARGET_CLOSED'
  return error
}

function isTargetClosed(error) {
  if (error?.code === 'TARGET_CLOSED') return true
  return /Target page, context or browser has been closed|Target closed|page has been closed|browser has been closed|CDP target closed/i
    .test(String(error?.message ?? error))
}

/** Races a row against the page/browser closing, so a dead app fails the row at once. */
function closurePromise(session) {
  return new Promise((_resolve, reject) => {
    if (!session.page || session.page.isClosed()) {
      reject(targetClosedError('page already closed'))
      return
    }
    if (!session.browser || !session.browser.isConnected()) {
      reject(targetClosedError('browser already disconnected'))
      return
    }
    session.page.once('close', () => reject(targetClosedError('page-close')))
    session.page.once('crash', () => reject(targetClosedError('page-crash')))
    session.browser.once('disconnected', () => reject(targetClosedError('browser-disconnected')))
  })
}

function canBindPort(port) {
  return new Promise((resolvePort) => {
    const server = createServer()
    let settled = false
    const finish = (available) => {
      if (settled) return
      settled = true
      resolvePort(available)
    }
    server.once('error', () => finish(false))
    server.once('listening', () => server.close(() => finish(true)))
    server.listen({ port, host: '127.0.0.1', exclusive: true })
  })
}

async function allocatePort(preferred) {
  const start = Math.max(1, Number(preferred) || 1)
  for (let port = start; port <= start + 80; port += 1) {
    if (port === 14_222) continue
    if (await canBindPort(port)) return port
  }
  throw new Error(`no free CDP port in ${start}..${start + 80}`)
}

function dirWithSuffix(base, suffix) {
  return `${String(base).replace(/\/+$/, '')}${suffix}`
}

/** Per-row dirs/ports keep each launch independent; a retry gets a fresh set. */
async function rowSessionArgs(args, id, attempt) {
  if (args.noLaunch) return { ...args }
  const label = typeof id === 'number' ? `row${id}` : String(id)
  const offset = typeof id === 'number' ? id : 7
  const port = await allocatePort(args.port + offset + (attempt - 1) * 10)
  const suffix = `-${label}-a${attempt}`
  return {
    ...args,
    port,
    profileDir: dirWithSuffix(args.profileDir, suffix),
    udDir: dirWithSuffix(args.udDir, suffix),
  }
}

function readLaunchLog(logPath) {
  if (!logPath || !existsSync(logPath)) return ''
  try {
    return readFileSync(logPath, 'utf8')
  } catch (error) {
    return `cannot read launch.log: ${error.message}`
  }
}

function captureAppEvidence(session) {
  const sessionArgs = session.sessionArgs
  const logPath = session.launched && sessionArgs ? join(sessionArgs.profileDir, 'launch.log') : null
  const logText = readLaunchLog(logPath)
  const appPid = session.launch?.appPid ?? null
  const alive = pidAlive(appPid)
  const logLines = logText.split('\n').filter((line) => line.trim().length > 0)
  let pageUrl = null
  try {
    pageUrl = session.page && !session.page.isClosed() ? session.page.url() : null
  } catch {
    pageUrl = null
  }
  return {
    session: sessionArgs
      ? {
          id: session.id,
          attempt: session.attempt,
          port: sessionArgs.port,
          profileDir: sessionArgs.profileDir,
          udDir: sessionArgs.udDir,
          cdpUrl: session.launch?.cdpUrl ?? null,
          appPid,
          appRootPid: session.appRootPid ?? null,
          helperArgs: session.launch?.helperArgs ?? null,
          launchStdout: session.launch?.stdout ?? null,
          launchStderr: session.launch?.stderr ?? null,
        }
      : null,
    appAlive: alive,
    appExit:
      alive === null
        ? null
        : {
            pidGone: alive === false,
            exitCode: null,
            note:
              alive === false
                ? 'launch helper detaches the app; PID disappearance is the observed exit (no wait status is available)'
                : 'app still alive when the row evidence was captured',
          },
    appStdoutStderr: { path: logPath, bytes: logText.length, tail: tail(logText, 8000), lastLines: logLines.slice(-10) },
    pageUrl,
    lifecycle: session.lifecycle
      ? { ...session.lifecycle, console: [...session.lifecycle.console], pageErrors: [...session.lifecycle.pageErrors] }
      : null,
    pageClosed: session.page ? session.page.isClosed() : null,
    browserConnected: session.browser ? session.browser.isConnected() : null,
  }
}

/** Explains the closure from the per-row lifecycle + launch.log, never guesses past the evidence. */
function diagnoseClosure(evidence) {
  const reason = evidence.lifecycle?.closeReason ?? null
  const alive = evidence.appAlive
  const log = evidence.appStdoutStderr?.tail ?? ''
  const notes = []
  if (/downgrade is disallowed/i.test(log)) notes.push('updater: downgrade disallowed (informational)')
  if (/VizMaster fatal (uncaughtException|unhandledRejection)|VizMaster failed to start/i.test(log)) {
    return { code: 'app-fatal-logged', detail: 'launch.log carries a fatal/crash line', notes }
  }
  if (reason === 'page-crash') return { code: 'renderer-page-crash', detail: 'Playwright reported a page crash', notes }
  if (reason === 'browser-disconnected' && alive === false) {
    return {
      code: 'app-exited-without-fatal-log',
      detail: 'CDP disconnected and the app PID is gone; launch.log has no fatal/crash line',
      notes,
    }
  }
  if (reason === 'page-close' && alive !== false) {
    return { code: 'window-closed-app-alive', detail: 'the page/window closed while the app process stayed alive', notes }
  }
  if (reason === 'browser-disconnected') {
    return { code: 'cdp-disconnected-app-alive', detail: 'CDP disconnected while the app PID stayed alive', notes }
  }
  if (alive === false) {
    return { code: 'app-pid-gone-no-close-event', detail: 'the app PID was gone without a Playwright close event', notes }
  }
  return null
}

async function openRowSession(chromium, id, attempt) {
  const session = {
    id,
    attempt,
    startedAt: now(),
    sessionArgs: null,
    launch: null,
    browser: null,
    page: null,
    lifecycle: null,
    appRootPid: null,
    context: null,
    baseline: null,
    error: null,
    launched: false,
    closed: false,
  }
  activeSessions.add(session)
  procCache.clear()
  try {
    session.sessionArgs = await rowSessionArgs(args, id, attempt)
    if (args.noLaunch) {
      session.launch = {
        helper: null,
        helperArgs: null,
        cdpUrl: args.cdp,
        appPid: null,
        paneTargetUrl: null,
        stdout: '',
        stderr: '',
      }
    } else {
      session.launch = launchApp(session.sessionArgs)
      session.launched = true
    }
    if (!report.launch) report.launch = session.launch
    log(`${sessionLabel(session)} launch: cdp=${session.launch.cdpUrl} profile=${session.sessionArgs.profileDir}`)
    session.browser = await chromium.connectOverCDP(session.launch.cdpUrl)
    session.page = await findPrimePage(session.browser)
    session.lifecycle = attachLifecycle(session.browser, session.page)
    await session.page.waitForLoadState('domcontentloaded')
    await installProbe(session.page)
    await ensureVclawPanel(session.page)

    session.appRootPid = resolveAppRoot(session.launch.appPid, args.app)
    if (report.launch && report.launch.appRootPid === undefined) report.launch.appRootPid = session.appRootPid
    const initialInbox = await inboxSnapshot(session.page)
    const initialConnectButtonCount = await connectButtonCount(session.page)
    session.baseline = {
      url: session.page.url(),
      inbox: initialInbox,
      identityLinked: isLinked(initialInbox),
      connectButtonCount: initialConnectButtonCount,
      vclawPanelText: tail(await panelText(session.page)),
    }
    if (!report.baseline) report.baseline = session.baseline
    session.context = {
      page: session.page,
      browser: session.browser,
      args: session.sessionArgs,
      launch: session.launch,
      app: args.app,
      udDir: session.sessionArgs.udDir,
      profileDir: session.sessionArgs.profileDir,
      appRootPid: session.appRootPid,
      initialInbox,
      initialConnectButtonCount,
      session,
    }
    return session
  } catch (error) {
    session.error = error
    return session
  }
}

async function waitForListenerClear(timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let state = listenersOn(LISTENER_PORT)
  while (state.entries.length > 0 && Date.now() < deadline) {
    await sleep(250)
    state = listenersOn(LISTENER_PORT)
  }
  return state
}

async function closeRowSession(session) {
  if (!session) return null
  if (session.closed) return session.closeEvidence ?? null
  session.closed = true
  activeSessions.delete(session)

  // Give a closing app a moment to finish exiting so the evidence can say
  // whether the PID is actually gone (CDP disconnect can precede process exit).
  if (session.lifecycle?.closeReason && session.launch?.appPid) {
    const settleDeadline = Date.now() + 3000
    while (pidAlive(session.launch.appPid) && Date.now() < settleDeadline) await sleep(250)
  }

  const evidence = captureAppEvidence(session)
  evidence.diagnosis = diagnoseClosure(evidence)
  if (session.browser) {
    try {
      await session.browser.close()
    } catch (error) {
      evidence.browserCloseError = String(error?.message ?? error)
    }
  }
  if (session.launched) {
    if (args.keep) {
      evidence.stop = {
        kept: true,
        command: `bash ${LAUNCH_HELPER} --stop --profile-dir ${session.sessionArgs.profileDir}`,
      }
      log(`${sessionLabel(session)} keeping app PID ${session.launch?.appPid} (${session.sessionArgs.profileDir})`)
    } else {
      evidence.stop = stopApp(session.sessionArgs)
      if (evidence.stop.status !== 0) {
        log(`${sessionLabel(session)} stop warning: ${evidence.stop.stderr || evidence.stop.stdout}`)
      }
      if (pidAlive(session.launch?.appPid)) {
        // The helper does not escalate; isolation needs this exact recorded PID
        // gone before the next row launches. Never a pattern kill.
        try {
          process.kill(session.launch.appPid, 'SIGKILL')
        } catch (error) {
          log(`${sessionLabel(session)} SIGKILL of app PID ${session.launch.appPid} failed: ${error?.message ?? error}`)
        }
        const deadline = Date.now() + 3000
        while (pidAlive(session.launch.appPid) && Date.now() < deadline) await sleep(100)
        evidence.stopEscalation = {
          pid: session.launch.appPid,
          signal: 'SIGKILL',
          aliveAfter: pidAlive(session.launch.appPid),
        }
      }

      let listenerAfterStop = await waitForListenerClear(5000)
      const ownedResidual = session.listenerPid
        ? listenerAfterStop.entries.filter((entry) => entry.pid === session.listenerPid)
        : []
      if (ownedResidual.length > 0) {
        // Only the listener PID this row already proved app-owned is a cleanup
        // target; an unknown/foreign 41720 owner is never signalled.
        for (const entry of ownedResidual) {
          try {
            process.kill(entry.pid, 'SIGTERM')
          } catch {
            /* already gone */
          }
        }
        listenerAfterStop = await waitForListenerClear(3000)
        const stillListening = listenerAfterStop.entries.filter((entry) => entry.pid === session.listenerPid)
        for (const entry of stillListening) {
          try {
            process.kill(entry.pid, 'SIGKILL')
          } catch {
            /* already gone */
          }
        }
        listenerAfterStop = await waitForListenerClear(1000)
      }
      evidence.listenerAfterStop = {
        present: listenerAfterStop.entries.length > 0,
        entries: listenerAfterStop.entries,
        ownedListenerPid: session.listenerPid ?? null,
        ownedResidualTerminated: ownedResidual.map((entry) => entry.pid),
      }
      if (listenerAfterStop.entries.length > 0) {
        log(
          `${sessionLabel(session)} warning: 127.0.0.1:${LISTENER_PORT} still has listener pid(s) ` +
            `${listenerAfterStop.entries.map((entry) => entry.pid).join(', ')} after stop`,
        )
      }
    }
    const afterLog = evidence.appStdoutStderr?.path ? readLaunchLog(evidence.appStdoutStderr.path) : ''
    evidence.appAliveAfterStop = pidAlive(session.launch?.appPid)
    evidence.appExitAfterStop = {
      pidGone: evidence.appAliveAfterStop === false,
      exitCode: null,
      note: 'observed after the row stop (or keep decision); the detached launch helper has no wait status',
    }
    if (evidence.appStdoutStderr?.path) {
      evidence.appStdoutStderr.afterStopTail = tail(afterLog, 4000)
    }
  }
  session.closeEvidence = evidence
  return evidence
}

/* ── probes ───────────────────────────────────────────────────────────────── */

async function probe1SignIn(context) {
  const { page, args } = context
  await ensureVclawPanel(page)
  await waitComposerReady(page)
  const before = { commands: await commandRows(page), outputs: await outputRows(page) }
  const button = page.locator('.inspector-vclaw__action', { hasText: /^Sign in$/ })
  const buttonCount = await button.count()
  if (buttonCount === 0) throw new Error('VClaw panel has no "Sign in" quick action')
  await button.first().click()

  const [line, listener] = await Promise.all([
    waitForPanelListenerLine(page, args.listenerTimeout * 1000, context.session),
    waitForListener(context, args.listenerTimeout * 1000),
  ])
  const commands = await commandRows(page)
  const outputs = await outputRows(page)
  const owner = listener.ownerPid ? (listener.entries ?? []).find((entry) => entry.pid === listener.ownerPid) : null
  const evidence = {
    buttonCount,
    commandEcho: commands.find((row) => row === '> /vclaw signin --wait 600000') ?? null,
    commands,
    listenerLine: { seen: line.seen, line: line.line, text: tail(line.text) },
    outputsTail: outputs.slice(-3),
    panelText: tail(await panelText(page)),
    listener,
    ownerPid: listener.ownerPid ?? null,
    ownerCommand: owner?.command ?? null,
    ownerChain: owner?.chain ?? [],
    ownerProof: owner?.ownership ?? [],
    screenshot: await screenshot(page, args, '01-row1-signin.png'),
    baseline: before,
  }
  if (!listener.present) {
    return { status: 'FAIL', reason: `no listener on 127.0.0.1:${LISTENER_PORT} after clicking Sign in`, ...evidence }
  }
  if (!listener.ok) {
    return { status: 'FAIL', reason: listener.reason, ...evidence }
  }
  if (!line.seen) {
    return {
      status: 'FAIL',
      reason: `listener is up (pid ${listener.ownerPid}) but the panel never showed the "listening on …:41720/callback" line`,
      ...evidence,
    }
  }
  return {
    status: 'PASS',
    reason: `panel listener line present; PID ${listener.ownerPid} is owned by this app`,
    ownerPid: listener.ownerPid,
    ...evidence,
  }
}

async function probe2ComposerSignin(context) {
  const { page, args } = context
  await ensureVclawPanel(page)
  await waitComposerReady(page)
  const dispatched = await dispatchPanelCommand(page, 'signin', { timeoutMs: 20_000 })
  const listener = await waitForListener(context, Math.min(args.listenerTimeout, 15) * 1000)
  // "New row" means the list actually grew, or (at the 100-row cap) the tail
  // changed to the expected row. A stale matching row from earlier is not proof.
  const appendedRows = dispatched.newRows.includes(dispatched.expected) ? dispatched.newRows : []
  const tailChanged =
    dispatched.commands.length === dispatched.beforeCount &&
    dispatched.commands.at(-1) === dispatched.expected &&
    dispatched.beforeLast !== dispatched.expected
  const newCommandRow = appendedRows.length > 0 || tailChanged
  const evidence = {
    expected: '> /vclaw signin --wait 600000',
    dispatched: dispatched.expected,
    echoSeen: dispatched.echoed,
    beforeCount: dispatched.beforeCount,
    beforeLast: dispatched.beforeLast,
    afterCount: dispatched.commands.length,
    newCommandRows: appendedRows.length > 0 ? appendedRows : tailChanged ? [dispatched.expected] : [],
    newCommandRow,
    commands: dispatched.commands,
    listener,
    panelText: tail(await panelText(page)),
    screenshot: await screenshot(page, args, '02-row2-composer.png'),
  }
  if (!dispatched.echoed || !newCommandRow) {
    return {
      status: 'FAIL',
      reason:
        `composer did not append a new ${JSON.stringify(dispatched.expected)} command row ` +
        `(before=${dispatched.beforeCount}, after=${dispatched.commands.length})`,
      ...evidence,
    }
  }
  if (listener.present && !listener.ok) {
    return { status: 'FAIL', reason: listener.reason, ...evidence }
  }
  return {
    status: 'PASS',
    reason: `composer appended a new ${JSON.stringify(dispatched.expected)} row` +
      (listener.ok ? `; listener owned by PID ${listener.ownerPid}` : '; listener not observed within the short window'),
    ...evidence,
  }
}

async function startConnect(context) {
  const { page } = context
  const steps = (await probeState(page)).steps
  if (steps.some((step) => ['auth', 'claim', 'authenticated'].includes(step.step))) {
    return { started: true, already: true, reason: 'connect flow already in flight or complete' }
  }
  await ensureVclawPanel(page)
  const buttons = connectButtonLocator(page)
  const count = await buttons.count()
  if (count === 0) {
    return { started: false, blocked: true, reason: 'Sign up / Sign in button is absent (identity may already be linked)' }
  }
  const button = buttons.first()
  if (await button.isDisabled()) return { started: true, already: true, reason: 'Sign up / Sign in is busy' }
  await button.click()
  return { started: true, already: false }
}

async function probe3ConnectAuth(context) {
  const { page, args } = context
  const start = await startConnect(context)
  if (!start.started) {
    const inbox = await inboxSnapshot(page)
    return {
      status: start.blocked ? 'BLOCKED' : 'FAIL',
      reason: start.reason,
      inbox,
      connectButtonCount: await connectButtonCount(page),
    }
  }

  const auth = await waitForConnectUrl(context, AUTH_URL, 'auth', args.connectTimeout * 1000, { requireTarget: true })
  const steps = auth.steps ?? []
  const authStep = auth.step ?? null
  const listener = await waitForListener(context, args.listenerTimeout * 1000)
  const observedTargets = auth.urls ?? []
  const evidence = {
    connectButtonCount: await connectButtonCount(page),
    authUrl: authStep?.url ?? auth.hit,
    authSource: auth.source,
    authPaneUrl: auth.hit ?? null,
    authPaneTargetMissing: Boolean(authStep?.url) && !auth.hit,
    urls: observedTargets,
    observedTargets,
    authStep,
    errorStep: auth.errorStep ?? null,
    stepsTail: steps.slice(-4),
    listener,
    listenerOwnerPid: listener.ownerPid ?? null,
    panelText: tail(await panelText(page)),
    screenshot: await screenshot(page, args, '03-row3-sign-in.png'),
  }
  if (auth.closed) {
    return {
      status: 'FAIL',
      reason:
        `target closed while waiting for the auth.vclawhub.com authorize URL in the Browser pane ` +
        `(${context.session?.lifecycle?.closeReason ?? 'closed'})`,
      ...evidence,
    }
  }
  if (!auth.hit) {
    if (authStep?.url) {
      return {
        status: 'FAIL',
        reason:
          `Sign up / Sign in emitted the auth IPC step (${authStep.url}) but no CDP page/webview target ever loaded the ` +
          `auth.vclawhub.com authorize URL within ${args.connectTimeout}s — missing pane target; observed targets: ` +
          `${observedTargets.join(', ') || '(none)'}`,
        ...evidence,
      }
    }
    const errorText = auth.errorStep?.message ? ` (${auth.errorStep.message})` : ''
    return {
      status: 'FAIL',
      reason: `Sign up / Sign in never surfaced an auth.vclawhub.com authorize URL within ${args.connectTimeout}s${errorText}`,
      ...evidence,
    }
  }
  if (!listener.present) {
    return {
      status: 'FAIL',
      reason: `auth URL loaded in the Browser pane (${auth.hit}) but no listener on 127.0.0.1:${LISTENER_PORT}`,
      ...evidence,
    }
  }
  if (!listener.ok) return { status: 'FAIL', reason: listener.reason, ...evidence }
  return {
    status: 'PASS',
    reason: `auth URL observed in a CDP page/webview target (${auth.hit}); listener owned by PID ${listener.ownerPid}`,
    ownerPid: listener.ownerPid,
    ...evidence,
  }
}

async function waitForConnectUrl(context, pattern, stepName, timeoutMs, { requireTarget = false, ipcNeedsTarget = false } = {}) {
  const { page } = context
  const deadline = Date.now() + timeoutMs
  let urls = []
  let steps = []
  let step = null
  while (Date.now() < deadline) {
    if (context.session?.lifecycle?.closeReason || page.isClosed()) {
      return { hit: null, source: null, closed: true, urls, steps, step }
    }
    steps = (await probeState(page)).steps
    const found = lastStep(steps, stepName)
    if (found?.url) step = found
    if (found?.url && !requireTarget && !ipcNeedsTarget) {
      return { hit: found.url, source: 'ipc-step', step: found, urls, steps }
    }
    urls = await collectUrls(context.browser, page, context.launch.cdpUrl)
    const hit = urls.find((url) => pattern.test(url))
    if (hit) return { hit, source: 'cdp-target', step: found ?? step, urls, steps }
    // A claim step may stand alone only when no pane/webview target exists at all;
    // while one exists, keep waiting for the target to show the URL too.
    if (found?.url && ipcNeedsTarget && urls.filter(isPaneTarget).length === 0) {
      return { hit: found.url, source: 'ipc-step', step: found, urls, steps, noTarget: true }
    }
    if (lastStep(steps, 'error')) {
      return { hit: null, source: null, errorStep: lastStep(steps, 'error'), urls, steps, step: found ?? step }
    }
    await sleep(500)
  }
  return { hit: null, source: null, urls, steps: (await probeState(page)).steps, step }
}

async function probe4Claim(context) {
  const { page, args } = context
  const start = await startConnect(context)
  if (!start.started) {
    return {
      status: 'BLOCKED',
      reason: start.reason,
      humanWaitSeconds: args.humanWait,
      inbox: await inboxSnapshot(page),
    }
  }
  const claim = await waitForConnectUrl(context, CLAIM_URL, 'claim', args.humanWait * 1000, { ipcNeedsTarget: true })
  const urls = claim.urls ?? []
  const paneTargets = urls.filter(isPaneTarget)
  const evidence = {
    humanWaitSeconds: args.humanWait,
    claimUrl: claim.hit,
    claimSource: claim.source,
    claimStep: claim.step ?? null,
    claimNoTarget: Boolean(claim.noTarget),
    paneTargets,
    errorStep: claim.errorStep ?? null,
    urls,
    stepsTail: (claim.steps ?? []).slice(-5),
    inbox: await inboxSnapshot(page),
    screenshot: await screenshot(page, args, '04-row4-claim.png'),
  }
  if (claim.hit) {
    const reason =
      claim.source === 'ipc-step'
        ? `claim URL surfaced from the IPC step alone (${claim.hit}); no pane/webview target existed to corroborate it`
        : `claim URL surfaced from ${claim.source}`
    return { status: 'PASS', reason, ...evidence }
  }
  if (!claim.errorStep && claim.step?.url && paneTargets.length > 0) {
    return {
      status: 'BLOCKED',
      reason:
        `claim IPC step emitted (${claim.step.url}) but the Browser pane target (${paneTargets.join(', ')}) ` +
        `never showed the claim URL within ${args.humanWait}s; the IPC step alone is not accepted while a pane target exists`,
      ...evidence,
    }
  }
  if (claim.errorStep) {
    const message = String(claim.errorStep.message ?? '')
    const timedOut = /time(?:d)?[\s-]?out|expired/i.test(message)
    return {
      status: timedOut && args.humanWait > 0 ? 'BLOCKED' : 'FAIL',
      reason: `connect flow reported an error step: ${message || '(no message)'}`,
      ...evidence,
    }
  }
  return {
    status: 'BLOCKED',
    reason:
      args.humanWait > 0
        ? `no claim URL within ${args.humanWait}s of human wait (sign-in pending or still at the IdP)`
        : 'needs the human IdP sign-in; re-run with --human-wait <seconds> and complete the login',
    ...evidence,
  }
}

async function probe5IdentityRefresh(context) {
  const { page, args } = context
  const initial = context.initialInbox
  if (isLinked(initial)) {
    return {
      status: 'SKIP',
      reason: 'identity was already linked before this run; the unlinked→linked refresh transition is not exercised',
      initialInbox: initial,
      connectButtonCount: context.initialConnectButtonCount,
    }
  }

  let connectStarted = null
  if (!lastStep((await probeState(page)).steps, 'authenticated')) {
    connectStarted = await startConnect(context)
    if (!connectStarted.started) {
      return {
        status: 'BLOCKED',
        reason: connectStarted.reason,
        initialInbox: initial,
        connectStarted,
        connectButtonCount: await connectButtonCount(page),
      }
    }
  }

  let authenticated = lastStep((await probeState(page)).steps, 'authenticated')
  if (!authenticated) authenticated = await waitForStep(page, 'authenticated', args.humanWait * 1000, context.session)
  let finalInbox = await inboxSnapshot(page)
  if (!authenticated && !isLinked(finalInbox) && args.humanWait > 0) {
    const deadline = Date.now() + Math.max(0, args.humanWait * 1000 - 1)
    while (!isLinked(finalInbox) && Date.now() < deadline) {
      await sleep(1000)
      finalInbox = await inboxSnapshot(page)
    }
  }

  // The focus pane unmounts the title toolbar (and therefore the Sign up / Sign in button).
  // Leaving it with the app's own Back control is what a user does before checking.
  const focusExited = await exitFocusIfPresent(page)
  try {
    await ensureVclawPanel(page)
  } catch {
    /* evidence below records the missing toolbar */
  }
  finalInbox = await inboxSnapshot(page)
  const buttonCount = await connectButtonCount(page)
  const toolbarVisible = (await page.locator(INSPECTOR_TOGGLE_SELECTOR).count()) > 0
  const evidence = {
    initialInbox: initial,
    initialConnectButtonCount: context.initialConnectButtonCount,
    connectStarted,
    authenticatedStep: authenticated,
    finalInbox,
    linked: isLinked(finalInbox),
    connectButtonCount: buttonCount,
    toolbarVisible,
    focusExited,
    stepsTail: (await probeState(page)).steps.slice(-5),
    screenshot: await screenshot(page, args, '05-row5-identity.png'),
  }
  if (!isLinked(finalInbox)) {
    return {
      status: 'BLOCKED',
      reason:
        args.humanWait > 0
          ? `identity did not become linked within ${args.humanWait}s (claim approval pending)`
          : 'needs the human claim approval; re-run with --human-wait <seconds> and approve the claim',
      ...evidence,
    }
  }
  if (!toolbarVisible) {
    return { status: 'FAIL', reason: 'identity is linked but the title toolbar never returned after leaving the focus pane', ...evidence }
  }
  if (buttonCount !== 0) {
    return { status: 'FAIL', reason: `identity is linked but ${buttonCount} Sign up / Sign in button(s) are still rendered`, ...evidence }
  }
  return {
    status: 'PASS',
    reason: 'inbox refreshed to linked and the Sign up / Sign in button disappeared',
    ...evidence,
  }
}

/**
 * The per-row throwaway HOME's human identity store. The driver passes
 * `profileDir` to the launch helper as the isolated HOME, so the app writes
 * `<profileDir>/.vizmaster/config/human.json` (the SDK's `session` row holds
 * `email`/`humanUuid`). A missing, unreadable, or corrupt file is signed out.
 */
function readHumanIdentity(profileDir) {
  const signedOut = { present: false, email: null, humanUuid: null }
  if (typeof profileDir !== 'string' || profileDir.length === 0) return signedOut
  let parsed
  try {
    parsed = JSON.parse(readFileSync(join(profileDir, '.vizmaster', 'config', 'human.json'), 'utf8'))
  } catch {
    return signedOut
  }
  if (typeof parsed !== 'object' || parsed === null) return signedOut
  const session = parsed.session
  if (typeof session !== 'object' || session === null) return signedOut
  const email = typeof session.email === 'string' ? session.email.trim() : ''
  if (!email) return signedOut
  const humanUuid = typeof session.humanUuid === 'string' ? session.humanUuid.trim() : ''
  return { present: true, email, humanUuid: humanUuid || null }
}

/**
 * Row 6's sign-in callback must land on a port no stray browser knows about.
 * The default 41720 has been advertised by rows 1/3 (and any earlier real
 * sign-in), so an outside browser can still complete that callback and fake
 * the negative row. Binds each candidate exclusively on 127.0.0.1 (the same
 * address the extension's listener uses) and releases it, returning the first
 * free port from 41731 upward.
 */
async function pickIsolatedSigninPort() {
  const start = LISTENER_PORT + 11
  const attempts = 64
  for (let port = start; port < start + attempts; port += 1) {
    const free = await new Promise((resolveFree) => {
      const probe = createServer()
      probe.once('error', () => resolveFree(false))
      probe.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
        probe.close(() => resolveFree(true))
      })
    })
    if (free) return port
  }
  throw new Error(`no free loopback port in ${start}..${start + attempts - 1}`)
}

/**
 * Point the throwaway profile's `vclaw.yaml` at row 6's isolated sign-in port.
 * The launch helper seeds a flat, two-space-indented document; this edits only
 * `oidc.signin-port`, leaving every other line intact (or appends an `oidc:`
 * block when absent), then renames the temp file into place atomically.
 */
function setProfileSigninPort(profileDir, port) {
  const dir = join(profileDir, '.vizmaster', 'config')
  const file = join(dir, 'vclaw.yaml')
  let text = ''
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    text = ''
  }
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const oidcIndex = lines.findIndex((line) => /^oidc:\s*(?:#.*)?$/.test(line))
  if (oidcIndex === -1) {
    while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop()
    lines.push('oidc:', `  signin-port: ${port}`)
  } else {
    const entry = /^(\s+)signin-port\s*:/
    // Seeded blocks are contiguous and indented; stop at the next root key.
    let end = oidcIndex + 1
    while (end < lines.length && /^\s+\S/.test(lines[end])) end += 1
    const existing = lines.findIndex(
      (line, index) => index > oidcIndex && index < end && entry.test(line),
    )
    if (existing !== -1) {
      const indent = lines[existing].match(entry)[1]
      lines[existing] = `${indent}signin-port: ${port}`
    } else {
      lines.splice(end, 0, `  signin-port: ${port}`)
    }
  }
  mkdirSync(dir, { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, `${lines.join('\n').replace(/\n+$/, '')}\n`, { mode: 0o600 })
  renameSync(tmp, file)
  return file
}

async function probe6Negative(context) {
  const { page, args } = context
  const BACKGROUNDED_NOTICE = /listening in the background/i
  const BIND_FAILURE = /could not bind the callback listener|in use/i

  // The negative premise is a signed-out store: an external browser completing
  // the OAuth callback would silently sign this row in and fake a PASS.
  const humanAtStart = readHumanIdentity(context.profileDir)
  if (humanAtStart.present) {
    return {
      status: 'FAIL',
      reason:
        `row 6 began already signed in (email=${humanAtStart.email} uuid=${humanAtStart.humanUuid ?? 'none'}) - ` +
        'the negative `signin --wait` premise requires a signed-out throwaway human store',
      humanAtStart,
    }
  }

  // The default callback port 41720 is known to any browser that saw rows 1/3
  // (or a prior real sign-in), which is exactly how an external callback could
  // sign this row in. Pin the extension to a fresh, unreferenced loopback port.
  let isolatedSigninPort = null
  try {
    isolatedSigninPort = await pickIsolatedSigninPort()
    setProfileSigninPort(context.profileDir, isolatedSigninPort)
  } catch (error) {
    return {
      status: 'BLOCKED',
      reason:
        `could not isolate row 6's sign-in callback port: ` +
        `${error instanceof Error ? error.message : String(error)}`,
      humanAtStart,
      isolatedSigninPort,
    }
  }

  const cases = []
  for (const label of ['timeout', 'replay']) {
    await ensureVclawPanel(page)
    await waitComposerReady(page, 20_000)
    const beforeOutputs = await outputRows(page)
    const beforeNotices = await noticeRows(page)
    const urlsBefore = await collectUrls(context.browser, page, context.launch.cdpUrl)
    const humanBefore = readHumanIdentity(context.profileDir)
    const dispatched = await dispatchPanelCommand(page, 'signin --wait 1', { timeoutMs: 20_000 })
    const output = await waitForNewOutput(page, snapshotOutputs(beforeOutputs), args.negativeTimeout * 1000, context.session)
    const notices = await noticeRows(page)
    const urlsAfter = await collectUrls(context.browser, page, context.launch.cdpUrl)
    const humanAfter = readHumanIdentity(context.profileDir)
    const claimUrls = urlsAfter.filter((url) => CLAIM_URL.test(url))
    const newClaimUrls = claimUrls.filter((url) => !urlsBefore.includes(url))
    const newNotices = notices.slice(beforeNotices.length)
    const text = [output.last?.body ?? '', ...newNotices].join('\n')
    const timedOut = /time(?:d)?[\s-]?out|signin_timeout|expired/i.test(text)
    // The extension rewrites `signin --wait N` into a background listener, so a missing
    // output row is expected: the notice is the acknowledgement for that attempt.
    const backgrounded = !output.seen && newNotices.some((notice) => BACKGROUNDED_NOTICE.test(notice))
    const acknowledged = output.seen || backgrounded
    // A terminating signal proves the attempt resolved instead of hanging forever:
    // a busy callback port refusal, a completed row, timeout text, or refusal text
    // from the verb itself. Auth-link notices are not termination.
    const terminatingSignal = BIND_FAILURE.test(text)
      ? 'busy callback port refusal'
      : output.seen
        ? 'completed output row'
        : timedOut
          ? 'timeout text'
          : newNotices.some(
                (notice) => !BACKGROUNDED_NOTICE.test(notice) && /refus|abort|error|fail/i.test(notice),
              )
            ? "the verb's own text"
            : ''
    cases.push({
      case: label === 'replay' ? 'replay-expired-pending-attempt' : 'timeout',
      dispatched: dispatched.expected,
      echoed: dispatched.echoed,
      completed: output.seen,
      acknowledged,
      backgrounded,
      terminatingSignal,
      output: output.last,
      notices: newNotices,
      timedOut,
      claimUrls,
      newClaimUrls,
      urlsBefore,
      urlsAfter,
      humanBefore,
      humanAfter,
      isolatedSigninPort,
    })
    try {
      await waitComposerReady(page, 15_000)
    } catch {
      /* the next row records the composer state as evidence */
    }
  }

  const completed = cases.every((item) => item.echoed && item.acknowledged)
  const claimSurfaced = cases.some((item) => item.newClaimUrls.length > 0)
  const repeatTerminated = cases.some((item) => item.terminatingSignal)
  // A signed-in store that was signed out before the attempt can only come from
  // an OAuth callback completed outside the app (no browser target opened).
  const contamination = cases.find(
    (item) => item.humanAfter.email && item.humanAfter.email !== item.humanBefore.email,
  )
  const evidence = {
    humanAtStart,
    isolatedSigninPort,
    humanBefore: cases[0]?.humanBefore ?? humanAtStart,
    humanAfter: cases[cases.length - 1]?.humanAfter ?? humanAtStart,
    cases,
    claimUrlSurfaced: claimSurfaced,
    repeatTerminated,
    screenshot: await screenshot(page, args, '06-row6-negative.png'),
  }
  if (contamination) {
    return {
      status: 'FAIL',
      reason:
        `external OAuth callback completed the sign-in during row 6 (email=${contamination.humanAfter.email} ` +
        `uuid=${contamination.humanAfter.humanUuid ?? 'none'}) - the negative premise is violated; ` +
        'check for a stray browser completing 127.0.0.1:41720',
      ...evidence,
    }
  }
  if (!completed) {
    return {
      status: 'FAIL',
      reason: 'a negative signin attempt was neither completed nor acknowledged within the timeout',
      ...evidence,
    }
  }
  if (claimSurfaced) {
    return { status: 'FAIL', reason: 'a negative signin attempt surfaced a claim URL', ...evidence }
  }
  if (!repeatTerminated) {
    return {
      status: 'FAIL',
      reason:
        'no negative signin attempt produced a terminating signal (no completed output row, busy callback port refusal, or verb text)',
      ...evidence,
    }
  }
  const outcomes = cases
    .map((item) => (item.backgrounded ? 'backgrounded by the --wait rewrite' : item.terminatingSignal || 'acknowledged'))
    .join(', ')
  return {
    status: 'PASS',
    reason: `both negative attempts acknowledged (${outcomes}); no claim URL surfaced; signin isolated on port ${isolatedSigninPort}`,
    ...evidence,
  }
}

/* ── extra commands ───────────────────────────────────────────────────────── */

async function runExtraCommands(context, spec) {
  const { page, args } = context
  const results = []
  for (const raw of spec.split('|').map((part) => part.trim()).filter(Boolean)) {
    await ensureVclawPanel(page)
    await waitComposerReady(page, 30_000)
    const beforeOutputs = await outputRows(page)
    const dispatched = await dispatchPanelCommand(page, raw, { timeoutMs: 30_000 })
    const output = await waitForNewOutput(page, snapshotOutputs(beforeOutputs), args.commandTimeout * 1000, context.session)
    results.push({
      input: raw,
      expected: dispatched.expected,
      echoSeen: dispatched.echoed,
      output: output.last,
      seen: output.seen,
      screenshot: await screenshot(page, args, `cmd-${results.length + 1}.png`),
    })
  }
  return results
}

/* ── main ─────────────────────────────────────────────────────────────────── */

const args = parseArgs(process.argv.slice(2))
report.args = {
  app: args.app,
  profileDir: args.profileDir,
  udDir: args.udDir,
  port: args.port,
  probes: args.probeIds,
  commands: args.commands,
  humanWait: args.humanWait,
  listenerTimeout: args.listenerTimeout,
  connectTimeout: args.connectTimeout,
  negativeTimeout: args.negativeTimeout,
}
report.isolation = {
  perRow: true,
  mode: args.noLaunch ? 'attach-existing' : 'launch-stop',
  retry: 'one fresh relaunch when the row target closes mid-probe',
}

try {
  validateApp(args)
  mkdirSync(args.shots, { recursive: true })

  let chromium
  try {
    const require = createRequire(import.meta.url)
    ;({ chromium } = require('playwright'))
  } catch (error) {
    throw new Error(
      `playwright is not resolvable from ${REPO_ROOT} (run npm ci): ${error.message}`,
    )
  }

  const runners = {
    1: probe1SignIn,
    2: probe2ComposerSignin,
    3: probe3ConnectAuth,
    4: probe4Claim,
    5: probe5IdentityRefresh,
    6: probe6Negative,
  }

  for (const id of args.probeIds) {
    const row = {
      id,
      name: PROBE_NAMES[id],
      startedAt: now(),
      status: 'FAIL',
      reason: 'probe did not complete',
      attempts: [],
    }
    report.rows[`row${id}`] = row
    writeReport(args.out)
    let finalAttempt = null

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      log(`row${id} start attempt ${attempt}: ${PROBE_NAMES[id]}`)
      const session = await openRowSession(chromium, id, attempt)
      let result = null
      let error = session.error

      if (!error) {
        const closure = closurePromise(session)
        const run = Promise.resolve().then(() => runners[id](session.context))
        // If the closure wins the race, this rejection must not become unhandled.
        run.catch(() => {})
        try {
          result = await Promise.race([run, closure])
        } catch (caught) {
          error = caught
        }
      }

      const sessionEvidence = await closeRowSession(session)
      const attemptRow = {
        attempt,
        startedAt: session.startedAt,
        endedAt: now(),
        status: 'FAIL',
        reason: 'probe did not complete',
        ...sessionEvidence,
      }
      if (error) {
        attemptRow.status = 'FAIL'
        attemptRow.reason = error?.message ?? String(error)
        attemptRow.error = String(error?.stack ?? error)
        attemptRow.targetClosed = isTargetClosed(error)
      } else {
        const { status, reason, ...probeEvidence } = result
        Object.assign(attemptRow, probeEvidence)
        attemptRow.status = status ?? 'FAIL'
        attemptRow.reason = reason ?? ''
      }
      attemptRow.diagnosis = diagnoseClosure(attemptRow)
      attemptRow.sessionBaseline = session.baseline

      row.attempts.push(attemptRow)
      finalAttempt = attemptRow
      log(
        `row${id} attempt ${attempt} ${attemptRow.status}: ${attemptRow.reason}` +
          (attemptRow.diagnosis ? ` [closure: ${attemptRow.diagnosis.code}]` : '') +
          ` appPid=${attemptRow.session?.appPid ?? 'n/a'} alive=${String(attemptRow.appAlive)}` +
          ` log=${attemptRow.appStdoutStderr?.path ?? 'n/a'}`,
      )

      if (error && isTargetClosed(error) && attempt === 1) {
        log(`row${id} target closed; relaunching a fresh isolated instance for retry`)
        continue
      }
      break
    }

    const originalStartedAt = row.startedAt
    Object.assign(row, finalAttempt)
    row.id = id
    row.name = PROBE_NAMES[id]
    row.startedAt = originalStartedAt
    row.retriedAfterClosure = row.attempts.length > 1
    row.endedAt = now()
    log(`row${id} ${row.status}: ${row.reason}`)
    writeReport(args.out)
  }

  if (args.commands !== null) {
    log(`commands start: ${args.commands}`)
    const session = await openRowSession(chromium, 'cmd', 1)
    if (session.error) {
      report.commandsError = String(session.error?.stack ?? session.error)
    } else {
      try {
        report.commands = await runExtraCommands(session.context, args.commands)
      } catch (error) {
        report.commandsError = String(error?.stack ?? error)
      }
    }
    report.commandsSession = await closeRowSession(session)
    report.commandsSession.diagnosis = diagnoseClosure(report.commandsSession)
    log(`commands ${report.commandsError ? 'FAIL' : 'done'}: ${report.commands?.length ?? 0} command(s)`)
  }

  const rows = Object.values(report.rows)
  const summary = { PASS: 0, FAIL: 0, BLOCKED: 0, SKIP: 0 }
  for (const row of rows) summary[row.status] = (summary[row.status] ?? 0) + 1
  report.summary = summary
  report.endedAt = now()
  writeReport(args.out)

  log(`report: ${args.out}`)
  console.log(JSON.stringify(report, null, 2))
  if (summary.FAIL > 0 || report.commandsError) process.exitCode = 1
  else if (summary.BLOCKED > 0 || summary.SKIP > 0) process.exitCode = 2
  else process.exitCode = 0
} catch (error) {
  report.error = String(error?.stack ?? error)
  report.endedAt = now()
  log(`fatal: ${error?.message ?? error}`)
  try {
    writeReport(args.out)
  } catch {
    /* nothing else we can do */
  }
  process.exitCode = 1
} finally {
  for (const session of [...activeSessions]) {
    try {
      await closeRowSession(session)
    } catch (error) {
      log(`cleanup warning: ${error?.message ?? error}`)
    }
  }
  try {
    writeReport(args.out)
  } catch {
    /* ignore */
  }
}
