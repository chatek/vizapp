import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Behavioural pins for the roster presence publisher (People §7.3 probe hook,
// S1 — 2026-11-30). The human-store resolution is the safety-critical half:
// the ladder falls through EVERY unusable root (absent, invalid JSON, older
// parse, missing natsJwt) to the next candidate, and when nothing is usable
// the publisher stays inert with ONE consolidated log line that names each
// candidate path with its precise reason — file paths only, never store
// contents. `node:fs/promises` and `node:os` are mocked so the ladder is
// driven against `/home/tester` without touching the real home directory;
// the vendored `@vclawhub/agent/arc` client is replaced by a recording fake
// so the adopted identity, credentials, and mesh options are observable.

const fsState = vi.hoisted(() => ({
  files: new Map<string, string>(),
  readFileCalls: [] as string[],
}))

vi.mock('node:fs/promises', () => ({
  readFile: async (path: string): Promise<string> => {
    fsState.readFileCalls.push(String(path))
    const body = fsState.files.get(String(path))
    if (body === undefined) {
      throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT' })
    }
    return body
  },
}))

vi.mock('node:os', () => ({
  homedir: () => '/home/tester',
}))

type FakeArcClient = {
  options: Record<string, unknown>
  configure: ReturnType<typeof vi.fn>
  start: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
  presence: ReturnType<typeof vi.fn>
  connectionState: ReturnType<typeof vi.fn>
}

const arcState = vi.hoisted(() => ({
  clients: [] as Array<{
    options: Record<string, unknown>
    configure: ReturnType<typeof vi.fn>
    start: ReturnType<typeof vi.fn>
    stop: ReturnType<typeof vi.fn>
    presence: ReturnType<typeof vi.fn>
    connectionState: ReturnType<typeof vi.fn>
  }>,
  presenceRows: [] as ReadonlyArray<{ owner: string; name: string; lastSeenMs: number }>,
  connectionState: 'connected',
  startError: undefined as Error | undefined,
}))

vi.mock('@vclawhub/agent/arc', () => ({
  createArcClient: (options: Record<string, unknown>) => {
    const client = {
      options,
      configure: vi.fn(),
      start: vi.fn(async () => {
        if (arcState.startError !== undefined) throw arcState.startError
      }),
      stop: vi.fn(async () => {}),
      presence: vi.fn(() => arcState.presenceRows),
      connectionState: vi.fn(() => arcState.connectionState),
    }
    arcState.clients.push(client)
    return client
  },
}))

import {
  DEFAULT_FABRIC,
  DEFAULT_HOST_NS,
  DEFAULT_MESH_URL,
  HB_INTERVAL_S,
  OWN_BEAT_INTERVAL_MS,
  PUBLISH_FLAG,
  STORE_REREAD_MS,
  RosterPresencePublisher,
  hbLiveFrom,
  hbSubject,
  heartbeatPayload,
  humanIdentityFromStore,
  publishEnabled,
  sanitizeHumanNamePart,
} from '../../electron/main/roster-presence-publisher'
import { setVclawSdkRootDirectory, vclawHumanStorePath } from '../../electron/main/vclaw-sdk-root'

const HOME = '/home/tester'
const MEMBER_PATH = joinHumanStore('vizmaster')
const LEGACY_PATH = `${HOME}/.config/vclaw/human.json`

function joinHumanStore(sdkRoot: string): string {
  setVclawSdkRootDirectory(sdkRoot)
  return vclawHumanStorePath(HOME)
}

const BASE_DEVICE = { nkeyPublic: 'NKEYPUB123', seed: 'SEED-1' }

const BASE_SESSION = {
  humanUuid: 'uuid-1',
  email: 'chance@vclawhub.com',
  idToken: 'id-token-1',
  idTokenExpiresAt: 9_000_000_000_000,
  natsJwt: 'jwt-A',
  segment: 'vcc',
}

/** Builds a store whose device/session are replaced WHOLE — no partial merges. */
function store(session: Record<string, unknown> = BASE_SESSION, device: Record<string, unknown> = BASE_DEVICE): string {
  return JSON.stringify({ version: 1, device, session })
}

function makePublisher(logs: string[] = [], onBeat?: () => void): RosterPresencePublisher {
  return new RosterPresencePublisher({
    publishEnabled: true,
    rosterEnabled: true,
    sdkRoot: '.vizmaster',
    ...(onBeat === undefined ? {} : { onBeat }),
    log: (message: string) => logs.push(message),
  })
}

const MEMBER_STORE = store()
const LEGACY_STORE = store({ ...BASE_SESSION, natsJwt: 'jwt-legacy', segment: 'other', email: 'other@vclawhub.com' })

beforeEach(() => {
  fsState.files.clear()
  fsState.readFileCalls = []
  arcState.clients.length = 0
  arcState.presenceRows = []
  arcState.connectionState = 'connected'
  arcState.startError = undefined
  setVclawSdkRootDirectory('vizmaster')
  vi.useFakeTimers()
})

afterEach(() => {
  setVclawSdkRootDirectory('vclaw')
  vi.useRealTimers()
})

describe('publishEnabled and constants', () => {
  it('enables publishing only on the literal flag value 1', () => {
    expect(publishEnabled({})).toBe(false)
    expect(publishEnabled({ [PUBLISH_FLAG]: '1' })).toBe(true)
    expect(publishEnabled({ [PUBLISH_FLAG]: '0' })).toBe(false)
    expect(publishEnabled({ [PUBLISH_FLAG]: 'on' })).toBe(false)
  })

  it('mirrors the documented bundle defaults', () => {
    expect(HB_INTERVAL_S).toBe(30)
    expect(OWN_BEAT_INTERVAL_MS).toBe(30_000)
    expect(STORE_REREAD_MS).toBe(60_000)
    expect(DEFAULT_MESH_URL).toBe('nats://127.0.0.1:14222')
    expect(DEFAULT_HOST_NS).toBe('omp')
    expect(DEFAULT_FABRIC).toBe('local')
  })

  it('builds the arc heartbeat subject', () => {
    expect(hbSubject('vizmaster', 'vcc', 'chance-h')).toBe('agents.hb.vizmaster.vcc.chance-h')
  })
})

describe('heartbeatPayload', () => {
  it('matches the arc client shape and omits the session pair without a session', () => {
    const payload = heartbeatPayload({ agentParticle: 'vizmaster', owner: 'vcc', tsIso: '2026-11-30T00:00:00.000Z' })
    expect(payload).toEqual({ agent: 'vizmaster', owner: 'vcc', ts: '2026-11-30T00:00:00.000Z', interval_s: 30 })
    expect('instance_id' in payload).toBe(false)
    expect('session' in payload).toBe(false)
  })

  it('carries the session id in both fields and honours the interval override', () => {
    const payload = heartbeatPayload({ agentParticle: 'vizmaster', owner: 'vcc', sessionId: 's-1', intervalS: 15 })
    expect(payload).toMatchObject({ instance_id: 's-1', session: 's-1', interval_s: 15 })
    expect(typeof payload.ts).toBe('string')
  })
})

describe('sanitizeHumanNamePart', () => {
  it('lowercases, replaces runs of unusable characters, and trims dashes', () => {
    expect(sanitizeHumanNamePart('Chance OHara!')).toBe('chance-ohara')
    expect(sanitizeHumanNamePart('--already-clean--')).toBe('already-clean')
    expect(sanitizeHumanNamePart('***')).toBe('human')
  })

  it('clamps to 63 characters', () => {
    expect(sanitizeHumanNamePart('a'.repeat(70))).toHaveLength(63)
  })
})

describe('humanIdentityFromStore', () => {
  const identity = humanIdentityFromStore(JSON.parse(store()))

  it('extracts owner, sanitized name, session jwt, and device seed', () => {
    expect(identity).toEqual({ owner: 'vcc', name: 'chance-h', natsJwt: 'jwt-A', nkeySeed: 'SEED-1' })
  })

  it('falls back to the personal segment and the sanitized email local part', () => {
    const row = JSON.parse(store({ ...BASE_SESSION, segment: '  ', email: 'Ada.Lovelace@Example.com' }))
    expect(humanIdentityFromStore(row)).toMatchObject({ owner: 'personal', name: 'ada-lovelace-h' })
  })

  it('names the human `human-h` when the local part sanitizes to nothing', () => {
    const row = JSON.parse(store({ ...BASE_SESSION, email: '***@vclawhub.com' }))
    expect(humanIdentityFromStore(row)).toMatchObject({ name: 'human-h' })
  })

  it('never carries more than the four identity fields', () => {
    expect(Object.keys(identity ?? {}).sort()).toEqual(['name', 'natsJwt', 'nkeySeed', 'owner'])
  })

  it('rejects every unusable store shape with null', () => {
    const good = JSON.parse(store()) as Record<string, unknown>
    const sessionMissing = (absent: string): Record<string, unknown> => {
      const clone = { ...good } as { session: Record<string, unknown> }
      clone.session = { ...BASE_SESSION, [absent]: undefined }
      return clone
    }
    const cases: unknown[] = [
      null,
      'a string',
      42,
      ['array'],
      { ...good, version: 2 },
      { ...good, version: '1' },
      { ...good, device: null },
      { ...good, device: { seed: 's' } },
      { ...good, device: { nkeyPublic: 'p' } },
      { ...good, session: null },
      { ...good, session: {} },
      sessionMissing('humanUuid'),
      sessionMissing('email'),
      sessionMissing('idToken'),
      sessionMissing('idTokenExpiresAt'),
      { ...good, session: { ...BASE_SESSION, natsJwt: '   ' } },
      { ...good, session: { ...BASE_SESSION, natsJwt: 7 } },
    ]
    for (const value of cases) expect(humanIdentityFromStore(value)).toBeNull()
  })
})

describe('hbLiveFrom', () => {
  it('keys entries owner.name, skips non-finite timestamps, and merges the own beat', () => {
    const map = hbLiveFrom(
      [
        { owner: 'vcc', name: 'ada-h', lastSeenMs: 100 },
        { owner: 'vcc', name: 'bob-h', lastSeenMs: Number.NaN },
      ],
      { key: 'vcc.chance-h', ts: 200 },
    )
    expect(map.get('vcc.ada-h')).toEqual({ ts: 100 })
    expect(map.has('vcc.bob-h')).toBe(false)
    expect(map.get('vcc.chance-h')).toEqual({ ts: 200 })
  })

  it('ignores a null or non-finite own beat', () => {
    expect([...hbLiveFrom([], null).keys()]).toEqual([])
    expect([...hbLiveFrom([], { key: 'vcc.chance-h', ts: Number.NaN }).keys()]).toEqual([])
  })
})

describe('human-store ladder', () => {
  it('is fully inert when disabled: no store reads, no timers, no client', async () => {
    const logs: string[] = []
    const publisher = new RosterPresencePublisher({
      publishEnabled: false,
      rosterEnabled: true,
      sdkRoot: '.vizmaster',
      log: (message: string) => logs.push(message),
    })
    expect(publisher.isEnabled).toBe(false)
    await publisher.start()
    expect(fsState.readFileCalls).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
    expect(arcState.clients).toHaveLength(0)
    expect([...publisher.hbLive().keys()]).toEqual([])
    await publisher.stop()
    expect(logs).toEqual([])
  })

  it('stays disabled when publish is on but the roster read path is off', async () => {
    const publisher = new RosterPresencePublisher({
      publishEnabled: true,
      rosterEnabled: false,
      sdkRoot: '.vizmaster',
    })
    expect(publisher.isEnabled).toBe(false)
    await publisher.start()
    expect(fsState.readFileCalls).toEqual([])
    await publisher.stop()
  })

  it('logs one consolidated line naming every absent path with its reason', async () => {
    const logs: string[] = []
    const publisher = makePublisher(logs)
    await publisher.start()
    expect(fsState.readFileCalls).toEqual([MEMBER_PATH, LEGACY_PATH])
    expect(logs).toEqual([
      `no usable human store — presence publish stays inert (${MEMBER_PATH}: absent; ${LEGACY_PATH}: absent)`,
    ])
    expect(arcState.clients).toHaveLength(0)
    expect([...publisher.hbLive().keys()]).toEqual([])
    // The 60 s re-read timer stays armed so a later store mints adoption.
    expect(vi.getTimerCount()).toBe(1)
    await publisher.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('falls through an absent member root to a usable legacy store', async () => {
    const logs: string[] = []
    fsState.files.set(LEGACY_PATH, LEGACY_STORE)
    const publisher = makePublisher(logs)
    await publisher.start()
    expect(fsState.readFileCalls).toEqual([MEMBER_PATH, LEGACY_PATH])
    expect(arcState.clients).toHaveLength(1)
    expect(arcState.clients[0]?.options.credentials).toEqual({ jwt: 'jwt-legacy', nkeySeed: 'SEED-1' })
    expect(logs.join('\n')).toContain('presence publishing as agents.hb.vizmaster.other.other-h')
    await publisher.stop()
  })

  it('falls through an older member parse (no natsJwt) to a usable legacy store', async () => {
    const logs: string[] = []
    fsState.files.set(MEMBER_PATH, store({ natsJwt: '   ' }))
    fsState.files.set(LEGACY_PATH, LEGACY_STORE)
    const publisher = makePublisher(logs)
    await publisher.start()
    expect(fsState.readFileCalls).toEqual([MEMBER_PATH, LEGACY_PATH])
    expect(arcState.clients).toHaveLength(1)
    expect(arcState.clients[0]?.options.credentials).toEqual({ jwt: 'jwt-legacy', nkeySeed: 'SEED-1' })
    // No inert log: the ladder found a usable root, so nothing was consolidated.
    expect(logs.join('\n')).not.toContain('no usable human store')
    await publisher.stop()
  })

  it('falls through invalid JSON on the member root to a usable legacy store', async () => {
    fsState.files.set(MEMBER_PATH, '{not json')
    fsState.files.set(LEGACY_PATH, LEGACY_STORE)
    const publisher = makePublisher([])
    await publisher.start()
    expect(arcState.clients).toHaveLength(1)
    expect(arcState.clients[0]?.options.credentials).toEqual({ jwt: 'jwt-legacy', nkeySeed: 'SEED-1' })
    await publisher.stop()
  })

  it('consolidates per-root reasons when every root is unusable', async () => {
    const logs: string[] = []
    fsState.files.set(MEMBER_PATH, store({ natsJwt: '' }))
    fsState.files.set(LEGACY_PATH, '{not json')
    const publisher = makePublisher(logs)
    await publisher.start()
    expect(logs).toEqual([
      `no usable human store — presence publish stays inert (${MEMBER_PATH}: no usable session (older parse or missing natsJwt); ${LEGACY_PATH}: not valid JSON)`,
    ])
    expect(arcState.clients).toHaveLength(0)
    await publisher.stop()
  })

  it('stops at the first usable root: member wins without reading the legacy path', async () => {
    fsState.files.set(MEMBER_PATH, MEMBER_STORE)
    fsState.files.set(LEGACY_PATH, LEGACY_STORE)
    const publisher = makePublisher([])
    await publisher.start()
    expect(fsState.readFileCalls).toEqual([MEMBER_PATH])
    expect(arcState.clients).toHaveLength(1)
    expect(arcState.clients[0]?.options.credentials).toEqual({ jwt: 'jwt-A', nkeySeed: 'SEED-1' })
    await publisher.stop()
  })

  it('reads the single legacy-layout path once when no member root is pinned', async () => {
    setVclawSdkRootDirectory('vclaw')
    fsState.files.set(LEGACY_PATH, LEGACY_STORE)
    const publisher = makePublisher([])
    await publisher.start()
    expect(fsState.readFileCalls).toEqual([LEGACY_PATH])
    expect(arcState.clients).toHaveLength(1)
    await publisher.stop()
  })
})

describe('arc client lifecycle', () => {
  it('starts the client with the adopted identity and the documented mesh options', async () => {
    const logs: string[] = []
    fsState.files.set(MEMBER_PATH, MEMBER_STORE)
    const publisher = makePublisher(logs)
    await publisher.start()
    const client = arcState.clients[0]
    expect(client?.start).toHaveBeenCalledTimes(1)
    expect(client?.configure).toHaveBeenCalledWith({ rooms: [] })
    expect(client?.options).toMatchObject({
      identity: { owner: 'vcc', name: 'chance-h' },
      credentials: { jwt: 'jwt-A', nkeySeed: 'SEED-1' },
      url: DEFAULT_MESH_URL,
      membership: { ns: DEFAULT_HOST_NS, fabric: DEFAULT_FABRIC },
      publishPresence: true,
      agentParticle: 'vizmaster',
    })
    expect(typeof (client?.options.identity as { sessionId: string } | undefined)?.sessionId).toBe('string')
    expect(logs.join('\n')).toContain('presence publishing as agents.hb.vizmaster.vcc.chance-h via nats://127.0.0.1:14222')
    await publisher.stop()
    expect(client?.stop).toHaveBeenCalledTimes(1)
  })

  it('honours the SYNADIA_* env overrides for url, host ns, and fabric', async () => {
    const previous = {
      url: process.env.SYNADIA_LOCAL_NATS_URL,
      ns: process.env.SYNADIA_HOST_NS,
      fabric: process.env.SYNADIA_FABRIC,
    }
    process.env.SYNADIA_LOCAL_NATS_URL = '  nats://mesh.example:4222  '
    process.env.SYNADIA_HOST_NS = 'prod'
    process.env.SYNADIA_FABRIC = 'cloud'
    try {
      fsState.files.set(MEMBER_PATH, MEMBER_STORE)
      const publisher = makePublisher([])
      await publisher.start()
      expect(arcState.clients[0]?.options.url).toBe('nats://mesh.example:4222')
      expect(arcState.clients[0]?.options.membership).toEqual({ ns: 'prod', fabric: 'cloud' })
      await publisher.stop()
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })

  it('merges the own beat into hbLive only while connected and after a beat', async () => {
    fsState.files.set(MEMBER_PATH, MEMBER_STORE)
    const publisher = makePublisher([])
    await publisher.start()
    arcState.presenceRows = [
      { owner: 'vcc', name: 'ada-h', lastSeenMs: 1_000 },
      { owner: 'vcc', name: 'stale-h', lastSeenMs: Number.NaN },
    ]
    const live = publisher.hbLive()
    expect(live.get('vcc.ada-h')).toEqual({ ts: 1_000 })
    expect(live.has('vcc.stale-h')).toBe(false)
    expect(live.get('vcc.chance-h')).toBeDefined()

    arcState.connectionState = 'connecting'
    const degraded = publisher.hbLive()
    expect(degraded.has('vcc.chance-h')).toBe(false)
    expect(degraded.get('vcc.ada-h')).toEqual({ ts: 1_000 })
    await publisher.stop()
  })

  it('reports the empty map with a precise log when a presence read throws', async () => {
    const logs: string[] = []
    fsState.files.set(MEMBER_PATH, MEMBER_STORE)
    const publisher = makePublisher(logs)
    await publisher.start()
    arcState.clients[0]?.presence.mockImplementation(() => {
      throw new Error('kv read failed')
    })
    const live = publisher.hbLive()
    expect(live.get('vcc.chance-h')).toBeDefined()
    expect(logs.join('\n')).toContain('presence read failed; reporting empty map: kv read failed')
    await publisher.stop()
  })

  it('swaps to a NEW client when the store re-read adopts a re-minted jwt', async () => {
    const beats: number[] = []
    fsState.files.set(MEMBER_PATH, MEMBER_STORE)
    const publisher = makePublisher([], () => beats.push(1))
    await publisher.start()
    expect(arcState.clients).toHaveLength(1)

    fsState.files.set(MEMBER_PATH, store({ ...BASE_SESSION, natsJwt: 'jwt-B' }))
    await vi.advanceTimersByTimeAsync(STORE_REREAD_MS)

    expect(arcState.clients).toHaveLength(2)
    expect(arcState.clients[1]?.options.credentials).toEqual({ jwt: 'jwt-B', nkeySeed: 'SEED-1' })
    expect(arcState.clients[0]?.stop).toHaveBeenCalledTimes(1)
    expect(arcState.clients[1]?.start).toHaveBeenCalledTimes(1)
    expect(beats.length).toBeGreaterThan(0)
    await publisher.stop()
    expect(arcState.clients[1]?.stop).toHaveBeenCalledTimes(1)
  })

  it('keeps the current client when the re-read finds the same session', async () => {
    fsState.files.set(MEMBER_PATH, MEMBER_STORE)
    const publisher = makePublisher([])
    await publisher.start()
    await vi.advanceTimersByTimeAsync(STORE_REREAD_MS)
    expect(arcState.clients).toHaveLength(1)
    expect(arcState.clients[0]?.stop).not.toHaveBeenCalled()
    await publisher.stop()
  })

  it('stays inert with a bounded log when the arc client fails to start', async () => {
    const logs: string[] = []
    arcState.startError = new Error('mesh unreachable'.repeat(30))
    fsState.files.set(MEMBER_PATH, MEMBER_STORE)
    const publisher = makePublisher(logs)
    await publisher.start()
    expect(arcState.clients).toHaveLength(1)
    expect(arcState.clients[0]?.stop).not.toHaveBeenCalled()
    expect(logs.join('\n')).toContain('presence publish start failed; staying inert:')
    expect(logs.join('\n')).toContain('mesh unreachable')
    // The failed launch left no live client: hbLive stays empty.
    expect([...publisher.hbLive().keys()]).toEqual([])
    await publisher.stop()
  })

  it('re-reads the store on the 60 s timer after an inert start', async () => {
    const logs: string[] = []
    const publisher = makePublisher(logs)
    await publisher.start()
    const readsAfterStart = fsState.readFileCalls.length
    await vi.advanceTimersByTimeAsync(STORE_REREAD_MS)
    expect(fsState.readFileCalls.length).toBe(readsAfterStart + 2)
    await publisher.stop()
  })

  it('stop() without a client is a clean no-op and start() is single-shot', async () => {
    const publisher = makePublisher([])
    await publisher.stop()
    await publisher.start()
    const clientsAfterStart = arcState.clients.length
    await publisher.start()
    expect(arcState.clients.length).toBe(clientsAfterStart)
    await publisher.stop()
    // A stopped publisher never restarts.
    await publisher.start()
    expect(arcState.clients.length).toBe(clientsAfterStart)
  })

  it('keeps ticking the own beat and firing onBeat every 30 s', async () => {
    const beats: number[] = []
    fsState.files.set(MEMBER_PATH, MEMBER_STORE)
    const publisher = makePublisher([], () => beats.push(1))
    await publisher.start()
    const beatsAfterStart = beats.length
    await vi.advanceTimersByTimeAsync(OWN_BEAT_INTERVAL_MS)
    expect(beats.length).toBeGreaterThan(beatsAfterStart)
    await publisher.stop()
    const beatsAfterStop = beats.length
    await vi.advanceTimersByTimeAsync(OWN_BEAT_INTERVAL_MS * 2)
    expect(beats.length).toBe(beatsAfterStop)
  })
})

describe('failure logging seams', () => {
  it('falls back to the console.error logger with the roster-presence prefix', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const publisher = new RosterPresencePublisher({ publishEnabled: true, rosterEnabled: true, sdkRoot: '.vizmaster' })
      await publisher.start()
      await publisher.stop()
      expect(errorSpy).toHaveBeenCalledTimes(1)
      expect(String(errorSpy.mock.calls[0]?.[0])).toContain('[roster-presence] no usable human store — presence publish stays inert')
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('logs a bounded message when the client drain fails during shutdown', async () => {
    const logs: string[] = []
    fsState.files.set(MEMBER_PATH, MEMBER_STORE)
    const publisher = makePublisher(logs)
    await publisher.start()
    arcState.clients[0]?.stop.mockRejectedValue(new Error(`drain refused ${'x'.repeat(220)}`))
    await publisher.stop()
    const line = logs.find((entry) => entry.includes('arc client stop failed during shutdown'))
    expect(line).toBeDefined()
    // boundedMessage clamps to 200 characters plus the ellipsis.
    expect(line!.length).toBeLessThanOrEqual(260)
    expect(line).toContain('…')
  })

  it('logs when the previous client refuses to stop during a re-adopt swap', async () => {
    const logs: string[] = []
    fsState.files.set(MEMBER_PATH, MEMBER_STORE)
    const publisher = makePublisher(logs)
    await publisher.start()
    arcState.clients[0]?.stop.mockRejectedValue(new Error('old socket stuck'))
    fsState.files.set(MEMBER_PATH, store({ ...BASE_SESSION, natsJwt: 'jwt-B' }))
    await vi.advanceTimersByTimeAsync(STORE_REREAD_MS)
    expect(arcState.clients).toHaveLength(2)
    expect(arcState.clients[1]?.stop).not.toHaveBeenCalled()
    expect(logs.find((entry) => entry.includes('previous arc client stop failed: old socket stuck'))).toBeDefined()
    await publisher.stop()
  })
})
