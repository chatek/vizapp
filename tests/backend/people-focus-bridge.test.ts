import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startFocusBridge, type FocusBridge } from '../../electron/main/people/focus-bridge'
import {
  PEOPLE_FOCUS_ROUTE,
  PEOPLE_FOCUS_SOCKET_ENV,
  type FocusFramePayload,
  type FocusSocketMessage,
} from '../../electron/main/people/focus-contract'
import { startPeopleUiServer } from '../../electron/main/people/ui-server'
import type { PeopleUiServer } from '../../electron/main/people/people-ui-contract'

// S3: a REAL Unix socket, with a fake extension client on the other end. The
// contract lines are asserted verbatim (op/roomId/frame/ts), and the room-switch
// case proves the previous projection leaks nothing after a focus change.

const dirs: string[] = []
const bridges: FocusBridge[] = []
const servers: PeopleUiServer[] = []
const sockets: Socket[] = []

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy()
  for (const bridge of bridges.splice(0)) await bridge.close()
  for (const server of servers.splice(0)) await server.close()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'people-focus-'))
  dirs.push(dir)
  return dir
}

/** Short on purpose: macOS caps a Unix socket path at 104 bytes. */
async function sockDir(): Promise<string> {
  const dir = await mkdtemp(join('/tmp', 'vm-pf-'))
  dirs.push(dir)
  return dir
}

async function bridgeIn(dir: string): Promise<FocusBridge> {
  const bridge = await startFocusBridge({ socketDir: dir })
  bridges.push(bridge)
  return bridge
}

interface Client {
  socket: Socket
  /** Next newline-delimited JSON line. Sequenced by a later sentinel, never a timer. */
  next(): Promise<FocusSocketMessage>
}

async function openClient(path: string, pause = false): Promise<Client> {
  const socket = connect(path)
  sockets.push(socket)
  socket.setEncoding('utf8')
  if (pause) socket.pause()

  const queue: string[] = []
  const waiters: Array<{ resolve: (message: FocusSocketMessage) => void; reject: (error: Error) => void }> = []
  let buffer = ''
  const deliver = (): void => {
    while (queue.length > 0 && waiters.length > 0) {
      const line = queue.shift()
      const waiter = waiters.shift()
      if (line === undefined || waiter === undefined) return
      waiter.resolve(JSON.parse(line) as FocusSocketMessage)
    }
  }
  socket.on('data', (chunk: string) => {
    buffer += chunk
    let newline = buffer.indexOf('\n')
    while (newline !== -1) {
      queue.push(buffer.slice(0, newline))
      buffer = buffer.slice(newline + 1)
      newline = buffer.indexOf('\n')
    }
    deliver()
  })
  socket.on('close', () => {
    for (const waiter of waiters.splice(0)) waiter.reject(new Error('socket closed before the next line'))
  })

  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve)
    socket.once('error', reject)
  })

  const next = (): Promise<FocusSocketMessage> => new Promise((resolve, reject) => {
    waiters.push({ resolve, reject })
    deliver()
  })

  return { socket, next }
}

function frame(roomId: string, seq: number, text = 'line'): FocusFramePayload {
  return {
    roomId,
    seq,
    from: 'alice-h',
    kind: 'human',
    text,
    ts: '2026-12-03T12:00:00.000Z',
    frameVerified: true,
    annotationVerified: null,
  }
}

