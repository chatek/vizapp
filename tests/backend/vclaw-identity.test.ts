import { describe, expect, it } from 'vitest'
import {
  CONNECT_LOGIN_WAIT_MS,
  CONNECT_SIGNIN_WAIT_MS,
  CONNECT_SIGNUP_WAIT_SECONDS,
  DEFAULT_SIGNIN_PORT,
  connectFlowContextFromArgv,
  inspectCredentialsState,
  readVclawIdentityState,
  runConnectFlow,
  signinPortFromConfig,
  type ConnectFlowGuards,
  type VclawVerbOutcome,
  type VclawVerbRunner,
} from '../../electron/main/vclaw-identity'
import type { ConnectAgentStep } from '../../src/types/api'

// The agentic-identity contract (operator ruling 2026-11-19, Q1): the agent
// NKey is the desktop's ONLY identity. "Linked" is a filesystem fact — an nkey
// in the credentials file, or the spool only an identity can have — and the
// one-click flow sequences the vendored CLI's OWN verbs, never re-deriving
// the claim protocol.

const NKEY = 'UBYYRKJHZGXATWKWZRYT5VI6AG5YEL2U2QERQDAJP4EH7TVGEXT2JK5F'
const SELF8 = 'UBYYRKJH'

const credentialsWithNkey = (nkey: string): string => JSON.stringify({ nkey, name: 'anon' })

describe('linked/not detection', () => {
  it('is un-linked with no credentials and no spool', () => {
    const state = readVclawIdentityState(() => { throw new Error('no file') }, () => [], '/home/x')
    expect(state).toEqual({ linked: false, hasNkey: false, spoolPath: null })
  })

  it('is linked on the nkey alone, and names the spool when it exists', () => {
    const directories = (path: string): string[] => path.endsWith('inbox') ? [`default__${SELF8}.jsonl`] : []
    const readFile = (path: string): string => path.endsWith('credentials.json') ? credentialsWithNkey(NKEY) : ''
    const state = readVclawIdentityState(readFile, directories, '/home/x')
    expect(state.linked).toBe(true)
    expect(state.hasNkey).toBe(true)
    expect(state.spoolPath).toContain(`${SELF8}.jsonl`)
  })

  it('stays un-linked when the credentials file is present but carries no nkey', () => {
    const state = readVclawIdentityState(() => '{"name":"anon"}', () => [], '/home/x')
    expect(state).toEqual({ linked: false, hasNkey: false, spoolPath: null })
  })

  it('stays un-linked while the SDK pending-claim flag names this identity', () => {
    // beginSignup persists credentials BEFORE approval; that alone must not
    // remove the connect affordance.
    const readFile = (path: string): string => {
      if (path.endsWith('.pending')) return NKEY
      if (path.endsWith('credentials.json')) return credentialsWithNkey(NKEY)
      return ''
    }
    const directories = (path: string): string[] => path.endsWith('.config/vclaw') ? ['.pending'] : []
    const state = readVclawIdentityState(readFile, directories, '/home/x')
    expect(state.hasNkey).toBe(true)
    expect(state.linked).toBe(false)
  })

  it('ignores a stale pending flag that names a different identity', () => {
    const readFile = (path: string): string => {
      if (path.endsWith('.pending')) return 'UDIFFERENT'
      if (path.endsWith('credentials.json')) return credentialsWithNkey(NKEY)
      return ''
    }
    const directories = (path: string): string[] => path.endsWith('.config/vclaw') ? ['.pending'] : []
    expect(readVclawIdentityState(readFile, directories, '/home/x').linked).toBe(true)
  })

  it('lets an existing spool outrank a pending flag — that identity already worked', () => {
    const readFile = (path: string): string => {
      if (path.endsWith('.pending')) return NKEY
      if (path.endsWith('credentials.json')) return credentialsWithNkey(NKEY)
      return ''
    }
    const directories = (path: string): string[] => {
      if (path.endsWith('.config/vclaw')) return ['.pending']
      return [`default__${SELF8}.jsonl`]
    }
    expect(readVclawIdentityState(readFile, directories, '/home/x').linked).toBe(true)
  })
})

