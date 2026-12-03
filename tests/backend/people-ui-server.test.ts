import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { startPeopleUiServer, type StartPeopleUiServerOptions } from '../../electron/main/people/ui-server'
import type { PeopleUiServer } from '../../electron/main/people/people-ui-contract'
import { PEOPLE_WEB_DOOR_URL } from '../../electron/main/people/people-ui-contract'
import type { RoomsBackend } from '../../electron/main/people/rooms-routes'
import type { RoomSnapshot } from '../../electron/main/people/rooms-contract'
import type { InboxReader } from '../../electron/main/people/inbox-routes'
import type { DelegationBackend } from '../../electron/main/people/delegation/routes'
import type { DelegationSnapshot } from '../../electron/main/people/delegation/contract'
import type { VclawInboxSnapshot } from '../../src/types/api'

// S2 composition matrix: the real S0 listener + S1 fake seam, exercised over
// node:http (fetch/undici silently drops the `Origin` header the server's CSRF
// gate checks). Every boot uses a real ephemeral 127.0.0.1 port.

const INDEX_HTML = '<!doctype html><html><head><title>People</title></head><body><main id="people-root"></main><script src="/app.js"></script></body></html>'
const APP_JS = 'window.__peopleBoot = "asset-marker-js"'
const APP_CSS = ':root { --people-accent: 1 }'
const VERSION = '2.4.6'

const liveSnapshot: RoomSnapshot = {
  observedAt: '2026-12-03T12:00:00.000Z',
  state: 'live',
  rooms: [{ roomId: 'vcc-viz', joined: true, memberCount: 2, unread: 0, sync: 'live' }],
  lines: {},
}

const degradedSnapshot: RoomSnapshot = {
  observedAt: '2026-12-03T12:00:00.000Z',
  state: 'degraded',
  rooms: [],
  lines: {},
  degraded: '/state/rooms.json unreadable',
}

const offSnapshot: RoomSnapshot = {
  observedAt: '2026-12-03T12:00:00.000Z',
  state: 'off',
  rooms: [],
  lines: {},
}

function fakeBackend(snapshot: RoomSnapshot): RoomsBackend {
  return {
    snapshot: () => snapshot,
    roster: () => ({ observedAt: snapshot.observedAt, state: snapshot.state, peers: [] }),
    async join() {},
    async leave() {},
    async send() {
      return { frameId: 'frame_01' }
    },
    replay(roomId, sinceSeq) {
      return { roomId, sinceSeq, lines: [] }
    },
  }
}

const inboxSnapshot: VclawInboxSnapshot = {
  state: 'live',
  identitySource: 'member',
  spoolPath: '/home/test/.vizmaster/inbox/vclaw__UBYYRKJH.jsonl',
  messages: [
    { kind: 'message', seq: 41, from: 'ada', subject: 'runbook', body: 'Rolling restart.', read: true },
    { kind: 'message', seq: 42, from: 'omp-1', body: 'All room frames are ordered.', read: false },
  ],
  lastSeq: 42,
  unread: 1,
  sessionOpen: true,
  observedAt: '2026-12-03T12:00:00.000Z',
}

function fakeInbox(
  snapshot: VclawInboxSnapshot | undefined,
  withRefresh = true
): InboxReader & { refreshCalls: number } {
  const reader: InboxReader & { refreshCalls: number } = {
    refreshCalls: 0,
    async read() {
      return snapshot
    },
  }
  if (withRefresh) {
    reader.refresh = async () => {
      reader.refreshCalls += 1
    }
  }
  return reader
}

interface Ui {
  server: PeopleUiServer
  origin: string
  token: string
  cookie: string
}

