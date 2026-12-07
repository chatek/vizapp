import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  ArcClient,
  ArcClientOptions,
  ArcSubscription,
  MembershipRow,
  ReplayResult,
  RoomFrame,
  RoomRecord,
} from '@vclawhub/agent/arc'
import {
  peerConsentState,
  startRoomsService,
  type RoomsClientFactory,
  type RoomsService,
  type StartRoomsServiceOptions,
} from '../../electron/main/people/rooms-service'
import { utf8Bytes } from '../../electron/main/people/rooms-contract'

type FakeFrame = RoomFrame & { sig2Verified?: boolean }

interface FakePresenceRow {
  owner: string
  name: string
  agent: string
  elapsedMs: number
  lastSeenIso: string
  lastSeenMs: number
}

interface FakeArcState {
  rooms: RoomRecord[]
  members: MembershipRow[]
  presence: FakePresenceRow[]
  frames: Record<string, FakeFrame[]>
  startError?: Error
  sendError?: Error
  roomsError?: Error
  presenceError?: Error
  membersError?: Error
  subscribeError?: Error
  framesError?: Error
  connectionState?: 'connecting' | 'connected' | 'closed'
}

interface FakeArc {
  createClient: RoomsClientFactory
  factoryCalls: ArcClientOptions[]
  configureCalls: number
  startCalls: number
  stopCalls: number
  joinCalls: string[]
  leaveCalls: string[]
  sendCalls: Array<{ room: string; frame: { class?: string; text: string; annotation?: unknown; tags?: Record<string, string> } }>
  subscribeCalls: string[]
  subscriptionStops: number
}

const homes: string[] = []

afterEach(async () => {
  await Promise.all(homes.splice(0).map(async (home) => rm(home, { recursive: true, force: true })))
})

function roomRecord(room: string): RoomRecord {
  return { room, streamName: `ARC_${room}`, firstSeq: 1, lastSeq: 2, retention: { maxMsgs: 1000, discard: 'old' } }
}

function memberRow(roomId: string, owner: string, name: string): MembershipRow {
  return { roomId, owner, name }
}

function presenceRow(owner = 'personal', name = 'alice-h'): FakePresenceRow {
  return {
    owner,
    name,
    agent: 'vizmaster',
    elapsedMs: 1000,
    lastSeenIso: '2026-12-03T00:00:00.000Z',
    lastSeenMs: 1_786_000_000_000,
  }
}

function shareAnnotation(): { kind: 'share'; prompt: string; provenance: { agent: string; owner: string; verified: false } } {
  return { kind: 'share', prompt: 'summarise this', provenance: { agent: 'peer', owner: 'owner', verified: false } }
}

function frame(seq: number, overrides: Partial<FakeFrame> = {}): FakeFrame {
  return {
    class: 'notice',
    room: 'r1',
    from: 'personal/alice-h',
    text: `line ${seq}`,
    ts: '2026-12-03T00:00:00.000Z',
    id: `id-${seq}`,
    seq,
    verified: true,
    ...overrides,
  }
}

