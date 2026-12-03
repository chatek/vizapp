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
  type FocusFramePayload,
  type FocusSocketMessage,
  type FocusState,
} from './focus-contract'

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
}

export async function startFocusBridge(options: StartFocusBridgeOptions = {}): Promise<FocusBridge> {
  const socketDir = options.socketDir ?? tmpdir()
  const socketPath = join(socketDir, `vizmaster-people-${randomBytes(4).toString('hex')}.sock`)
  const bridge = new UnixFocusBridge(socketPath, options.onFocusChange)
  await bridge.listen()
  return bridge
}

type WriteOutcome = 'ok' | 'busy' | 'closed'

class UnixFocusBridge implements FocusBridge {
  readonly socketPath: string
  readonly env: Record<string, string>
  private readonly server: Server
  private readonly onFocusChange?: (roomId: string | null) => void
  private socket: Socket | null = null
  private focusRoomId: string | null = null
  private lastApplied = false
  private lastDegraded?: string
  private droppedFrames = 0
  /** Set once a frame hit backpressure; later frames are dropped until `drain`. */
  private blocked = false
  private closed = false
  private closePromise?: Promise<void>

  constructor(socketPath: string, onFocusChange?: (roomId: string | null) => void) {
    this.socketPath = socketPath
    this.env = { [PEOPLE_FOCUS_SOCKET_ENV]: socketPath }
    this.onFocusChange = onFocusChange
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

    socket.setEncoding('utf8')
    let buffer = ''
    socket.on('data', (chunk: string) => {
      buffer += chunk
      let newline = buffer.indexOf('\n')
      while (newline !== -1) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (line.length > 0) this.readReply(line)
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
   * Replies are acknowledgements, not state: the UI's truth is the recorded
   * focus. Parse them only so a half-written line never poisons the buffer.
   */
  private readReply(line: string): void {
    try {
      JSON.parse(line)
    } catch {
      // Malformed reply: ignored by design.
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
