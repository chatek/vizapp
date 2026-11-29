import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electronMocks = vi.hoisted(() => ({
  app: {},
  ipcMain: {
    removeHandler: vi.fn(),
    handle: vi.fn(),
    on: vi.fn(),
    removeAllListeners: vi.fn(),
  },
  shell: { openExternal: vi.fn(), showItemInFolder: vi.fn() },
}))

vi.mock('electron', () => electronMocks)

import {
  ARC_TARGET_DETAIL,
  FabricIntentExecutor,
  PEER_SHARE_DETAIL,
  redactIntentDiagnostic,
  type FabricIntentRunner,
  type FabricIntentRunResult,
} from '../../electron/main/fabric-intents'
import { registerIpc } from '../../electron/main/ipc'
import { findRosterPeer } from '../../electron/main/roster-service'
import type { FabricIntent, FabricIntentResult } from '../../src/types/fabric-intents'
import type { VclawRosterPeer } from '../../src/types/roster'

const NOW = 1_786_000_000_000

const peer = (overrides: Partial<VclawRosterPeer> = {}): VclawRosterPeer => ({
  key: 'alice/alice-1',
  handle: 'alice-1',
  displayName: 'alice-1',
  kind: 'agent',
  presence: 'active',
  lastSeenMs: NOW,
  claimedOnly: false,
  source: 'room-roster-kv',
  nodeId: 'NODE_ALICE',
  ...overrides,
})

const connectIntent = (peerId: string): FabricIntent => ({ kind: 'consent', peerId, action: 'connect' })

const okResult = (text = 'following alice-1'): FabricIntentRunResult => ({ state: 'ok', exit: 0, data: {}, text })

