import { readdirSync, readFileSync } from 'node:fs'
import { connect as connectTcp, createServer } from 'node:net'
import { homedir } from 'node:os'

import type { ConnectAgentStep } from '../../src/types/api'
import { VCLAW_IDENTITY, signinArgv, loginArgv, signupArgv } from '../../src/types/vclaw-auth'

import { PACKAGED_SMOKE_FLAG } from './packaged-smoke'
import { findSpoolPath, hasPendingClaim, readOwnNkey, selfPrefix } from './inbox-spool'
import { pinProfileSdkEnvironment, withProfileSdkEnvironment } from './vclaw-profile-env'
import { vclawConfigPath, vclawCredentialsPath } from './vclaw-sdk-root'

/**
 * Agentic identity (operator ruling 2026-11-19, Q1): the agent's NKey is the
 * desktop's ONLY identity. "Linked" means this host carries a USABLE vclaw
 * identity — an approved nkey in the credentials file (signup writes it before
 * approval, so the SDK's pending-claim flag vetoes it), or the inbox spool that
 * only an approved identity can have. There is deliberately no account state
 * and no login form; the
 * human approves the binding once, in the Browser pane, via the vendored
 * CLI's own login/signup verbs.
 */
export interface VclawIdentityState {
  /** True only for a usable identity: an approved nkey, or a spool that proves one. */
  linked: boolean
  /** True when the credentials file carries an nkey (the identity half). */
  hasNkey: boolean
  /** Absolute spool path, or null when this identity has no spool (or no identity). */
  spoolPath: string | null
}

export function readVclawIdentityState(
  readFile: (path: string) => string,
  listDirectory: (path: string) => string[],
  home: string,
): VclawIdentityState {
  const identity = readOwnNkey(readFile, home)
  const nkey = identity?.nkey ?? null
  const spoolPath = nkey ? findSpoolPath(listDirectory, home, selfPrefix(nkey)) : null
  // Signup writes credentials before the human approves; an unapproved identity
  // must not report as linked, or the connect affordance disappears while the
  // claim is still pending. A spool is evidence the identity already worked and
  // therefore outranks a stale/live pending flag.
  const pending = nkey !== null ? hasPendingClaim(readFile, listDirectory, home, nkey) : false
  const linked = spoolPath !== null || (nkey !== null && !pending)
  return { linked, hasNkey: nkey !== null, spoolPath }
}

/** Shape of the agent-sdk credentials file as the connect flow must see it. */
export type CredentialsState = 'absent' | 'valid' | 'invalid'

const ENCODED_SEED_PATTERN = /^[A-Za-z2-7]{58}$/

/**
 * Fail-closed credential inspection (operator ruling after the 2026-11-19 mint
 * incident): a credentials file that EXISTS but does not shape-validate is a
 * CORRUPT/HOSTILE identity, not an absent one. Absent → the login→signup
 * sequence may mint. Invalid → the connect flow must refuse and never mint on
 * top of material it cannot read.
 */
export function inspectCredentialsState(
  readFile: (path: string) => string,
  home: string,
): CredentialsState {
  let raw: string
  try {
    raw = readFile(vclawCredentialsPath(home))
  } catch {
    return 'absent'
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return 'invalid'
  }
  const record = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
  const publicKey = typeof record.public_key === 'string' ? record.public_key.trim() : ''
  const seed = typeof record.seed === 'string' ? record.seed.trim() : ''
  if (!publicKey.startsWith('U') || publicKey.length < 51 || publicKey.length > 60) return 'invalid'
  // Encoded seed: 'S' + role letter + base32 of [2 prefix bytes][32 seed][2 CRC].
  if (!ENCODED_SEED_PATTERN.test(seed) || !seed.startsWith('S')) return 'invalid'
  const decoded = base32DecodeSeed(seed)
  return decoded !== null && decoded.length === 36 ? 'valid' : 'invalid'
}

