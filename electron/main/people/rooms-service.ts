/**
 * S1 — the ONE typed seam over the ARC room client (`ArcClient`).
 *
 * Nothing above this file touches the mesh: `rooms-routes.ts` serves the
 * snapshots/verbs, the UI renders them, and the contract (`rooms-contract.ts`)
 * carries no SDK type. The service itself is the only place that imports
 * `@vclawhub/agent/arc`.
 *
 * Fail-closed ladder (measured against the pinned SDK, 2.5.0):
 *   - `VIZMASTER_ROOMS` must be the literal string `1`; anything else means
 *     state `off` with zero connections and typed refusals from every verb.
 *   - Identity is the member human store (`~/.vizmaster/config/human.json`)
 *     with the generic app's legacy root (`~/.config/vclaw/human.json`) as the
 *     fallback — the same ladder as `roster-presence-publisher.ts`. No usable
 *     store (absent, older parse, missing `natsJwt`) ⇒ state `off`, degraded
 *     reason names paths only, never store contents.
 *   - The client is created lazily only after both gates pass.
 *
 * Audit: one local line per outbound attempt (including refusals), plus a
 * bounded line projection per joined room. Nothing leaves this process: the
 * audit is in-memory and never transmitted.
 */

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  ArcClient,
  ArcClientOptions,
  ArcSubscription,
  RoomFrame,
  RoomFrameClass,
  RoomRecord,
  ShareAnnotation,
  ShareRefScheme,
} from '@vclawhub/agent/arc'
import {
  DEFAULT_FABRIC,
  DEFAULT_HOST_NS,
  DEFAULT_MESH_URL,
  humanIdentityFromStore,
  type HumanIdentity,
} from '../roster-presence-publisher'
import { vclawHumanStorePath } from '../vclaw-sdk-root'
import {
  ROOM_LIMITS,
  checkBounds,
  utf8Bytes,
  verdictsFor,
  type PeerConsentState,
  type PeerView,
  type RoomAuditLine,
  type RoomLineClass,
  type RoomLineView,
  type RoomReplayResult,
  type RoomSendRequest,
  type RoomSnapshot,
  type RoomView,
  type RosterSnapshot,
} from './rooms-contract'
import { PINNED_SHARE_POLICY, planShare } from './share-frame'

/** The flag is opt-IN: only the literal `1` enables the seam. */
export const ROOMS_FLAG = 'VIZMASTER_ROOMS'

/** Typed refusal raised by every verb when the seam is inert or the room is not joined. */
export type RoomsRefusalCode = NonNullable<RoomAuditLine['refusal']> | 'rooms_off'

export class RoomsRefusalError extends Error {
  readonly code: RoomsRefusalCode

  constructor(code: RoomsRefusalCode, message: string) {
    super(message)
    this.name = 'RoomsRefusalError'
    this.code = code
  }
}

export interface RoomsService {
  snapshot(): RoomSnapshot
  roster(): RosterSnapshot
  join(roomId: string): Promise<void>
  leave(roomId: string): Promise<void>
  send(roomId: string, input: RoomSendRequest): Promise<{ frameId: string }>
  replay(roomId: string, sinceSeq: number): RoomReplayResult
  start(): Promise<void>
  stop(): Promise<void>
  auditLines(): RoomAuditLine[]
}

export interface StartRoomsServiceOptions {
  /** Test seam / explicit override. Defaults to `process.env.VIZMASTER_ROOMS`. */
  flag?: string
  /** Test seam; defaults to the real home directory. */
  homeDir?: string
  /** Injection point for the fake-fabric tests; defaults to a lazy dynamic import. */
  createClient?: RoomsClientFactory
  /**
   * Per-line tap for the live projection (the S3 focus bridge and the S5
   * scheduler subscriber). Runs for every DISTINCT line ingested from either
   * feed — both paths dedupe by `seq`, so a replay/fan-out duplicate reaches
   * it exactly once. `tags` is the bounded frame tag table (announcements);
   * omitted when the frame carries none.
   */
  onFrame?: (frame: RoomLineView, tags?: Record<string, string>) => void
  /**
   * R10 identity resolution: maps a presence `owner/name` handle to the
   * verified fabric `nodeId`. Absent ⇒ every row stays claimed-only and no
   * `consent` field is ever emitted (the pre-consent roster bytes).
   */
  identityResolver?: { resolve(owner: string, name: string): Promise<string | null> }
  /**
   * D-1 consent read: one reading per resolved nodeId. Absent ⇒ no `consent`
   * field. A `null` answer is an ATTEMPTED read that failed and projects as
   * `unavailable`, never a fabricated `none`.
   */
  consentReader?: {
    read(peerNodeId: string): Promise<{ verdict: string; direction?: 'incoming' | 'outgoing' } | null>
  }
}