const verb = (partial: Partial<VclawVerbOutcome>): VclawVerbOutcome => ({ state: 'ok', exit: 0, data: {}, text: '', ...partial })

interface ScriptStep {
  argv: string[]
  answer: VclawVerbOutcome
  progress?: string[]
  /** Await before resolving, so a test can observe the flow while a verb is pending. */
  gate?: Promise<void>
}

function scriptedRunner(script: ScriptStep[]): { runner: VclawVerbRunner; calls: string[][] } {
  const calls: string[][] = []
  let index = 0
  return {
    calls,
    runner: async (argv, onProgress) => {
      calls.push([...argv])
      const step = script[index++]
      if (!step) throw new Error(`unexpected verb: ${argv.join(' ')}`)
      if (argv.length !== step.argv.length || argv.some((argument, at) => argument !== step.argv[at])) {
        throw new Error(`expected ${step.argv.join(' ')}, got ${argv.join(' ')}`)
      }
      for (const line of step.progress ?? []) onProgress?.(line)
      if (step.gate) await step.gate
      return step.answer
    },
  }
}

const SIGNED_IN = verb({ data: { human: 'signed-in' }, text: 'signed in' })
const SIGNIN_ARGV = ['signin', '--wait', '600000']
const LOGIN_PROBE_ARGV = ['login', '--wait', '0']
const LOGIN_POLL_ARGV = ['login', '--wait', '300000']
const SIGNUP_ARGV = ['signup', '--wait', '0']
const APPROVED = verb({ data: { claim: 'approved', nkey: NKEY }, text: 'already authenticated' })
const NEEDS_SIGNUP = verb({ state: 'unavailable', exit: 4, data: { needsSignup: true }, text: 'no identity on this host' })
const PENDING_LINK = 'https://login.vclawhub.com/a/hash'

const pendingClaim = (url = PENDING_LINK): VclawVerbOutcome =>
  verb({ state: 'degraded', data: { claim: 'pending', claimUrl: url }, text: 'waiting for approval' })

const signupLink = (url = 'https://claim/a/2?proof=y'): VclawVerbOutcome =>
  verb({ state: 'degraded', data: { claimed: false, claimUrl: url }, text: 'claim link for anon' })

// Flush pending microtasks until the flow reaches an observable checkpoint.
async function until(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (check()) return
    await Promise.resolve()
  }
  throw new Error('flow did not reach the expected checkpoint')
}

