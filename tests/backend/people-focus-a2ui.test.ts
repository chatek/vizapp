import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startFocusBridge, type FocusBridge } from '../../electron/main/people/focus-bridge'
import type { A2uiEmissionMessage, A2uiEmissionResult } from '../../electron/main/people/focus-contract'

// S2 on the focus channel: the extension's `a2ui` emission is answered with a
// typed `a2ui-result` line, malformed emissions are refused (and never poison
// the buffer), and a missing handler stays fail-closed.

const dirs: string[] = []
const bridges: FocusBridge[] = []
const sockets: Socket[] = []

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy()
  for (const bridge of bridges.splice(0)) await bridge.close()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function sockDir(): Promise<string> {
  const dir = await mkdtemp(join('/tmp', 'vm-pfa-'))
  dirs.push(dir)
  return dir
}

interface Client {
  socket: Socket
  write(message: unknown): void
  writeRaw(line: string): void
  next(): Promise<A2uiEmissionResult | Record<string, unknown>>
}

async function openClient(path: string): Promise<Client> {
  const socket = connect(path)
  sockets.push(socket)
  socket.setEncoding('utf8')
  const queue: string[] = []
  const waiters: Array<{ resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }> = []
  let buffer = ''
  const deliver = (): void => {
    while (queue.length > 0 && waiters.length > 0) {
      waiters.shift()!.resolve(JSON.parse(queue.shift()!) as Record<string, unknown>)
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
    for (const waiter of waiters.splice(0)) waiter.reject(new Error('socket closed'))
  })
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve)
    socket.once('error', reject)
  })
  const next = (): Promise<Record<string, unknown>> => {
    let resolve!: (value: Record<string, unknown>) => void
    let reject!: (reason?: unknown) => void
    const promise = new Promise<Record<string, unknown>>((done, fail) => { resolve = done; reject = fail })
    waiters.push({ resolve, reject })
    deliver()
    return promise
  }
  return {
    socket,
    write: (message: unknown) => socket.write(`${JSON.stringify(message)}\n`),
    writeRaw: (line: string) => socket.write(`${line}\n`),
    next,
  }
}

function emission(overrides: Partial<A2uiEmissionMessage> = {}): A2uiEmissionMessage {
  return {
    op: 'a2ui',
    id: 'emit-1',
    roomId: 'room-1',
    surfaceId: 'a2ui.room-1.0bead1f2',
    messages: [
      { version: '1.0', surfaceId: 'a2ui.room-1.0bead1f2', deleteSurface: {} },
    ],
    ...overrides,
  }
}

describe('focus bridge a2ui emissions', () => {
  it('answers a valid emission with the handler result and does not treat it as a tool request', async () => {
    const onToolRequest = vi.fn()
    const onA2uiEmission = vi.fn(async () => ({ ok: true as const, surfaceId: 's', frameId: 'f-1' }))
    const bridge = await startFocusBridge({ socketDir: await sockDir(), onA2uiEmission, onToolRequest })
    bridges.push(bridge)
    const client = await openClient(bridge.socketPath)
    client.write(emission())
    await expect(client.next()).resolves.toEqual({ op: 'a2ui-result', id: 'emit-1', ok: true, surfaceId: 's', frameId: 'f-1' })
    expect(onA2uiEmission).toHaveBeenCalledWith(emission())
    expect(onToolRequest).not.toHaveBeenCalled()
  })

  it('answers a handler refusal verbatim', async () => {
    const bridge = await startFocusBridge({
      socketDir: await sockDir(),
      onA2uiEmission: async () => ({ ok: false as const, error: 'invalid_surface: version must be "1.0"' }),
    })
    bridges.push(bridge)
    const client = await openClient(bridge.socketPath)
    client.write(emission({ id: 'emit-2' }))
    await expect(client.next()).resolves.toEqual({ op: 'a2ui-result', id: 'emit-2', ok: false, error: 'invalid_surface: version must be "1.0"' })
  })

  it('rejects malformed emissions and never poisons the buffer', async () => {
    const onA2uiEmission = vi.fn(async () => ({ ok: true as const, surfaceId: 's', frameId: 'f-1' }))
    const bridge = await startFocusBridge({ socketDir: await sockDir(), onA2uiEmission })
    bridges.push(bridge)
    const client = await openClient(bridge.socketPath)
    client.writeRaw('not json at all')
    client.write({ op: 'a2ui', id: '', roomId: 'room-1', surfaceId: 's', messages: [] })
    client.write({ op: 'a2ui', id: 'emit-3', roomId: 42, surfaceId: 's', messages: [{ version: '1.0' }] })
    client.write({ op: 'a2ui', id: 'emit-4', roomId: 'room-1', surfaceId: 's', messages: 'nope' })
    await expect(client.next()).resolves.toEqual({ op: 'a2ui-result', id: '', ok: false, error: 'invalid_a2ui' })
    await expect(client.next()).resolves.toEqual({ op: 'a2ui-result', id: 'emit-3', ok: false, error: 'invalid_a2ui' })
    await expect(client.next()).resolves.toEqual({ op: 'a2ui-result', id: 'emit-4', ok: false, error: 'invalid_a2ui' })
    expect(onA2uiEmission).not.toHaveBeenCalled()
    // The buffer survived: a valid emission after the garbage still answers.
    client.write(emission({ id: 'emit-5' }))
    await expect(client.next()).resolves.toEqual({ op: 'a2ui-result', id: 'emit-5', ok: true, surfaceId: 's', frameId: 'f-1' })
  })

  it('fails closed with a2ui_disabled when no handler is composed', async () => {
    const bridge = await startFocusBridge({ socketDir: await sockDir() })
    bridges.push(bridge)
    const client = await openClient(bridge.socketPath)
    client.write(emission({ id: 'emit-6' }))
    await expect(client.next()).resolves.toEqual({ op: 'a2ui-result', id: 'emit-6', ok: false, error: 'a2ui_disabled' })
  })
})
