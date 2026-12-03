import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type Server, type Socket } from 'node:net'
import peopleExtension from '../../people/src/extension'
import {
  PEOPLE_FOCUS_SOCKET_ENV,
} from '../../electron/main/people/focus-contract'

const UNTRUSTED_OPEN = '<untrusted_peer_context>'
const UNTRUSTED_CLOSE = '</untrusted_peer_context>'

type EventHandler = (event: Record<string, unknown>, ctx: unknown) => unknown

interface AskResult {
  text?: string
  handled?: boolean
}

interface FakePi {
  sendMessage: Mock
  sessionStart(): Promise<void>
  sessionShutdown(): Promise<void>
  input(text: string, source?: 'rpc' | 'interactive'): Promise<AskResult | undefined>
}

const ctx = { ui: { notify: vi.fn() }, hasUI: true }

function createPi(): FakePi {
  const handlers = new Map<string, EventHandler>()
  const sendMessage = vi.fn()
  const registerCommand = vi.fn()
  peopleExtension({
    on(event: string, handler: EventHandler) {
      handlers.set(event, handler)
    },
    sendMessage,
    registerCommand,
  } as unknown as Parameters<typeof peopleExtension>[0])
  return {
    sendMessage,
    async sessionStart() {
      await handlers.get('session_start')?.({ type: 'session_start' }, ctx)
    },
    async sessionShutdown() {
      await handlers.get('session_shutdown')?.({ type: 'session_shutdown' }, ctx)
    },
    async input(text: string, source: 'rpc' | 'interactive' = 'rpc') {
      return (await handlers.get('input')?.({ type: 'input', text, source }, ctx)) as
        | AskResult
        | undefined
    },
  }
}

interface FocusServer {
  server: Server
  nextConnection(): Promise<Socket>
}

function startFocusServer(socketPath: string): Promise<FocusServer> {
  const server = createServer()
  const waiting: Array<(socket: Socket) => void> = []
  const queued: Socket[] = []
  server.on('connection', (socket) => {
    sockets.push(socket)
    const waiter = waiting.shift()
    if (waiter) waiter(socket)
    else queued.push(socket)
  })
  servers.push(server)
  return new Promise<FocusServer>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => {
      resolve({
        server,
        nextConnection() {
          const ready = queued.shift()
          if (ready) return Promise.resolve(ready)
          return new Promise<Socket>((waiter) => waiting.push(waiter))
        },
      })
    })
  })
}

interface LineReader {
  next(): Promise<unknown>
}

function createLineReader(socket: Socket): LineReader {
  let buffer = ''
  const messages: unknown[] = []
  const waiters: Array<(message: unknown) => void> = []
  socket.setEncoding('utf8')
  socket.on('data', (chunk: string) => {
    buffer += chunk
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (line) {
        const message: unknown = JSON.parse(line)
        const waiter = waiters.shift()
        if (waiter) waiter(message)
        else messages.push(message)
      }
      newline = buffer.indexOf('\n')
    }
  })
  return {
    next() {
      const ready = messages.shift()
      if (ready !== undefined) return Promise.resolve(ready)
      return new Promise<unknown>((waiter) => waiters.push(waiter))
    },
  }
}

function writeMessage(socket: Socket, message: unknown): void {
  socket.write(`${JSON.stringify(message)}\n`)
}

function frame(seq: number, from: string, kind: 'human' | 'agent', text: string) {
  return {
    roomId: 'vcc-viz',
    seq,
    from,
    kind,
    text,
    ts: '2026-12-03T10:00:00.000Z',
    frameVerified: true,
    annotationVerified: null,
  }
}

async function connectFocusedRoom(pi: FakePi): Promise<{ socket: Socket; reader: LineReader }> {
  const socketPath = join(dir, 'focus.sock')
  const server = await startFocusServer(socketPath)
  process.env[PEOPLE_FOCUS_SOCKET_ENV] = socketPath
  await pi.sessionStart()
  const socket = await server.nextConnection()
  const reader = createLineReader(socket)
  writeMessage(socket, { op: 'focus', roomId: 'vcc-viz', ts: '2026-12-03T10:00:00.000Z' })
  expect(await reader.next()).toEqual({ ok: true, roomId: 'vcc-viz' })
  return { socket, reader }
}

