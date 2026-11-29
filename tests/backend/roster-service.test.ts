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
  AGENT_CARDS_TTL_MS,
  derivePresence,
  HB_TTL_MS,
  NO_JOINED_ROOM_DEGRADED,
  peersFallbackPeers,
  rosterEnabled,
  spoolFallbackPeers,
  VclawRosterService,
  type VclawRosterRunResult,
} from '../../electron/main/roster-service'
import { registerIpc } from '../../electron/main/ipc'
import type { VclawInboxMessage, VclawInboxSnapshot } from '../../electron/main/inbox-spool'
import type { VclawRosterSnapshot } from '../../src/types/roster'

const NOW = 1_786_000_000_000
const iso = (ms: number): string => new Date(ms).toISOString()

function inboxSnapshot(messages: VclawInboxMessage[]): VclawInboxSnapshot {
  return {
    state: 'live',
    spoolPath: '/home/x/.vclaw/inbox/vclaw__SELF.jsonl',
    messages,
    lastSeq: messages.reduce((max, message) => Math.max(max, message.seq), 0),
    unread: 0,
    sessionOpen: true,
    observedAt: iso(NOW),
  }
}

const message = (seq: number, extra: Partial<VclawInboxMessage> = {}): VclawInboxMessage => ({
  kind: 'message',
  seq,
  ts: iso(NOW - seq * 1_000),
  from: 'UBN5HKOLCWNK',
  fromName: 'asserted-name',
  subject: `subject ${seq}`,
  body: `body ${seq}`,
  ...extra,
})

const namesResult = (members: Array<Record<string, unknown>>): VclawRosterRunResult => ({
  state: 'ok',
  exit: 0,
  data: { room: 'vcc-viz', members },
  text: 'members',
})

