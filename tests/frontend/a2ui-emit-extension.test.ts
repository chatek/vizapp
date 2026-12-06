import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import a2uiExtension, { sendA2uiEmission } from '../../../MiniApp/a2ui/src/extension'
import type { A2uiEmissionMessage, A2uiEmissionResult } from '../../electron/main/people/focus-contract'

// The composer's `vclaw_a2ui_emit` tool: sends exactly ONE NDJSON op:'a2ui' line to
// the focus socket, awaits the typed reply, and fails closed without the
// socket env — never executing actions or touching consent.

interface RegisteredTool {
  name: string
  execute(toolCallId: string, params: Record<string, unknown>): Promise<{ content: Array<{ text: string }>; details?: unknown }>
}

const dirs: string[] = []
const servers: Server[] = []
const sockets: Socket[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const socket of sockets.splice(0)) socket.destroy()
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()))
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function fakeApi() {
  const tools: RegisteredTool[] = []
  const api = {
    zod: { object: (shape: Record<string, unknown>) => shape },
    on: (_event: string, _handler: unknown) => undefined,
    registerCommand: (_name: string, _options: unknown) => undefined,
    registerTool: (tool: RegisteredTool) => tools.push(tool),
  }
  a2uiExtension(api as unknown as Parameters<typeof a2uiExtension>[0])
  return tools
}

function emitTool(): RegisteredTool {
  return fakeApi().find((tool) => tool.name === 'vclaw_a2ui_emit')!
}

const PARAMS = {
  roomId: 'room-1',
  surfaceId: 'composer.s1',
  messages: [{ version: '1.0', surfaceId: 'composer.s1', deleteSurface: {} }],
}

/** A fake main side: records the emission line, answers the typed result. */
async function fakeMain(reply: (message: A2uiEmissionMessage) => A2uiEmissionResult): Promise<{ path: string; lines: A2uiEmissionMessage[] }> {
  const dir = await mkdtemp(join('/tmp', 'vm-a2ui-ext-'))
  dirs.push(dir)
  const path = join(dir, 'focus.sock')
  const lines: A2uiEmissionMessage[] = []
  const server = createServer((socket) => {
    sockets.push(socket)
    socket.setEncoding('utf8')
    let buffer = ''
    socket.on('data', (chunk: string) => {
      buffer += chunk
      let newline = buffer.indexOf('\n')
      while (newline !== -1) {
        const message = JSON.parse(buffer.slice(0, newline)) as A2uiEmissionMessage
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf('\n')
        if (message.op !== 'a2ui') continue
        lines.push(message)
        socket.write(`${JSON.stringify(reply(message))}\n`)
      }
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(path, resolve))
  return { path, lines }
}

describe('vclaw_a2ui_emit composer tool', () => {
  it('registers as a read-only authoring tool', () => {
    const tools = fakeApi()
    expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['vclaw_a2ui_catalog', 'vclaw_a2ui_emit']))
    const emit = tools.find((tool) => tool.name === 'vclaw_a2ui_emit')!
    expect(emit.execute.length).toBe(2)
  })

  it('sends one NDJSON op:"a2ui" line and returns the typed result', async () => {
    const main = await fakeMain((message) => ({ op: 'a2ui-result', id: message.id, ok: true, surfaceId: message.surfaceId, frameId: 'frame-7' }))
    vi.stubEnv('VIZMASTER_PEOPLE_FOCUS_SOCKET', main.path)
    const result = await emitTool().execute('call-1', PARAMS as unknown as Record<string, never>)
    expect(main.lines).toEqual([{ op: 'a2ui', id: expect.any(String), roomId: 'room-1', surfaceId: 'composer.s1', messages: PARAMS.messages }])
    expect(result.details).toEqual({ ok: true, surfaceId: 'composer.s1', frameId: 'frame-7' })
    expect(result.content[0].text).toContain('frame-7')
  })

  it('fails closed without the socket env', async () => {
    vi.stubEnv('VIZMASTER_PEOPLE_FOCUS_SOCKET', undefined)
    const result = await emitTool().execute('call-2', PARAMS as unknown as Record<string, never>)
    expect(result.details).toEqual({ ok: false, error: 'a2ui_disabled' })
  })

  it('fails closed when the socket env points nowhere', async () => {
    vi.stubEnv('VIZMASTER_PEOPLE_FOCUS_SOCKET', join('/tmp', `vm-missing-${Date.now()}.sock`))
    const outcome = await sendA2uiEmission(process.env.VIZMASTER_PEOPLE_FOCUS_SOCKET!, PARAMS)
    expect(outcome).toEqual({ ok: false, error: 'a2ui_unavailable' })
  })

  it('surfaces the typed main-side refusal', async () => {
    const main = await fakeMain((message) => ({ op: 'a2ui-result', id: message.id, ok: false, error: 'invalid_surface: version must be "1.0"' }))
    vi.stubEnv('VIZMASTER_PEOPLE_FOCUS_SOCKET', main.path)
    const result = await emitTool().execute('call-3', PARAMS as unknown as Record<string, never>)
    expect(result.details).toEqual({ ok: false, error: 'invalid_surface: version must be "1.0"' })
  })

  it('refuses malformed params before touching the socket', async () => {
    vi.stubEnv('VIZMASTER_PEOPLE_FOCUS_SOCKET', '/tmp/definitely-absent.sock')
    for (const params of [{ roomId: 'bad room', surfaceId: 's', messages: [{}] }, { roomId: 'r', surfaceId: 's', messages: [] }]) {
      const result = await emitTool().execute('call-4', params as unknown as Record<string, never>)
      expect((result.details as { ok: boolean }).ok).toBe(false)
    }
  })
})