/** Base32 (RFC 4648, unpadded) decode; null on any non-alphabet character. */
function base32DecodeSeed(input: string): Uint8Array | null {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567'
  const clean = input.toLowerCase()
  const out: number[] = []
  let bits = 0
  let value = 0
  for (const char of clean) {
    const index = alphabet.indexOf(char)
    if (index < 0) return null
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return new Uint8Array(out)
}

/** Reads the live identity state off the real filesystem (main process use). */
export function vclawIdentityState(): VclawIdentityState {
  const home = homedir()
  return readVclawIdentityState(
    (path) => readFileSync(path, 'utf8'),
    (path) => readdirSync(path),
    home,
  )
}

/* ── Connect flow ────────────────────────────────────────────────────────────
 * One click → the vendored CLI's own verbs run, and the printed auth link
 * comes back for the Browser pane (never the system browser). The CLI owns the
 * flow end to end: `login` re-issues a pending claim's link and can wait for
 * the approval; when no identity exists it classifies itself with
 * `needsSignup` and prescribes `signup`, which mints the identity and prints
 * ITS link — the desktop only sequences what the verbs already own and never
 * re-derives the claim protocol.
 */

/** One verb run's structured outcome — the subset of runVclaw's shape we consume. */
export interface VclawVerbOutcome {
  state: string
  exit: number
  data: Record<string, unknown>
  text: string
}

export type VclawVerbRunner = (argv: string[], onProgress?: (line: string) => void) => Promise<VclawVerbOutcome>

export type ConnectAgentCode =
  | 'credentials_invalid'
  | 'signin_failed'
  | 'signin_timeout'
  | 'signin_listener_busy'
  | 'signup_refused_in_verification'
  | 'signup_incomplete'
  | 'claim_unconfirmed'
  | 'cancelled'

export interface ConnectAgentOutcome {
  /** `link` = navigate the pane to claimUrl; `authenticated` = identity ready now. */
  status: 'link' | 'authenticated' | 'error'
  /** Typed refusal reason; see ConnectAgentCode. */
  code?: ConnectAgentCode
  claimUrl?: string
  /** The verb's own human text, for the toast/console — never a parsed claim secret. */
  message: string
}

export interface ConnectFlowGuards {
  /**
   * Result of inspectCredentialsState(): 'invalid' FAILS the flow closed —
   * the exact incident path (malformed sandbox seed → treated as absent →
   * signup minted) must be a typed refusal, never a mint.
   */
  credentialsState?: CredentialsState
  /**
   * Verification context (the app's own --packaged-smoke flag or a
   * VIZMASTER_/VCLAW_ verification env of the smoke harness): human sign-in is
   * skipped and signup is ALWAYS refused. There is no escape hatch: a
   * verification run never mints an identity.
   */
  verificationContext?: boolean
  /** Live flow progress: the sign-in link first, then the claim link or the terminal step. */
  onStep?: (step: ConnectAgentStep) => void
  /** `signin --wait` budget in MILLISECONDS (default: the SDK's own 600 s cap). */
  signinWaitMs?: number
  /** `login --wait` approval-poll budget in MILLISECONDS (default: 300 s). */
  loginWaitMs?: number
  /** `signup --wait` value in SECONDS. 0 mints and returns immediately; approval is polled by login. */
  signupWaitSeconds?: number
  /** Bounded cancellation. The in-process verb cannot be interrupted, but the UI stops waiting. */
  signal?: AbortSignal
  /**
   * Preflight probe: false means the sign-in callback port is already occupied
   * (another signin listener). The flow refuses BEFORE running signin so the
   * losing attempt cannot overwrite the winner's pending OIDC state.
   */
  checkSigninPort?: () => Promise<boolean>
  /**
   * Observation of the loopback bind: resolve true only once the callback
   * listener accepts a connection. The auth page opens after this, not merely
   * after the progress line that the SDK prints before `listen()`. The main
   * process's probe falls back to true after its bounded window because a slow
   * bind is not observable either way; returning false suppresses the URL.
   */
  confirmSigninListener?: (url: string) => Promise<boolean>
  /** Diagnostic sink for guard decisions; defaults to console.log in main. */
  log?: (message: string) => void
}

// Units are part of the SDK contract: `signin`/`login` take MILLISECONDS,
// `signup` takes SECONDS. Signup mints with 0 so its link is available before
// any poll; the approval wait is the login poll below (milliseconds), never a
// seconds value read as ms.
export const CONNECT_SIGNIN_WAIT_MS = VCLAW_IDENTITY.signinWaitMs
export const CONNECT_LOGIN_WAIT_MS = VCLAW_IDENTITY.loginWaitMs
export const CONNECT_SIGNUP_WAIT_SECONDS = VCLAW_IDENTITY.signupWaitSeconds
export const DEFAULT_SIGNIN_PORT = 41720

class ConnectAbortedError extends Error {
  constructor() {
    super('connect aborted')
    this.name = 'ConnectAbortedError'
  }
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(new ConnectAbortedError())
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new ConnectAbortedError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

function claimUrlOf(outcome: VclawVerbOutcome): string | null {
  const url = outcome.data?.claimUrl
  return typeof url === 'string' && url.length > 0 ? url : null
}

/**
 * The authorize URL in a `signin` progress line. Every authorize URL carries a
 * `code_challenge=` PKCE parameter, which is what identifies it among the
 * listener line and the banner.
 */
function authorizeUrlOf(line: string): string | null {
  const match = line.match(/https?:\/\/[^\s"'<>]+/)
  if (!match) return null
  return match[0].includes('code_challenge=') ? match[0] : null
}

function signinListenerBusy(outcome: VclawVerbOutcome): boolean {
  const reason = typeof outcome.data?.reason === 'string' ? outcome.data.reason : ''
  return /EADDRINUSE|address already in use/i.test(`${reason}\n${outcome.text}`)
}

/**
 * Human sign-in, then the agent claim. The claim link is surfaced the moment it
 * exists (signup mints with `--wait 0`), never after a blocking wait; the
 * preceding `login` is a no-wait probe so a pending claim's re-issued link also
 * appears immediately. Approval is then polled with `login --wait <ms>`, whose
 * units are milliseconds (signup's are seconds — the two are never
 * interchangeable).
 */
export async function runConnectFlow(runner: VclawVerbRunner, options: ConnectFlowGuards = {}): Promise<ConnectAgentOutcome> {
  const log = options.log ?? (() => undefined)
  const onStep = options.onStep ?? (() => undefined)
  const fail = (code: ConnectAgentOutcome['code'], message: string): ConnectAgentOutcome => {
    onStep({ step: 'error', message })
    return { status: 'error', code, message }
  }
  const authenticated = (message: string): ConnectAgentOutcome => {
    onStep({ step: 'authenticated' })
    return { status: 'authenticated', message }
  }
  const run = async (argv: string[], onProgress?: (line: string) => void): Promise<VclawVerbOutcome> => {
    const pending = Promise.resolve(runner(argv, onProgress))
    try {
      return await abortable(pending, options.signal)
    } catch (error) {
      if (error instanceof ConnectAbortedError) {
        // The in-process verb keeps running after the UI gives up. Keep the
        // profile env pinned until it really settles so its completion cannot
        // write into ~/.config/vclaw once the refcount reaches zero.
        const release = pinProfileSdkEnvironment()
        void pending.then(release, release)
      }
      throw error
    }
  }
  if (options.credentialsState === 'invalid') {
    log('vizshare connect: refusing — agent-sdk credentials file exists but fails shape validation')
    return fail(
      'credentials_invalid',
      'Connect your agent — the agent-sdk credentials file on this host exists but is malformed (bad public key or seed shape). ' +
        'Refusing to run the connect flow over it: fixing or discarding it is a deliberate local action, never a silent re-mint.',
    )
  }
  try {
    // Step 1: the human signs in against auth.vclawhub.com. The SDK writes the
    // pending OIDC state BEFORE it binds the fixed callback port, so a second
    // attempt on the same port would overwrite the first one's state. Probe the
    // port first and refuse cleanly instead of corrupting a live sign-in.
    if (options.verificationContext !== true) {
      if (options.checkSigninPort) {
        let free = true
        try { free = await options.checkSigninPort() } catch { free = true }
        if (!free) {
          return fail(
            'signin_listener_busy',
            'Connect your agent — the sign-in callback port is already in use by another sign-in (possibly one that was cancelled and is still closing). Wait for it to finish, then try again; nothing was minted.',
          )
        }
      }
      const signinWaitMs = options.signinWaitMs ?? CONNECT_SIGNIN_WAIT_MS
      let authUrl: string | null = null
      let authEmitted = false
      let suppressAuth = false
      let pendingConfirm: Promise<void> | null = null
      const signin = await run(signinArgv(signinWaitMs), (line) => {
        if (authUrl !== null) return
        const url = authorizeUrlOf(line)
        if (!url) return
        authUrl = url
        pendingConfirm = (async () => {
          if (options.confirmSigninListener) {
            let bound = true
            try { bound = await options.confirmSigninListener(url) } catch { bound = true }
            if (!bound) return
          }
          if (suppressAuth || authEmitted || options.signal?.aborted) return
          authEmitted = true
          onStep({ step: 'auth', url })
        })()
      })
      if (signin.exit !== 0) suppressAuth = true
      if (pendingConfirm) await pendingConfirm
      if (signin.exit !== 0) {
        log(`vizshare connect: signin failed (exit ${signin.exit})${signinListenerBusy(signin) ? ' — callback port busy' : ''}`)
        return fail(signinListenerBusy(signin) ? 'signin_listener_busy' : 'signin_failed', signin.text)
      }
      if (signin.data?.human !== 'signed-in') return fail('signin_timeout', signin.text)
    } else {
      log('vizshare connect: verification context — human sign-in skipped')
    }

    // Step 2: ask login WITHOUT waiting. Approved identities end here; a
    // pending claim yields its link immediately. The previous flow only saw
    // that link after the full poll budget, leaving the human on the IdP page.
    const loginProbe = await run(loginArgv(0))
    const probeLink = claimUrlOf(loginProbe)
    if (probeLink) {
      onStep({ step: 'claim', url: probeLink })
      // A verification run must never block on a human approval poll (it does
      // not sign in either), so the link is the terminal outcome there.
      if (options.verificationContext === true) return { status: 'link', claimUrl: probeLink, message: loginProbe.text }
      const poll = await run(loginArgv(options.loginWaitMs ?? CONNECT_LOGIN_WAIT_MS))
      if (poll.data?.claim === 'approved') return authenticated(poll.text)
      // Timeout or a later fault: the first link is still the valid one, and
      // the human may already have approved it. Do not re-open a re-issued URL.
      return { status: 'link', claimUrl: probeLink, message: poll.text || loginProbe.text }
    }
    if (loginProbe.data?.claim === 'approved') return authenticated(loginProbe.text)
    // Fabric-level fault (exit 3): re-running signup would hit the same wall.
    if (loginProbe.exit !== 0 && loginProbe.exit !== 4) return fail(undefined, loginProbe.text)
    if (loginProbe.exit === 0) {
      // Exit 0 without `claim: approved` is NOT proof of an identity (the old
      // flow treated it as authenticated; signup's pending/already-signed-up
      // shapes live here).
      return fail('claim_unconfirmed', loginProbe.text)
    }

    // Step 3: no identity (or no re-issuable pending claim) → signup mints it.
    // A verification run NEVER mints.
    if (options.verificationContext === true) {
      return fail(
        'signup_refused_in_verification',
        'Connect your agent — verification context: login-only. Minting an identity (signup) is refused in packaged-smoke/verification runs; run the app normally.',
      )
    }
    const signup = await run(signupArgv(options.signupWaitSeconds ?? CONNECT_SIGNUP_WAIT_SECONDS))
    const signupLink = claimUrlOf(signup)
    // A link in `data` wins even over a non-zero exit: signup's
    // approved-but-local-write-failed class keeps the URL in `data` on purpose.
    if (signupLink) {
      onStep({ step: 'claim', url: signupLink })
      const poll = await run(loginArgv(options.loginWaitMs ?? CONNECT_LOGIN_WAIT_MS))
      if (poll.data?.claim === 'approved') return authenticated(poll.text)
      return { status: 'link', claimUrl: signupLink, message: poll.text || signup.text }
    }
    if (signup.data?.claimed === true) return authenticated(signup.text)
    if (signup.exit !== 0) return fail(undefined, signup.text || loginProbe.text)
    // Exit 0 with no link and no approval marker (pending_claim /
    // existing_credentials) is a dead end, never "authenticated".
    return fail('signup_incomplete', signup.text || loginProbe.text)
  } catch (error) {
    // A user-requested cancel is not an error step: the renderer would toast it.
    if (error instanceof ConnectAbortedError) return { status: 'error', code: 'cancelled', message: 'Connect cancelled.' }
    throw error
  }
}

/* ── Vendored CLI adapter ────────────────────────────────────────────────────
 * The verbs run in-process, the same way the vendored pi-extension bundle
 * consumes them (`vclaw-agent.js` calls runVclaw directly). A child process
 * was ruled out by the packaging facts, not preference: the CLI ships inside
 * app.asar (smartUnpack false) and the production fuses disable
 * ELECTRON_RUN_AS_NODE (after-pack.cjs), so no child can load it.
 */

type VclawRunModule = {
  runVclaw(argv: string[], onProgress?: (line: string) => void): Promise<{ result: { state: string; data?: Record<string, unknown> }; exit: number; text: string }>
}

let verbRunnerPromise: Promise<VclawVerbRunner> | null = null

/** Test hook: inject a runner instead of the vendored CLI. */
export function setVclawVerbRunnerForTests(runner: VclawVerbRunner | null): void {
  verbRunnerPromise = runner ? Promise.resolve(runner) : null
}

async function loadVclawVerbRunner(): Promise<VclawVerbRunner> {
  verbRunnerPromise ??= (async () => {
    // Resolve through the package's EXPORTED root specifier, never
    // '@vclawhub/agent/package.json': the exports map does not export it, and
    // require.resolve throws ERR_PACKAGE_PATH_NOT_EXPORTED in the packaged app
    // (measured 2026-11-19, VizMaster.app — dev only escaped because the
    // earlier probe hand-built the path). import.meta.resolve honours the
    // exports map and works from inside app.asar; the verbs module sits
    // beside the resolved dist entry.
    const entryUrl = import.meta.resolve('@vclawhub/agent')
    const module = await import(new URL('./vclaw/run.js', entryUrl).href) as VclawRunModule
    return async (argv, onProgress) => {
      const { result, exit, text } = await module.runVclaw(argv, onProgress)
      return { state: result.state, exit, data: result.data ?? {}, text }
    }
  })()
  return verbRunnerPromise
}

/** `oidc.signin-port` from the SDK config, defaulting to the registered port. */
export function signinPortFromConfig(config: unknown): number {
  if (typeof config !== 'object' || config === null) return DEFAULT_SIGNIN_PORT
  const oidc = (config as Record<string, unknown>).oidc
  if (typeof oidc !== 'object' || oidc === null) return DEFAULT_SIGNIN_PORT
  const value = (oidc as Record<string, unknown>)['signin-port']
  const port = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : DEFAULT_SIGNIN_PORT
}

/** The live sign-in port for the active profile (read before touching the port). */
export function vclawSigninPort(home: string): number {
  try {
    return signinPortFromConfig(JSON.parse(readFileSync(vclawConfigPath(home), 'utf8')))
  } catch {
    return DEFAULT_SIGNIN_PORT
  }
}

/** Bind-and-release probe: false means another process owns the callback port. */
export function isLoopbackPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    server.unref()
    server.once('error', () => resolve(false))
    server.listen(port, '127.0.0.1', () => {
      server.close(() => resolve(true))
    })
  })
}

/**
 * Wait (bounded) until the sign-in callback listener accepts a connection.
 * The SDK prints the authorize URL BEFORE it binds, so opening the pane on the
 * progress line alone can lose the IdP redirect race. If the port never
 * accepts within the window there is nothing observable either way — return
 * true so a slow bind cannot strand a valid sign-in with no URL.
 */
export function waitForLoopbackListener(url: string, timeoutMs = 3_000): Promise<boolean> {
  let port: number
  try {
    const parsed = new URL(url)
    port = parsed.port ? Number(parsed.port) : DEFAULT_SIGNIN_PORT
  } catch {
    return Promise.resolve(true)
  }
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve) => {
    const attempt = (): void => {
      const socket = connectTcp({ host: '127.0.0.1', port })
      socket.unref()
      socket.once('connect', () => {
        socket.destroy()
        resolve(true)
      })
      socket.once('error', () => {
        socket.destroy()
        if (Date.now() >= deadline) resolve(true)
        else setTimeout(attempt, 100)
      })
    }
    attempt()
  })
}