function executor(peers: VclawRosterPeer[], runner: FabricIntentRunner = vi.fn(async () => okResult())): {
  subject: FabricIntentExecutor
  runner: FabricIntentRunner
  results: FabricIntentResult[]
} {
  const subject = new FabricIntentExecutor({
    roster: { findPeer: (peerId) => peers.find((row) => row.nodeId === peerId || row.key === peerId) },
    runner,
  })
  const results: FabricIntentResult[] = []
  subject.onResult((result) => results.push(result))
  return { subject, runner, results }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('roster peer lookup', () => {
  it('resolves by node_id and by raw key, never a display handle', () => {
    const rows = [
      peer(),
      peer({ key: 'bob/bob-1', nodeId: undefined, handle: 'bob-1', claimedOnly: true }),
    ]
    expect(findRosterPeer(rows, 'NODE_ALICE')?.key).toBe('alice/alice-1')
    expect(findRosterPeer(rows, 'bob/bob-1')?.key).toBe('bob/bob-1')
    expect(findRosterPeer(rows, 'bob-1')).toBeUndefined()
    expect(findRosterPeer(rows, '   ')).toBeUndefined()
  })
})

describe('identity gate (fail-closed before any verb)', () => {
  it('unknown peer → unknown_peer, runner never called', async () => {
    const { subject, runner, results } = executor([])
    const result = await subject.execute(connectIntent('NODE_MISSING'))
    expect(result.code).toBe('unknown_peer')
    expect(result.ok).toBe(false)
    expect(runner).not.toHaveBeenCalled()
    expect(results).toHaveLength(1)
    expect(results[0].code).toBe('unknown_peer')
  })

  it('claimedOnly row → unresolved_identity, runner never called', async () => {
    const claimed = peer({ key: 'alice', claimedOnly: true, nodeId: undefined })
    const { subject, runner, results } = executor([claimed])
    const result = await subject.execute(connectIntent('alice'))
    expect(result.code).toBe('unresolved_identity')
    expect(result.ok).toBe(false)
    expect(runner).not.toHaveBeenCalled()
    expect(results[0].code).toBe('unresolved_identity')
  })

  it('a blank node_id is unresolved even when claimedOnly is false', async () => {
    // The row is still in the snapshot and reachable by its raw key; the blank
    // node_id is what fails, so the lookup must not degrade this to unknown_peer.
    const { subject, runner, results } = executor([peer({ nodeId: '   ' })])
    await expect(subject.execute(connectIntent('alice/alice-1'))).resolves.toMatchObject({
      code: 'unresolved_identity',
      ok: false,
    })
    expect(results[0].code).toBe('unresolved_identity')
    expect(runner).not.toHaveBeenCalled()
  })

  it('a malformed dispatch answers invalid_intent without touching the roster', () => {
    const { subject, runner, results } = executor([peer()])
    subject.dispatch({ kind: 'consent', peerId: '', action: 'connect' })
    subject.dispatch({ kind: 'nope', peerId: 'NODE_ALICE' })
    expect(results.map((result) => result.code)).toEqual(['invalid_intent', 'invalid_intent'])
    expect(runner).not.toHaveBeenCalled()
  })
})

describe('connect → follow <handle> --kind discover', () => {
  it('runs exactly once with the resolved handle and ok on exit 0', async () => {
    const { subject, runner, results } = executor([peer()])
    const result = await subject.execute(connectIntent('NODE_ALICE'))

    expect(runner).toHaveBeenCalledTimes(1)
    expect(runner).toHaveBeenCalledWith(['follow', 'alice-1', '--kind', 'discover'])
    expect(result).toEqual({
      intent: connectIntent('NODE_ALICE'),
      ok: true,
      verb: 'follow',
      argv: ['follow', 'alice-1', '--kind', 'discover'],
      stdout: 'following alice-1',
      stderr: '',
    })
    expect(results).toEqual([result])
  })

  it('falls back to the roster key when a resolved row has no handle (documented handle boundary)', async () => {
    const { subject, runner } = executor([peer({ handle: null, key: 'alice/alice-1' })])
    await expect(subject.execute(connectIntent('NODE_ALICE'))).resolves.toMatchObject({ ok: true })
    expect(runner).toHaveBeenCalledWith(['follow', 'alice/alice-1', '--kind', 'discover'])
  })

  it('non-zero exit → verb_failed with the first redacted stderr line', async () => {
    const runner = vi.fn(async (): Promise<FabricIntentRunResult> => ({
      state: 'unavailable',
      exit: 3,
      data: {},
      text: 'connection refused at /Users/chance/.vclaw/config token=SUPERSECRETVALUE0123456789\nretry later',
    }))
    const { subject, results } = executor([peer()], runner)
    const result = await subject.execute(connectIntent('NODE_ALICE'))

    expect(result.ok).toBe(false)
    expect(result.code).toBe('verb_failed')
    expect(result.detail).toContain('connection refused')
    expect(result.detail).not.toContain('/Users')
    expect(result.detail).not.toContain('SUPERSECRETVALUE')
    expect(result.stderr).not.toContain('/Users')
    expect(results[0].code).toBe('verb_failed')
  })

  it('a throwing runner → verb_failed, never an escaped rejection', async () => {
    const runner = vi.fn(async () => { throw new Error('spawn failed') })
    const { subject } = executor([peer()], runner)
    await expect(subject.execute(connectIntent('NODE_ALICE'))).resolves.toMatchObject({ ok: false, code: 'verb_failed' })
  })

  it('dispatch emits the async result through the same fan-out', async () => {
    const { subject, runner, results } = executor([peer()])
    subject.dispatch(connectIntent('NODE_ALICE'))
    await vi.waitFor(() => expect(results).toHaveLength(1))
    expect(results[0]).toMatchObject({ ok: true, verb: 'follow' })
    expect(runner).toHaveBeenCalledTimes(1)
  })
})

describe('accept / request → ARC v0.3.0 target, never executed', () => {
  it.each(['accept', 'request'] as const)('%s answers arc_target_not_built with the exact detail', async (action) => {
    const { subject, runner, results } = executor([peer()])
    const result = await subject.execute({ kind: 'consent', peerId: 'NODE_ALICE', action })
    expect(result).toMatchObject({ ok: false, code: 'arc_target_not_built', detail: ARC_TARGET_DETAIL })
    expect(runner).not.toHaveBeenCalled()
    expect(results[0].code).toBe('arc_target_not_built')
  })
})

describe('share-show → no peer-directed verb', () => {
  it('a null showId → no_show, runner never called', async () => {
    const { subject, runner, results } = executor([peer()])
    const result = await subject.execute({ kind: 'share-show', peerId: 'NODE_ALICE', showId: null })
    expect(result).toMatchObject({ ok: false, code: 'no_show' })
    expect(runner).not.toHaveBeenCalled()
    expect(results[0].code).toBe('no_show')
  })

  it('an attached show → peer_share_not_built, never a bare public KB share', async () => {
    const { subject, runner, results } = executor([peer()])
    const result = await subject.execute({ kind: 'share-show', peerId: 'NODE_ALICE', showId: 'show-7' })
    expect(result).toMatchObject({ ok: false, code: 'peer_share_not_built', detail: PEER_SHARE_DETAIL })
    expect(runner).not.toHaveBeenCalled()
    expect(results[0].code).toBe('peer_share_not_built')
  })

  it('the identity gate precedes the show gate', async () => {
    const { subject } = executor([peer({ claimedOnly: true, nodeId: undefined })])
    await expect(subject.execute({ kind: 'share-show', peerId: 'alice/alice-1', showId: 'show-7' }))
      .resolves.toMatchObject({ code: 'unresolved_identity' })
  })
})

describe('diagnostic redaction', () => {
  it('removes absolute paths, credentials and long opaque tokens', () => {
    const redacted = redactIntentDiagnostic('/home/x/.vclaw/creds nkey=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdef Bad connection')
    expect(redacted).not.toContain('/home/x')
    expect(redacted).not.toContain('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdef')
    expect(redacted).toContain('connection')
  })
})

type AnyFn = (...args: unknown[]) => unknown

function deepStub(): AnyFn {
  const target = (() => deepStub()) as AnyFn
  return new Proxy(target, {
    get: (_target, property) => (property === 'then' ? undefined : deepStub()),
  })
}

describe('fabric intent IPC gating', () => {
  const expectedUrl = 'prime-work://app/'
  let handlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>

  beforeEach(() => {
    electronMocks.ipcMain.handle.mockReset()
    electronMocks.ipcMain.on.mockReset()
    electronMocks.ipcMain.removeAllListeners.mockReset()
    handlers = new Map()
    electronMocks.ipcMain.on.mockImplementation((channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
      handlers.set(channel, listener)
    })
  })

  function registrationWith(fabricIntents: Record<string, unknown>) {
    const services = new Proxy(
      { fabricIntents, suggestions: undefined } as Record<PropertyKey, unknown>,
      { get: (target, property) => (property in target ? target[property] : deepStub()) },
    )
    return registerIpc(services as never, expectedUrl)
  }

  it('dispatches only for authorized trusted renderers and fans results out the same way', () => {
    const received: Array<(result: FabricIntentResult) => void> = []
    const unsubscribe = vi.fn()
    const fabricIntents = {
      dispatch: vi.fn(),
      onResult: vi.fn((listener: (result: FabricIntentResult) => void) => {
        received.push(listener)
        return unsubscribe
      }),
    }
    const registration = registrationWith(fabricIntents)

    const trusted = { id: 1, getURL: () => expectedUrl, mainFrame: { url: expectedUrl }, isDestroyed: () => false, send: vi.fn() }
    let navigatedFrameUrl = expectedUrl
    const navigated = { id: 2, getURL: () => expectedUrl, mainFrame: { get url() { return navigatedFrameUrl } }, isDestroyed: () => false, send: vi.fn() }
    const unauthorized = { id: 3, getURL: () => expectedUrl, mainFrame: { url: expectedUrl }, isDestroyed: () => false, send: vi.fn() }
    registration.authorize(trusted as never)
    registration.authorize(navigated as never)
    navigatedFrameUrl = 'https://example.com/'

    // Result fan-out: trusted only.
    expect(received).toHaveLength(1)
    const result: FabricIntentResult = { ok: true, verb: 'follow', stdout: 'ok' }
    received[0](result)
    expect(trusted.send).toHaveBeenCalledWith('fabric-intent:result', result)
    expect(navigated.send).not.toHaveBeenCalled()
    expect(unauthorized.send).not.toHaveBeenCalled()

    // Dispatch: the verified trusted frame reaches the executor…
    const dispatch = handlers.get('fabric-intent:dispatch')
    if (dispatch === undefined) throw new Error('dispatch channel was not registered')
    const intent = connectIntent('NODE_ALICE')
    dispatch({ sender: trusted, senderFrame: trusted.mainFrame }, intent)
    expect(fabricIntents.dispatch).toHaveBeenCalledTimes(1)
    expect(fabricIntents.dispatch).toHaveBeenCalledWith(intent)

    // …while an unregistered sender is dropped (logged, never executed).
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    dispatch({ sender: unauthorized, senderFrame: unauthorized.mainFrame }, connectIntent('NODE_ALICE'))
    expect(fabricIntents.dispatch).toHaveBeenCalledTimes(1)
    warn.mockRestore()

    registration.dispose()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })
})
