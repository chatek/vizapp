import { describe, expect, it } from 'vitest'
import {
  DELEGATION_CAP_BOUNDS,
  createDelegationApiHandler,
  type DelegationBackend,
} from '../../electron/main/people/delegation/routes'
import type {
  DelegationAuditLine,
  DelegationCaps,
  DelegationMode,
  DelegationSnapshot,
} from '../../electron/main/people/delegation/contract'

// S6 route matrix: the `/api/delegation` face is pure over the
// `DelegationBackend` shape, so every case injects a fake. No listener is
// booted here — S0's auth and body caps sit in front of this handler.

const audit: DelegationAuditLine[] = [
  {
    at: '2026-12-03T12:00:00.000Z',
    roomId: 'vcc-viz',
    tool: 'vclaw_room_crawl',
    outcome: 'ok',
    detail: '12 frames',
  },
  {
    at: '2026-12-03T12:01:00.000Z',
    roomId: 'vcc-viz',
    tool: 'vclaw_room_publish',
    outcome: 'capped',
  },
]

const caps: DelegationCaps = { turnsPerHour: 30, publishesPerHour: 5 }

const snapshot: DelegationSnapshot = {
  state: 'live',
  policies: [{ roomId: 'vcc-viz', mode: 'copilot', caps }],
  audit,
  usage: [{ roomId: 'vcc-viz', turns: 2, publishes: 1 }],
}

interface FakeCalls {
  snapshot: number
  setPolicy: Array<{ roomId: string; mode: DelegationMode; caps?: Partial<DelegationCaps> }>
}

function makeBackend(overrides: Partial<DelegationBackend> = {}): {
  backend: DelegationBackend
  calls: FakeCalls
} {
  const calls: FakeCalls = { snapshot: 0, setPolicy: [] }
  const backend: DelegationBackend = {
    snapshot() {
      calls.snapshot += 1
      return snapshot
    },
    async setPolicy(roomId, mode, policyCaps) {
      calls.setPolicy.push({ roomId, mode, ...(policyCaps === undefined ? {} : { caps: policyCaps }) })
      return {
        ...snapshot,
        policies: [{ roomId, mode, caps: { ...caps, ...policyCaps } }],
      }
    },
    ...overrides,
  }
  return { backend, calls }
}

function handle(
  backend: DelegationBackend,
  method: 'GET' | 'POST',
  pathname: string,
  body?: unknown
): Promise<{ status: number; json: unknown }> {
  return createDelegationApiHandler(backend)({ method, pathname, body })
}

const policyPath = (encodedRoomId: string): string => `/api/delegation/rooms/${encodedRoomId}/policy`

describe('delegation routes — reads', () => {
  it('GET /api/delegation returns exactly the snapshot', async () => {
    const { backend, calls } = makeBackend()
    await expect(handle(backend, 'GET', '/api/delegation')).resolves.toEqual({
      status: 200,
      json: snapshot,
    })
    expect(calls.snapshot).toBe(1)
  })

  it('ignores a query string and a body on GET state', async () => {
    const { backend, calls } = makeBackend()
    await expect(handle(backend, 'GET', '/api/delegation?since=7', { mode: 'off' })).resolves.toEqual({
      status: 200,
      json: snapshot,
    })
    expect(calls.snapshot).toBe(1)
    expect(calls.setPolicy).toHaveLength(0)
  })

  it('GET /api/delegation/audit returns { audit }', async () => {
    const { backend, calls } = makeBackend()
    await expect(handle(backend, 'GET', '/api/delegation/audit')).resolves.toEqual({
      status: 200,
      json: { audit },
    })
    expect(calls.snapshot).toBe(1)
  })

  it('GET audit also strips a query string', async () => {
    const { backend } = makeBackend()
    await expect(handle(backend, 'GET', '/api/delegation/audit?limit=10')).resolves.toEqual({
      status: 200,
      json: { audit },
    })
  })
})

