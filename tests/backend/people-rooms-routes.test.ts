import { request as httpRequest } from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startPeopleLoopbackServer, type PeopleLoopbackServer } from '../../electron/main/people/loopback-server'
import { createRoomsApiHandler, type RoomsBackend } from '../../electron/main/people/rooms-routes'
import type {
  RoomReplayResult,
  RoomSendRequest,
  RoomSnapshot,
  RosterSnapshot,
} from '../../electron/main/people/rooms-contract'

// S1 route matrix: the `/api/*` face is pure over the `RoomsBackend` shape, so
// the unit half injects a fake; the last block boots the real S0 listener to
// prove auth layers in front of these routes and that queries reach the seam.
//
// Transport note (same as people-loopback.test.ts): the integration block uses
// node:http, not fetch — fetch/undici drops the forbidden `Origin` header.

const roomSnapshot: RoomSnapshot = {
  observedAt: '2026-12-03T12:00:00.000Z',
  state: 'live',
  rooms: [{ roomId: 'vcc-viz', joined: true, memberCount: 2, unread: 0, sync: 'live' }],
  lines: {},
}

const rosterSnapshot: RosterSnapshot = {
  observedAt: '2026-12-03T12:00:00.000Z',
  state: 'live',
  peers: [{
    nodeId: 'node-ada',
    handle: 'ada',
    kind: 'human',
    live: true,
    lastSeenMs: 1_765_000_000_000,
    claimedOnly: false,
    consent: 'mutual',
  }],
}

const replayResult: RoomReplayResult = { roomId: 'vcc-viz', sinceSeq: 4, lines: [] }

interface FakeCalls {
  snapshot: number
  roster: number
  join: string[]
  leave: string[]
  send: Array<{ roomId: string; input: RoomSendRequest }>
  replay: Array<{ roomId: string; sinceSeq: number }>
}

function makeBackend(overrides: Partial<RoomsBackend> = {}): { backend: RoomsBackend; calls: FakeCalls } {
  const calls: FakeCalls = { snapshot: 0, roster: 0, join: [], leave: [], send: [], replay: [] }
  const backend: RoomsBackend = {
    snapshot() {
      calls.snapshot += 1
      return roomSnapshot
    },
    roster() {
      calls.roster += 1
      return rosterSnapshot
    },
    async join(roomId) {
      calls.join.push(roomId)
    },
    async leave(roomId) {
      calls.leave.push(roomId)
    },
    async send(roomId, input) {
      calls.send.push({ roomId, input })
      return { frameId: 'frame_01' }
    },
    replay(roomId, sinceSeq) {
      calls.replay.push({ roomId, sinceSeq })
      return { ...replayResult, roomId, sinceSeq }
    },
    ...overrides,
  }
  return { backend, calls }
}

function handle(
  backend: RoomsBackend,
  method: 'GET' | 'POST',
  pathname: string,
  body?: unknown
): Promise<{ status: number; json: unknown }> {
  return createRoomsApiHandler(backend)({ method, pathname, body })
}

describe('rooms routes — happy paths', () => {
  it('GET /api/rooms returns exactly the snapshot envelope', async () => {
    const { backend, calls } = makeBackend()
    await expect(handle(backend, 'GET', '/api/rooms')).resolves.toEqual({
      status: 200,
      json: { snapshot: roomSnapshot },
    })
    expect(calls.snapshot).toBe(1)
  })

  it('GET /api/roster returns exactly the roster envelope', async () => {
    const { backend, calls } = makeBackend()
    await expect(handle(backend, 'GET', '/api/roster')).resolves.toEqual({
      status: 200,
      json: { roster: rosterSnapshot },
    })
    expect(calls.roster).toBe(1)
  })

  it('POST join and leave answer 204 and decode the room id', async () => {
    const { backend, calls } = makeBackend()
    const joined = await handle(backend, 'POST', '/api/room/vcc%2Dviz/join')
    const left = await handle(backend, 'POST', '/api/room/vcc-viz/leave')
    expect(joined.status).toBe(204)
    expect(joined.json).toBeUndefined()
    expect(left.status).toBe(204)
    expect(left.json).toBeUndefined()
    expect(calls.join).toEqual(['vcc-viz'])
    expect(calls.leave).toEqual(['vcc-viz'])
  })

  it('POST send returns the frame id and hands the validated request to the seam', async () => {
    const { backend, calls } = makeBackend()
    const body: RoomSendRequest = {
      text: 'hello room',
      class: 'msg',
      annotation: { kind: 'share', prompt: 'summarize', output: { ref: 'show/1' }, registryId: 'reg_1' },
      tags: { topic: 'demo' },
    }
    await expect(handle(backend, 'POST', '/api/room/vcc-viz/send', body)).resolves.toEqual({
      status: 200,
      json: { frameId: 'frame_01' },
    })
    expect(calls.send).toEqual([{ roomId: 'vcc-viz', input: body }])
  })

  it('GET replay returns sinceSeq ≥ 0 and the replay result envelope', async () => {
    const { backend, calls } = makeBackend()
    await expect(handle(backend, 'GET', '/api/room/vcc-viz/replay?sinceSeq=4')).resolves.toEqual({
      status: 200,
      json: { result: replayResult },
    })
    expect(calls.replay).toEqual([{ roomId: 'vcc-viz', sinceSeq: 4 }])
  })

  it('accepts sinceSeq=0 as a valid cursor', async () => {
    const { backend, calls } = makeBackend()
    const result = await handle(backend, 'GET', '/api/room/vcc-viz/replay?sinceSeq=0')
    expect(result.status).toBe(200)
    expect(calls.replay).toEqual([{ roomId: 'vcc-viz', sinceSeq: 0 }])
  })

  it('ignores a request body on GET', async () => {
    const { backend } = makeBackend()
    const result = await handle(backend, 'GET', '/api/rooms', { text: 'not a send' })
    expect(result.status).toBe(200)
  })
})