export type RoomsClientFactory = (options: ArcClientOptions) => ArcClient

interface RoomState {
  roomId: string
  joined: boolean
  sync: RoomView['sync']
  memberCount: number
  lines: RoomLineView[]
  /** Replay floor/ceiling reported by the subscription's catch-up result. */
  firstSeq: number | null
  lastSeq: number | null
  truncated: boolean
  subscription: ArcSubscription | null
  pump: Promise<void> | null
  /** The client's own join-time frame feed (its second, dedupe-shared path). */
  frameOff: (() => void) | null
}

/** The presence row shape the SDK returns (`presence()`; not re-exported by the entry). */
interface PresenceRowShape {
  owner: string
  name: string
  agent: string
  instanceId?: string
  intervalS?: number
  session?: string
  elapsedMs: number
  lastSeenIso: string
  lastSeenMs: number
}

/** `sig2` is additive/absent in SDK 2.5.0 — read it structurally when a build ships it. */
type FrameWithSig2 = RoomFrame & { sig2Verified?: boolean }

interface ResolvedIdentity {
  identity: HumanIdentity | null
  problems: string[]
  degraded?: string
}

/** Same bounds as roster-service.ts: a row enrichment may never stall a snapshot. */
const IDENTITY_RESOLVE_TIMEOUT_MS = 2_000
const CONSENT_READ_TIMEOUT_MS = 3_000

/**
 * Runs one enrichment call against its bound. `ok: false` folds a throw or a
 * timeout — a normal `null` answer stays `ok: true` so negatives are not
 * misreported as transport failures.
 */
