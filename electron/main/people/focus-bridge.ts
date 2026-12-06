/**
 * S3 — the main-side half of the focus channel.
 *
 * The extension (inside the omp process) is the only writer into the live
 * session; main only streams the focused room's projected lines. This module
 * owns the local Unix-domain socket both halves agree on: main listens, the
 * extension connects, and every line is newline-delimited JSON
 * (`focus-contract.ts`). The socket path reaches the extension through the
 * environment so no second mesh connection is ever needed (B1).
 *
 * Frames are display-only and deliberately lossy under backpressure: when the
 * extension stops draining, further frames are dropped and the drop count is
 * reported through `state().degraded` — main never blocks the room pump.
 */

import { randomBytes } from 'node:crypto'
import { chmod, unlink } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  FOCUS_ROOM_ID_PATTERN,
  PEOPLE_FOCUS_SOCKET_ENV,
  type A2uiEmissionMessage,
  type A2uiEmissionPayload,
  type A2uiEmissionResult,
  type DelegationToolSocketMessage,
  type FocusFramePayload,
  type FocusSocketMessage,
  type FocusState,
} from './focus-contract'
import type { DelegationMode, DelegationSocketReply } from './delegation/contract'

/** Reply lines are small; anything larger is a broken client, not data. */
const MAX_REPLY_BUFFER = 64 * 1024

export interface FocusBridge {
  /** Absolute Unix-socket path the extension connects to. */
  socketPath: string
  /** Environment the caller merges into the extension's env. */
  env: Record<string, string>
  /** Project `roomId` (or clear with `null`); returns the resulting state. */
  setFocus(roomId: string | null): FocusState
  state(): FocusState
  /** Stream one projected line; a mismatch with the focus is dropped. */
  pushFrame(frame: FocusFramePayload): void
  /** Tell the extension which rooms expose which tools (S6 instant revocation). */
  pushPolicy(rooms: Array<{ roomId: string; mode: DelegationMode }>): void
  /** Idempotent: destroys sockets, stops the listener, unlinks the path. */
  close(): Promise<void>
  /** True while a client (the extension) is attached. */
  connected(): boolean
}

export interface StartFocusBridgeOptions {
  /** Directory for the socket file; defaults to `os.tmpdir()`. */
  socketDir?: string
  /** Called after every accepted `setFocus` (including a degraded one). */
  onFocusChange?: (roomId: string | null) => void
  /**
   * S6 seam: one `{op:'tool'}` line from the extension. Absent ⇒ every tool
   * request is answered `failed` (the executor is not composed).
   */
  onToolRequest?: (message: DelegationToolSocketMessage) => Promise<DelegationSocketReply>
  /**
   * S2 seam: one `{op:'a2ui'}` line from the extension. Absent ⇒ every
   * emission is answered `a2ui_disabled` (the publication service is not
   * composed — fail closed).
   */
  onA2uiEmission?: (message: A2uiEmissionMessage) => Promise<A2uiEmissionPayload>
  /** S6 seam: the current grants, sent once on connect and on every change. */
  policyRooms?: () => Array<{ roomId: string; mode: DelegationMode }>
}

export async function startFocusBridge(options: StartFocusBridgeOptions = {}): Promise<FocusBridge> {
  const socketDir = options.socketDir ?? tmpdir()
  const socketPath = join(socketDir, `vizmaster-people-${randomBytes(4).toString('hex')}.sock`)
  const bridge = new UnixFocusBridge(socketPath, options)
  await bridge.listen()
  return bridge
}

type WriteOutcome = 'ok' | 'busy' | 'closed'

class UnixFocusBridge implements FocusBridge {
  readonly socketPath: string
  readonly env: Record<string, string>
  private readonly server: Server
  private readonly onFocusChange?: (roomId: string | null) => void
  private readonly onToolRequest?: (message: DelegationToolSocketMessage) => Promise<DelegationSocketReply>
  private readonly onA2uiEmission?: (message: A2uiEmissionMessage) => Promise<A2uiEmissionPayload>
  private readonly policyRooms?: () => Array<{ roomId: string; mode: DelegationMode }>
  private socket: Socket | null = null
  private focusRoomId: string | null = null
  private lastApplied = false
  private lastDegraded?: string
  private droppedFrames = 0
  /** Set once a frame hit backpressure; later frames are dropped until `drain`. */
  private blocked = false
  private closed = false
  private closePromise?: Promise<void>