interface Reply {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

let assetDir: string
const started: PeopleUiServer[] = []

beforeAll(async () => {
  assetDir = await mkdtemp(join(tmpdir(), 'people-ui-'))
  await Promise.all([
    writeFile(join(assetDir, 'index.html'), INDEX_HTML),
    writeFile(join(assetDir, 'app.js'), APP_JS),
    writeFile(join(assetDir, 'app.css'), APP_CSS),
  ])
})

afterAll(async () => {
  await rm(assetDir, { recursive: true, force: true })
})

afterEach(async () => {
  await Promise.all(started.splice(0).map((server) => server.close()))
})

async function boot(options: Omit<StartPeopleUiServerOptions, 'assetDir'> = {}): Promise<Ui> {
  const server = await startPeopleUiServer({ assetDir, version: VERSION, ...options })
  started.push(server)
  const token = (server.bootUrl.split('#')[1] ?? '').replace(/^token=/, '')
  return { server, origin: `http://127.0.0.1:${server.port}`, token, cookie: '' }
}

function call(
  ui: Ui,
  path: string,
  options: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string } = {}
): Promise<Reply> {
  return new Promise<Reply>((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: ui.server.port,
        path,
        method: options.method ?? 'GET',
        headers: options.headers ?? {},
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') })
        })
      }
    )
    req.on('error', reject)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

async function bootstrap(ui: Ui): Promise<Reply> {
  const response = await call(ui, '/auth/exchange', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ui.origin },
    body: JSON.stringify({ token: ui.token }),
  })
  const header = response.headers['set-cookie']
  const raw = Array.isArray(header) ? header[0] : header
  if (raw !== undefined) ui.cookie = raw.split(';')[0] ?? ''
  return response
}

function authed(ui: Ui, extra: Record<string, string> = {}): Record<string, string> {
  return { origin: ui.origin, cookie: ui.cookie, ...extra }
}