async function bounded<T>(run: () => Promise<T>, ms: number): Promise<{ ok: true; value: T } | { ok: false }> {
  let timer: NodeJS.Timeout | undefined
  // ES2022 lib has no Promise.withResolvers; the executor form is required.
  const expired = new Promise<{ ok: false }>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false }), ms)
    timer.unref?.()
  })
  try {
    return await Promise.race([
      run().then((value): { ok: true; value: T } => ({ ok: true, value })),
      expired,
    ])
  } catch {
    return { ok: false }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * G2 (2026-12-06) is the ONE verdict→state mapping. Registry verdict strings
 * stop here: the roster carries states only. `mutual-required` accepts only an
 * incoming (peer→viewer) pending edge; every other shape — outgoing, or no
 * direction supplied — stays conservatively `pending_outgoing`.
 */
export function peerConsentState(reading: { verdict: string; direction?: 'incoming' | 'outgoing' }): PeerConsentState {
  switch (reading.verdict) {
    case 'allowed':
    case 'mutual':
      return 'mutual'
    case 'blocked':
      return 'blocked'
    case 'closed':
      return 'closed'
    case 'curated-required':
      return 'pending_curated'
    case 'absent':
      return 'absent'
    case 'mutual-required':
      return reading.direction === 'incoming' ? 'pending_incoming' : 'pending_outgoing'
    default:
      // An unknown verdict is a failed/unknown read, never a healthy no-edge.
      return 'unavailable'
  }
}

export async function startRoomsService(options: StartRoomsServiceOptions = {}): Promise<RoomsService> {
  const flag = options.flag ?? process.env[ROOMS_FLAG]
  if (flag !== '1') return new ArcRoomsService(null, null, 'rooms flag is off', options.onFrame, options)

  const home = options.homeDir ?? homedir()
  const resolved = await readIdentity(home)
  if (!resolved.identity) {
    const reason = resolved.problems.length > 0
      ? `no usable human identity (${resolved.problems.join('; ')})`
      : 'no usable human identity'
    return new ArcRoomsService(null, null, reason, options.onFrame, options)
  }

  let client: ArcClient
  try {
    const factory = options.createClient ?? await loadClientFactory()
    client = factory(clientOptions(resolved.identity))
  } catch (error) {
    return new ArcRoomsService(null, null, `rooms client could not start: ${boundedMessage(error)}`, options.onFrame, options)
  }

  const service = new ArcRoomsService(client, resolved.identity, resolved.degraded, options.onFrame, options)
  await service.start()
  return service
}

class ArcRoomsService implements RoomsService {
  private readonly client: ArcClient | null
  private readonly identity: HumanIdentity | null
  private readonly onFrame?: (frame: RoomLineView, tags?: Record<string, string>) => void
  private readonly identityResolver?: StartRoomsServiceOptions['identityResolver']
  private readonly consentReader?: StartRoomsServiceOptions['consentReader']
  private readonly offReason?: string
  private readonly rooms = new Map<string, RoomState>()
  private readonly audit: RoomAuditLine[] = []
  /** Verified handles (`owner/name`) → nodeId; negatives are never cached. */
  private readonly resolvedNodeIds = new Map<string, string>()
  /** One projected G2 state per resolved nodeId (a failed read is `unavailable`). */
  private readonly consentByNodeId = new Map<string, PeerConsentState>()
  private presenceRows: PresenceRowShape[] = []
  private startPromise: Promise<void> | null = null
  private ready = false
  private stopped = false
  private degraded?: string

  constructor(
    client: ArcClient | null,
    identity: HumanIdentity | null,
    degraded?: string,
    onFrame?: (frame: RoomLineView, tags?: Record<string, string>) => void,
    clients: Pick<StartRoomsServiceOptions, 'identityResolver' | 'consentReader'> = {},
  ) {
    this.client = client
    this.identity = identity
    this.onFrame = onFrame
    this.identityResolver = clients.identityResolver
    this.consentReader = clients.consentReader
    this.degraded = degraded
    if (client === null) this.offReason = degraded ?? 'rooms service is off'
  }

  snapshot(): RoomSnapshot {
    const observedAt = new Date().toISOString()
    const live = this.deriveState()
    const connectionLive = this.client !== null
      && !this.stopped
      && this.connectionState(this.client) === 'connected'
    const views: RoomView[] = []
    const lines: Record<string, RoomLineView[]> = {}
    for (const room of this.rooms.values()) {
      const sync: RoomView['sync'] = !room.joined || !connectionLive ? 'offline' : room.sync
      views.push({
        roomId: room.roomId,
        joined: room.joined,
        memberCount: room.memberCount,
        // No read-marker implementation in S1: a zero is honest (unknown), a
        // fabricated count is not. The lines map is the read view.
        unread: 0,
        sync,
      })
      if (room.joined || room.lines.length > 0) lines[room.roomId] = room.lines.map((line) => ({ ...line }))
    }
    return {
      observedAt,
      state: live,
      rooms: views,
      lines,
      ...(this.degraded ?? this.offReason ? { degraded: this.degraded ?? this.offReason } : {}),
    }
  }

  roster(): RosterSnapshot {
    const observedAt = new Date().toISOString()
    const state = this.deriveState()
    const peers: PeerView[] = this.presenceRows.map((row) => {
      const handle = `${row.owner}/${row.name}`
      // Both maps are refreshed asynchronously in `refresh()`; this projection
      // stays synchronous and honest about what the last enrichment verified.
      const nodeId = this.resolvedNodeIds.get(handle)
      const consent = nodeId === undefined ? undefined : this.consentByNodeId.get(nodeId)
      return {
        ...(nodeId !== undefined ? { nodeId } : {}),
        handle,
        kind: row.name.endsWith('-h') ? 'human' : 'agent',
        live: state !== 'off',
        lastSeenMs: Number.isFinite(row.lastSeenMs) ? row.lastSeenMs : null,
        claimedOnly: nodeId === undefined,
        ...(consent !== undefined ? { consent } : {}),
      }
    })
    return {
      observedAt,
      state,
      peers,
      ...(this.degraded ?? this.offReason ? { degraded: this.degraded ?? this.offReason } : {}),
    }
  }

  start(): Promise<void> {
    if (this.startPromise !== null) return this.startPromise
    if (this.client === null || this.stopped) {
      this.startPromise = Promise.resolve()
      return this.startPromise
    }
    this.startPromise = this.startClient(this.client)
    return this.startPromise
  }

  async join(roomId: string): Promise<void> {
    const client = this.activeClient()
    const id = normalizeRoomId(roomId)
    const room = this.ensureRoom(id)
    if (room.joined) return

    await client.join(id)
    room.joined = true
    room.sync = 'syncing'
    this.attachFrameFeed(client, room)
    try {
      const rows = await client.members(id)
      room.memberCount = rows.length
    } catch (error) {
      this.noteDegraded(`${id}: membership read failed: ${boundedMessage(error)}`)
    }
    await this.subscribeRoom(client, room)
  }

  async leave(roomId: string): Promise<void> {
    const client = this.activeClient()
    const id = normalizeRoomId(roomId)
    const room = this.rooms.get(id)
    if (!room?.joined) throw new RoomsRefusalError('room_not_joined', `room ${id} is not joined`)

    room.joined = false
    room.sync = 'offline'
    room.frameOff?.()
    room.frameOff = null
    const subscription = room.subscription
    room.subscription = null
    if (subscription !== null) {
      try {
        await subscription.stop()
      } catch (error) {
        this.noteDegraded(`${id}: subscription stop failed: ${boundedMessage(error)}`)
      }
    }
    const pump = room.pump
    room.pump = null
    if (pump !== null) void pump.catch(() => {})
    await client.leave(id)
  }

  async send(roomId: string, input: RoomSendRequest): Promise<{ frameId: string }> {
    const id = normalizeRoomId(roomId)
    const lineClass: RoomLineClass = input.class ?? 'msg'
    const bytes = utf8Bytes(input.text)
    const hasAnnotation = input.annotation !== undefined
    const base: RoomAuditLine = {
      at: new Date().toISOString(),
      roomId: id,
      class: lineClass,
      bytes,
      hasAnnotation,
    }
    const refuse = (code: NonNullable<RoomAuditLine['refusal']>): never => {
      this.audit.push({ ...base, refusal: code })
      throw new RoomsRefusalError(code, `send to ${id} refused (${code})`)
    }

    const client = this.client
    if (client === null || this.stopped) {
      this.audit.push({ ...base, refusal: 'unauthorized' })
      throw new RoomsRefusalError('rooms_off', this.offReason ?? 'rooms service is off')
    }
    if (!this.rooms.get(id)?.joined) refuse('room_not_joined')

    // RULED 2026-12-03: the share gate decides annotation vs plain frame.
    // Prompt shares are refused without sig2 (never silently stripped);
    // show-reference shares ship as a plain frame with the pointer tag.
    const share = input.annotation === undefined
      ? undefined
      : planShare(
          {
            ...(input.annotation.prompt !== undefined ? { prompt: input.annotation.prompt } : {}),
            ...(input.annotation.registryId !== undefined ? { registryId: input.annotation.registryId } : {}),
            ...(input.annotation.output !== undefined ? { outputRef: input.annotation.output.ref } : {}),
          },
          PINNED_SHARE_POLICY,
          this.identity?.name ?? 'human',
        )
    if (share !== undefined && !share.ok) refuse(share.refusal)
    const annotation = share?.ok ? share.plan.annotation : undefined
    const tags = share?.ok ? { ...share.plan.tags, ...(input.tags ?? {}) } : input.tags
    // Bounds after the gate: a prompt without sig2 is refused for that reason,
    // not misreported as a size problem.
    const refusal = checkBounds(input)
    if (refusal !== null && refusal !== undefined) refuse(refusal)
    try {
      const result = await client.send(id, {
        class: sdkFrameClass(lineClass),
        text: input.text,
        ...(annotation !== undefined ? { annotation } : {}),
        ...(tags !== undefined ? { tags } : {}),
      })
      this.audit.push({ ...base, frameId: result.id })
      return { frameId: result.id }
    } catch (error) {
      const mapped = mapShareRefusal(error)
      this.audit.push({ ...base, ...(mapped !== null ? { refusal: mapped } : {}) })
      throw error
    }
  }

  replay(roomId: string, sinceSeq: number): RoomReplayResult {
    const id = normalizeRoomId(roomId)
    this.activeClient()
    const room = this.rooms.get(id)
    if (!room?.joined) throw new RoomsRefusalError('room_not_joined', `room ${id} is not joined`)

    const lines = room.lines.filter((line) => line.seq > sinceSeq).map((line) => ({ ...line }))
    const retainedFirst = room.lines[0]?.seq
    const lostToRetention = room.firstSeq !== null && sinceSeq < room.firstSeq - 1
    const lostToCache = retainedFirst !== undefined && sinceSeq + 1 < retainedFirst
    return {
      roomId: id,
      sinceSeq,
      lines,
      ...(room.truncated || lostToRetention || lostToCache ? { truncated: true } : {}),
    }
  }

  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    this.ready = false
    for (const room of this.rooms.values()) {
      room.joined = false
      room.sync = 'offline'
      room.frameOff?.()
      room.frameOff = null
      const subscription = room.subscription
      room.subscription = null
      if (subscription !== null) {
        try {
          await subscription.stop()
        } catch {
          // Stop is best-effort by design: every subscription is attempted, and
          // a failing transport must not keep the others alive.
        }
      }
      if (room.pump !== null) void room.pump.catch(() => {})
      room.pump = null
    }
    this.presenceRows = []
    if (this.client !== null) {
      try {
        await this.client.stop()
      } catch {
        // Idempotent shutdown; the seam is inert whether or not the drain fails.
      }
    }
  }

  auditLines(): RoomAuditLine[] {
    return this.audit.map((line) => ({ ...line }))
  }

  private async startClient(client: ArcClient): Promise<void> {
    try {
      client.configure({ rooms: [] })
      await client.start()
      this.ready = true
      await this.refresh(client)
    } catch (error) {
      this.degraded = this.mergeDegraded(`rooms client start failed: ${boundedMessage(error)}`)
    }
  }

  private async refresh(client: ArcClient): Promise<void> {
    const problems: string[] = []
    try {
      const records = await client.rooms()
      for (const record of records) this.applyRecord(this.ensureRoom(record.room), record)
    } catch (error) {
      problems.push(`rooms list failed: ${boundedMessage(error)}`)
    }
    try {
      this.presenceRows = client.presence()
    } catch (error) {
      problems.push(`presence read failed: ${boundedMessage(error)}`)
    }
    await this.enrichPresence(problems)
    await Promise.all([...this.rooms.values()].map(async (room) => {
      try {
        const rows = await client.members(room.roomId)
        room.memberCount = rows.length
      } catch (error) {
        problems.push(`${room.roomId}: membership read failed: ${boundedMessage(error)}`)
      }
    }))
    if (problems.length > 0) this.degraded = this.mergeDegraded(problems.join('; '))
  }

  /**
   * R10 + D-1 fold: resolve every distinct handle once (2 s bound), then read
   * consent once per unique resolved nodeId (3 s bound). A failed read is
   * `unavailable`; a resolver negative leaves the row claimed-only and is
   * never cached as resolved. Failures append to `problems` (degraded), never
   * throw and never blank the roster.
   */
  private async enrichPresence(problems: string[]): Promise<void> {
    const resolver = this.identityResolver
    const reader = this.consentReader
    if (resolver === undefined && reader === undefined) return

    const handles = new Map<string, [owner: string, name: string]>()
    for (const row of this.presenceRows) handles.set(`${row.owner}/${row.name}`, [row.owner, row.name])

    if (resolver !== undefined) {
      await Promise.all([...handles].map(async ([handle, [owner, name]]) => {
        const outcome = await bounded(() => resolver.resolve(owner, name), IDENTITY_RESOLVE_TIMEOUT_MS)
        if (!outcome.ok) {
          problems.push(`${handle}: identity resolve failed`)
          return
        }
        if (outcome.value === null) this.resolvedNodeIds.delete(handle)
        else this.resolvedNodeIds.set(handle, outcome.value)
      }))
    }

    if (reader !== undefined) {
      const nodeIds = new Set<string>()
      for (const handle of handles.keys()) {
        const nodeId = this.resolvedNodeIds.get(handle)
        if (nodeId !== undefined) nodeIds.add(nodeId)
      }
      await Promise.all([...nodeIds].map(async (nodeId) => {
        const outcome = await bounded(() => reader.read(nodeId), CONSENT_READ_TIMEOUT_MS)
        // A throw/timeout is a transport failure; a clean null is an
        // attempted-and-failed read. Both project `unavailable`; only the
        // former degrades the roster note.
        if (!outcome.ok) {
          this.consentByNodeId.set(nodeId, 'unavailable')
          problems.push(`${nodeId}: consent read failed`)
          return
        }
        if (outcome.value === null) {
          this.consentByNodeId.set(nodeId, 'unavailable')
          return
        }
        this.consentByNodeId.set(nodeId, peerConsentState(outcome.value))
      }))
    }
  }

  /**
   * The SDK's join-time consumer and `subscribe()` share ONE per-client
   * FrameDedupe cache, so each frame reaches exactly ONE of them — measured:
   * the split is nondeterministic, and consuming only `subscribe()` lost lines.
   * The subscription still owns the catch-up result; this feed covers whatever
   * the split routed elsewhere. `ingest` collapses overlap by `seq`.
   */
  private attachFrameFeed(client: ArcClient, room: RoomState): void {
    if (room.frameOff !== null) return
    room.frameOff = client.on('frame', (frame) => {
      if (this.stopped || !room.joined || frame.room !== room.roomId) return
      this.ingest(room, frame)
    })
  }

  private async subscribeRoom(client: ArcClient, room: RoomState): Promise<void> {
    try {
      const subscription = await client.subscribe(room.roomId, { sinceSeq: 0 })
      room.subscription = subscription
      room.sync = 'syncing'
      room.pump = this.pump(client, room, subscription)
    } catch (error) {
      room.sync = 'offline'
      this.degraded = this.mergeDegraded(`${room.roomId}: subscribe failed: ${boundedMessage(error)}`)
    }
  }

  private async pump(client: ArcClient, room: RoomState, subscription: ArcSubscription): Promise<void> {
    try {
      for await (const frame of subscription.frames) this.ingest(room, frame)
      const result = await subscription.result
      room.firstSeq = result.firstSeq
      room.lastSeq = Math.max(room.lastSeq ?? 0, result.lastSeq)
      room.truncated = result.truncated
      room.sync = this.connectionState(client) === 'connected' ? 'live' : 'offline'
    } catch (error) {
      room.sync = 'offline'
      if (room.joined) this.degraded = this.mergeDegraded(`${room.roomId}: subscription failed: ${boundedMessage(error)}`)
    }
  }

  private ingest(room: RoomState, frame: FrameWithSig2): void {
    const line = projectFrame(room.roomId, frame)
    const existing = room.lines.findIndex((candidate) => candidate.seq === line.seq)
    if (existing >= 0) room.lines[existing] = line
    else {
      room.lines.push(line)
      // Both feeds share the SDK's dedupe cache, but overlap is still possible;
      // a replacement is not a new line, so the tap fires only for the first.
      this.onFrame?.(line, projectFrameTags(frame))
    }
    room.lines.sort((a, b) => a.seq - b.seq)
    if (room.lines.length > ROOM_LIMITS.linesPerRoom) {
      room.lines.splice(0, room.lines.length - ROOM_LIMITS.linesPerRoom)
    }
    room.lastSeq = Math.max(room.lastSeq ?? 0, frame.seq)
    if (room.firstSeq === null || frame.seq < room.firstSeq) room.firstSeq = frame.seq
  }

  private ensureRoom(roomId: string): RoomState {
    const existing = this.rooms.get(roomId)
    if (existing !== undefined) return existing
    const room: RoomState = {
      roomId,
      joined: false,
      sync: 'offline',
      memberCount: 0,
      lines: [],
      firstSeq: null,
      lastSeq: null,
      truncated: false,
      subscription: null,
      pump: null,
      frameOff: null,
    }
    this.rooms.set(roomId, room)
    return room
  }

  private applyRecord(room: RoomState, record: RoomRecord): void {
    room.firstSeq = room.firstSeq === null ? record.firstSeq : Math.min(room.firstSeq, record.firstSeq)
    room.lastSeq = room.lastSeq === null ? record.lastSeq : Math.max(room.lastSeq, record.lastSeq)
  }

  private activeClient(): ArcClient {
    if (this.client === null || !this.ready || this.stopped) {
      throw new RoomsRefusalError('rooms_off', this.offReason ?? this.degraded ?? 'rooms service is off')
    }
    return this.client
  }

  private connectionState(client: ArcClient): 'connecting' | 'connected' | 'closed' {
    try {
      return client.connectionState()
    } catch {
      return 'closed'
    }
  }

  private deriveState(): RoomSnapshot['state'] {
    if (this.client === null || this.stopped) return 'off'
    const connection = this.connectionState(this.client)
    if (this.degraded !== undefined || connection !== 'connected') return 'degraded'
    return 'live'
  }

  private noteDegraded(message: string): void {
    this.degraded = this.mergeDegraded(message)
  }

  private mergeDegraded(message: string): string {
    return this.degraded === undefined ? message : `${this.degraded}; ${message}`
  }
}

