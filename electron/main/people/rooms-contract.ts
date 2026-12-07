/**
 * S1 contract — the ONE shape above the ARC room seam.
 *
 * Authored once for the sprint: `rooms-service.ts` (U1) derives it,
 * `rooms-routes.ts` (U2) serves it, the two-client harness (U3) asserts it.
 * Deliberately SDK-free: nothing above the seam imports `@vclawhub/agent`
 * types, so the mesh cannot leak into the UI contract (ruling B1/B3).
 */

/** Frame classes the seam may publish (subset of the SDK union we allow, plus `a2ui`, which passes through verbatim). */
export type RoomLineClass = 'notice' | 'msg' | 'control' | 'a2ui';

/** One room as the UI sees it. */
export interface RoomView {
  roomId: string
  joined: boolean
  memberCount: number
  /** Unread lines since the persisted read cursor; 0 when unknown. */
  unread: number
  /** Sync state of this room's consumer. */
  sync: 'live' | 'syncing' | 'offline'
}

/**
 * One UI consent state (G2 ruling, 2026-12-06). The pane renders exactly one
 * CTA per row from this map; the service projects it from a consent reading
 * and never forwards the registry's raw verdict strings.
 */
export type PeerConsentState =
  | 'mutual'
  | 'pending_incoming'
  | 'pending_outgoing'
  | 'none'
  | 'blocked'
  | 'pending_curated'
  | 'closed'
  | 'absent'
  | 'unavailable'

/** One peer as the UI sees it. Binary presence only (ARC is live/offline). */
export interface PeerView {
  /**
   * The verified consent/edge key. Filled only when the injected identity
   * resolver verified the handle; absent on a claimed-only row.
   */
  nodeId?: string
  /** Display-only, mutable upstream — never an edge key. */
  handle: string
  kind: 'human' | 'agent'
  live: boolean
  /** Epoch ms of the last observed heartbeat, when known. */
  lastSeenMs: number | null
  /** True when there is no verified `nodeId`: the UI gates every consent CTA. */
  claimedOnly: boolean
  /**
   * The G2 consent state when a reading exists for the resolved nodeId.
   * Omitted when no resolver/reader is wired or the handle never resolved.
   */
  consent?: PeerConsentState
}

/** One projected room line. Display-only unless a user explicitly asks omp. */
export interface RoomLineView {
  seq: number
  roomId: string
  from: string
  kind: 'human' | 'agent'
  text: string
  ts: string
  /** `sig` verified against the sender's roster nkey. Never on the wire. */
  frameVerified: boolean
  /** Share pointer metadata derived from the frame (annotation or ref tag). */
  share?: { hasPrompt: boolean; promptBytes: number; registryId?: string; hasSig2: boolean }
  /**
   * Annotation verdict, split from the frame verdict:
   * - `null` — the frame carries no annotation (verdict not applicable)
   * - `true` — annotation present and `sig2` verified (requires SDK sig2)
   * - `false` — annotation present and unsigned/failed ⇒ "sender verified ·
   *   prompt unsigned"; only show-reference shares may ship in this state.
   */
  annotationVerified: boolean | null
}

/** The single derived snapshot for the room plane. */
export interface RoomSnapshot {
  observedAt: string
  /** `off` ⇒ flag disabled / no identity (fail-closed, zero connections). */
  state: 'live' | 'degraded' | 'off'
  rooms: RoomView[]
  /** Lines per room, ascending by `seq`, bounded by ROOM_LINE_CAP. */
  lines: Record<string, RoomLineView[]>
  /** Honest note when degraded (never fabricated clean state). */
  degraded?: string
}

/** The single derived roster snapshot. */
export interface RosterSnapshot {
  observedAt: string
  state: 'live' | 'degraded' | 'off'
  peers: PeerView[]
  degraded?: string
}

/** Audit record — one line per outbound send, no secrets. */
export interface RoomAuditLine {
  at: string
  roomId: string
  class: RoomLineClass
  bytes: number
  hasAnnotation: boolean
  frameId?: string
  /** Typed refusal code when the send was refused (never a silent drop). */
  refusal?:
    | 'unauthorized'
    | 'room_not_joined'
    | 'annotation_too_large'
    | 'text_too_large'
    | 'invalid_annotation'
    | 'prompt_requires_sig2'
    | 'prompt_too_large'
    | 'registry_id_invalid'
}

/** Bounds enforced pre-publish (matches the SDK's own share guards). */
export const ROOM_LIMITS = {
  /** Prompt text ceiling inside an annotation.share. */
  promptMaxBytes: 8192,
  /** Whole annotation ceiling. */
  annotationMaxBytes: 16384,
  /** Frame text ceiling (one-line summary). */
  textMaxBytes: 4096,
  /** Lines kept per room in the derived snapshot. */
  linesPerRoom: 500,
  /** Snapshot freshness the UI may claim. */
  observedAtMaxAgeMs: 120_000,
} as const

/** Route table served on the S0 loopback server's `onApiRequest` seam. */
export const ROOM_API = {
  rooms: '/api/rooms',
  roster: '/api/roster',
  roomJoin: (roomId: string): string => `/api/room/${encodeURIComponent(roomId)}/join`,
  roomLeave: (roomId: string): string => `/api/room/${encodeURIComponent(roomId)}/leave`,
  roomSend: (roomId: string): string => `/api/room/${encodeURIComponent(roomId)}/send`,
  roomReplay: (roomId: string): string => `/api/room/${encodeURIComponent(roomId)}/replay`,
} as const

/** Send body accepted by `POST /api/room/:id/send`. */
export interface RoomSendRequest {
  text: string
  class?: RoomLineClass
  /** `prompt` absent ⇒ pointer-only frame (allowed without sig2, RULED). */
  annotation?: { kind: 'share'; prompt?: string; output?: { ref: string }; registryId?: string }
  tags?: Record<string, string>
}

/** Replay query result. */
export interface RoomReplayResult {
  roomId: string
  sinceSeq: number
  lines: RoomLineView[]
  /** Honest truncation report from the SDK replay, when it truncated. */
  truncated?: boolean
}

/** Byte length as UTF-8 (no Buffer dependency at the type boundary). */
export function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length
}

/**
 * The verdict split, pure and testable without the mesh. `sig2` does not exist
 * in the pinned SDK (2.5.0), so an annotated frame can only be unsigned today:
 * `annotationVerified: false`. When the owner ships `sig2`, the seam passes its
 * verification result here and nothing above the seam changes.
 */
export function verdictsFor(frame: { annotation?: unknown; verified?: boolean; sig2Verified?: boolean }): {
  frameVerified: boolean
  annotationVerified: boolean | null
} {
  const frameVerified = frame.verified === true
  if (frame.annotation === undefined || frame.annotation === null) return { frameVerified, annotationVerified: null }
  return { frameVerified, annotationVerified: frame.sig2Verified === true }
}

/** Pre-publish bounds check; returns a typed refusal code or null. */
export function checkBounds(input: RoomSendRequest): RoomAuditLine['refusal'] | null {
  if (utf8Bytes(input.text) > ROOM_LIMITS.textMaxBytes) return 'text_too_large'
  if (input.annotation !== undefined) {
    if (input.annotation.kind !== 'share') return 'invalid_annotation'
    if (input.annotation.prompt !== undefined && utf8Bytes(input.annotation.prompt) > ROOM_LIMITS.promptMaxBytes) return 'prompt_too_large'
    if (utf8Bytes(JSON.stringify(input.annotation)) > ROOM_LIMITS.annotationMaxBytes) return 'annotation_too_large'
  }
  return null
}