describe('connect flow — sign-in, immediate claim link, bounded approval poll', () => {
  it('treats an already-approved identity as authenticated at the no-wait login probe', async () => {
    const steps: ConnectAgentStep[] = []
    const { runner, calls } = scriptedRunner([
      { argv: SIGNIN_ARGV, answer: SIGNED_IN },
      { argv: LOGIN_PROBE_ARGV, answer: APPROVED },
    ])
    const outcome = await runConnectFlow(runner, { onStep: (step) => steps.push(step) })
    expect(outcome.status).toBe('authenticated')
    expect(calls).toEqual([SIGNIN_ARGV, LOGIN_PROBE_ARGV])
    expect(steps).toEqual([{ step: 'authenticated' }])
  })

  it('surfaces a pending claim link from the no-wait login probe, then polls with login milliseconds', async () => {
    const steps: ConnectAgentStep[] = []
    const { runner, calls } = scriptedRunner([
      { argv: SIGNIN_ARGV, answer: SIGNED_IN },
      { argv: LOGIN_PROBE_ARGV, answer: pendingClaim() },
      { argv: LOGIN_POLL_ARGV, answer: pendingClaim() },
    ])
    const outcome = await runConnectFlow(runner, { onStep: (step) => steps.push(step) })
    expect(outcome).toEqual({ status: 'link', claimUrl: PENDING_LINK, message: 'waiting for approval' })
    expect(calls).toEqual([SIGNIN_ARGV, LOGIN_PROBE_ARGV, LOGIN_POLL_ARGV])
    expect(steps).toEqual([{ step: 'claim', url: PENDING_LINK }])
  })

  it('opens the claim while the approval poll is still pending (F1: no 90 s blind wait)', async () => {
    let releasePoll!: () => void
    const pollGate = new Promise<void>((resolve) => { releasePoll = resolve })
    const steps: ConnectAgentStep[] = []
    const { runner, calls } = scriptedRunner([
      { argv: SIGNIN_ARGV, answer: SIGNED_IN },
      { argv: LOGIN_PROBE_ARGV, answer: pendingClaim() },
      { argv: LOGIN_POLL_ARGV, answer: APPROVED, gate: pollGate },
    ])
    const flow = runConnectFlow(runner, { onStep: (step) => steps.push(step) })
    await until(() => calls.length === 3)
    expect(steps).toEqual([{ step: 'claim', url: PENDING_LINK }])
    expect(calls).toEqual([SIGNIN_ARGV, LOGIN_PROBE_ARGV, LOGIN_POLL_ARGV])
    releasePoll()
    const outcome = await flow
    expect(outcome.status).toBe('authenticated')
    expect(steps).toEqual([{ step: 'claim', url: PENDING_LINK }, { step: 'authenticated' }])
  })

  it('emits the human sign-in URL once from progress, before the claim step', async () => {
    const steps: ConnectAgentStep[] = []
    const authorizeUrl = 'https://auth.vclawhub.com/oauth2/authorize?client_id=vizmaster&code_challenge=abc123&state=s1'
    const { runner } = scriptedRunner([
      {
        argv: SIGNIN_ARGV,
        answer: SIGNED_IN,
        progress: [
          'vclaw signin — open this link in a browser and sign in:',
          `  <${authorizeUrl}>`,
          `  ${authorizeUrl}&duplicate=1`,
          'listening on http://localhost:41720/callback (up to 600s)',
        ],
      },
      { argv: LOGIN_PROBE_ARGV, answer: pendingClaim() },
      { argv: LOGIN_POLL_ARGV, answer: APPROVED },
    ])
    const outcome = await runConnectFlow(runner, { onStep: (step) => steps.push(step) })
    expect(steps).toEqual([
      { step: 'auth', url: authorizeUrl },
      { step: 'claim', url: PENDING_LINK },
      { step: 'authenticated' },
    ])
    expect(outcome.status).toBe('authenticated')
  })

  it('reports signin_timeout when signin exits 0 with a pending human, and never runs login', async () => {
    const steps: ConnectAgentStep[] = []
    const { runner, calls } = scriptedRunner([
      { argv: SIGNIN_ARGV, answer: verb({ data: { human: 'pending' }, text: 'human sign-in timed out' }) },
    ])
    const outcome = await runConnectFlow(runner, { onStep: (step) => steps.push(step) })
    expect(outcome).toEqual({ status: 'error', code: 'signin_timeout', message: 'human sign-in timed out' })
    expect(calls).toEqual([SIGNIN_ARGV])
    expect(steps).toEqual([{ step: 'error', message: 'human sign-in timed out' }])
  })

  it('reports signin_failed when the signin listener cannot bind for a non-port reason', async () => {
    const { runner, calls } = scriptedRunner([
      { argv: SIGNIN_ARGV, answer: verb({ state: 'unavailable', exit: 3, data: { reason: 'EACCES' }, text: 'cannot listen on loopback' }) },
    ])
    const outcome = await runConnectFlow(runner)
    expect(outcome).toEqual({ status: 'error', code: 'signin_failed', message: 'cannot listen on loopback' })
    expect(calls).toEqual([SIGNIN_ARGV])
  })

  it('fails cleanly on EADDRINUSE without emitting an auth URL for a listener it does not own', async () => {
    const steps: ConnectAgentStep[] = []
    const authorizeUrl = 'https://auth.vclawhub.com/oauth2/authorize?code_challenge=abc123'
    const { runner } = scriptedRunner([
      {
        argv: SIGNIN_ARGV,
        answer: verb({ state: 'unavailable', exit: 3, data: { reason: 'EADDRINUSE' }, text: 'cannot bind 127.0.0.1:41720' }),
        progress: [authorizeUrl],
      },
    ])
    const outcome = await runConnectFlow(runner, {
      onStep: (step) => steps.push(step),
      confirmSigninListener: async () => false,
    })
    expect(outcome.status).toBe('error')
    expect(outcome.code).toBe('signin_listener_busy')
    expect(steps).toEqual([{ step: 'error', message: 'cannot bind 127.0.0.1:41720' }])
  })

  it('refuses BEFORE running signin when the callback port is already occupied (pre-bind state stays intact)', async () => {
    const steps: ConnectAgentStep[] = []
    const { runner, calls } = scriptedRunner([])
    const outcome = await runConnectFlow(runner, {
      onStep: (step) => steps.push(step),
      checkSigninPort: async () => false,
    })
    expect(outcome.status).toBe('error')
    expect(outcome.code).toBe('signin_listener_busy')
    expect(calls).toEqual([])
    expect(steps[0]).toMatchObject({ step: 'error' })
  })

  it('waits for the callback listener before opening the auth page (F9)', async () => {
    const steps: ConnectAgentStep[] = []
    const authorizeUrl = 'https://auth.vclawhub.com/oauth2/authorize?code_challenge=abc123'
    let confirm!: (bound: boolean) => void
    let confirmStarted = false
    const confirmation = new Promise<boolean>((resolve) => { confirm = resolve })
    const { runner } = scriptedRunner([
      { argv: SIGNIN_ARGV, answer: SIGNED_IN, progress: [authorizeUrl] },
      { argv: LOGIN_PROBE_ARGV, answer: APPROVED },
    ])
    const flow = runConnectFlow(runner, {
      confirmSigninListener: () => { confirmStarted = true; return confirmation },
      onStep: (step) => steps.push(step),
    })
    await until(() => confirmStarted)
    expect(steps).toEqual([])
    confirm(true)
    const outcome = await flow
    expect(outcome.status).toBe('authenticated')
    expect(steps).toEqual([{ step: 'auth', url: authorizeUrl }, { step: 'authenticated' }])
  })

  it('does not open an auth URL when the listener was never confirmed', async () => {
    const steps: ConnectAgentStep[] = []
    const authorizeUrl = 'https://auth.vclawhub.com/oauth2/authorize?code_challenge=abc123'
    const { runner } = scriptedRunner([
      { argv: SIGNIN_ARGV, answer: SIGNED_IN, progress: [authorizeUrl] },
      { argv: LOGIN_PROBE_ARGV, answer: APPROVED },
    ])
    const outcome = await runConnectFlow(runner, {
      confirmSigninListener: async () => false,
      onStep: (step) => steps.push(step),
    })
    expect(outcome.status).toBe('authenticated')
    expect(steps).toEqual([{ step: 'authenticated' }])
  })

  it('cancels a pending 10-minute signin without waiting for the verb (F10)', async () => {
    const steps: ConnectAgentStep[] = []
    const controller = new AbortController()
    const never: VclawVerbRunner = () => new Promise<VclawVerbOutcome>(() => undefined)
    const flow = runConnectFlow(never, {
      signal: controller.signal,
      onStep: (step) => steps.push(step),
    })
    controller.abort()
    const outcome = await flow
    expect(outcome).toEqual({ status: 'error', code: 'cancelled', message: 'Connect cancelled.' })
    expect(steps).toEqual([])
  })

  it('runs signup only when login says needsSignup, and surfaces signup link immediately', async () => {
    const steps: ConnectAgentStep[] = []
    let releasePoll!: () => void
    const pollGate = new Promise<void>((resolve) => { releasePoll = resolve })
    const { runner, calls } = scriptedRunner([
      { argv: SIGNIN_ARGV, answer: SIGNED_IN },
      { argv: LOGIN_PROBE_ARGV, answer: NEEDS_SIGNUP },
      { argv: SIGNUP_ARGV, answer: signupLink() },
      { argv: LOGIN_POLL_ARGV, answer: APPROVED, gate: pollGate },
    ])
    const flow = runConnectFlow(runner, { onStep: (step) => steps.push(step) })
    await until(() => calls.length === 4)
    expect(steps).toEqual([{ step: 'claim', url: 'https://claim/a/2?proof=y' }])
    expect(calls.map((argv) => argv[0])).toEqual(['signin', 'login', 'signup', 'login'])
    releasePoll()
    const outcome = await flow
    expect(outcome.status).toBe('authenticated')
  })

  it('keeps the signup link visible even when signup recorded it with a non-zero exit', async () => {
    // signup's approved-but-local-write-failed class keeps claimUrl in data so
    // the caller can still finish in the browser without minting a new claim.
    const { runner } = scriptedRunner([
      { argv: SIGNIN_ARGV, answer: SIGNED_IN },
      { argv: LOGIN_PROBE_ARGV, answer: NEEDS_SIGNUP },
      { argv: SIGNUP_ARGV, answer: verb({ state: 'unavailable', exit: 3, data: { sessionId: 's', claimUrl: 'https://claim/a/3' }, text: 'local write failed' }) },
      { argv: LOGIN_POLL_ARGV, answer: pendingClaim('https://claim/a/3') },
    ])
    const outcome = await runConnectFlow(runner)
    expect(outcome).toEqual({ status: 'link', claimUrl: 'https://claim/a/3', message: 'waiting for approval' })
  })

  it('does not run signup on a fabric fault (exit 3) — the same wall would meet it', async () => {
    const { runner, calls } = scriptedRunner([
      { argv: SIGNIN_ARGV, answer: SIGNED_IN },
      { argv: LOGIN_PROBE_ARGV, answer: verb({ state: 'unavailable', exit: 3, text: 'cannot reach the fabric' }) },
    ])
    const outcome = await runConnectFlow(runner)
    expect(outcome.status).toBe('error')
    expect(calls).toEqual([SIGNIN_ARGV, LOGIN_PROBE_ARGV])
  })

  it('reports error when signup fails too, carrying signup text', async () => {
    const { runner } = scriptedRunner([
      { argv: SIGNIN_ARGV, answer: SIGNED_IN },
      { argv: LOGIN_PROBE_ARGV, answer: NEEDS_SIGNUP },
      { argv: SIGNUP_ARGV, answer: verb({ state: 'unavailable', exit: 4, text: 'signup was refused' }) },
    ])
    const outcome = await runConnectFlow(runner)
    expect(outcome).toEqual({ status: 'error', message: 'signup was refused' })
  })

  it('does NOT become authenticated on login exit 0 without an approval marker (F7)', async () => {
    const { runner } = scriptedRunner([
      { argv: SIGNIN_ARGV, answer: SIGNED_IN },
      { argv: LOGIN_PROBE_ARGV, answer: verb({ state: 'ok', data: {}, text: 'login said nothing useful' }) },
    ])
    const outcome = await runConnectFlow(runner)
    expect(outcome.status).toBe('error')
    expect(outcome.code).toBe('claim_unconfirmed')
  })

  it('does NOT become authenticated on signup exit 0 without a link or claim marker (F7)', async () => {
    const { runner } = scriptedRunner([
      { argv: SIGNIN_ARGV, answer: SIGNED_IN },
      { argv: LOGIN_PROBE_ARGV, answer: NEEDS_SIGNUP },
      { argv: SIGNUP_ARGV, answer: verb({ state: 'degraded', data: { kind: 'existing_credentials' }, text: 'already signed up' }) },
    ])
    const outcome = await runConnectFlow(runner)
    expect(outcome.status).toBe('error')
    expect(outcome.code).toBe('signup_incomplete')
  })

  it('waits the documented units: signin/login in milliseconds, signup in seconds', async () => {
    expect(CONNECT_SIGNIN_WAIT_MS).toBe(600_000)
    expect(CONNECT_LOGIN_WAIT_MS).toBe(300_000)
    expect(CONNECT_SIGNUP_WAIT_SECONDS).toBe(0)
    const { runner, calls } = scriptedRunner([
      { argv: ['signin', '--wait', '120000'], answer: SIGNED_IN },
      // The link probe is deliberately no-wait; `loginWaitMs` governs the
      // bounded approval poll that follows the claim link.
      { argv: ['login', '--wait', '0'], answer: NEEDS_SIGNUP },
      { argv: ['signup', '--wait', '90'], answer: signupLink() },
      { argv: ['login', '--wait', '45000'], answer: pendingClaim('https://claim/a/2?proof=y') },
    ])
    const outcome = await runConnectFlow(runner, { signinWaitMs: 120_000, loginWaitMs: 45_000, signupWaitSeconds: 90 })
    expect(outcome.status).toBe('link')
    expect(calls).toEqual([
      ['signin', '--wait', '120000'],
      ['login', '--wait', '0'],
      ['signup', '--wait', '90'],
      ['login', '--wait', '45000'],
    ])
  })
})