async function readIdentity(home: string): Promise<ResolvedIdentity> {
  // Member root first, then the generic app's legacy root. The helper resolves
  // the member root only once the profile is pinned (as in the running app);
  // the explicit member path keeps the test ladder deterministic.
  const candidates = [...new Set([
    join(home, '.vizmaster', 'config', 'human.json'),
    vclawHumanStorePath(home),
    join(home, '.config', 'vclaw', 'human.json'),
  ])]
  const usable: Array<{ path: string; identity: HumanIdentity }> = []
  const problems: string[] = []
  for (const candidate of candidates) {
    let raw: string
    try {
      raw = await readFile(candidate, 'utf8')
    } catch {
      problems.push(`${candidate}: absent`)
      continue
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      problems.push(`${candidate}: not valid JSON`)
      continue
    }
    const identity = humanIdentityFromStore(parsed)
    if (identity === null) {
      problems.push(`${candidate}: no usable session (older parse or missing natsJwt)`)
      continue
    }
    usable.push({ path: candidate, identity })
  }
  if (usable.length === 0) return { identity: null, problems }
  const chosen = usable[0]
  // Two usable stores can disagree (re-minted session on one root). Paths only:
  // the warning must never carry credential material.
  const degraded = usable.length > 1
    ? `identity conflict: ${usable.map((entry) => entry.path).join(', ')}; using ${chosen.path}`
    : undefined
  return { identity: chosen.identity, problems, degraded }
}