describe('focus bridge', () => {
  it('puts the socket path in the env and creates it mode 0600', async () => {
    const dir = await sockDir()
    const bridge = await bridgeIn(dir)

    expect(bridge.socketPath.startsWith(dir)).toBe(true)
    expect(bridge.socketPath).toMatch(/vizmaster-people-[0-9a-f]{8}\.sock$/)
    expect(bridge.env).toEqual({ [PEOPLE_FOCUS_SOCKET_ENV]: bridge.socketPath })
    expect((await stat(bridge.socketPath)).mode & 0o777).toBe(0o600)
    expect(bridge.connected()).toBe(false)

    await openClient(bridge.socketPath)
    expect(bridge.connected()).toBe(true)
  })

  it('writes the focus line and reports applied when a client is attached', async () => {
    const dir = await sockDir()
    const seen: Array<string | null> = []
    const bridge = await startFocusBridge({ socketDir: dir, onFocusChange: (roomId) => seen.push(roomId) })
    bridges.push(bridge)
    const client = await openClient(bridge.socketPath)

    expect(bridge.setFocus('vcc-viz')).toEqual({ roomId: 'vcc-viz', applied: true })
    expect(await client.next()).toMatchObject({ op: 'focus', roomId: 'vcc-viz' })
    expect(seen).toEqual(['vcc-viz'])
    expect(bridge.state()).toEqual({ roomId: 'vcc-viz', applied: true })
  })

  it('drops frames until a focus is set, then forwards only the focused room', async () => {
    const dir = await sockDir()
    const bridge = await bridgeIn(dir)
    const client = await openClient(bridge.socketPath)

    // No focus yet: the frame is dropped, not buffered. The focus line that
    // follows is the sentinel — a leaked frame would arrive ahead of it.
    bridge.pushFrame(frame('vcc-viz', 1, 'before-focus'))
    bridge.setFocus('vcc-viz')
    expect(await client.next()).toMatchObject({ op: 'focus', roomId: 'vcc-viz' })

    bridge.pushFrame(frame('vcc-viz', 2, 'projected'))
    const projected = await client.next()
    expect(projected).toEqual({
      op: 'frame',
      frame: frame('vcc-viz', 2, 'projected'),
      ts: expect.any(String),
    })
  })

  it('leaks nothing across a room switch', async () => {
    const dir = await sockDir()
    const bridge = await bridgeIn(dir)
    const client = await openClient(bridge.socketPath)

    bridge.setFocus('room-a')
    expect(await client.next()).toMatchObject({ op: 'focus', roomId: 'room-a' })

    // A frame for the OTHER room must not ride the stream. The next focus line
    // is the sentinel: a leaked frame would be dequeued ahead of it.
    bridge.pushFrame(frame('room-b', 1, 'room-b-secret'))
    bridge.setFocus('room-b')
    expect(await client.next()).toMatchObject({ op: 'focus', roomId: 'room-b' })

    // After the switch, a frame for the now-stale room is dropped as well.
    bridge.pushFrame(frame('room-a', 2, 'room-a-secret'))
    bridge.pushFrame(frame('room-b', 3, 'room-b-live'))
    const live = await client.next()
    expect(live).toMatchObject({ op: 'frame', frame: { roomId: 'room-b', text: 'room-b-live' } })
    expect(JSON.stringify(live)).not.toContain('room-b-secret')
    expect(JSON.stringify(live)).not.toContain('room-a-secret')
  })

  it('refuses an invalid room id without moving the projection', async () => {
    const dir = await sockDir()
    const bridge = await bridgeIn(dir)
    const client = await openClient(bridge.socketPath)

    bridge.setFocus('valid-room')
    expect(await client.next()).toMatchObject({ op: 'focus', roomId: 'valid-room' })

    expect(bridge.setFocus('bad room/../id')).toEqual({
      roomId: 'valid-room',
      applied: false,
      degraded: 'invalid_room',
    })
    // No control line for the refusal (the frame is the sentinel), and the
    // recorded focus is unchanged.
    bridge.pushFrame(frame('valid-room', 1, 'still-focused'))
    expect(await client.next()).toMatchObject({ op: 'frame', frame: { roomId: 'valid-room', text: 'still-focused' } })
    expect(bridge.state()).toMatchObject({ roomId: 'valid-room', applied: false, degraded: 'invalid_room' })
  })

  it('reports extension_unavailable when no client is connected', async () => {
    const dir = await sockDir()
    const bridge = await bridgeIn(dir)

    expect(bridge.setFocus('vcc-viz')).toEqual({
      roomId: 'vcc-viz',
      applied: false,
      degraded: 'extension_unavailable',
    })
    expect(bridge.connected()).toBe(false)
  })

  it('counts frames dropped under backpressure instead of blocking', async () => {
    const dir = await sockDir()
    const bridge = await bridgeIn(dir)
    // A paused client fills the kernel buffer, so socket.write starts returning
    // false — the bridge must drop and report, never queue without bound.
    await openClient(bridge.socketPath, true)

    bridge.setFocus('vcc-viz')
    const text = 'x'.repeat(64 * 1024)
    for (let seq = 0; seq < 512; seq += 1) {
      bridge.pushFrame(frame('vcc-viz', seq, text))
      if (bridge.state().degraded?.includes('frame_drops:')) break
    }

    expect(bridge.state().degraded).toMatch(/frame_drops:[1-9]\d*/)
  })

  it('close is idempotent and unlinks the socket', async () => {
    const dir = await sockDir()
    const bridge = await startFocusBridge({ socketDir: dir })
    await openClient(bridge.socketPath)
    expect(bridge.connected()).toBe(true)

    await bridge.close()
    expect(existsSync(bridge.socketPath)).toBe(false)
    expect(bridge.connected()).toBe(false)
    await bridge.close()
    await expect(openClient(bridge.socketPath)).rejects.toThrow()
  })
})