function makeFake(state: Partial<FakeArcState> = {}): FakeArc {
  const resolved: FakeArcState = {
    rooms: [],
    members: [],
    presence: [],
    frames: {},
    ...state,
  }
  const fake: FakeArc = {
    createClient: () => { throw new Error('not wired') },
    factoryCalls: [],
    configureCalls: 0,
    startCalls: 0,
    stopCalls: 0,
    joinCalls: [],
    leaveCalls: [],
    sendCalls: [],
    subscribeCalls: [],
    subscriptionStops: 0,
  }

  const client = {
    configure: () => { fake.configureCalls += 1 },
    start: async () => {
      fake.startCalls += 1
      if (resolved.startError !== undefined) throw resolved.startError
    },
    stop: async () => { fake.stopCalls += 1 },
    on: () => () => {},
    send: async (room: string, frameInput: { class?: string; text: string; annotation?: unknown; tags?: Record<string, string> }) => {
      if (resolved.sendError !== undefined) throw resolved.sendError
      fake.sendCalls.push({ room, frame: frameInput })
      return { id: 'frame-1' }
    },
    replay: async (room: string, sinceSeq: number): Promise<ReplayResult> => {
      const frames = resolved.frames[room] ?? []
      const selected = frames.filter((candidate) => candidate.seq > sinceSeq)
      return {
        frames: selected,
        sinceSeq,
        firstSeq: frames[0]?.seq ?? 0,
        lastSeq: frames.at(-1)?.seq ?? 0,
        truncated: false,
      }
    },
    rooms: async () => {
      if (resolved.roomsError !== undefined) throw resolved.roomsError
      return resolved.rooms
    },
    subscribe: async (room: string): Promise<ArcSubscription> => {
      fake.subscribeCalls.push(room)
      if (resolved.subscribeError !== undefined) throw resolved.subscribeError
      const frames = resolved.frames[room] ?? []
      const sequences = frames.map((candidate) => candidate.seq)
      return {
        frames: (async function* deliver(): AsyncGenerator<RoomFrame> {
          for (const candidate of frames) yield candidate
          if (resolved.framesError !== undefined) throw resolved.framesError
        })(),
        result: Promise.resolve({
          frames,
          sinceSeq: 0,
          firstSeq: sequences.length > 0 ? Math.min(...sequences) : 1,
          lastSeq: sequences.length > 0 ? Math.max(...sequences) : 0,
          truncated: false,
        }),
        stop: async () => { fake.subscriptionStops += 1 },
      }
    },
    members: async (room: string) => {
      if (resolved.membersError !== undefined) throw resolved.membersError
      return resolved.members.filter((row) => row.roomId === room)
    },
    kvPut: async () => {},
    join: async (room: string) => { fake.joinCalls.push(room) },
    leave: async (room: string) => { fake.leaveCalls.push(room) },
    connectionState: () => resolved.connectionState ?? 'connected',
    presence: () => {
      if (resolved.presenceError !== undefined) throw resolved.presenceError
      return resolved.presence
    },
    stats: () => ({ unverifiedFrames: 0, pepRefusedFrames: 0 }),
  } as unknown as ArcClient

  fake.createClient = (options) => {
    fake.factoryCalls.push(options)
    return client
  }
  return fake
}

async function tempHome(store?: unknown): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'rooms-service-'))
  homes.push(home)
  if (store !== undefined) {
    const dir = join(home, '.vizmaster', 'config')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'human.json'), JSON.stringify(store), { mode: 0o600 })
  }
  return home
}