function clientOptions(identity: HumanIdentity): ArcClientOptions {
  return {
    identity: { owner: identity.owner, name: identity.name },
    credentials: { jwt: identity.natsJwt, nkeySeed: identity.nkeySeed },
    url: process.env.SYNADIA_LOCAL_NATS_URL?.trim() || DEFAULT_MESH_URL,
    membership: {
      ns: process.env.SYNADIA_HOST_NS?.trim() || DEFAULT_HOST_NS,
      fabric: process.env.SYNADIA_FABRIC?.trim() || DEFAULT_FABRIC,
    },
    // The roster presence publisher owns the app's own heartbeat; duplicating
    // it here would double the beat for no extra information.
    publishPresence: false,
  }
}

async function loadClientFactory(): Promise<RoomsClientFactory> {
  // Same runtime-resolution rule as roster-presence-publisher.ts: the vendored
  // bundle lives inside app.asar and only resolves through the package's
  // exports map at runtime, so the load stays dynamic and lazy.
  const entryUrl = import.meta.resolve('@vclawhub/agent/arc')
  const arc = await import(entryUrl) as { createArcClient: RoomsClientFactory }
  return arc.createArcClient
}

function normalizeRoomId(roomId: string): string {
  const id = roomId.trim()
  if (id.length === 0) throw new RoomsRefusalError('room_not_joined', 'room id is required')
  return id
}