/** One connect at a time: signin may hold its loopback listener for up to 10 minutes. */
let connectInFlight: Promise<ConnectAgentOutcome> | null = null

/**
 * The verification context, from signals that ALREADY exist (no second one):
 * the app's own --packaged-smoke flag (PACKAGED_SMOKE_FLAG from
 * packaged-smoke.ts — the single definition of that signal) and the
 * VIZMASTER_VERIFICATION / VCLAW_VERIFICATION env the smoke harness family
 * sets. There is NO escape hatch: every verification context skips sign-in and
 * refuses signup, so a verification run can never mint an identity.
 */
export function connectFlowContextFromArgv(argv: readonly string[] = process.argv): { verificationContext: boolean } {
  const verificationContext = argv.some((argument) => argument.startsWith(PACKAGED_SMOKE_FLAG))
    || process.env.VIZMASTER_VERIFICATION === '1'
    || process.env.VCLAW_VERIFICATION === '1'
  if (argv.includes('--allow-unapproved') || process.env.VCLAW_ALLOW_UNAPPROVED === '1') {
    console.error('vizshare connect: --allow-unapproved is no longer supported — verification runs never mint identities')
  }
  return { verificationContext }
}

export function connectVclawIdentity(onStep?: (step: ConnectAgentStep) => void, signal?: AbortSignal): Promise<ConnectAgentOutcome> {
  connectInFlight ??= withProfileSdkEnvironment(() => loadVclawVerbRunner().then((runner) => {
    const context = connectFlowContextFromArgv()
    const home = homedir()
    const credentialsState = inspectCredentialsState((path) => readFileSync(path, 'utf8'), home)
    const signinPort = vclawSigninPort(home)
    return runConnectFlow(runner, {
      credentialsState,
      verificationContext: context.verificationContext,
      onStep,
      signal,
      checkSigninPort: context.verificationContext ? undefined : () => isLoopbackPortFree(signinPort),
      confirmSigninListener: context.verificationContext ? undefined : () => waitForLoopbackListener(`http://localhost:${signinPort}/callback`),
      log: (message) => console.log(message),
    })
  }))
    .finally(() => { connectInFlight = null })
  return connectInFlight
}