describe('signinPortFromConfig', () => {
  it('reads oidc.signin-port and defaults to the registered port', () => {
    expect(signinPortFromConfig({ oidc: { 'signin-port': 41999 } })).toBe(41_999)
    expect(signinPortFromConfig({ oidc: { 'signin-port': '41999' } })).toBe(41_999)
    expect(signinPortFromConfig({ oidc: {} })).toBe(DEFAULT_SIGNIN_PORT)
    expect(signinPortFromConfig({})).toBe(DEFAULT_SIGNIN_PORT)
    expect(signinPortFromConfig(null)).toBe(DEFAULT_SIGNIN_PORT)
    expect(signinPortFromConfig({ oidc: { 'signin-port': 'not a port' } })).toBe(DEFAULT_SIGNIN_PORT)
  })
})

// ── connect-flow guards (operator ruling after the 2026-11-19 mint incident) ──

const VALID_ENCODED_SEED = `SU${'A'.repeat(56)}`

describe('inspectCredentialsState — fail-closed shape validation', () => {
  const read = (body: string | null): (path: string) => string => (_path) => {
    if (body === null) throw new Error('ENOENT')
    return body
  }
  const validBody = JSON.stringify({ name: 'probe', public_key: NKEY, seed: VALID_ENCODED_SEED })

  it('absent when no credentials file exists', () => {
    expect(inspectCredentialsState(read(null), '/home/x')).toBe('absent')
  })

  it('valid when public_key and an 58-char encoded seed both shape-check', () => {
    expect(inspectCredentialsState(read(validBody), '/home/x')).toBe('valid')
  })

  it('INVALID when the file exists but the seed is malformed — even with a good public key', () => {
    // The exact incident shape: a seed that does not decode to the 36-byte encoded layout.
    expect(inspectCredentialsState(read(JSON.stringify({ public_key: NKEY, seed: `SU${'A'.repeat(54)}` })), '/home/x')).toBe('invalid')
    expect(inspectCredentialsState(read(JSON.stringify({ public_key: NKEY, seed: 'not base32 !!!' })), '/home/x')).toBe('invalid')
  })

  it('INVALID when the public key is missing or not U-form', () => {
    expect(inspectCredentialsState(read(JSON.stringify({ seed: VALID_ENCODED_SEED })), '/home/x')).toBe('invalid')
    expect(inspectCredentialsState(read(JSON.stringify({ public_key: 'Xshort', seed: VALID_ENCODED_SEED }), ), '/home/x')).toBe('invalid')
  })

  it('INVALID on unparsable JSON', () => {
    expect(inspectCredentialsState(read('{not json'), '/home/x')).toBe('invalid')
  })
})

