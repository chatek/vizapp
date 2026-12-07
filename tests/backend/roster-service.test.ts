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
  emptyRosterSnapshot,
  findRosterPeer,
  HB_TTL_MS,
  NO_JOINED_ROOM_DEGRADED,
  peersFallbackPeers,
  rosterEnabled,
  spoolFallbackPeers,
  VclawRosterService,
  type VclawRosterRunResult,
} from '../../electron/main/roster-service'
import { registerIpc } from '../../electron/main/ipc'
import type { IdentityResolver } from '../../electron/main/identity-resolver'
import type { ConsentReading } from '../../electron/main/consent-client'
import type { VclawInboxMessage, VclawInboxSnapshot } from '../../electron/main/inbox-spool'
import type { VclawRosterSnapshot } from '../../src/types/roster'

const NOW = 1_786_000_000_000
const iso = (ms: number): string => new Date(ms).toISOString()

function inboxSnapshot(messages: VclawInboxMessage[]): VclawInboxSnapshot {
  return {
    state: 'live',
    identitySource: 'vclaw-legacy',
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
  it('explicit 1 enables on any profile', () => {
    expect(rosterEnabled({ VIZMASTER_ROSTER: '1' }, 'vizmaster')).toBe(true)
    expect(rosterEnabled({ VIZMASTER_ROSTER: '1' }, 'vclaw')).toBe(true)
    expect(rosterEnabled({ VIZMASTER_ROSTER: '1' })).toBe(true)
  })

  it('explicit 0 disables even the member profile', () => {
    expect(rosterEnabled({ VIZMASTER_ROSTER: '0' }, 'vizmaster')).toBe(false)
    expect(rosterEnabled({ VIZMASTER_ROSTER: '0' }, 'vclaw')).toBe(false)
    expect(rosterEnabled({ VIZMASTER_ROSTER: '0' })).toBe(false)
  })

  it('unset follows the member-profile default', () => {
    expect(rosterEnabled({}, 'vizmaster')).toBe(true)
    expect(rosterEnabled({}, 'vclaw')).toBe(false)
    expect(rosterEnabled({})).toBe(false)
  })

  it('any other value is treated as unset', () => {
    expect(rosterEnabled({ VIZMASTER_ROSTER: 'true' }, 'vizmaster')).toBe(true)
    expect(rosterEnabled({ VIZMASTER_ROSTER: 'true' }, 'vclaw')).toBe(false)
    expect(rosterEnabled({ VIZMASTER_ROSTER: 'true' })).toBe(false)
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

describe('hbLive seam (live presence between polls)', () => {
  it('merges with the names-fold heartbeats: freshest wins per key, other keys keep folded presence', async () => {
    const runner = vi.fn(async () => namesResult([
      { owner: 'alice', name: 'alice-1', lastSeenMinute: 0, presenceLevel: 'active' }, // folded ts = NOW
      { owner: 'bob', name: 'bob-1', lastSeenMinute: 2, presenceLevel: 'stale' }, // folded ts = NOW - 120s
    ]))
    const live = new Map<string, { ts: number }>([
      ['alice/alice-1', { ts: NOW - 300_000 }], // staler than the fold — fold must win
      ['bob/bob-1', { ts: NOW - 5_000 }], // fresher than the fold — live must win
    ])
    const subject = service({ runner, hbLive: () => live })
    await subject.start()
    subject.stop()

    const [alice, bob] = subject.snapshot().peers
    expect(alice.presence).toBe('active')
    expect(alice.lastSeenMs).toBe(NOW) // folded fresher than live
    expect(bob.presence).toBe('active') // live fresher than folded
    expect(bob.lastSeenMs).toBe(NOW - 5_000)
  })

  it('a live entry fresher than a stale hb row flips presence to active with lastSeenMs updated', async () => {
    const runner = vi.fn(async () => namesResult([
      { owner: 'bob', name: 'bob-1', lastSeenMinute: 5, presenceLevel: 'stale' }, // past the 90 s TTL → unknown
    ]))
    const subject = service({ runner, hbLive: () => new Map([['bob/bob-1', { ts: NOW - 10_000 }]]) })
    await subject.start()
    subject.stop()

    const [bob] = subject.snapshot().peers
    expect(bob.presence).toBe('active')
    expect(bob.lastSeenMs).toBe(NOW - 10_000)
  })

  it('refreshFromPresence recomputes the snapshot without a names poll', async () => {
    const runner = vi.fn(async () => namesResult([
      { owner: 'bob', name: 'bob-1', lastSeenMinute: 5, presenceLevel: 'stale' },
    ]))
    const live = new Map<string, { ts: number }>()
    let changeCount = 0
    let resolveChanged: () => void = () => {}
    const changed = new Promise<void>((resolve) => { resolveChanged = resolve })
    const subject = service({
      runner,
      hbLive: () => live,
      onChange: () => {
        changeCount += 1
        if (changeCount === 2) resolveChanged()
      },
    })
    await subject.start()
    // After start (1 poll), the publisher flushes a fresh reading and ticks.
    live.set('bob/bob-1', { ts: NOW - 1_000 })
    subject.refreshFromPresence()
    await changed

    expect(runner).toHaveBeenCalledTimes(1) // no extra poll
  })

  it('no hbLive option ⇒ unchanged behaviour', async () => {
    const runner = vi.fn(async () => namesResult([
      { owner: 'alice', name: 'alice-1', lastSeenMinute: 0, presenceLevel: 'active' },
    ]))
    const subject = service({ runner })
    await subject.start()
    subject.stop()

    expect(subject.snapshot().peers[0].presence).toBe('active')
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

// --- extended branch coverage (2026-11-30 release batch) ---

describe('peers table defensive parse', () => {
  it('drops blank lines, separators, titles, the header, and id-less rows', () => {
    const output = [
      '',
      '   ',
      '─'.repeat(20),
      '—'.repeat(20),
      'vclaw peers  (cached)',
      '(none)',
      'id  name  tier  buddy  last seen  source',
      '—  Ada  member  —  —  kv',
      'N-1  —  member  —  2026-11-30T01:00:00.000Z  kv',
      'N-2  Bob  member  —  not-a-date  kv',
    ].join('\n')
    const peers = peersFallbackPeers(output)
    expect(peers.map((peer) => [peer.key, peer.handle, peer.displayName, peer.lastSeenMs])).toEqual([
      ['N-1', null, 'N-1', Date.parse('2026-11-30T01:00:00.000Z')],
      ['N-2', 'Bob', 'Bob', null],
    ])
    for (const peer of peers) {
      expect(peer.claimedOnly).toBe(false)
      expect(peer.source).toBe('peer-cache')
      expect(peer.presence).toBe('unknown')
      expect(peer.nodeId).toBeUndefined()
    }
  })
})

describe('peer lookup and degraded snapshots', () => {
  it('emptyRosterSnapshot carries the reason with no rows', () => {
    const snapshot = emptyRosterSnapshot('why not', NOW)
    expect(snapshot).toEqual({ source: 'room-roster-kv', observedAt: iso(NOW), degraded: 'why not', peers: [] })
  })

  it('findRosterPeer matches nodeId or key, trims, and never fuzzy-matches a handle', () => {
    const peers = [
      { ...peersFallbackPeers('N-1  Ada  member  —  —  kv')[0]!, nodeId: 'node-1' },
      peersFallbackPeers('owner/name  Claims  member  —  —  kv')[0]!,
    ]
    expect(findRosterPeer(peers, 'node-1')?.key).toBe('N-1')
    expect(findRosterPeer(peers, 'owner/name')?.key).toBe('owner/name')
    expect(findRosterPeer(peers, '  owner/name  ')).toBeDefined()
    expect(findRosterPeer(peers, 'Ada')).toBeUndefined()
    expect(findRosterPeer(peers, '')).toBeUndefined()
    expect(findRosterPeer(peers, '   ')).toBeUndefined()
  })
})

describe('room rows: heartbeat fields and unusable rows', () => {
  it('maps lastSeenMinute and lastSeenAt into the heartbeat fold', async () => {
    const runner = vi.fn(async () => namesResult([
      { owner: 'alice', name: 'alice-1', lastSeenMinute: 0 },
      { owner: 'bob', name: 'bob-1', lastSeenAt: iso(NOW - 30_000) },
      { owner: 'carol', name: 'carol-1' },
      { owner: 'dave', name: 'dave-1', kind: 'human' },
      { owner: 'eve', name: 'eve-1', kind: 'triangle' },
      { owner: 'frank', name: 'frank-1', node_id: 'node-f' },
    ]))
    const subject = service({ runner })
    await subject.start()
    subject.stop()
    const byKey = new Map(subject.snapshot().peers.map((peer) => [peer.key, peer]))
    expect(byKey.get('alice/alice-1')).toMatchObject({ presence: 'active', lastSeenMs: NOW, claimedOnly: true })
    expect(byKey.get('bob/bob-1')).toMatchObject({ presence: 'active', lastSeenMs: NOW - 30_000 })
    expect(byKey.get('carol/carol-1')).toMatchObject({ presence: 'unknown', lastSeenMs: null })
    expect(byKey.get('dave/dave-1')).toMatchObject({ kind: 'human' })
    expect(byKey.get('eve/eve-1')).toMatchObject({ kind: 'agent' })
    expect(byKey.get('frank/frank-1')).toMatchObject({ nodeId: 'node-f', claimedOnly: false })
    expect(subject.findPeer('node-f')?.key).toBe('frank/frank-1')
    expect(subject.findPeer('eve/eve-1')).toBeDefined()
    expect(subject.findPeer('nobody')).toBeUndefined()
    expect(subject.findPeer('  ')).toBeUndefined()
  })

  it('degrades honestly when members carry no usable keys', async () => {
    const runner = vi.fn(async () => namesResult([
      { owner: 'alice' },
      { name: 'nameless-owner' },
    ]))
    const subject = service({ runner })
    await subject.start()
    subject.stop()
    expect(subject.snapshot().degraded).toBe('roster response carried no usable member rows — no fabricated roster')
    expect(subject.snapshot().peers).toEqual([])
  })

  it('surfaces the first line of a failed room poll and the default degraded note', async () => {
    const failing = service({ runner: vi.fn(async () => ({ state: 'unavailable', exit: 3, data: {}, text: 'first line\nsecond line' })) })
    await failing.start()
    failing.stop()
    expect(failing.snapshot().degraded).toBe('first line')

    const degradedNoNote = service({ runner: vi.fn(async () => ({ state: 'degraded', exit: 0, data: {}, text: '' })) })
    await degradedNoNote.start()
    degradedNoNote.stop()
    expect(degradedNoNote.snapshot().degraded).toBe('roster-KV unavailable — no fabricated roster')

    const degradedWithNote = service({ runner: vi.fn(async () => ({ state: 'degraded', exit: 0, data: { note: '  kv down  ' }, text: '' })) })
    await degradedWithNote.start()
    degradedWithNote.stop()
    expect(degradedWithNote.snapshot().degraded).toBe('kv down')

    const thrown = service({ runner: vi.fn(async () => { throw new Error('cli exploded') }) })
    await thrown.start()
    thrown.stop()
    expect(thrown.snapshot().degraded).toBe('room roster poll failed — cli exploded')
    expect(thrown.snapshot().peers).toEqual([])
  })

  it('keeps the room snapshot empty when the poll could not even run', async () => {
    // An in-process CLI run without a live human session degrades with the
    // precise reason instead of fabricating a roster.
    const subject = service({ runner: vi.fn(async () => ({ state: 'unavailable', exit: 1, data: {}, text: 'human-session-required: sign-in expired' })) })
    await subject.start()
    subject.stop()
    expect(subject.snapshot().degraded).toBe('human-session-required: sign-in expired')
    expect(subject.snapshot().peers).toEqual([])
    expect(subject.snapshot().source).toBe('room-roster-kv')
  })
})

describe('presence tick and change detection', () => {
  function deferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void
    const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise })
    return { promise, resolve }
  }

  const peersTable = 'N-1  Ada  member  —  2026-11-30T01:00:00.000Z  kv'

  it('starts with the honest not-polled-yet snapshot', () => {
    const subject = service({ runner: vi.fn() })
    expect(subject.snapshot().degraded).toBe('roster not polled yet')
    expect(subject.snapshot().peers).toEqual([])
  })

  it('refreshFromPresence is a no-op when disabled or not started', () => {
    const disabled = service({ enabled: false, runner: vi.fn() })
    disabled.refreshFromPresence()
    expect(disabled.snapshot().degraded).toContain('VIZMASTER_ROSTER=1')

    const notStarted = service({ runner: vi.fn() })
    notStarted.refreshFromPresence()
    expect(notStarted.snapshot().degraded).toBe('roster not polled yet')
  })

  it('falls back to a full compute when a tick lands before any source is cached', async () => {
    const gate = deferred<VclawRosterRunResult>()
    const runner = vi.fn(() => gate.promise)
    const subject = service({ room: undefined, runner, inboxSnapshot: () => undefined })
    const started = subject.start()
    // The start poll is still in flight; the presence tick re-runs the compute.
    subject.refreshFromPresence()
    const table = peersTable
    gate.resolve({ state: 'ok', exit: 0, data: {}, text: table })
    await started
    subject.stop()
    expect(runner).toHaveBeenCalledTimes(2)
    expect(subject.snapshot().source).toBe('peer-cache')
  })

  it('rebuilds a peer-cache snapshot from the cache and skips identical content', async () => {
    const runner = vi.fn(async () => ({ state: 'ok', exit: 0, data: {}, text: peersTable }))
    const onChange = vi.fn()
    const subject = service({ room: undefined, runner, inboxSnapshot: () => undefined, onChange })
    await subject.start()
    expect(subject.snapshot().source).toBe('peer-cache')
    subject.refreshFromPresence()
    // The cached-source recompute resolves in microtasks; setImmediate waits
    // for it without touching the wall clock.
    await new Promise((resolve) => setImmediate(resolve))
    // Identical rows and no hbLive movement: no second publish, no second poll.
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(runner).toHaveBeenCalledTimes(1)
    subject.stop()
  })

  it('rebuilds a spool snapshot from the cache when the spool changes', async () => {
    let messages = [message(1)]
    const runner = vi.fn(async () => ({ state: 'unavailable', exit: 7, data: {}, text: '' }))
    const onChange = vi.fn()
    const subject = service({ room: undefined, runner, inboxSnapshot: () => inboxSnapshot(messages), onChange })
    await subject.start()
    expect(subject.snapshot()).toMatchObject({ source: 'spool-claim', degraded: 'peers poll failed: exit 7' })
    expect(onChange).toHaveBeenCalledTimes(1)

    // A NEW sender (same one would dedupe to identical rows and not publish).
    messages = [message(1), { ...message(2), from: 'OTHERSENDER', fromName: 'other-claim' }]
    subject.refreshFromPresence()
    // The cached-source recompute resolves in microtasks; setImmediate waits
    // for it without touching the wall clock.
    await new Promise((resolve) => setImmediate(resolve))
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(subject.snapshot().peers.map((peer) => peer.key)).toEqual(['OTHERSENDER', 'UBN5HKOLCWNK'])
    subject.stop()
  })

  it('deduplicates concurrent refresh calls into one poll', async () => {
    const gate = deferred<VclawRosterRunResult>()
    const runner = vi.fn(() => gate.promise)
    const subject = service({ runner })
    const first = subject.refresh()
    const second = subject.refresh()
    expect(second).toBe(first)
    gate.resolve(namesResult([{ owner: 'alice', name: 'alice-1', lastSeenMinute: 0 }]))
    await first
    subject.stop()
    expect(runner).toHaveBeenCalledTimes(1)
  })

  it('fans snapshots out to subscribers until they unsubscribe', async () => {
    const runner = vi.fn(async () => namesResult([{ owner: 'alice', name: 'alice-1', lastSeenMinute: 0 }]))
    const subject = service({ runner })
    const received: VclawRosterSnapshot[] = []
    const unsubscribe = subject.onSnapshot((snapshot) => received.push(snapshot))
    await subject.start()
    expect(received).toHaveLength(1)
    unsubscribe()
    await subject.refresh(true)
    expect(received).toHaveLength(1)
    subject.stop()
  })
})

// --- R10 identity-resolution seam (client-side fold over claimed-only rows) ---

describe('identity resolution seam (R10)', () => {
  const roomRunner = () => vi.fn(async () => namesResult([{ owner: 'alice', name: 'alice-1', lastSeenMinute: 0 }]))

  it('a claimed-only room row gains a nodeId and clears the claim', async () => {
    const resolve = vi.fn(async () => 'node:alice')
    const subject = service({ runner: roomRunner(), identityResolver: { resolve } })
    const snapshot = await subject.refresh(true)
    subject.stop()
    expect(resolve).toHaveBeenCalledWith('alice', 'alice-1')
    expect(snapshot.peers[0]).toMatchObject({ key: 'alice/alice-1', claimedOnly: false, nodeId: 'node:alice' })
  })

  it('a null verdict keeps the row honestly claimedOnly', async () => {
    const resolve = vi.fn(async () => null)
    const subject = service({ runner: roomRunner(), identityResolver: { resolve } })
    const snapshot = await subject.refresh(true)
    subject.stop()
    expect(resolve).toHaveBeenCalledWith('alice', 'alice-1')
    expect(snapshot.peers[0]).toMatchObject({ claimedOnly: true })
    expect(snapshot.peers[0].nodeId).toBeUndefined()
  })

  it('a throwing resolver never breaks compute', async () => {
    const resolve = vi.fn(async (): Promise<string | null> => {
      throw new Error('boom')
    })
    const subject = service({ runner: roomRunner(), identityResolver: { resolve } })
    const snapshot = await subject.refresh(true)
    subject.stop()
    expect(snapshot.source).toBe('room-roster-kv')
    expect(snapshot.peers[0]).toMatchObject({ claimedOnly: true })
    expect(snapshot.peers[0].nodeId).toBeUndefined()
  })

  it('a hanging resolver is raced against the 2 s timeout', async () => {
    vi.useFakeTimers()
    const resolve = vi.fn((): Promise<string | null> => new Promise(() => {}))
    const subject = service({ runner: roomRunner(), identityResolver: { resolve } })
    const pending = subject.refresh(true)
    await vi.advanceTimersByTimeAsync(2_000)
    const snapshot = await pending
    subject.stop()
    expect(snapshot.peers[0]).toMatchObject({ claimedOnly: true })
    expect(snapshot.peers[0].nodeId).toBeUndefined()
  })

  it('no resolver: claimed rows stay exactly as the source built them', async () => {
    const subject = service({ runner: roomRunner() })
    const snapshot = await subject.refresh(true)
    subject.stop()
    expect(snapshot.peers[0]).toMatchObject({ claimedOnly: true })
    expect(snapshot.peers[0].nodeId).toBeUndefined()
  })

  it('a bare sender claim (no owner/name key) is never sent to the resolver', async () => {
    const resolve = vi.fn(async () => 'node:x')
    const subject = service({
      room: undefined,
      runner: vi.fn(async () => ({ state: 'unavailable', exit: 7, data: {}, text: '' })),
      inboxSnapshot: () => inboxSnapshot([message(1)]),
      identityResolver: { resolve },
    })
    const snapshot = await subject.refresh(true)
    subject.stop()
    expect(snapshot.peers[0]).toMatchObject({ key: 'UBN5HKOLCWNK', claimedOnly: true })
    expect(resolve).not.toHaveBeenCalled()
  })

  it('a presence-tick rebuild keeps resolved identities (no flap back to claims)', async () => {
    const resolve = vi.fn(async () => 'node:alice')
    const subject = service({ runner: roomRunner(), identityResolver: { resolve } })
    await subject.start()
    expect(subject.snapshot().peers[0]).toMatchObject({ claimedOnly: false, nodeId: 'node:alice' })
    // The rebuild re-folds through the resolver's positive cache; the row must
    // not un-resolve between polls.
    subject.refreshFromPresence()
    // The cached-source recompute resolves in microtasks; setImmediate waits
    // for it without touching the wall clock.
    await new Promise((resolveTick) => setImmediate(resolveTick))
    expect(subject.snapshot().peers[0]).toMatchObject({ claimedOnly: false, nodeId: 'node:alice' })
    subject.stop()
  })
})

// --- Consent-READ seam (D-1: registry verdicts rule the People-tab states) ---

describe('consent read seam (D-1)', () => {
  const resolvedRunner = () =>
    vi.fn(async () =>
      namesResult([{ owner: 'alice', name: 'alice-1', nodeId: 'node:alice', lastSeenMinute: 0 }]),
    )
  const claimedRunner = () =>
    vi.fn(async () => namesResult([{ owner: 'alice', name: 'alice-1', lastSeenMinute: 0 }]))

  it('a resolved row gains its consentVerdict and no direction when none was supplied', async () => {
    const read = vi.fn(async (): Promise<ConsentReading | null> => ({ verdict: 'allowed' }))
    const subject = service({ runner: resolvedRunner(), consentReader: { read } })
    const snapshot = await subject.refresh(true)
    subject.stop()
    expect(read).toHaveBeenCalledWith('node:alice')
    expect(snapshot.peers[0]).toMatchObject({ nodeId: 'node:alice', consentVerdict: 'allowed' })
    expect(snapshot.peers[0].consentDirection).toBeUndefined()
    expect(JSON.stringify(snapshot)).not.toContain('consentDirection')
  })

  it('carries consentDirection only when the reading carries one', async () => {
    const read = vi.fn(async (): Promise<ConsentReading | null> => ({ verdict: 'mutual-required', direction: 'incoming' }))
    const subject = service({ runner: resolvedRunner(), consentReader: { read } })
    const snapshot = await subject.refresh(true)
    subject.stop()
    expect(snapshot.peers[0]).toMatchObject({
      nodeId: 'node:alice',
      consentVerdict: 'mutual-required',
      consentDirection: 'incoming',
    })
  })

  it('an unresolved (claimed-only) row gets no field and is never read', async () => {
    const read = vi.fn(async (): Promise<ConsentReading | null> => ({ verdict: 'allowed' }))
    const subject = service({ runner: claimedRunner(), consentReader: { read } })
    const snapshot = await subject.refresh(true)
    subject.stop()
    expect(snapshot.peers[0]).toMatchObject({ claimedOnly: true })
    expect(snapshot.peers[0].consentVerdict).toBeUndefined()
    expect(snapshot.peers[0].consentDirection).toBeUndefined()
    expect(read).not.toHaveBeenCalled()
  })

  it('a null read is carried as consentVerdict: null (attempted-and-failed)', async () => {
    const read = vi.fn(async (): Promise<ConsentReading | null> => null)
    const subject = service({ runner: resolvedRunner(), consentReader: { read } })
    const snapshot = await subject.refresh(true)
    subject.stop()
    expect(snapshot.peers[0]).toMatchObject({ nodeId: 'node:alice', consentVerdict: null })
    expect(snapshot.peers[0].consentDirection).toBeUndefined()
  })

  it('a throwing reader never breaks compute and leaves the field null', async () => {
    const read = vi.fn(async (): Promise<never> => {
      throw new Error('boom')
    })
    const subject = service({ runner: resolvedRunner(), consentReader: { read } })
    const snapshot = await subject.refresh(true)
    subject.stop()
    expect(snapshot.source).toBe('room-roster-kv')
    expect(snapshot.peers[0]).toMatchObject({ nodeId: 'node:alice', consentVerdict: null })
  })

  it('a hanging reader is raced against the 3 s bound (compute still completes)', async () => {
    vi.useFakeTimers()
    const read = vi.fn((): Promise<ConsentReading | null> => new Promise(() => {}))
    const subject = service({ runner: resolvedRunner(), consentReader: { read } })
    const pending = subject.refresh(true)
    await vi.advanceTimersByTimeAsync(3_000)
    const snapshot = await pending
    subject.stop()
    expect(snapshot.peers[0]).toMatchObject({ nodeId: 'node:alice', consentVerdict: null })
  })

  it('no reader: snapshots carry no consent fields anywhere', async () => {
    const subject = service({ runner: resolvedRunner() })
    const snapshot = await subject.refresh(true)
    subject.stop()
    expect(snapshot.peers[0]).toMatchObject({ nodeId: 'node:alice' })
    expect(snapshot.peers[0].consentVerdict).toBeUndefined()
    expect(snapshot.peers[0].consentDirection).toBeUndefined()
    expect(JSON.stringify(snapshot)).not.toContain('consentVerdict')
    expect(JSON.stringify(snapshot)).not.toContain('consentDirection')
  })

  it('the presence-tick rebuild re-attaches the verdict without flapping', async () => {
    const read = vi.fn(async (): Promise<ConsentReading | null> => ({ verdict: 'blocked' }))
    const subject = service({ runner: resolvedRunner(), consentReader: { read } })
    await subject.start()
    expect(subject.snapshot().peers[0]).toMatchObject({ nodeId: 'node:alice', consentVerdict: 'blocked' })
    subject.refreshFromPresence()
    await new Promise((resolveTick) => setImmediate(resolveTick))
    expect(subject.snapshot().peers[0]).toMatchObject({ nodeId: 'node:alice', consentVerdict: 'blocked' })
    subject.stop()
  })
})