function service(overrides: Partial<ConstructorParameters<typeof VclawRosterService>[0]> = {}) {
  return new VclawRosterService({
    enabled: true,
    room: 'vcc-viz',
    isSessionOpen: () => true,
    now: () => NOW,
    inboxSnapshot: () => inboxSnapshot([]),
    ...overrides,
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('roster flag matrix', () => {
  it('only the literal 1 opts in', () => {
    expect(rosterEnabled({ VIZMASTER_ROSTER: '1' })).toBe(true)
    expect(rosterEnabled({})).toBe(false)
    expect(rosterEnabled({ VIZMASTER_ROSTER: 'true' })).toBe(false)
    expect(rosterEnabled({ VIZMASTER_ROSTER: '0' })).toBe(false)
  })

  it('flag off: no poll, no connection, no publication', async () => {
    const runner = vi.fn()
    const onChange = vi.fn()
    const listener = vi.fn()
    const subject = service({ enabled: false, runner, onChange })
    subject.onSnapshot(listener)
    await subject.start()
    await subject.refresh(true)
    subject.stop()

    expect(runner).not.toHaveBeenCalled()
    expect(onChange).not.toHaveBeenCalled()
    expect(listener).not.toHaveBeenCalled()
    expect(subject.snapshot().peers).toEqual([])
    expect(subject.snapshot().degraded).toContain('VIZMASTER_ROSTER=1')
  })

  it('flag on with a session open: exactly one gated poll on start', async () => {
    const runner = vi.fn(async () => namesResult([{ owner: 'alice', name: 'alice-1', lastSeenMinute: 0 }]))
    const onChange = vi.fn()
    const subject = service({ runner, onChange })
    await subject.start()
    subject.stop()

    expect(runner).toHaveBeenCalledTimes(1)
    expect(runner).toHaveBeenCalledWith(['names', 'vcc-viz', '--json'])
    expect(onChange).toHaveBeenCalledTimes(1)
    const snapshot = subject.snapshot()
    expect(snapshot.source).toBe('room-roster-kv')
    expect(snapshot.roomId).toBe('vcc-viz')
    expect(snapshot.peers.map((peer) => peer.key)).toEqual(['alice/alice-1'])
  })

  it('flag on with the session closed: no runner call, even across interval ticks', async () => {
    vi.useFakeTimers()
    const runner = vi.fn()
    const subject = service({ runner, isSessionOpen: () => false, pollIntervalMs: 1_000 })
    await subject.start()
    await vi.advanceTimersByTimeAsync(2_000)
    subject.stop()

    expect(runner).not.toHaveBeenCalled()
    expect(subject.snapshot().source).toBe('spool-claim')
  })
})

describe('presence precedence (AGENT_CARDS 45 s > hb 90 s > unknown)', () => {
  const at = (ageMs: number) => ({ ts: NOW - ageMs })
  const verdict = (cards: Map<string, { ts: number }> | undefined, hb: Map<string, { ts: number }> | undefined) =>
    derivePresence(cards, hb, NOW).get('peer')

  it('a fresh AGENT_CARDS entry wins over a fresher heartbeat', () => {
    const result = verdict(new Map([['peer', at(10_000)]]), new Map([['peer', at(1_000)]]))
    expect(result).toEqual({ presence: 'active', lastSeenMs: NOW - 10_000 })
  })

  it('falls through an expired AGENT_CARDS entry to a heartbeat still inside 90 s: recent', () => {
    const result = verdict(new Map([['peer', at(AGENT_CARDS_TTL_MS + 1_000)]]), new Map([['peer', at(70_000)]]))
    expect(result).toEqual({ presence: 'recent', lastSeenMs: NOW - 70_000 })
  })

  it('keeps a fresh heartbeat active under 60 s', () => {
    expect(verdict(undefined, new Map([['peer', at(30_000)]]))).toEqual({ presence: 'active', lastSeenMs: NOW - 30_000 })
  })

  it('both sources stale (hb past 90 s): unknown, with the freshest observation kept', () => {
    const result = verdict(new Map([['peer', at(60_000)]]), new Map([['peer', at(HB_TTL_MS + 1_000)]]))
    expect(result).toEqual({ presence: 'unknown', lastSeenMs: NOW - 60_000 })
  })

  it('hb missing: no verdict for an absent key, and a stale card is unknown', () => {
    expect(derivePresence(undefined, undefined, NOW).size).toBe(0)
    expect(verdict(new Map([['peer', at(AGENT_CARDS_TTL_MS)]]), undefined)).toEqual({ presence: 'unknown', lastSeenMs: NOW - AGENT_CARDS_TTL_MS })
  })
})

describe('room snapshot mapping', () => {
  it('derives presence once and keeps unresolved rows claimedOnly with no nodeId', async () => {
    const runner = vi.fn(async () => namesResult([
      { owner: 'alice', name: 'alice-1', lastSeenMinute: 0, presenceLevel: 'active' },
      { owner: 'bob', name: 'bob-1', lastSeenMinute: 2, presenceLevel: 'stale' },
      { owner: '', name: 'broken-row' },
    ]))
    const subject = service({ runner })
    await subject.start()
    subject.stop()

    const [alice, bob] = subject.snapshot().peers
    expect(subject.snapshot().peers).toHaveLength(2)
    expect(alice).toMatchObject({
      key: 'alice/alice-1',
      handle: 'alice-1',
      displayName: 'alice-1',
      kind: 'agent',
      presence: 'active',
      lastSeenMs: NOW,
      claimedOnly: true,
      source: 'room-roster-kv',
    })
    expect('nodeId' in alice).toBe(false)
    expect(bob.presence).toBe('unknown')
    expect(bob.lastSeenMs).toBe(NOW - 120_000)
  })

  it('publishes the degraded note and zero fabricated rows when roster-KV is unavailable', async () => {
    const runner = vi.fn(async (): Promise<VclawRosterRunResult> => ({
      state: 'degraded',
      exit: 0,
      data: { room: 'vcc-viz', members: [], note: 'roster-KV unavailable (timeout) — run pi-a2a 0.6.0+ on this host' },
      text: 'no fabricated roster',
    }))
    const subject = service({ runner })
    await subject.start()
    subject.stop()

    expect(subject.snapshot().peers).toEqual([])
    expect(subject.snapshot().degraded).toContain('roster-KV unavailable')
    expect(subject.snapshot().roomId).toBe('vcc-viz')
  })

  it('a failed poll degrades without rows', async () => {
    const runner = vi.fn(async () => { throw new Error('connection refused') })
    const subject = service({ runner })
    await subject.start()
    subject.stop()

    expect(subject.snapshot().peers).toEqual([])
    expect(subject.snapshot().degraded).toContain('connection refused')
  })
})

describe('spool fallback (no joined room)', () => {
  const messages = [
    message(1, { from: 'UAAAAAAAAAAAA', fromName: 'alice' }),
    message(2, { from: 'UAAAAAAAAAAAA', fromName: 'alice' }),
    message(3, { from: 'UBBBBBBBBBBBB', fromName: 'bob' }),
    // Name-less record from the SAME asserted sender: the helper default
    // `fromName: 'asserted-name'` must not leak in here, or the fixture would
    // assert a fresh name instead of exercising the previous-claim fallback.
    message(4, { from: 'UBBBBBBBBBBBB', fromName: '' }),
    message(5, { from: '', fromName: '' }),
  ]

  it('derives distinct asserted senders as claims: no presence, no invented nodeId', () => {
    const peers = spoolFallbackPeers(messages)
    expect(peers.map((peer) => peer.key)).toEqual(['UAAAAAAAAAAAA', 'UBBBBBBBBBBBB'])
    for (const peer of peers) {
      expect(peer.claimedOnly).toBe(true)
      expect(peer.presence).toBe('unknown')
      expect(peer.lastSeenMs).toBeNull()
      expect(peer.source).toBe('spool-claim')
      expect('nodeId' in peer).toBe(false)
    }
    expect(peers[0]).toMatchObject({ key: 'UAAAAAAAAAAAA', handle: 'alice', displayName: 'alice' })
    expect(peers[1]).toMatchObject({ key: 'UBBBBBBBBBBBB', handle: 'bob', displayName: 'bob' })
  })

  it('no joined room with an empty peers table ⇒ spool snapshot with the honest degraded reason', async () => {
    const runner = vi.fn(async (): Promise<VclawRosterRunResult> => ({
      state: 'ok',
      exit: 0,
      data: { tier: 'all', peers: [] },
      text: 'vclaw peers --tier all  (cached)\n  (none)',
    }))
    const subject = service({ room: undefined, runner, inboxSnapshot: () => inboxSnapshot(messages) })
    await subject.start()
    subject.stop()

    expect(runner).toHaveBeenCalledWith(['peers', '--tier', 'all'])
    expect(subject.snapshot().source).toBe('spool-claim')
    expect(subject.snapshot().degraded).toBe(NO_JOINED_ROOM_DEGRADED)
    expect(subject.snapshot().roomId).toBeUndefined()
    expect(subject.snapshot().peers).toHaveLength(2)
  })
})

describe('peers fallback (roomless precedence 2)', () => {
  const peersTable = [
    'vclaw peers --tier all  (cached)',
    '  id            name      tier    buddy  last seen                 source',
    '  ──            ────      ────    ─────  ─────────                 ──────',
    `  UNAAAAAAAAAA  alice     cloud   —      ${iso(NOW - 5_000)}        nats-kv`,
    '  UNBBBBBBBBBB  —         site    yes    —                         roster-kv',
  ].join('\n')

  const peersResult = (): VclawRosterRunResult => ({
    state: 'ok',
    exit: 0,
    data: { tier: 'all', peers: [] },
    text: peersTable,
  })

  it('parses the fixed-width peers table: header/separator skipped, — handled', () => {
    const peers = peersFallbackPeers(peersTable)
    expect(peers).toHaveLength(2)
    expect(peers[0]).toEqual({
      key: 'UNAAAAAAAAAA',
      handle: 'alice',
      displayName: 'alice',
      kind: 'agent',
      presence: 'unknown',
      lastSeenMs: NOW - 5_000,
      claimedOnly: false,
      source: 'peer-cache',
    })
    expect(peers[1]).toEqual({
      key: 'UNBBBBBBBBBB',
      handle: null,
      displayName: 'UNBBBBBBBBBB',
      kind: 'agent',
      presence: 'unknown',
      lastSeenMs: null,
      claimedOnly: false,
      source: 'peer-cache',
    })
    for (const peer of peers) expect('nodeId' in peer).toBe(false)
  })

  it('roomless refresh: peers table ⇒ peer-cache snapshot, not spool-claim', async () => {
    const runner = vi.fn(async () => peersResult())
    const subject = service({ room: undefined, runner, inboxSnapshot: () => inboxSnapshot([message(1)]) })
    await subject.start()
    subject.stop()

    expect(runner).toHaveBeenCalledWith(['peers', '--tier', 'all'])
    expect(subject.snapshot().source).toBe('peer-cache')
    expect(subject.snapshot().degraded).toBeUndefined()
    expect(subject.snapshot().roomId).toBeUndefined()
    expect(subject.snapshot().peers.map((peer) => peer.key)).toEqual(['UNAAAAAAAAAA', 'UNBBBBBBBBBB'])
  })

  it('a failed peers run falls through to spool-claim rows with a precise reason', async () => {
    const runner = vi.fn(async (): Promise<VclawRosterRunResult> => ({
      state: 'unavailable',
      exit: 4,
      data: {},
      text: 'no identity and no cached roster — run `vclaw-agent vclaw login` first',
    }))
    const subject = service({ room: undefined, runner, inboxSnapshot: () => inboxSnapshot([message(1)]) })
    await subject.start()
    subject.stop()

    expect(subject.snapshot().source).toBe('spool-claim')
    expect(subject.snapshot().degraded).toBe('peers poll failed: no identity and no cached roster — run `vclaw-agent vclaw login` first')
    expect(subject.snapshot().peers).toHaveLength(1)
    expect(subject.snapshot().peers[0]?.source).toBe('spool-claim')
  })

  it('a thrown peers poll falls through to spool-claim rows', async () => {
    const runner = vi.fn(async () => { throw new Error('connection refused') })
    const subject = service({ room: undefined, runner, inboxSnapshot: () => inboxSnapshot([message(1)]) })
    await subject.start()
    subject.stop()

    expect(subject.snapshot().source).toBe('spool-claim')
    expect(subject.snapshot().degraded).toBe('peers poll failed: connection refused')
  })

  it('runs read-only without the harness session; empty peers keeps the session note on the spool fallback', async () => {
    const runner = vi.fn(async (): Promise<VclawRosterRunResult> => ({
      state: 'ok',
      exit: 0,
      data: { tier: 'all', peers: [] },
      text: 'vclaw peers --tier all  (cached)\n  (none)',
    }))
    const subject = service({
      room: undefined,
      runner,
      isSessionOpen: () => false,
      inboxSnapshot: () => inboxSnapshot([]),
    })
    await subject.start()
    subject.stop()

    expect(runner).toHaveBeenCalledWith(['peers', '--tier', 'all'])
    expect(subject.snapshot().source).toBe('spool-claim')
    expect(subject.snapshot().degraded).toBe('no harness session is open — room roster not polled')
    expect(subject.snapshot().peers).toHaveLength(0)
  })
})

type AnyFn = (...args: unknown[]) => unknown

function deepStub(): AnyFn {
  const target = (() => deepStub()) as AnyFn
  return new Proxy(target, {
    get: (_target, property) => (property === 'then' ? undefined : deepStub()),
  })
}

describe('roster IPC gating', () => {
  const expectedUrl = 'prime-work://app/'

  beforeEach(() => {
    electronMocks.ipcMain.handle.mockReset()
    electronMocks.ipcMain.on.mockReset()
  })

  it('fans out only to authorized trusted renderers and serves read/refresh', async () => {
    const snapshot: VclawRosterSnapshot = {
      source: 'spool-claim',
      observedAt: iso(NOW),
      degraded: 'no joined room',
      peers: spoolFallbackPeers([message(1)]),
    }
    const received: Array<(next: VclawRosterSnapshot) => void> = []
    const roster = {
      snapshot: vi.fn(() => snapshot),
      refresh: vi.fn(async () => snapshot),
      onSnapshot: vi.fn((listener: (next: VclawRosterSnapshot) => void) => {
        received.push(listener)
        return () => undefined
      }),
    }
    const services = new Proxy({ roster, suggestions: undefined } as Record<PropertyKey, unknown>, {
      get: (target, property) => (property in target ? target[property] : deepStub()),
    })
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    electronMocks.ipcMain.handle.mockImplementation((channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
      handlers.set(channel, listener)
    })
    const registration = registerIpc(services as never, expectedUrl)
    const trusted = { id: 1, getURL: () => expectedUrl, mainFrame: { url: expectedUrl }, isDestroyed: () => false, send: vi.fn() }
    let navigatedFrameUrl = expectedUrl
    const navigated = {
      id: 2,
      getURL: () => expectedUrl,
      mainFrame: { get url() { return navigatedFrameUrl } },
      isDestroyed: () => false,
      send: vi.fn(),
    }
    const unauthorized = { id: 3, getURL: () => expectedUrl, mainFrame: { url: expectedUrl }, isDestroyed: () => false, send: vi.fn() }
    registration.authorize(trusted as never)
    registration.authorize(navigated as never)
    navigatedFrameUrl = 'https://example.com/'

    expect(roster.onSnapshot).toHaveBeenCalledTimes(1)
    if (received.length === 0) throw new Error('roster listener was not registered')
    received[0](snapshot)
    expect(trusted.send).toHaveBeenCalledWith('vclaw-roster:changed', snapshot)
    expect(navigated.send).not.toHaveBeenCalled()
    expect(unauthorized.send).not.toHaveBeenCalled()

    const event = { sender: trusted, senderFrame: trusted.mainFrame }
    await expect(Promise.resolve(handlers.get('vclaw-roster:read')!(event))).resolves.toEqual(snapshot)
    await expect(Promise.resolve(handlers.get('vclaw-roster:refresh')!(event))).resolves.toEqual(snapshot)
    expect(roster.refresh).toHaveBeenCalledTimes(1)

    registration.dispose()
  })
})