describe('rooms routes — routing matrix', () => {
  it('unknown paths answer 404', async () => {
    const { backend } = makeBackend()
    const paths = [
      '/',
      '/api',
      '/api/nope',
      '/api/rooms/',
      '/api/room/vcc-viz',
      '/api/room/vcc-viz/unknown',
      '/api/room/vcc-viz/join/extra',
    ]
    for (const pathname of paths) {
      const result = await handle(backend, 'GET', pathname)
      expect(result, pathname).toEqual({ status: 404, json: { error: 'not found' } })
    }
  })

  it('wrong methods on known paths answer 405', async () => {
    const { backend } = makeBackend()
    const rows: Array<{ method: 'GET' | 'POST'; pathname: string }> = [
      { method: 'POST', pathname: '/api/rooms' },
      { method: 'POST', pathname: '/api/roster' },
      { method: 'GET', pathname: '/api/room/vcc-viz/join' },
      { method: 'GET', pathname: '/api/room/vcc-viz/leave' },
      { method: 'GET', pathname: '/api/room/vcc-viz/send' },
      { method: 'POST', pathname: '/api/room/vcc-viz/replay?sinceSeq=1' },
    ]
    for (const row of rows) {
      const result = await handle(backend, row.method, row.pathname)
      expect(result, `${row.method} ${row.pathname}`).toEqual({
        status: 405,
        json: { error: 'method not allowed' },
      })
    }
  })

  it('rejects bad room ids with 400', async () => {
    const { backend } = makeBackend()
    const ids = ['%2F', '%20', 'a'.repeat(65), '%E0%A4%A', '']
    for (const id of ids) {
      const result = await handle(backend, 'POST', `/api/room/${id}/join`)
      expect(result, id).toEqual({ status: 400, json: { error: 'invalid_room_id' } })
    }
  })
})

describe('rooms routes — send body validation', () => {
  const rows: Array<[string, unknown, string]> = [
    ['missing body', undefined, 'invalid_body'],
    ['non-object body', 'hello', 'invalid_body'],
    ['array body', [], 'invalid_body'],
    ['empty object', {}, 'invalid_body'],
    ['empty text', { text: '' }, 'invalid_body'],
    ['non-string text', { text: 42 }, 'invalid_body'],
    ['unknown key', { text: 'hi', secret: 'x' }, 'invalid_body'],
    ['oversized text', { text: 'x'.repeat(4097) }, 'text_too_large'],
    ['bad class', { text: 'hi', class: 'shout' }, 'invalid_body'],
    ['non-share annotation', { text: 'hi', annotation: { kind: 'msg', prompt: 'p' } }, 'invalid_annotation'],
    ['empty annotation', { text: 'hi', annotation: { kind: 'share' } }, 'invalid_annotation'],
    ['annotation unknown key', { text: 'hi', annotation: { kind: 'share', prompt: 'p', extra: 1 } }, 'invalid_annotation'],
    ['output unknown key', { text: 'hi', annotation: { kind: 'share', prompt: 'p', output: { ref: 'r', x: 1 } } }, 'invalid_annotation'],
    [
      'prompt over ceiling',
      { text: 'hi', annotation: { kind: 'share', prompt: 'p'.repeat(8193) } },
      'prompt_too_large',
    ],
    [
      'whole annotation over ceiling',
      { text: 'hi', annotation: { kind: 'share', prompt: 'p'.repeat(8000), output: { ref: 'r'.repeat(9000) } } },
      'annotation_too_large',
    ],
    ['non-string tag value', { text: 'hi', tags: { topic: 1 } }, 'invalid_body'],
    ['non-object tags', { text: 'hi', tags: 'topic=demo' }, 'invalid_body'],
  ]

  it('answers 400 with a typed code and never calls the seam', async () => {
    for (const [label, body, code] of rows) {
      const { backend, calls } = makeBackend()
      const result = await handle(backend, 'POST', '/api/room/vcc-viz/send', body)
      expect(result, label).toEqual({ status: 400, json: { error: code } })
      expect(calls.send, label).toEqual([])
    }
  })

  it('accepts text at the byte ceiling and a prompt at the prompt ceiling', async () => {
    const { backend } = makeBackend()
    const body = {
      text: 'x'.repeat(4096),
      annotation: { kind: 'share', prompt: 'p'.repeat(8192) },
    }
    const result = await handle(backend, 'POST', '/api/room/vcc-viz/send', body)
    expect(result.status).toBe(200)
  })
})