describe('people ui server', () => {
  it('serves the index as the bootstrap page and exchanges the fragment token', async () => {
    const ui = await boot()
    expect(ui.server.bootUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/bootstrap#token=[A-Za-z0-9_-]{43}$/)

    const page = await call(ui, '/bootstrap')
    expect(page.status).toBe(200)
    expect(String(page.headers['content-type'])).toContain('text/html')
    expect(page.body).toBe(INDEX_HTML)

    const exchanged = await bootstrap(ui)
    expect(exchanged.status).toBe(204)
    expect(ui.cookie).toContain('people_session=')
  })

  it('serves the asset matrix unauthenticated', async () => {
    const ui = await boot()
    await bootstrap(ui)

    const js = await call(ui, '/app.js')
    expect(js.status).toBe(200)
    expect(String(js.headers['content-type'])).toContain('text/javascript')
    expect(js.body).toBe(APP_JS)
    expect(js.headers['cache-control']).toBe('no-store')
    expect(js.headers['x-content-type-options']).toBe('nosniff')

    const css = await call(ui, '/app.css')
    expect(css.status).toBe(200)
    expect(String(css.headers['content-type'])).toContain('text/css')
    expect(css.body).toBe(APP_CSS)

    const root = await call(ui, '/')
    expect(root.status).toBe(200)
    expect(String(root.headers['content-type'])).toContain('text/html')
    expect(root.body).toBe(INDEX_HTML)

    expect((await call(ui, '/nope.js')).status).toBe(404)
    expect((await call(ui, '/app.js', { method: 'POST' })).status).toBe(405)
  })

  it('reports exact meta for a live backend', async () => {
    const ui = await boot({ rooms: fakeBackend(liveSnapshot) })
    await bootstrap(ui)
    const response = await call(ui, '/api/people/meta', { headers: authed(ui) })
    expect(response.status).toBe(200)
    expect(JSON.parse(response.body)).toEqual({
      version: VERSION,
      rooms: 'live',
      webDoorUrl: PEOPLE_WEB_DOOR_URL,
      sharing: { sig2: false, promptShares: false, roomOnly: true },
    })
  })

  it('reports exact meta for a degraded backend, carrying the honest reason', async () => {
    const ui = await boot({ rooms: fakeBackend(degradedSnapshot) })
    await bootstrap(ui)
    const response = await call(ui, '/api/people/meta', { headers: authed(ui) })
    expect(response.status).toBe(200)
    expect(JSON.parse(response.body)).toEqual({
      version: VERSION,
      rooms: 'degraded',
      degraded: '/state/rooms.json unreadable',
      webDoorUrl: PEOPLE_WEB_DOOR_URL,
      sharing: { sig2: false, promptShares: false, roomOnly: true },
    })
  })

  it('reports rooms off with no backend and with an off backend', async () => {
    for (const rooms of [undefined, fakeBackend(offSnapshot)]) {
      const ui = await boot(rooms === undefined ? {} : { rooms })
      await bootstrap(ui)
      const response = await call(ui, '/api/people/meta', { headers: authed(ui) })
      expect(response.status).toBe(200)
      expect(JSON.parse(response.body)).toEqual({
        version: VERSION,
        rooms: 'off',
        webDoorUrl: PEOPLE_WEB_DOOR_URL,
        sharing: { sig2: false, promptShares: false, roomOnly: true },
      })
    }
  })

  it('delegates /api/rooms to the fake backend behind cookie + Origin', async () => {
    const ui = await boot({ rooms: fakeBackend(liveSnapshot) })
    await bootstrap(ui)
    const response = await call(ui, '/api/rooms', { headers: authed(ui) })
    expect(response.status).toBe(200)
    expect(JSON.parse(response.body)).toEqual({ snapshot: liveSnapshot })
  })

  it('auth matrix on /api/rooms: foreign Origin → 403, no cookie → 401, no backend → 404', async () => {
    const ui = await boot({ rooms: fakeBackend(liveSnapshot) })
    await bootstrap(ui)
    const foreign = await call(ui, '/api/rooms', {
      headers: { origin: 'http://evil.example', cookie: ui.cookie },
    })
    expect(foreign.status).toBe(403)

    const anonymous = await call(ui, '/api/rooms', { headers: { origin: ui.origin } })
    expect(anonymous.status).toBe(401)

    const bare = await boot()
    await bootstrap(bare)
    expect((await call(bare, '/api/rooms', { headers: authed(bare) })).status).toBe(404)
  })

  it('serves /api/inbox from the spool reader and null when it has no snapshot', async () => {
    const reader = fakeInbox(inboxSnapshot)
    const ui = await boot({ inbox: reader })
    await bootstrap(ui)

    const response = await call(ui, '/api/inbox', { headers: authed(ui) })
    expect(response.status).toBe(200)
    expect(JSON.parse(response.body)).toEqual({ snapshot: inboxSnapshot })

    const empty = await boot({ inbox: fakeInbox(undefined) })
    await bootstrap(empty)
    const nullSnap = await call(empty, '/api/inbox', { headers: authed(empty) })
    expect(nullSnap.status).toBe(200)
    expect(JSON.parse(nullSnap.body)).toEqual({ snapshot: null })
  })

  it('POST /api/inbox/refresh re-reads for readers that support it, 501 otherwise', async () => {
    const reader = fakeInbox(inboxSnapshot)
    const ui = await boot({ inbox: reader })
    await bootstrap(ui)
    const refreshed = await call(ui, '/api/inbox/refresh', {
      method: 'POST',
      headers: authed(ui, { 'content-type': 'application/json' }),
      body: '{}',
    })
    expect(refreshed.status).toBe(204)
    expect(reader.refreshCalls).toBe(1)

    const readOnly = await boot({ inbox: fakeInbox(inboxSnapshot, false) })
    await bootstrap(readOnly)
    const unsupported = await call(readOnly, '/api/inbox/refresh', {
      method: 'POST',
      headers: authed(readOnly, { 'content-type': 'application/json' }),
      body: '{}',
    })
    expect(unsupported.status).toBe(501)
  })

  it('inbox route matrix: wrong method 405, unknown path 404, no reader 404', async () => {
    const ui = await boot({ inbox: fakeInbox(inboxSnapshot) })
    await bootstrap(ui)
    const postList = await call(ui, '/api/inbox', {
      method: 'POST',
      headers: authed(ui, { 'content-type': 'application/json' }),
      body: '{}',
    })
    expect(postList.status).toBe(405)
    const getRefresh = await call(ui, '/api/inbox/refresh', { headers: authed(ui) })
    expect(getRefresh.status).toBe(405)
    const unknown = await call(ui, '/api/inbox/nope', { headers: authed(ui) })
    expect(unknown.status).toBe(404)

    const bare = await boot()
    await bootstrap(bare)
    expect((await call(bare, '/api/inbox', { headers: authed(bare) })).status).toBe(404)
  })

  it('never embeds the boot token or cookie secret in any served body', async () => {
    const ui = await boot({ rooms: fakeBackend(liveSnapshot) })
    await bootstrap(ui)
    const cookieSecret = ui.cookie.slice(ui.cookie.indexOf('=') + 1)
    expect(cookieSecret.length).toBeGreaterThan(0)

    const responses = await Promise.all([
      call(ui, '/bootstrap'),
      call(ui, '/'),
      call(ui, '/app.js'),
      call(ui, '/app.css'),
      call(ui, '/api/people/meta', { headers: authed(ui) }),
    ])
    for (const response of responses) {
      expect(response.body).not.toContain(ui.token)
      expect(response.body).not.toContain(cookieSecret)
    }
  })

  it('serves delegation behind cookie + Origin, reports the policy push, and 404s when absent', async () => {
    let snapshot: DelegationSnapshot = { state: 'live', policies: [], audit: [], usage: [] }
    const pushed: Array<Array<{ roomId: string; mode: string }>> = []
    const backend: DelegationBackend = {
      snapshot: () => snapshot,
      async setPolicy(roomId, mode, caps) {
        snapshot = {
          ...snapshot,
          policies: [{ roomId, mode, caps: { turnsPerHour: 30, publishesPerHour: 5, ...caps } }],
          usage: [{ roomId, turns: 0, publishes: 0 }],
        }
        // The real backend pushes `{op:'policy', rooms}` to the extension here.
        pushed.push([{ roomId, mode }])
        return snapshot
      },
    }

    const ui = await boot({ delegation: backend })
    await bootstrap(ui)

    expect((await call(ui, '/api/delegation')).status).toBe(401)
    const state = await call(ui, '/api/delegation', { headers: authed(ui) })
    expect(state.status).toBe(200)
    expect(JSON.parse(state.body)).toEqual({ state: 'live', policies: [], audit: [], usage: [] })

    const policy = await call(ui, '/api/delegation/rooms/r1/policy', {
      method: 'POST',
      headers: authed(ui, { 'content-type': 'application/json' }),
      body: JSON.stringify({ mode: 'observer' }),
    })
    expect(policy.status).toBe(200)
    expect(JSON.parse(policy.body).policies).toEqual([
      { roomId: 'r1', mode: 'observer', caps: { turnsPerHour: 30, publishesPerHour: 5 } },
    ])
    expect(pushed).toEqual([[{ roomId: 'r1', mode: 'observer' }]])

    const foreign = await call(ui, '/api/delegation', {
      headers: { origin: 'http://evil.example', cookie: ui.cookie },
    })
    expect(foreign.status).toBe(403)

    const bare = await boot()
    await bootstrap(bare)
    expect((await call(bare, '/api/delegation', { headers: authed(bare) })).status).toBe(404)
  })

  it('close() is idempotent', async () => {
    const ui = await boot()
    await bootstrap(ui)
    await ui.server.close()
    await ui.server.close()
    await expect(ui.server.close()).resolves.toBeUndefined()
  })
})