function identityStore(email = 'alice@example.com', jwt = 'jwt-token'): Record<string, unknown> {
  return {
    version: 1,
    device: { nkeyPublic: 'UAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', seed: 'SUAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
    session: {
      humanUuid: 'human-1',
      email,
      idToken: 'id-token',
      idTokenExpiresAt: 4_000_000_000_000,
      natsJwt: jwt,
      segment: 'personal',
    },
  }
}

async function flush(): Promise<void> {
  // The subscription pump only awaits already-resolved promises (the fake
  // yields synchronously), so draining microtasks is deterministic — no clock.
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
}

async function startedService(
  fake: FakeArc,
  store: unknown = identityStore(),
  options: Partial<StartRoomsServiceOptions> = {},
): Promise<RoomsService> {
  const home = await tempHome(store)
  return startRoomsService({ flag: '1', homeDir: home, createClient: fake.createClient, ...options })
}

function expectRefusal(run: () => unknown, code: string): void {
  try {
    run()
  } catch (error) {
    expect(error).toMatchObject({ code })
    return
  }
  throw new Error(`expected refusal ${code}`)
}

describe('rooms service flag and identity gates', () => {
  it('stays off with zero client calls unless the flag is exactly "1"', async () => {
    const createClient = vi.fn()
    const service = await startRoomsService({
      flag: 'true',
      homeDir: '/definitely/not/a/home',
      createClient: createClient as unknown as RoomsClientFactory,
    })

    expect(createClient).not.toHaveBeenCalled()
    expect(service.snapshot()).toMatchObject({ state: 'off', rooms: [], lines: {} })
    expect(service.roster()).toMatchObject({ state: 'off', peers: [] })
    await expect(service.join('r1')).rejects.toMatchObject({ code: 'rooms_off' })
    await expect(service.leave('r1')).rejects.toMatchObject({ code: 'rooms_off' })
    await expect(service.send('r1', { text: 'hi' })).rejects.toMatchObject({ code: 'rooms_off' })
    expectRefusal(() => service.replay('r1', 0), 'rooms_off')
    // A refused send is still audited (never a silent no-op).
    expect(service.auditLines()).toEqual([
      expect.objectContaining({ roomId: 'r1', class: 'msg', bytes: 2, hasAnnotation: false, refusal: 'unauthorized' }),
    ])
    await service.stop()
    await service.start()
    expect(service.snapshot().state).toBe('off')
  })

  it('fails closed with a paths-only degraded note when identity is missing', async () => {
    const home = await tempHome()
    const createClient = vi.fn()
    const service = await startRoomsService({
      flag: '1',
      homeDir: home,
      createClient: createClient as unknown as RoomsClientFactory,
    })

    expect(createClient).not.toHaveBeenCalled()
    const snapshot = service.snapshot()
    expect(snapshot.state).toBe('off')
    expect(snapshot.degraded).toContain('human.json')
    expect(snapshot.degraded).toContain('no usable human identity')
    expect(service.roster().degraded).toContain('.vizmaster')
    await expect(service.join('r1')).rejects.toMatchObject({ code: 'rooms_off' })
  })

  it('warns about conflicting usable identity stores with paths only', async () => {
    const home = await tempHome(identityStore('alice@example.com', 'jwt-member'))
    const legacyDir = join(home, '.config', 'vclaw')
    await mkdir(legacyDir, { recursive: true })
    await writeFile(join(legacyDir, 'human.json'), JSON.stringify(identityStore('bob@example.com', 'jwt-legacy')), { mode: 0o600 })
    const fake = makeFake()

    const service = await startRoomsService({ flag: '1', homeDir: home, createClient: fake.createClient })
    const snapshot = service.snapshot()

    expect(snapshot.degraded).toContain('identity conflict')
    expect(snapshot.degraded).toContain(join(home, '.vizmaster', 'config', 'human.json'))
    expect(snapshot.degraded).toContain(join(home, '.config', 'vclaw', 'human.json'))
    expect(snapshot.degraded).not.toContain('jwt-member')
    expect(snapshot.degraded).not.toContain('jwt-legacy')
    expect(fake.factoryCalls[0]?.credentials).toMatchObject({ jwt: 'jwt-member' })
    await service.stop()
  })

  it('reports degraded (not off) when the client fails to start, without throwing', async () => {
    const fake = makeFake({ startError: new Error('mesh refused') })
    const service = await startedService(fake)

    expect(service.snapshot()).toMatchObject({ state: 'degraded' })
    expect(service.snapshot().degraded).toContain('mesh refused')
    await expect(service.join('r1')).rejects.toMatchObject({ code: 'rooms_off' })
    await service.stop()
  })
})

describe('rooms service consent projection (G2)', () => {
  it('maps every registry verdict to its one G2 UI state', () => {
    expect(peerConsentState({ verdict: 'allowed' })).toBe('mutual')
    expect(peerConsentState({ verdict: 'blocked' })).toBe('blocked')
    expect(peerConsentState({ verdict: 'closed' })).toBe('closed')
    expect(peerConsentState({ verdict: 'curated-required' })).toBe('pending_curated')
    expect(peerConsentState({ verdict: 'absent' })).toBe('absent')
    expect(peerConsentState({ verdict: 'mutual-required', direction: 'incoming' })).toBe('pending_incoming')
    expect(peerConsentState({ verdict: 'mutual-required', direction: 'outgoing' })).toBe('pending_outgoing')
    expect(peerConsentState({ verdict: 'mutual-required' })).toBe('pending_outgoing')
    expect(peerConsentState({ verdict: 'something-new' })).toBe('unavailable')
  })

  it('resolves handles once and reads consent once per unique nodeId', async () => {
    const fake = makeFake({
      presence: [
        presenceRow('personal', 'alice-h'),
        presenceRow('personal', 'alice-h'), // duplicate handle: one resolve/read
        presenceRow('personal', 'bob-a'),
        presenceRow('personal', 'carol-h'),
        presenceRow('personal', 'dave-h'),
        presenceRow('personal', 'erin-h'),
        presenceRow('personal', 'frank-h'),
        presenceRow('personal', 'gina-h'),
      ],
    })
    const resolve = vi.fn(async (owner: string, name: string): Promise<string | null> => {
      if (name === 'dave-h') return null
      return `node-${name}`
    })
    const read = vi.fn(async (nodeId: string): Promise<{ verdict: string; direction?: 'incoming' | 'outgoing' } | null> => {
      switch (nodeId) {
        case 'node-alice-h':
          return { verdict: 'allowed' }
        case 'node-bob-a':
          return { verdict: 'mutual-required', direction: 'incoming' }
        case 'node-carol-h':
          return { verdict: 'mutual-required', direction: 'outgoing' }
        case 'node-erin-h':
          return null
        case 'node-frank-h':
          return { verdict: 'absent' }
        case 'node-gina-h':
          return { verdict: 'something-unexpected' }
        default:
          return { verdict: 'closed' }
      }
    })
    const service = await startedService(fake, identityStore(), {
      identityResolver: { resolve },
      consentReader: { read },
    })

    const peers = service.roster().peers
    const byHandle = (handle: string) => peers.find((peer) => peer.handle === handle)

    expect(byHandle('personal/alice-h')).toMatchObject({
      nodeId: 'node-alice-h',
      claimedOnly: false,
      consent: 'mutual',
    })
    expect(byHandle('personal/bob-a')).toMatchObject({
      nodeId: 'node-bob-a',
      claimedOnly: false,
      consent: 'pending_incoming',
    })
    expect(byHandle('personal/carol-h')).toMatchObject({
      nodeId: 'node-carol-h',
      claimedOnly: false,
      consent: 'pending_outgoing',
    })
    expect(byHandle('personal/erin-h')).toMatchObject({
      nodeId: 'node-erin-h',
      claimedOnly: false,
      consent: 'unavailable',
    })
    expect(byHandle('personal/frank-h')).toMatchObject({
      nodeId: 'node-frank-h',
      claimedOnly: false,
      consent: 'absent',
    })
    // Unknown registry verdict: fail closed, but keep the verified nodeId.
    expect(byHandle('personal/gina-h')).toMatchObject({
      nodeId: 'node-gina-h',
      claimedOnly: false,
      consent: 'unavailable',
    })

    // Unresolved row: claimed-only, and NO consent field (never a raw verdict).
    const dave = byHandle('personal/dave-h')
    expect(dave).toMatchObject({ claimedOnly: true })
    expect(dave).not.toHaveProperty('nodeId')
    expect(dave).not.toHaveProperty('consent')

    expect(resolve).toHaveBeenCalledTimes(7)
    expect(read).toHaveBeenCalledTimes(6)
    await service.stop()
  })

  it('fills nodeId without a consent field when only the resolver is wired', async () => {
    const fake = makeFake({ presence: [presenceRow()] })
    const service = await startedService(fake, identityStore(), {
      identityResolver: { resolve: async () => 'node-alice-h' },
    })

    expect(service.roster().peers[0]).toMatchObject({ nodeId: 'node-alice-h', claimedOnly: false })
    expect(service.roster().peers[0]).not.toHaveProperty('consent')
    await service.stop()
  })

  it('keeps today\'s claimed-only rows with no consent field when no clients are wired', async () => {
    const fake = makeFake({ presence: [presenceRow()] })
    const service = await startedService(fake)

    const peer = service.roster().peers[0]
    expect(peer).toMatchObject({ handle: 'personal/alice-h', claimedOnly: true })
    expect(peer).not.toHaveProperty('nodeId')
    expect(peer).not.toHaveProperty('consent')
    await service.stop()
  })

  it('degrades (never blanks) the roster when an enrichment call fails', async () => {
    const fake = makeFake({ presence: [presenceRow()] })
    const service = await startedService(fake, identityStore(), {
      identityResolver: { resolve: async () => { throw new Error('resolver down') } },
    })

    const roster = service.roster()
    expect(roster.peers).toHaveLength(1)
    expect(roster.peers[0]).toMatchObject({ claimedOnly: true })
    expect(roster.peers[0]).not.toHaveProperty('consent')
    expect(roster.degraded).toContain('personal/alice-h: identity resolve failed')
    await service.stop()
  })
})

describe('rooms service derivation and verbs', () => {
  it('joins, orders lines ascending, splits verdicts, sends and replays', async () => {
    const fake = makeFake({
      rooms: [roomRecord('r1')],
      members: [memberRow('r1', 'personal', 'alice-h'), memberRow('r1', 'personal', 'bob-a')],
      presence: [presenceRow(), presenceRow('personal', 'bob-a')],
      frames: {
        // Delivered out of order on purpose: the projection sorts by seq.
        r1: [
          frame(2),
          frame(1, { annotation: shareAnnotation() }),
        ],
      },
    })
    const service = await startedService(fake)
    expect(service.snapshot().state).toBe('live')
    expect(fake.factoryCalls[0]?.credentials).toMatchObject({ jwt: 'jwt-token' })

    await service.join('r1')
    await flush()

    const snapshot = service.snapshot()
    expect(snapshot.rooms.find((room) => room.roomId === 'r1')).toMatchObject({
      joined: true,
      memberCount: 2,
      unread: 0,
      sync: 'live',
    })
    const lines = snapshot.lines.r1
    expect(lines?.map((line) => line.seq)).toEqual([1, 2])
    expect(lines?.[0]).toMatchObject({ annotationVerified: false, frameVerified: true, kind: 'human' })
    expect(lines?.[1]?.annotationVerified).toBeNull()

    const replay = service.replay('r1', 0)
    expect(replay.lines.map((line) => line.seq)).toEqual([1, 2])
    expect(replay.truncated).toBeUndefined()
    expect(service.replay('r1', 2).lines).toEqual([])

    const roster = service.roster()
    expect(roster.state).toBe('live')
    expect(roster.peers).toEqual([
      expect.objectContaining({ handle: 'personal/alice-h', kind: 'human', live: true, claimedOnly: true }),
      expect.objectContaining({ handle: 'personal/bob-a', kind: 'agent', claimedOnly: true }),
    ])

    const sent = await service.send('r1', { text: 'hello', class: 'notice' })
    expect(sent.frameId).toBe('frame-1')
    expect(fake.sendCalls[0]).toMatchObject({ room: 'r1', frame: { class: 'notice', text: 'hello' } })
    const helloAudit = service.auditLines().at(-1)
    expect(helloAudit).toMatchObject({
      roomId: 'r1',
      class: 'notice',
      bytes: utf8Bytes('hello'),
      hasAnnotation: false,
      frameId: 'frame-1',
    })

    // S4 gate: a prompt share is refused (pinned SDK has no sig2) — never a
    // silent strip. A show-reference share ships as a plain frame + pointer tag.
    await expect(service.send('r1', {
      text: 'share',
      annotation: { kind: 'share', prompt: 'p', output: { ref: 'build:b-1' }, registryId: 'reg-1' },
    })).rejects.toMatchObject({ code: 'prompt_requires_sig2' })
    expect(fake.sendCalls).toHaveLength(1)
    await service.send('r1', {
      text: 'share',
      annotation: { kind: 'share', output: { ref: 'build:b-1' }, registryId: 'reg-1' },
    })
    expect(fake.sendCalls[1]?.frame.annotation).toBeUndefined()
    expect(fake.sendCalls[1]?.frame.tags).toMatchObject({
      '+arc.tikoly.com/tip': 'share',
      '+arc.tikoly.com/ref': 'reg-1',
    })
    expect(service.auditLines().at(-1)).toMatchObject({ hasAnnotation: true, bytes: utf8Bytes('share') })
  })

  it('prefers sig2 when the SDK exposes it, keeping frame and annotation verdicts split', async () => {
    const fake = makeFake({
      rooms: [roomRecord('r1')],
      frames: {
        r1: [
          frame(1, { annotation: shareAnnotation(), verified: true, sig2Verified: true }),
          frame(2, { annotation: shareAnnotation(), sig2Verified: false }),
        ],
      },
    })
    const service = await startedService(fake)
    await service.join('r1')
    await flush()

    const lines = service.snapshot().lines.r1 ?? []
    expect(lines[0]).toMatchObject({ frameVerified: true, annotationVerified: true })
    expect(lines[1]).toMatchObject({ frameVerified: true, annotationVerified: false })
    await service.stop()
  })

  it('refuses out-of-bounds sends before publish and audits each refusal', async () => {
    const fake = makeFake({ rooms: [roomRecord('r1')] })
    const service = await startedService(fake)
    await service.join('r1')

    await expect(service.send('r1', { text: 'a'.repeat(4097) })).rejects.toMatchObject({ code: 'text_too_large' })
    await expect(service.send('r1', {
      text: 'summary',
      annotation: { kind: 'share', prompt: 'p'.repeat(8193) },
    })).rejects.toMatchObject({ code: 'prompt_requires_sig2' })
    await expect(service.send('r1', {
      text: 'summary',
      annotation: { kind: 'share', registryId: 'x'.repeat(17_000) },
    })).rejects.toMatchObject({ code: 'registry_id_invalid' })
    await expect(service.send('r1', {
      text: 'summary',
      annotation: { kind: 'not-share' } as never,
    })).rejects.toMatchObject({ code: 'invalid_annotation' })
    await expect(service.send('unjoined', { text: 'hi' })).rejects.toMatchObject({ code: 'room_not_joined' })

    expect(fake.sendCalls).toHaveLength(0)
    // Order of refusals: the share gate runs before size checks, so a prompt
    // without sig2 reports the gate reason; an oversized registry id is its own
    // code; the serialized-annotation cap is covered in people-share-frame.
    expect(service.auditLines().map((line) => line.refusal)).toEqual([
      'text_too_large',
      'prompt_requires_sig2',
      'registry_id_invalid',
      'invalid_annotation',
      'room_not_joined',
    ])
  })

  it('stops subscriptions/transport once and is inert afterwards; start is idempotent', async () => {
    const fake = makeFake({ rooms: [roomRecord('r1')], frames: { r1: [frame(1)] } })
    const service = await startedService(fake)
    await service.start()
    expect(fake.startCalls).toBe(1)
    expect(fake.configureCalls).toBe(1)

    await service.join('r1')
    await flush()
    await service.join('r1')
    expect(fake.joinCalls).toEqual(['r1'])

    await service.stop()
    expect(fake.subscriptionStops).toBe(1)
    expect(fake.stopCalls).toBe(1)
    expect(service.snapshot()).toMatchObject({ state: 'off' })
    expect(service.snapshot().rooms).toEqual([expect.objectContaining({ roomId: 'r1', joined: false, sync: 'offline' })])
    await expect(service.send('r1', { text: 'hi' })).rejects.toMatchObject({ code: 'rooms_off' })

    await service.stop()
    expect(fake.stopCalls).toBe(1)
  })

  it('leaves cleanly, refuses unjoined leaves/replays, and maps control class + tags', async () => {
    const fake = makeFake({ rooms: [roomRecord('r1')], frames: { r1: [frame(1)] } })
    const service = await startedService(fake)

    await expect(service.leave('r1')).rejects.toMatchObject({ code: 'room_not_joined' })
    expectRefusal(() => service.replay('r1', 0), 'room_not_joined')

    await service.join('r1')
    await flush()
    await service.send('r1', { text: 'ctl', class: 'control', tags: { '+arc.tikoly.com/tip': 'kb-update' } })
    expect(fake.sendCalls[0]?.frame).toMatchObject({
      class: 'topic',
      tags: { '+arc.tikoly.com/tip': 'kb-update' },
    })

    await service.leave('r1')
    expect(fake.leaveCalls).toEqual(['r1'])
    expect(fake.subscriptionStops).toBe(1)
    expect(service.snapshot().rooms[0]).toMatchObject({ joined: false, sync: 'offline' })
    await expect(service.leave('r1')).rejects.toMatchObject({ code: 'room_not_joined' })

    await expect(service.send('   ', { text: 'x' })).rejects.toMatchObject({ code: 'room_not_joined' })
    await expect(service.join('   ')).rejects.toMatchObject({ code: 'room_not_joined' })
  })

  it('maps SDK send refusals into the audit without losing the error', async () => {
    const cases: Array<{ code: string; mapped: string | undefined }> = [
      { code: 'pep-refused', mapped: 'unauthorized' },
      { code: 'arc.ceiling.annotation', mapped: 'annotation_too_large' },
      { code: 'arc.share.prompt', mapped: 'annotation_too_large' },
      { code: 'kind-mismatch', mapped: 'invalid_annotation' },
      { code: 'boom', mapped: undefined },
    ]
    for (const testCase of cases) {
      const sendError = Object.assign(new Error(testCase.code), { code: testCase.code })
      const fake = makeFake({ rooms: [roomRecord('r1')], sendError })
      const service = await startedService(fake)
      await service.join('r1')

      await expect(service.send('r1', { text: 'hello' })).rejects.toBe(sendError)
      const audit = service.auditLines().at(-1)
      if (testCase.mapped === undefined) {
        expect(audit).toMatchObject({ roomId: 'r1' })
        expect(audit).not.toHaveProperty('refusal')
      } else {
        expect(audit).toMatchObject({ roomId: 'r1', refusal: testCase.mapped })
      }
      await service.stop()
    }
  })

  it('degrades honestly when reads, subscribe or the frame pump fail', async () => {
    const readFake = makeFake({
      rooms: [roomRecord('r1')],
      roomsError: new Error('rooms down'),
      presenceError: new Error('presence down'),
      membersError: new Error('members down'),
      subscribeError: new Error('subscribe down'),
    })
    const readService = await startedService(readFake)
    expect(readService.snapshot()).toMatchObject({ state: 'degraded' })
    expect(readService.snapshot().degraded).toContain('rooms list failed: rooms down')
    expect(readService.snapshot().degraded).toContain('presence read failed: presence down')
    await readService.join('r1')
    expect(readService.snapshot().degraded).toContain('membership read failed: members down')
    expect(readService.snapshot().degraded).toContain('subscribe failed: subscribe down')
    await readService.stop()

    const pumpFake = makeFake({
      rooms: [roomRecord('r1')],
      frames: { r1: [frame(1)] },
      framesError: new Error('stream torn'),
    })
    const pumpService = await startedService(pumpFake)
    await pumpService.join('r1')
    await flush()
    expect(pumpService.snapshot().degraded).toContain('subscription failed: stream torn')
    expect(pumpService.snapshot().rooms[0]?.sync).toBe('offline')
    await pumpService.stop()

    const closedFake = makeFake({ rooms: [roomRecord('r1')], connectionState: 'closed' })
    const closedService = await startedService(closedFake)
    expect(closedService.snapshot().state).toBe('degraded')
    await closedService.stop()
  })

  it('bounds incoming text and replaces duplicate seq lines', async () => {
    const fake = makeFake({
      rooms: [roomRecord('r1')],
      frames: {
        r1: [
          frame(1, { text: 'first' }),
          frame(1, { text: 'replacement' }),
          frame(2, { text: 'x'.repeat(5000) }),
        ],
      },
    })
    const service = await startedService(fake)
    await service.join('r1')
    await flush()

    const lines = service.snapshot().lines.r1 ?? []
    expect(lines.map((line) => line.seq)).toEqual([1, 2])
    expect(lines[0]?.text).toBe('replacement')
    expect(utf8Bytes(lines[1]?.text ?? '')).toBe(4096)
    await service.stop()
  })
})

describe('rooms service identity parsing edges', () => {
  it('skips invalid JSON and older-parse stores without leaking contents', async () => {
    const invalidHome = await tempHome()
    const invalidDir = join(invalidHome, '.vizmaster', 'config')
    await mkdir(invalidDir, { recursive: true })
    await writeFile(join(invalidDir, 'human.json'), '{not json', { mode: 0o600 })

    const invalidService = await startRoomsService({
      flag: '1',
      homeDir: invalidHome,
      createClient: vi.fn() as unknown as RoomsClientFactory,
    })
    expect(invalidService.snapshot().state).toBe('off')
    expect(invalidService.snapshot().degraded).toContain('not valid JSON')

    const olderHome = await tempHome({ version: 2 })
    const olderService = await startRoomsService({
      flag: '1',
      homeDir: olderHome,
      createClient: vi.fn() as unknown as RoomsClientFactory,
    })
    expect(olderService.snapshot().state).toBe('off')
    expect(olderService.snapshot().degraded).toContain('no usable session')
  })

  it('returns off with a degraded note when the client factory throws', async () => {
    const home = await tempHome(identityStore())
    const createClient: RoomsClientFactory = () => { throw new Error('sdk missing') }
    const service = await startRoomsService({ flag: '1', homeDir: home, createClient })

    expect(service.snapshot().state).toBe('off')
    expect(service.snapshot().degraded).toContain('rooms client could not start: sdk missing')
    await expect(service.join('r1')).rejects.toMatchObject({ code: 'rooms_off' })
  })
})