  constructor(socketPath: string, options: StartFocusBridgeOptions) {
    this.socketPath = socketPath
    this.env = { [PEOPLE_FOCUS_SOCKET_ENV]: socketPath }
    this.onFocusChange = options.onFocusChange
    this.onToolRequest = options.onToolRequest
    this.onA2uiEmission = options.onA2uiEmission
    this.policyRooms = options.policyRooms
    this.server = createServer((socket) => this.accept(socket))
  }

  async listen(): Promise<void> {
    // A crash can leave the path behind; the random suffix makes a collision
    // unlikely, but the unlink keeps restart semantics identical.
    await unlink(this.socketPath).catch(() => {})
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        this.server.off('listening', onListening)
        reject(error)
      }
      const onListening = (): void => {
        this.server.off('error', onError)
        resolve()
      }
      this.server.once('error', onError)
      this.server.once('listening', onListening)
      this.server.listen(this.socketPath)
    })
    // The default umask is not a guarantee; the channel is same-user only.
    await chmod(this.socketPath, 0o600)
    // Post-listen errors (accept failures) must never crash main.
    this.server.on('error', () => {})
  }

  connected(): boolean {
    return this.socket !== null && !this.socket.destroyed
  }

  state(): FocusState {
    const notes: string[] = []
    if (this.lastDegraded !== undefined) notes.push(this.lastDegraded)
    if (this.droppedFrames > 0) notes.push(`frame_drops:${this.droppedFrames}`)
    return {
      roomId: this.focusRoomId,
      applied: this.lastApplied,
      ...(notes.length > 0 ? { degraded: notes.join('; ') } : {}),
    }
  }

  setFocus(roomId: string | null): FocusState {
    if (roomId !== null && !FOCUS_ROOM_ID_PATTERN.test(roomId)) {
      this.lastApplied = false
      this.lastDegraded = 'invalid_room'
      return this.state()
    }
    this.focusRoomId = roomId
    const outcome = this.writeLine({ op: 'focus', roomId, ts: new Date().toISOString() })
    this.lastApplied = outcome !== 'closed'
    this.lastDegraded = outcome === 'closed' ? 'extension_unavailable' : undefined
    this.onFocusChange?.(roomId)
    return this.state()
  }

  pushPolicy(rooms: Array<{ roomId: string; mode: DelegationMode }>): void {
    this.writeLine({ op: 'policy', rooms, ts: new Date().toISOString() })
  }

  pushFrame(frame: FocusFramePayload): void {
    // Room switch: frames for any room but the focused one never reach the
    // extension, so the previous projection leaks nothing after a switch.
    if (this.focusRoomId === null || frame.roomId !== this.focusRoomId) return
    const socket = this.socket
    if (socket === null || socket.destroyed) return
    if (this.blocked) {
      this.droppedFrames += 1
      return
    }
    const message: FocusSocketMessage = { op: 'frame', frame, ts: new Date().toISOString() }
    try {
      if (!socket.write(`${JSON.stringify(message)}\n`)) this.blocked = true
    } catch {
      this.detach(socket)
    }
  }

  close(): Promise<void> {
    this.closePromise ??= this.shutdown()
    return this.closePromise
  }

  private async shutdown(): Promise<void> {
    this.closed = true
    const socket = this.socket
    this.socket = null
    this.blocked = false
    socket?.destroy()
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve())
    })
    await unlink(this.socketPath).catch(() => {})
  }

  private accept(socket: Socket): void {
    if (this.closed) {
      socket.destroy()
      return
    }
    // One extension at a time: a reconnect replaces the stale socket.
    const previous = this.socket
    this.socket = socket
    this.blocked = false
    previous?.destroy()

    // The extension's tool registry follows the grants: send the current set on
    // every (re)connect so a restarted extension cannot carry stale tools.
    if (this.policyRooms !== undefined) this.pushPolicy(this.policyRooms())

    socket.setEncoding('utf8')
    let buffer = ''
    socket.on('data', (chunk: string) => {
      buffer += chunk
      let newline = buffer.indexOf('\n')
      while (newline !== -1) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (line.length > 0) this.handleLine(line, socket)
        newline = buffer.indexOf('\n')
      }
      if (buffer.length > MAX_REPLY_BUFFER) buffer = ''
    })
    socket.on('drain', () => {
      if (this.socket === socket) this.blocked = false
    })
    socket.on('error', () => this.detach(socket))
    socket.on('close', () => this.detach(socket))
  }

  /**
   * Inbound lines are either acknowledgements (ignored: the UI's truth is the
   * recorded focus), S6 tool requests, which the executor answers, or S2 A2UI
   * emissions, which the publication service answers. A malformed line never
   * poisons the buffer.
   */
  private handleLine(line: string, socket: Socket): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return
    }
    if (typeof parsed !== 'object' || parsed === null) return
    if (!('op' in parsed)) return
    if (parsed.op === 'a2ui') {
      void this.answerA2ui(parsed, socket)
      return
    }
    if (parsed.op !== 'tool') return
    void this.answerTool(parsed as DelegationToolSocketMessage, socket)
  }

  /** Strict shape admission; a malformed emission is refused, never executed. */
  private isA2uiEmission(value: object): value is A2uiEmissionMessage {
    const record = value as Record<string, unknown>
    return (
      typeof record.id === 'string' && record.id.length > 0
      && typeof record.roomId === 'string' && record.roomId.length > 0
      && typeof record.surfaceId === 'string' && record.surfaceId.length > 0
      && Array.isArray(record.messages) && record.messages.length > 0
      && record.messages.every((message) => typeof message === 'object' && message !== null && !Array.isArray(message))
    )
  }

  private async answerA2ui(value: unknown, socket: Socket): Promise<void> {
    const record = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
    const id = typeof record.id === 'string' ? record.id : ''
    let result: A2uiEmissionPayload
    if (!this.isA2uiEmission(value as object)) {
      result = { ok: false, error: 'invalid_a2ui' }
    } else if (this.onA2uiEmission === undefined) {
      result = { ok: false, error: 'a2ui_disabled' }
    } else {
      try {
        const emitted = await this.onA2uiEmission(value as A2uiEmissionMessage)
        result = emitted.ok
          ? { ok: true, surfaceId: emitted.surfaceId, frameId: emitted.frameId }
          : { ok: false, error: emitted.error }
      } catch {
        result = { ok: false, error: 'a2ui_failed' }
      }
    }
    this.writeReply(socket, { op: 'a2ui-result', id, ...result })
  }

  private writeReply(socket: Socket, reply: A2uiEmissionResult): void {
    // The extension reconnected mid-emission: never answer a stale socket.
    if (this.socket !== socket || socket.destroyed) return
    try {
      socket.write(`${JSON.stringify(reply)}\n`)
    } catch {
      this.detach(socket)
    }
  }

  private async answerTool(message: DelegationToolSocketMessage, socket: Socket): Promise<void> {
    const id = typeof message.id === 'string' ? message.id : ''
    let reply: DelegationSocketReply
    if (this.onToolRequest === undefined) {
      reply = { op: 'tool-result', id, ok: false, error: 'failed', detail: 'executor_unavailable' }
    } else {
      try {
        reply = await this.onToolRequest(message)
      } catch {
        reply = { op: 'tool-result', id, ok: false, error: 'failed', detail: 'executor_failed' }
      }
    }
    // The extension reconnected while the run was in flight: never answer a
    // stale socket (the live one just got a policy push instead).
    if (this.socket !== socket || socket.destroyed) return
    try {
      socket.write(`${JSON.stringify(reply)}\n`)
    } catch {
      this.detach(socket)
    }
  }

  private writeLine(message: FocusSocketMessage): WriteOutcome {
    const socket = this.socket
    if (socket === null || socket.destroyed) return 'closed'
    try {
      return socket.write(`${JSON.stringify(message)}\n`) ? 'ok' : 'busy'
    } catch {
      this.detach(socket)
      return 'closed'
    }
  }

  private detach(socket: Socket): void {
    if (this.socket === socket) {
      this.socket = null
      this.blocked = false
    }
    socket.destroy()
  }
}