// ---------------------------------------------------------------------------
// ui-server integration: cookie + Origin over a real ephemeral port, as in
// people-ui-server.test.ts.
// ---------------------------------------------------------------------------

const INDEX_HTML = '<!doctype html><html><head><title>People</title></head><body></body></html>'
const APP_JS = 'window.__people = 1'
const APP_CSS = ':root { --x: 1 }'

interface Reply {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

function call(port: number, path: string, options: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string } = {}): Promise<Reply> {
  return new Promise<Reply>((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path, method: options.method ?? 'GET', headers: options.headers ?? {} },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
      },
    )
    req.on('error', reject)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

describe('focus route', () => {
  it('serves GET/POST /api/focus behind cookie + Origin, with 400 on a bad body', async () => {
    const assetDir = await tempDir()
    await Promise.all([
      writeFile(join(assetDir, 'index.html'), INDEX_HTML),
      writeFile(join(assetDir, 'app.js'), APP_JS),
      writeFile(join(assetDir, 'app.css'), APP_CSS),
    ])
    const bridge = await bridgeIn(await sockDir())
    const server = await startPeopleUiServer({ assetDir, version: '2.4.6', focus: bridge })
    servers.push(server)

    const origin = `http://127.0.0.1:${server.port}`
    const token = (server.bootUrl.split('#')[1] ?? '').replace(/^token=/, '')
    const exchange = await call(server.port, '/auth/exchange', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({ token }),
    })
    expect(exchange.status).toBe(204)
    const setCookie = exchange.headers['set-cookie']
    const cookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie ?? '').split(';')[0] ?? ''
    const authed = { origin, cookie }

    const initial = await call(server.port, PEOPLE_FOCUS_ROUTE, { headers: authed })
    expect(initial.status).toBe(200)
    expect(JSON.parse(initial.body)).toEqual({ roomId: null, applied: false })

    const selected = await call(server.port, PEOPLE_FOCUS_ROUTE, {
      method: 'POST',
      headers: { ...authed, 'content-type': 'application/json' },
      body: JSON.stringify({ roomId: 'vcc-viz' }),
    })
    expect(selected.status).toBe(200)
    expect(JSON.parse(selected.body)).toEqual({ roomId: 'vcc-viz', applied: false, degraded: 'extension_unavailable' })

    for (const body of ['{"roomId":5}', '{"roomId":"bad room"}', '{"roomId":"vcc-viz","extra":true}', '[]']) {
      const rejected = await call(server.port, PEOPLE_FOCUS_ROUTE, {
        method: 'POST',
        headers: { ...authed, 'content-type': 'application/json' },
        body,
      })
      expect(rejected.status).toBe(400)
    }

    // Cookie + Origin still gate the route like every other /api path.
    const anonymous = await call(server.port, PEOPLE_FOCUS_ROUTE, { headers: { origin } })
    expect(anonymous.status).toBe(401)
  })
})