function sdkFrameClass(lineClass: RoomLineClass): RoomFrameClass {
  // `control` is the seam's UI vocabulary for a control-plane line; the SDK's
  // matching frame class is `topic` (it also routes to the control subject).
  if (lineClass === 'control') return 'topic'
  // `a2ui` passes through verbatim; the pinned SDK (3.0.5) has the class in its
  // type union and routes it on the room msg subject with its own 0.2 t/s · burst 3
  // send bucket.
  if (lineClass === 'a2ui') return 'a2ui'
  return lineClass
}

const REF_TAG = '+arc.tikoly.com/ref'

function projectShare(frame: FrameWithSig2): RoomLineView['share'] {
  const annotation = frame.annotation
  if (annotation !== undefined) {
    return {
      hasPrompt: true,
      promptBytes: utf8Bytes(annotation.prompt),
      ...(annotation.registryId !== undefined ? { registryId: annotation.registryId } : {}),
      hasSig2: frame.sig2Verified === true,
    }
  }
  const ref = frame.tags?.[REF_TAG]
  if (ref === undefined) return undefined
  return { hasPrompt: false, promptBytes: 0, registryId: ref, hasSig2: false }
}

/** A bounded copy of the frame tag table; oversized values are dropped. */
function projectFrameTags(frame: FrameWithSig2): Record<string, string> | undefined {
  const tags = frame.tags
  if (tags === undefined) return undefined
  const out: Record<string, string> = {}
  let count = 0
  for (const [key, value] of Object.entries(tags)) {
    if (typeof value !== 'string') continue
    if (key.length === 0 || key.length > 128 || value.length > 1024) continue
    out[key] = value
    count += 1
    if (count >= 16) break
  }
  return count === 0 ? undefined : out
}