describe('delegation routes — policy writes', () => {
  it('POST policy returns the backend snapshot and passes mode without caps', async () => {
    const { backend, calls } = makeBackend()
    await expect(
      handle(backend, 'POST', policyPath('vcc-viz'), { mode: 'observer' })
    ).resolves.toEqual({
      status: 200,
      json: {
        ...snapshot,
        policies: [{ roomId: 'vcc-viz', mode: 'observer', caps }],
      },
    })
    expect(calls.setPolicy).toEqual([{ roomId: 'vcc-viz', mode: 'observer' }])
  })

  it('decodes the room id and forwards partial caps unchanged', async () => {
    const { backend, calls } = makeBackend()
    await handle(backend, 'POST', policyPath('vcc%2Dviz'), {
      mode: 'autonomous',
      caps: { turnsPerHour: 12 },
    })
    expect(calls.setPolicy).toEqual([
      { roomId: 'vcc-viz', mode: 'autonomous', caps: { turnsPerHour: 12 } },
    ])
  })

  it('accepts every mode in the union and both caps at their bounds', async () => {
    const { backend, calls } = makeBackend()
    for (const mode of ['off', 'observer', 'copilot', 'autonomous'] as const) {
      await expect(handle(backend, 'POST', policyPath('vcc-viz'), { mode })).resolves.toMatchObject({
        status: 200,
      })
    }
    const edgeCaps: Partial<DelegationCaps> = {
      turnsPerHour: DELEGATION_CAP_BOUNDS.turnsPerHour.max,
      publishesPerHour: DELEGATION_CAP_BOUNDS.publishesPerHour.min,
    }
    await handle(backend, 'POST', policyPath('vcc-viz'), { mode: 'autonomous', caps: edgeCaps })
    expect(calls.setPolicy).toHaveLength(5)
    expect(calls.setPolicy.at(-1)).toEqual({ roomId: 'vcc-viz', mode: 'autonomous', caps: edgeCaps })
  })

  it('an empty caps object keeps the store default (caps omitted)', async () => {
    const { backend, calls } = makeBackend()
    await handle(backend, 'POST', policyPath('vcc-viz'), { mode: 'copilot', caps: {} })
    expect(calls.setPolicy).toEqual([{ roomId: 'vcc-viz', mode: 'copilot' }])
  })
})

describe('delegation routes — method matrix', () => {
  const wrongMethods: Array<{ method: string; pathname: string }> = [
    { method: 'POST', pathname: '/api/delegation' },
    { method: 'PUT', pathname: '/api/delegation' },
    { method: 'DELETE', pathname: '/api/delegation' },
    { method: 'POST', pathname: '/api/delegation/audit' },
    { method: 'PUT', pathname: '/api/delegation/audit' },
    { method: 'GET', pathname: policyPath('vcc-viz') },
    { method: 'PUT', pathname: policyPath('vcc-viz') },
    { method: 'DELETE', pathname: policyPath('vcc-viz') },
  ]

  for (const { method, pathname } of wrongMethods) {
    it(`${method} ${pathname} is 405`, async () => {
      const { backend, calls } = makeBackend()
      await expect(
        handle(backend, method as 'GET', pathname, { mode: 'off' })
      ).resolves.toEqual({ status: 405, json: { error: 'method not allowed' } })
      expect(calls.snapshot).toBe(0)
      expect(calls.setPolicy).toHaveLength(0)
    })
  }

  for (const pathname of [
    '/api/delegations',
    '/api/delegation/',
    '/api/delegation/rooms',
    '/api/delegation/rooms/vcc-viz',
    '/api/delegation/rooms/vcc-viz/policy/extra',
    '/api/other',
    '/',
  ]) {
    it(`GET ${pathname} is 404`, async () => {
      const { backend, calls } = makeBackend()
      await expect(handle(backend, 'GET', pathname)).resolves.toEqual({
        status: 404,
        json: { error: 'not found' },
      })
      expect(calls.snapshot).toBe(0)
      expect(calls.setPolicy).toHaveLength(0)
    })
  }
})