describe('connect flow guards', () => {
  it('FAILS CLOSED on malformed existing credentials: typed refusal, runner never called', async () => {
    const { runner, calls } = scriptedRunner([])
    const outcome = await runConnectFlow(runner, { credentialsState: 'invalid' })
    expect(outcome.status).toBe('error')
    expect(outcome.code).toBe('credentials_invalid')
    expect(calls).toEqual([])
    expect(outcome.message).toMatch(/malformed/i)
  })

  it('refuses signup in a verification context after login — no mint path and no escape hatch', async () => {
    const { runner, calls } = scriptedRunner([
      { argv: LOGIN_PROBE_ARGV, answer: NEEDS_SIGNUP },
    ])
    const guards: ConnectFlowGuards = { verificationContext: true }
    const outcome = await runConnectFlow(runner, guards)
    expect(outcome.status).toBe('error')
    expect(outcome.code).toBe('signup_refused_in_verification')
    expect(calls.map((argv) => argv[0])).toEqual(['login'])
  })

  it('returns a pending claim link without an approval poll in a verification context', async () => {
    const { runner, calls } = scriptedRunner([
      { argv: LOGIN_PROBE_ARGV, answer: pendingClaim() },
    ])
    const outcome = await runConnectFlow(runner, { verificationContext: true })
    expect(outcome).toEqual({ status: 'link', claimUrl: PENDING_LINK, message: 'waiting for approval' })
    expect(calls).toEqual([LOGIN_PROBE_ARGV])
  })

  it('skips human sign-in in a verification context — no signin call, no auth step', async () => {
    const steps: ConnectAgentStep[] = []
    const { runner, calls } = scriptedRunner([
      { argv: LOGIN_PROBE_ARGV, answer: APPROVED },
    ])
    const outcome = await runConnectFlow(runner, { verificationContext: true, onStep: (step) => steps.push(step) })
    expect(outcome.status).toBe('authenticated')
    expect(calls).toEqual([LOGIN_PROBE_ARGV])
    expect(steps).toEqual([{ step: 'authenticated' }])
  })

  it('keeps the interactive path unchanged: signup still runs outside verification contexts', async () => {
    const { runner, calls } = scriptedRunner([
      { argv: SIGNIN_ARGV, answer: SIGNED_IN },
      { argv: LOGIN_PROBE_ARGV, answer: NEEDS_SIGNUP },
      { argv: SIGNUP_ARGV, answer: signupLink() },
      { argv: LOGIN_POLL_ARGV, answer: pendingClaim('https://claim/a/1?proof=x') },
    ])
    const outcome = await runConnectFlow(runner)
    expect(outcome.status).toBe('link')
    expect(calls.map((argv) => argv[0])).toEqual(['signin', 'login', 'signup', 'login'])
  })
})