function projectFrame(roomId: string, frame: FrameWithSig2): RoomLineView {
  const verdicts = verdictsFor({
    annotation: frame.annotation,
    verified: frame.verified,
    sig2Verified: frame.sig2Verified,
  })
  const share = projectShare(frame)
  return {
    seq: frame.seq,
    roomId,
    from: frame.from,
    kind: frame.from.endsWith('-h') ? 'human' : 'agent',
    text: boundedText(frame.text, ROOM_LIMITS.textMaxBytes),
    ts: frame.ts,
    ...(share !== undefined ? { share } : {}),
    ...verdicts,
  }
}


const REF_SCHEME = /^(vizshow|build|poster):(.+)$/

function parseRef(ref: string): { scheme: ShareRefScheme; id: string } {
  const match = REF_SCHEME.exec(ref)
  if (match !== null) {
    const scheme = match[1]
    if (scheme === 'vizshow' || scheme === 'build' || scheme === 'poster') {
      return { scheme, id: match[2] }
    }
  }
  // The S1 contract carries a bare ref string; the SDK requires a scheme. A
  // bare-looking vizshow id is the only safe default here (documented in the
  // handoff report).
  return { scheme: 'vizshow', id: ref }
}

function errorCodeOf(error: unknown): string {
  if (typeof error !== 'object' || error === null || !('code' in error)) return ''
  return typeof error.code === 'string' ? error.code : ''
}

function mapShareRefusal(error: unknown): NonNullable<RoomAuditLine['refusal']> | null {
  const code = errorCodeOf(error)
  if (code === 'pep-refused') return 'unauthorized'
  if (code === 'arc.ceiling.share-prompt' || code === 'arc.ceiling.annotation' || code.startsWith('arc.share')) {
    return 'annotation_too_large'
  }
  if (code === 'kind-mismatch' || code === 'prompt-missing' || code === 'provenance-missing' || code === 'ref-scheme' || code === 'field-type') {
    return 'invalid_annotation'
  }
  return null
}

function boundedText(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) return text
  let out = ''
  let bytes = 0
  for (const char of text) {
    const size = utf8Bytes(char)
    if (bytes + size > maxBytes) break
    out += char
    bytes += size
  }
  return out
}

function boundedMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.length > 200 ? `${message.slice(0, 197)}…` : message
}