describe('rooms routes — replay query validation', () => {
  it('missing, empty and non-numeric sinceSeq answer 400', async () => {
    const { backend, calls } = makeBackend()
    const queries = ['', '?sinceSeq=abc', '?sinceSeq=1.5', '?sinceSeq=-1', '?sinceSeq=', '?sinceSeq=1e3', '?other=3']
    for (const query of queries) {
      const result = await handle(backend, 'GET', `/api/room/vcc-viz/replay${query}`)
      expect(result, query).toEqual({ status: 400, json: { error: 'invalid_since_seq' } })
    }
    expect(calls.replay).toEqual([])
  })

  it('rejects integers beyond the safe range', async () => {
    const { backend } = makeBackend()
    const result = await handle(backend, 'GET', '/api/room/vcc-viz/replay?sinceSeq=9007199254740992')
    expect(result).toEqual({ status: 400, json: { error: 'invalid_since_seq' } })
  })
})

describe('rooms routes — typed service errors', () => {
  it('maps a refusal code to 422', async () => {
    const { backend } = makeBackend({
      send: async () => {
        throw { refusal: 'annotation_too_large' }
      },
    })
    await expect(handle(backend, 'POST', '/api/room/vcc-viz/send', { text: 'hi' })).resolves.toEqual({
      status: 422,
      json: { error: 'annotation_too_large' },
    })
  })

  it('maps U1\'s `code`-bearing refusal (including rooms_off) to 422', async () => {
    const { backend } = makeBackend({
      join: async () => {
        throw Object.assign(new Error('rooms are off'), { code: 'rooms_off' })
      },
    })
    await expect(handle(backend, 'POST', '/api/room/vcc-viz/join')).resolves.toEqual({
      status: 422,
      json: { error: 'rooms_off' },
    })
  })

  it('maps a join refusal to 422', async () => {
    const { backend } = makeBackend({
      join: async () => {
        throw { refusal: 'unauthorized' }
      },
    })
    await expect(handle(backend, 'POST', '/api/room/vcc-viz/join')).resolves.toEqual({
      status: 422,
      json: { error: 'unauthorized' },
    })
  })

  it('unknown thrown errors answer 500 without message or stack', async () => {
    const { backend } = makeBackend({
      send: async () => {
        throw new Error('SECRET token=abc stack: at /Users/chance')
      },
    })
    const result = await handle(backend, 'POST', '/api/room/vcc-viz/send', { text: 'hi' })
    expect(result).toEqual({ status: 500, json: { error: 'internal' } })
    expect(JSON.stringify(result)).not.toContain('SECRET')
    expect(JSON.stringify(result)).not.toContain('token')
    expect(JSON.stringify(result)).not.toContain('stack')
  })

  it('an unrecognised refusal-looking code is still a 500', async () => {
    const { backend } = makeBackend({
      send: async () => {
        throw { refusal: 'not_a_real_code' }
      },
    })
    const result = await handle(backend, 'POST', '/api/room/vcc-viz/send', { text: 'hi' })
    expect(result).toEqual({ status: 500, json: { error: 'internal' } })
  })

  it('an unrecognised `.code` is still a 500', async () => {
    const { backend } = makeBackend({
      send: async () => {
        throw { code: 'not_a_real_code' }
      },
    })
    const result = await handle(backend, 'POST', '/api/room/vcc-viz/send', { text: 'hi' })
    expect(result).toEqual({ status: 500, json: { error: 'internal' } })
  })

  it('a non-object throw is still a 500', async () => {
    const { backend } = makeBackend({
      send: async () => {
        throw 'boom'
      },
    })
    const result = await handle(backend, 'POST', '/api/room/vcc-viz/send', { text: 'hi' })
    expect(result).toEqual({ status: 500, json: { error: 'internal' } })
  })

  it('replay failures answer 500 with no detail', async () => {
    const { backend } = makeBackend({
      replay: () => {
        throw new Error('replay backend exploded')
      },
    })
    await expect(handle(backend, 'GET', '/api/room/vcc-viz/replay?sinceSeq=1')).resolves.toEqual({
      status: 500,
      json: { error: 'internal' },
    })
  })

  it('roster failures answer 500 with no detail', async () => {
    const { backend } = makeBackend({
      roster: () => {
        throw new Error('roster backend exploded')
      },
    })
    await expect(handle(backend, 'GET', '/api/roster')).resolves.toEqual({
      status: 500,
      json: { error: 'internal' },
    })
  })

  it('snapshot failures answer 500 with no detail', async () => {
    const { backend } = makeBackend({
      snapshot: () => {
        throw new Error('backend exploded')
      },
    })
    await expect(handle(backend, 'GET', '/api/rooms')).resolves.toEqual({
      status: 500,
      json: { error: 'internal' },
    })
  })
})