describe('verification context from argv/env', () => {
  const smokeArgv = ['/exe', '--packaged-smoke=/tmp/ready.json']
  const cleanEnv = (): NodeJS.ProcessEnv => {
    const previous = { vizmaster: process.env.VIZMASTER_VERIFICATION, vclaw: process.env.VCLAW_VERIFICATION, hatch: process.env.VCLAW_ALLOW_UNAPPROVED }
    delete process.env.VIZMASTER_VERIFICATION
    delete process.env.VCLAW_VERIFICATION
    delete process.env.VCLAW_ALLOW_UNAPPROVED
    return previous
  }
  const restoreEnv = (previous: NodeJS.ProcessEnv): void => {
    if (previous.vizmaster === undefined) delete process.env.VIZMASTER_VERIFICATION
    else process.env.VIZMASTER_VERIFICATION = previous.vizmaster
    if (previous.vclaw === undefined) delete process.env.VCLAW_VERIFICATION
    else process.env.VCLAW_VERIFICATION = previous.vclaw
    if (previous.hatch === undefined) delete process.env.VCLAW_ALLOW_UNAPPROVED
    else process.env.VCLAW_ALLOW_UNAPPROVED = previous.hatch
  }

  it('detects the packaged-smoke flag and reports the removed hatch as unsupported', () => {
    const previous = cleanEnv()
    try {
      const errors: string[] = []
      const originalError = console.error
      console.error = (message: unknown) => { errors.push(String(message)) }
      try {
        const context = connectFlowContextFromArgv([...smokeArgv, '--allow-unapproved'])
        expect(context).toEqual({ verificationContext: true })
        expect(errors.join('\n')).toMatch(/no longer supported/)
      } finally {
        console.error = originalError
      }
    } finally {
      restoreEnv(previous)
    }
  })

  it('detects the VCLAW_/VIZMASTER_ verification env as the same context', () => {
    const previous = cleanEnv()
    process.env.VCLAW_VERIFICATION = '1'
    try {
      expect(connectFlowContextFromArgv(['/exe'])).toEqual({ verificationContext: true })
    } finally {
      restoreEnv(previous)
    }
  })

  it('plain argv is neither verification nor an escape hatch', () => {
    const previous = cleanEnv()
    try {
      expect(connectFlowContextFromArgv(['/exe'])).toEqual({ verificationContext: false })
    } finally {
      restoreEnv(previous)
    }
  })
})
