/**
 * S3 contract — "focus a room" across the three planes.
 *
 * The UI only ever talks to the loopback server (cookie auth). The append into
 * the live omp session must happen INSIDE the omp process (the extension), so
 * the chain is:
 *
 *   UI ──POST /api/focus──▶ loopback server (Electron main)
 *                              └─ forward (local channel) ─▶ omp extension
 *                                                             └─ pi.sendMessage(custom_message,
 *                                                                customType 'vclaw_room',
 *                                                                excludeFromContext true)
 *
 * The local channel between main and the extension is defined once here so the
 * two units cannot drift: a newline-delimited JSON protocol over a Unix domain
 * socket whose path is passed to the extension through the environment.
 *
 * S6 adds the delegation ops (`policy`/`tool`/`approval`) to the same channel;
 * their shapes live once in `delegation/contract.ts` and are composed here.
 */

import type { DelegationSocketMessage, DelegationSocketReply } from './delegation/contract'
import type { A2uiWireMessage } from '../../../src/types/a2ui'

/** Environment variable carrying the extension's focus-socket path. */
export const PEOPLE_FOCUS_SOCKET_ENV = 'VIZMASTER_PEOPLE_FOCUS_SOCKET'

/** Loopback route the UI calls. */
export const PEOPLE_FOCUS_ROUTE = '/api/focus'

/** Request body for `POST /api/focus`. `roomId: null` clears the projection. */
export interface FocusRequest {
  roomId: string | null
}

/** Response for `GET`/`POST /api/focus`. */
export interface FocusState {
  /** The room currently projected into the upper viewport, or null. */
  roomId: string | null
  /** True when the extension acknowledged the last focus change. */
  applied: boolean
  /** Honest note when the projection could not be applied (extension absent). */
  degraded?: string
}

/** One projected frame, as the extension appends it (display-only). */
export interface FocusFramePayload {
  roomId: string
  seq: number
  from: string
  kind: 'human' | 'agent'
  text: string
  ts: string
  frameVerified: boolean
  annotationVerified: boolean | null
  /**
   * Present when the frame carries an `annotation.share`: enough to render the
   * received card (prompt present/size, pointer id) without re-sending bytes.
   */
  share?: {
    hasPrompt: boolean
    promptBytes: number
    registryId?: string
    outputRef?: string
    /** Whether the sender's frame carried `sig2` at all. */
    hasSig2: boolean
  }
}

/**
 * One line of the main→extension socket protocol (newline-delimited JSON).
 * `focus` is control; `frame` is one projected line for the focused room.
 * Main streams frames so the extension never opens a second mesh socket
 * (B1: the SDK client in the seam is the only mesh holder).
 */
export type FocusSocketMessage =
  | { op: 'focus'; roomId: string | null; ts: string }
  | { op: 'frame'; frame: FocusFramePayload; ts: string }
  | DelegationSocketMessage
  | A2uiEmissionMessage

/** Extension's reply to `focus` (frames are fire-and-forget, bounded). */
export type FocusSocketReply =
  | { ok: true; found: true; roomId: string | null }
  | { ok: true; found: false }
  | { ok: false; error: 'invalid_room' | 'extension_unavailable' | 'append_failed' }
  | DelegationSocketReply

/**
 * One extension→main A2UI surface publication (S2): the composer's `vclaw_a2ui_emit`
 * tool sends exactly one of these lines; main validates and answers with the
 * matching `a2ui-result`. The batch must form ONE surface whose id equals
 * `surfaceId` — main re-validates with the pure A2UI validator before send.
 */
export interface A2uiEmissionMessage {
  op: 'a2ui'
  id: string
  roomId: string
  surfaceId: string
  messages: A2uiWireMessage[]
}

/** The payload main returns for `a2ui`, without the reply envelope. */
export type A2uiEmissionPayload =
  | { ok: true; surfaceId: string; frameId: string }
  | { ok: false; error: string }

/** Extension's typed reply to `a2ui`, correlated by `id`. */
export type A2uiEmissionResult =
  | { op: 'a2ui-result'; id: string; ok: true; surfaceId: string; frameId: string }
  | { op: 'a2ui-result'; id: string; ok: false; error: string }

/** Which socket ops belong to the S6 delegation seam (extension→main). */
export type DelegationToolSocketMessage = Extract<DelegationSocketMessage, { op: 'tool' }>

/** Control text main sends through the `prompt` RPC for the Ask path. */
export const PEOPLE_ASK_PREFIX = '/vclaw-people ask '

/** Delimiter the extension wraps peer context in before an Ask turn. */
export const UNTRUSTED_PEER_CONTEXT_OPEN = '<untrusted_peer_context>'
export const UNTRUSTED_PEER_CONTEXT_CLOSE = '</untrusted_peer_context>'

/** Bounds for the Ask wrapper: how many recent lines and bytes ride along. */
export const PEOPLE_ASK_LIMITS = { lines: 20, contextMaxBytes: 8192 } as const

/** Room id bounds shared by the route and the socket. */
export const FOCUS_ROOM_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/