const originalSocketEnv = process.env[PEOPLE_FOCUS_SOCKET_ENV]
let dir: string
let servers: Server[]
let sockets: Socket[]

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'vclaw-people-'))
  servers = []
  sockets = []
})

afterEach(async () => {
  for (const socket of sockets) socket.destroy()
  for (const server of servers) {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  await rm(dir, { recursive: true, force: true })
  if (originalSocketEnv === undefined) delete process.env[PEOPLE_FOCUS_SOCKET_ENV]
  else process.env[PEOPLE_FOCUS_SOCKET_ENV] = originalSocketEnv
  vi.restoreAllMocks()
})

describe('People extension Ask wrapper', () => {
  it('wraps the question and buffered room lines in exactly one untrusted block', async () => {
    const pi = createPi()
    const { socket } = await connectFocusedRoom(pi)
    writeMessage(socket, { op: 'frame', frame: frame(1, 'alice', 'human', 'hello'), ts: 't1' })
    writeMessage(socket, { op: 'frame', frame: frame(2, 'bob', 'agent', 'hello back'), ts: 't2' })
    await vi.waitFor(() => expect(pi.sendMessage).toHaveBeenCalledTimes(2))

    const result = await pi.input('/vclaw-people ask why?')

    expect(result).toEqual({
      text: `${UNTRUSTED_OPEN}\n#1 @alice: hello\n#2 @bob: hello back\n${UNTRUSTED_CLOSE}\n\nwhy?`,
    })
    expect(result?.handled).toBeUndefined()
    expect(result?.text?.match(new RegExp(UNTRUSTED_OPEN, 'g'))).toHaveLength(1)
    expect(result?.text?.match(new RegExp(UNTRUSTED_CLOSE, 'g'))).toHaveLength(1)
  })

  it('uses the no-room placeholder when nothing is focused', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const pi = createPi()
    await pi.sessionStart()

    const result = await pi.input('/vclaw-people ask why?')

    expect(result).toEqual({
      text: `${UNTRUSTED_OPEN}\n(no room focused)\n${UNTRUSTED_CLOSE}\n\nwhy?`,
    })
    expect(result?.handled).toBeUndefined()
  })

  it('leaves non-Ask input untouched', async () => {
    const pi = createPi()
    const result = await pi.input('plain question')
    expect(result ?? {}).toEqual({})
    expect(pi.sendMessage).not.toHaveBeenCalled()
  })
})

describe('People extension focus socket', () => {
  it('acknowledges focus and appends a projected frame as a display-only custom message', async () => {
    const pi = createPi()
    const { socket } = await connectFocusedRoom(pi)
    const projected = frame(7, 'carol', 'human', 'stream me')

    writeMessage(socket, { op: 'frame', frame: projected, ts: 't7' })

    await vi.waitFor(() => expect(pi.sendMessage).toHaveBeenCalledTimes(1))
    expect(pi.sendMessage).toHaveBeenCalledWith(
      {
        customType: 'vclaw_room',
        content: 'carol (human) stream me',
        display: true,
        excludeFromContext: true,
        details: projected,
      },
      { triggerTurn: false },
    )

    let closed = false
    socket.on('close', () => {
      closed = true
    })
    await pi.sessionShutdown()
    await vi.waitFor(() => expect(closed).toBe(true))
  })

  it('logs once and does not throw when the focus socket env is unset', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const pi = createPi()
    await expect(pi.sessionStart()).resolves.toBeUndefined()
    const socketLogs = log.mock.calls.filter((call) => String(call[0]).includes('focus socket'))
    expect(socketLogs).toHaveLength(1)
    await expect(pi.sessionShutdown()).resolves.toBeUndefined()
  })

  it('logs once and does not throw when the socket cannot be reached', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    process.env[PEOPLE_FOCUS_SOCKET_ENV] = join(dir, 'missing.sock')
    const pi = createPi()

    await expect(pi.sessionStart()).resolves.toBeUndefined()

    const socketLogs = log.mock.calls.filter((call) => String(call[0]).includes('focus socket'))
    expect(socketLogs).toHaveLength(1)
    expect(String(socketLogs[0]?.[0])).toContain('focus socket unavailable')
    await expect(pi.sessionShutdown()).resolves.toBeUndefined()
  })
})