// ---------------------------------------------------------------------------
// Real S0 listener: auth (cookie + Origin) must gate every route, and the
// replay query must reach the seam through the server's URL parse.
// ---------------------------------------------------------------------------

interface Reply {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

describe('rooms routes over the S0 loopback server', () => {
  let server: PeopleLoopbackServer
  let origin: string
  let cookie: string
  let backend: RoomsBackend
  let calls: FakeCalls

  function call(
    path: string,
    options: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string } = {}
  ): Promise<Reply> {
    return new Promise<Reply>((resolve, reject) => {
      const req = httpRequest(
        { host: '127.0.0.1', port: server.port, path, method: options.method ?? 'GET', headers: options.headers ?? {} },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (chunk: Buffer) => chunks.push(chunk))
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString('utf8'),
            })
          )
        }
      )
      req.on('error', reject)
      if (options.body !== undefined) req.write(options.body)
      req.end()
    })
  }

  beforeEach(async () => {
    ;({ backend, calls } = makeBackend())
    server = await startPeopleLoopbackServer({ onApiRequest: createRoomsApiHandler(backend) })
    origin = `http://127.0.0.1:${server.port}`
    const token = (server.bootUrl.split('#')[1] ?? '').replace(/^token=/, '')
    const exchanged = await call('/auth/exchange', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    })
    expect(exchanged.status).toBe(204)
    const setCookie = exchanged.headers['set-cookie']
    const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie
    cookie = (raw ?? '').split(';')[0] ?? ''
  })

  afterEach(async () => {
    await server.close()
  })

  it('GET /api/rooms with cookie + own Origin → 200 snapshot envelope', async () => {
    const response = await call('/api/rooms', { headers: { cookie, origin } })
    expect(response.status).toBe(200)
    expect(JSON.parse(response.body)).toEqual({ snapshot: roomSnapshot })
  })

  it('POST /api/room/:id/send with a valid body → 200 frameId', async () => {
    const response = await call('/api/room/vcc-viz/send', {
      method: 'POST',
      headers: { cookie, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello' }),
    })
    expect(response.status).toBe(200)
    expect(JSON.parse(response.body)).toEqual({ frameId: 'frame_01' })
    expect(calls.send).toEqual([{ roomId: 'vcc-viz', input: { text: 'hello' } }])
  })

  it('forwards the replay query to the seam', async () => {
    const response = await call('/api/room/vcc-viz/replay?sinceSeq=4', { headers: { cookie, origin } })
    expect(response.status).toBe(200)
    expect(JSON.parse(response.body)).toEqual({ result: replayResult })
    expect(calls.replay).toEqual([{ roomId: 'vcc-viz', sinceSeq: 4 }])
  })

  it('a foreign Origin is refused by the server before the routes run', async () => {
    const response = await call('/api/room/vcc-viz/send', {
      method: 'POST',
      headers: { cookie, origin: 'http://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello' }),
    })
    expect(response.status).toBe(403)
    expect(calls.send).toEqual([])
  })
})