describe('delegation routes — 400 invalid_policy', () => {
  const invalidBodies: Array<{ label: string; body: unknown }> = [
    { label: 'missing body', body: undefined },
    { label: 'null body', body: null },
    { label: 'array body', body: [] },
    { label: 'string body', body: 'off' },
    { label: 'missing mode', body: {} },
    { label: 'unknown mode', body: { mode: 'always' } },
    { label: 'non-string mode', body: { mode: 2 } },
    { label: 'extra top-level key', body: { mode: 'off', roomId: 'vcc-viz' } },
    { label: 'caps not an object', body: { mode: 'autonomous', caps: 3 } },
    { label: 'caps array', body: { mode: 'autonomous', caps: [] } },
    { label: 'unknown caps key', body: { mode: 'autonomous', caps: { publishes: 3 } } },
    { label: 'string turn cap', body: { mode: 'autonomous', caps: { turnsPerHour: '3' } } },
    { label: 'fractional turn cap', body: { mode: 'autonomous', caps: { turnsPerHour: 1.5 } } },
    { label: 'NaN-ish turn cap', body: { mode: 'autonomous', caps: { turnsPerHour: null } } },
    {
      label: 'turn cap below minimum',
      body: { mode: 'autonomous', caps: { turnsPerHour: DELEGATION_CAP_BOUNDS.turnsPerHour.min - 1 } },
    },
    {
      label: 'turn cap above maximum',
      body: { mode: 'autonomous', caps: { turnsPerHour: DELEGATION_CAP_BOUNDS.turnsPerHour.max + 1 } },
    },
    {
      label: 'publish cap below minimum',
      body: { mode: 'autonomous', caps: { publishesPerHour: DELEGATION_CAP_BOUNDS.publishesPerHour.min - 1 } },
    },
    {
      label: 'publish cap above maximum',
      body: { mode: 'autonomous', caps: { publishesPerHour: DELEGATION_CAP_BOUNDS.publishesPerHour.max + 1 } },
    },
  ]

  for (const { label, body } of invalidBodies) {
    it(`${label} → 400 and never writes`, async () => {
      const { backend, calls } = makeBackend()
      await expect(handle(backend, 'POST', policyPath('vcc-viz'), body)).resolves.toEqual({
        status: 400,
        json: { error: 'invalid_policy' },
      })
      expect(calls.setPolicy).toHaveLength(0)
    })
  }

  for (const encoded of ['', 'bad%20room', 'bad%ZZ', 'a'.repeat(65)]) {
    it(`room id ${encoded} → 400 and never writes`, async () => {
      const { backend, calls } = makeBackend()
      await expect(
        handle(backend, 'POST', policyPath(encoded), { mode: 'off' })
      ).resolves.toEqual({ status: 400, json: { error: 'invalid_policy' } })
      expect(calls.setPolicy).toHaveLength(0)
    })
  }
})

describe('delegation routes — no-leak 500', () => {
  it('a snapshot throw on state is 500 internal with no detail', async () => {
    const { backend } = makeBackend({
      snapshot() {
        throw new Error('secret /Users/chance/state/policies.json')
      },
    })
    const result = await handle(backend, 'GET', '/api/delegation')
    expect(result).toEqual({ status: 500, json: { error: 'internal' } })
    expect(JSON.stringify(result)).not.toContain('secret')
  })

  it('a snapshot throw on audit is 500 internal', async () => {
    const { backend } = makeBackend({
      snapshot() {
        throw new Error('boom')
      },
    })
    await expect(handle(backend, 'GET', '/api/delegation/audit')).resolves.toEqual({
      status: 500,
      json: { error: 'internal' },
    })
  })

  it('a setPolicy rejection is 500 internal with no message or stack', async () => {
    const { backend } = makeBackend({
      async setPolicy() {
        throw new Error('policy store exploded at /tmp/store.json')
      },
    })
    const result = await handle(backend, 'POST', policyPath('vcc-viz'), { mode: 'off' })
    expect(result).toEqual({ status: 500, json: { error: 'internal' } })
    expect(JSON.stringify(result)).not.toContain('exploded')
    expect(JSON.stringify(result)).not.toContain('/tmp/store.json')
  })
})
