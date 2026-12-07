/**
 * S2 — People & Rooms loopback pane.
 *
 * Plain TypeScript + DOM. The bundle is served by the S0 loopback listener and
 * holds only snapshot JSON: no boot token, no NKey, no localStorage. Reads go
 * through the injected `fetchJson` seam; mutations (join / send) use the
 * same-origin `fetch` so the HttpOnly session cookie is sent by the browser.
 *
 * The contract functions are type-only imports, so the browser bundle never
 * pulls the S1 seam into the page.
 */

import type {
  PeerConsentState,
  PeerView,
  RoomLineView,
  RoomReplayResult,
  RoomSendRequest,
  RoomSnapshot,
  RosterSnapshot,
} from '../../../electron/main/people/rooms-contract'
import type { PeopleUiMeta } from '../../../electron/main/people/people-ui-contract'
import {
  SCHEDULER_ROUTES,
  type SchedulerRuleView,
  type SchedulerSnapshot,
  type Trigger,
} from '../../../electron/main/people/scheduler/contract'
import {
  FOCUS_ROOM_ID_PATTERN,
  PEOPLE_FOCUS_ROUTE,
  type FocusRequest,
  type FocusState,
} from '../../../electron/main/people/focus-contract'
import {
  DELEGATION_ROUTES,
  DELEGATION_TOOLS,
  TOOLS_BY_MODE,
  type DelegationAuditLine,
  type DelegationMode,
  type DelegationPolicy,
  type DelegationSnapshot,
} from '../../../electron/main/people/delegation/contract'
import type { VclawInboxMessage, VclawInboxSnapshot } from '../../../src/types/api'

export interface PeopleUiDeps {
  fetchJson(path: string): Promise<unknown>
  openExternal(url: string): void
}

/**
 * A roster row plus the pane-local `context` decoration. `consent` comes from
 * the S1 contract's optional G2 projection; when the projection is absent the
 * pane falls back to the honest `none` (today's claimed-only behavior).
 */
interface UiPeer extends PeerView {
  consent?: PeerConsentState
  context?: string
}

type Mode = 'signed-out' | 'degraded' | 'offline' | 'no-room' | 'online'
type KindFilter = 'all' | 'humans' | 'agents' | 'h+a'
type Scope = { kind: 'room'; value: string } | { kind: 'sender'; value: string } | null
type SpoolState = 'LIVE' | 'CACHED' | 'UNAVAILABLE'
type PeerCta = { label: string; disabled: boolean; title?: string } | { note: string } | null

interface PreviewState {
  peer: UiPeer
  roomId: string | null
  prompt: string
}

interface State {
  rooms: RoomSnapshot | null
  roster: RosterSnapshot | null
  meta: PeopleUiMeta | null
  /** The REAL VClaw spool; null ⇒ UNAVAILABLE (never a fabricated empty LIVE). */
  inbox: VclawInboxSnapshot | null
  /** The scheduler snapshot; null until a successful `/api/scheduler` read. */
  scheduler: SchedulerSnapshot | null
  /** True when the scheduler route exists but its fetch failed (footer note). */
  schedulerUnavailable: boolean
  /** The delegation snapshot; null while off/absent/failed. */
  delegation: DelegationSnapshot | null
  /** True when `/api/delegation` failed for a reason other than 404 (footer note). */
  delegationUnavailable: boolean
  fetchedAt: number
  loading: boolean
  kind: KindFilter
  query: string
  selectedHandle: string | null
  scope: Scope
  collapsed: Set<string>
  preview: PreviewState | null
  /** Show id being shared (query `?show=`); sharing requires one. */
  showId: string | null
  /** Loaded older stream window for one room (UI-only; `/replay` is the source). */
  replay: { roomId: string; lines: RoomLineView[]; truncated: boolean; exhausted: boolean } | null
  /** True while one `/replay` read is in flight. */
  replayBusy: boolean
  sending: boolean
  notice: string | null
  /** Local read overlay for spool rows (renderer-only; never persisted). */
  spoolRead: Set<number>
  /** Room currently projected into the upper viewport (S3 focus contract). */
  focusRoomId: string | null
  /** Honest footer note when the focus route failed; never fabricate a focus. */
  focusError: string | null
  /** True while a focus POST is in flight (one transition at a time). */
  focusBusy: boolean
}

const WEB_DOOR = 'https://arc.vclawhub.com'
const ROUTE = {
  rooms: '/api/rooms',
  roster: '/api/roster',
  meta: '/api/people/meta',
  inbox: '/api/inbox',
  join: (roomId: string): string => `/api/room/${encodeURIComponent(roomId)}/join`,
  send: (roomId: string): string => `/api/room/${encodeURIComponent(roomId)}/send`,
  replay: (roomId: string, sinceSeq: number): string =>
    `/api/room/${encodeURIComponent(roomId)}/replay?sinceSeq=${sinceSeq}`,
  focus: PEOPLE_FOCUS_ROUTE,
}

function esc(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;'
      case '<':
        return '&lt;'
      case '>':
        return '&gt;'
      case '"':
        return '&quot;'
      default:
        return '&#39;'
    }
  })
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

function unwrap<T>(value: unknown, key: string, check: (v: Record<string, unknown>) => boolean): T | null {
  const record = asRecord(value)
  if (record === null) return null
  const inner = asRecord(record[key])
  if (inner !== null && check(inner)) return inner as unknown as T
  return check(record) ? (record as unknown as T) : null
}

function asRoomSnapshot(value: unknown): RoomSnapshot | null {
  return unwrap<RoomSnapshot>(value, 'snapshot', (r) => Array.isArray(r.rooms) && r.state !== undefined)
}

function asRosterSnapshot(value: unknown): RosterSnapshot | null {
  return unwrap<RosterSnapshot>(value, 'roster', (r) => Array.isArray(r.peers) && r.state !== undefined)
}

function asMeta(value: unknown): PeopleUiMeta | null {
  const record = asRecord(value)
  if (record === null || typeof record.rooms !== 'string') return null
  return record as unknown as PeopleUiMeta
}

/** `{ snapshot: … }`; `null` (or a failed fetch) is the UNAVAILABLE state, not empty. */
function asInboxSnapshot(value: unknown): VclawInboxSnapshot | null {
  const record = asRecord(value)
  const inner = record === null ? null : asRecord(record.snapshot)
  if (inner === null) return null
  if (inner.state !== 'live' && inner.state !== 'cached' && inner.state !== 'unavailable') return null
  if (!Array.isArray(inner.messages)) return null
  return inner as unknown as VclawInboxSnapshot
}

/** `GET/POST /api/focus` shape; anything else is not a trustworthy projection. */
function asFocusState(value: unknown): FocusState | null {
  const record = asRecord(value)
  if (record === null || !('roomId' in record)) return null
  if (record.roomId !== null && typeof record.roomId !== 'string') return null
  return {
    roomId: record.roomId as string | null,
    applied: record.applied === true,
    ...(typeof record.degraded === 'string' ? { degraded: record.degraded } : {}),
  }
}

/** Fetch failures carry the HTTP status when the transport knows it (404 = flag off). */
function httpStatus(error: unknown): number | null {
  if (error === null || typeof error !== 'object' || !('status' in error)) return null
  const status = error.status
  return typeof status === 'number' ? status : null
}

/** `/api/scheduler` shape; accepts the bare snapshot (the route's contract). */
function asSchedulerSnapshot(value: unknown): SchedulerSnapshot | null {
  const record = asRecord(value)
  if (record === null) return null
  const inner = asRecord(record.snapshot)
  const snapshot = inner ?? record
  if (snapshot.state !== 'live' && snapshot.state !== 'degraded' && snapshot.state !== 'off') return null
  if (typeof snapshot.paused !== 'boolean' || !Array.isArray(snapshot.rules)) return null
  const index = asRecord(snapshot.index)
  if (index === null || typeof index.documents !== 'number') return null

  const rules: SchedulerRuleView[] = []
  for (const raw of snapshot.rules) {
    const rule = asRecord(raw)
    if (rule === null) return null
    if (typeof rule.id !== 'string' || typeof rule.name !== 'string') return null
    if (typeof rule.targetRoom !== 'string' || typeof rule.visibility !== 'string') return null
    if (typeof rule.enabled !== 'boolean' || typeof rule.dryRunCompleted !== 'boolean') return null
    if (!Array.isArray(rule.globs)) return null
    const trigger = asRecord(rule.trigger)
    if (trigger === null) return null
    if (trigger.kind === 'interval') {
      if (typeof trigger.ms !== 'number') return null
    } else if (trigger.kind === 'cron') {
      if (typeof trigger.expr !== 'string') return null
    } else if (trigger.kind !== 'watch') {
      return null
    }
    rules.push(raw as SchedulerRuleView)
  }
  return { ...(snapshot as unknown as SchedulerSnapshot), rules }
}

const DELEGATION_MODES: readonly DelegationMode[] = ['off', 'observer', 'copilot', 'autonomous']
const DELEGATION_TOOL_NAMES: readonly string[] = Object.values(DELEGATION_TOOLS)
const DELEGATION_OUTCOMES: readonly DelegationAuditLine['outcome'][] = [
  'ok',
  'refused',
  'approved',
  'denied',
  'capped',
]

function isDelegationMode(value: unknown): value is DelegationMode {
  return typeof value === 'string' && (DELEGATION_MODES as readonly string[]).includes(value)
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

/** `/api/delegation` shape; the bare snapshot is the route's contract. */
function asDelegationSnapshot(value: unknown): DelegationSnapshot | null {
  const record = asRecord(value)
  if (record === null) return null
  if (record.state !== 'live' && record.state !== 'degraded' && record.state !== 'off') return null
  if (!Array.isArray(record.policies) || !Array.isArray(record.audit) || !Array.isArray(record.usage)) {
    return null
  }

  const policies: DelegationPolicy[] = []
  for (const raw of record.policies) {
    const policy = asRecord(raw)
    if (policy === null || typeof policy.roomId !== 'string') return null
    if (!isDelegationMode(policy.mode)) return null
    const caps = asRecord(policy.caps)
    if (caps === null) return null
    if (!isNonNegativeInteger(caps.turnsPerHour) || !isNonNegativeInteger(caps.publishesPerHour)) {
      return null
    }
    policies.push({
      roomId: policy.roomId,
      mode: policy.mode,
      caps: { turnsPerHour: caps.turnsPerHour, publishesPerHour: caps.publishesPerHour },
    })
  }

  const audit: DelegationAuditLine[] = []
  for (const raw of record.audit) {
    const entry = asRecord(raw)
    if (entry === null || typeof entry.at !== 'string' || typeof entry.roomId !== 'string') return null
    if (typeof entry.tool !== 'string' || !DELEGATION_TOOL_NAMES.includes(entry.tool)) return null
    if (typeof entry.outcome !== 'string') return null
    if (!(DELEGATION_OUTCOMES as readonly string[]).includes(entry.outcome)) return null
    if ('detail' in entry && typeof entry.detail !== 'string') return null
    audit.push({
      at: entry.at,
      roomId: entry.roomId,
      tool: entry.tool as DelegationAuditLine['tool'],
      outcome: entry.outcome as DelegationAuditLine['outcome'],
      ...(typeof entry.detail === 'string' ? { detail: entry.detail } : {}),
    })
  }

  const usage: DelegationSnapshot['usage'] = []
  for (const raw of record.usage) {
    const entry = asRecord(raw)
    if (entry === null || typeof entry.roomId !== 'string') return null
    if (!isNonNegativeInteger(entry.turns) || !isNonNegativeInteger(entry.publishes)) return null
    usage.push({ roomId: entry.roomId, turns: entry.turns, publishes: entry.publishes })
  }

  return {
    state: record.state,
    policies,
    audit,
    usage,
    ...(typeof record.degraded === 'string' ? { degraded: record.degraded } : {}),
  }
}

/** The pane's tool vocabulary, derived from the contract's per-mode grant. */
function delegationToolsLabel(mode: DelegationMode): string {
  const tools = TOOLS_BY_MODE[mode]
  if (tools.length === 0) return 'no tools'
  if (mode === 'observer') return 'crawl · search'
  return 'crawl · search · + publish · dom'
}

const DELEGATION_TOOL_SHORT: Record<DelegationAuditLine['tool'], string> = {
  [DELEGATION_TOOLS.crawl]: 'crawl',
  [DELEGATION_TOOLS.publish]: 'publish',
  [DELEGATION_TOOLS.search]: 'search',
  [DELEGATION_TOOLS.dom]: 'dom',
}

/** `HH:MM` in the viewer's local clock; an unparseable timestamp is explicit. */
function clockTime(iso: string): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return '--:--'
  const at = new Date(ms)
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
}

function formatInterval(ms: number): string {
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000}h`
  if (ms % 60_000 === 0) return `${ms / 60_000}m`
  if (ms % 1_000 === 0) return `${ms / 1_000}s`
  return `${ms}ms`
}

function triggerLabel(trigger: Trigger): string {
  if (trigger.kind === 'interval') return `every ${formatInterval(trigger.ms)}`
  if (trigger.kind === 'cron') return `cron ${trigger.expr}`
  return 'watch'
}

function isInboxMessage(value: unknown): value is VclawInboxMessage {
  const record = asRecord(value)
  return record !== null && typeof record.seq === 'number' && typeof record.kind === 'string'
}

function relative(ms: number | null): string {
  if (ms === null) return 'unknown'
  const seconds = Math.max(0, Math.round((Date.now() - ms) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

/** One-line title from a body when the spool record carries no subject. */
function excerpt(text: string, limit = 96): string {
  const first = text.split('\n')[0]?.trim() ?? ''
  return first.length > limit ? `${first.slice(0, limit - 1)}…` : first
}

function stableName(handle: string): string {
  return handle.startsWith('@') ? handle.slice(1) : handle
}

function roomLabel(roomId: string): string {
  return roomId.startsWith('#') ? roomId : `#${roomId}`
}

/** The boot deep links share the `?show=` charset; peers may carry `@` and `/`. */
const BOOT_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/
const BOOT_PEER_PATTERN = /^[A-Za-z0-9._@/-]{1,128}$/

function readBootParam(name: string, pattern: RegExp): string | null {
  try {
    const raw = new URLSearchParams(location.search).get(name)
    return raw !== null && pattern.test(raw) ? raw : null
  } catch {
    return null
  }
}

/** Dedupe by `seq` and order ascending: replay and snapshot windows overlap. */
function mergeRoomLines(groups: RoomLineView[][]): RoomLineView[] {
  const bySeq = new Map<number, RoomLineView>()
  for (const group of groups) {
    for (const line of group) bySeq.set(line.seq, line)
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq)
}

function isRoomLine(value: unknown): value is RoomLineView {
  const record = asRecord(value)
  return (
    record !== null &&
    typeof record.seq === 'number' &&
    typeof record.roomId === 'string' &&
    typeof record.from === 'string' &&
    typeof record.text === 'string' &&
    typeof record.ts === 'string'
  )
}

/** `{ result: { roomId, sinceSeq, lines, truncated? } }`; anything else is not a replay. */
function asReplayResult(value: unknown): RoomReplayResult | null {
  const result = asRecord(asRecord(value)?.result)
  if (result === null || !Array.isArray(result.lines)) return null
  if (typeof result.roomId !== 'string' || typeof result.sinceSeq !== 'number') return null
  return {
    roomId: result.roomId,
    sinceSeq: result.sinceSeq,
    lines: result.lines.filter(isRoomLine),
    ...(result.truncated === true ? { truncated: true } : {}),
  }
}

function ctaFor(peer: UiPeer): PeerCta {
  // G2 one-name rule: the board's `allowed` is the shipped `mutual` state.
  const consent: PeerConsentState = peer.consent ?? 'none'
  switch (consent) {
    case 'mutual':
      return { label: 'Share Show', disabled: false }
    case 'pending_outgoing':
      return { label: 'Requested', disabled: true }
    case 'pending_incoming':
      return { label: 'Accept', disabled: false }
    case 'none':
      return { label: 'Connect', disabled: false }
    case 'blocked':
      return { note: 'Blocked by this peer' }
    case 'pending_curated':
      return { label: 'Request', disabled: true, title: 'needs curator approval' }
    case 'closed':
      return { note: 'This node is not accepting requests' }
    case 'absent':
      return null
    case 'unavailable':
      return { label: 'Unavailable', disabled: true, title: 'fail-closed' }
  }
}

function gatedCta(peer: UiPeer): PeerCta {
  const cta = ctaFor(peer)
  if (cta === null || 'note' in cta) return cta
  if (peer.claimedOnly) return { ...cta, disabled: true, title: 'waiting for identity resolution' }
  return cta
}

/**
 * Builds the interactive pane. Calling `refresh()` loads `/api/rooms`,
 * `/api/roster` and `/api/people/meta`; `destroy()` removes listeners.
 */
export function createPeopleUi(
  root: HTMLElement,
  deps: PeopleUiDeps
): { refresh(): Promise<void>; destroy(): void } {
  const bootRoom = readBootParam('room', BOOT_ID_PATTERN)
  const bootPeer = readBootParam('peer', BOOT_PEER_PATTERN)
  const state: State = {
    rooms: null,
    roster: null,
    meta: null,
    inbox: null,
    scheduler: null,
    schedulerUnavailable: false,
    delegation: null,
    delegationUnavailable: false,
    fetchedAt: 0,
    loading: false,
    kind: 'all',
    query: '',
    selectedHandle: bootPeer,
    scope: bootPeer !== null
      ? { kind: 'sender', value: bootPeer }
      : bootRoom !== null
        ? { kind: 'room', value: bootRoom }
        : null,
    collapsed: new Set<string>(),
    preview: null,
    showId: readBootParam('show', BOOT_ID_PATTERN),
    replay: null,
    replayBusy: false,
    sending: false,
    notice: null,
    spoolRead: new Set<number>(),
    focusRoomId: null,
    focusError: null,
    focusBusy: false,
  }

  let destroyed = false
  let focusBootPending = true
  let pendingFocusPeer: string | null = null
  let focusFilter = false
  let authFailed = false

  // The boot URL carries the one-time token in the fragment. Exchange it for
  // the HttpOnly session cookie before any data call, then strip it so it
  // never survives in the address bar or history entry.
  const authReady = (async (): Promise<void> => {
    if (typeof location === 'undefined' || typeof history === 'undefined') return
    const match = /^#token=([A-Za-z0-9_-]+)$/.exec(location.hash)
    if (match === null) return
    const token = match[1]
    history.replaceState(null, '', location.pathname)
    const runtime = globalThis as typeof globalThis & { fetch?: typeof fetch }
    const fetchFn = runtime.fetch
    if (typeof fetchFn !== 'function') {
      authFailed = true
      return
    }
    try {
      const response = await fetchFn('/auth/exchange', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
      })
      if (!response.ok) authFailed = true
    } catch {
      authFailed = true
    }
  })()

  const joinedRooms = (): RoomSnapshot['rooms'] =>
    (state.rooms?.rooms ?? []).filter((room) => room.joined)

  const mode = (): Mode => {
    if (authFailed) return 'signed-out'
    if (state.rooms === null && state.roster === null) return 'signed-out'
    if (state.meta?.rooms === 'off' && state.rooms === null) return 'signed-out'
    if (state.rooms?.state === 'degraded') return 'offline'
    if (state.rooms?.state === 'off' && state.rooms.rooms.length > 0) return 'offline'
    if (state.roster?.state === 'degraded' || state.meta?.rooms === 'degraded') return 'degraded'
    if (state.rooms?.state === 'off' || state.meta?.rooms === 'off') return 'signed-out'
    if (state.roster?.state === 'off' && state.rooms === null) return 'signed-out'
    if (joinedRooms().length === 0) return 'no-room'
    return 'online'
  }

  const peopleVisible = (): boolean => {
    const current = mode()
    return current === 'online' || current === 'no-room'
  }

  // G2 `absent` (no principal) hides the row entirely — no actionless ninth
  // rendering. Filtering here keeps counts, groups, selection and the click
  // handler consistent with what is drawn.
  const allPeers = (): UiPeer[] =>
    (state.roster?.peers ?? []).filter((peer) => peer.consent !== 'absent')

  const onlineCount = (): number => allPeers().filter((peer) => peer.live && !peer.claimedOnly).length

  const filteredPeers = (): UiPeer[] => {
    if (!peopleVisible()) return []
    let peers = allPeers()
    if (mode() === 'no-room') peers = peers.filter((peer) => peer.claimedOnly)
    if (state.kind === 'humans') peers = peers.filter((peer) => peer.kind === 'human')
    if (state.kind === 'agents') peers = peers.filter((peer) => peer.kind === 'agent')
    const query = state.query.trim().toLowerCase()
    if (query !== '') {
      peers = peers.filter((peer) =>
        `${peer.handle} ${peer.context ?? ''}`.toLowerCase().includes(query)
      )
    }
    return peers
  }

  const groups = (): { key: string; label: string; peers: UiPeer[] }[] => {
    const peers = filteredPeers()
    const online = peers.filter((peer) => peer.live && !peer.claimedOnly)
    const claimed = peers.filter((peer) => peer.claimedOnly)
    const lastSeen = peers.filter((peer) => !peer.live && !peer.claimedOnly)
    const out = [{ key: 'online', label: 'Online', peers: online }]
    if (claimed.length > 0) out.push({ key: 'claimed', label: 'Claimed from spool', peers: claimed })
    out.push({ key: 'lastSeen', label: 'Last seen', peers: lastSeen })
    return out
  }

  const visiblePeers = (): UiPeer[] => {
    const out: UiPeer[] = []
    for (const group of groups()) {
      if (state.collapsed.has(group.key)) continue
      out.push(...group.peers)
    }
    return out
  }

  const selectedPeer = (): UiPeer | null =>
    visiblePeers().find((peer) => peer.handle === state.selectedHandle) ?? null

  /** Spool rows are the REAL inbox snapshot; room lines are never used here. */
  const inboxMessages = (): VclawInboxMessage[] =>
    (state.inbox?.messages ?? []).filter(isInboxMessage)

  const scopedMessages = (): VclawInboxMessage[] => {
    const messages = inboxMessages()
    if (state.scope?.kind === 'sender') return messages.filter((m) => m.from === state.scope?.value)
    return messages
  }

  /** `read !== true` is the spool contract; the local overlay only marks rows the user read. */
  const isMessageUnread = (message: VclawInboxMessage): boolean =>
    message.read !== true && !state.spoolRead.has(message.seq)

  const spoolState = (): SpoolState => {
    switch (state.inbox?.state) {
      case 'live':
        return 'LIVE'
      case 'cached':
        return 'CACHED'
      default:
        return 'UNAVAILABLE'
    }
  }

  /** Snapshot lines for one room, ascending and undecorated. */
  const roomLines = (roomId: string): RoomLineView[] =>
    (state.rooms?.lines[roomId] ?? []).slice().sort((a, b) => a.seq - b.seq)

  /** The default view is the latest five; a replay window prepends older lines. */
  const roomVisibleLines = (roomId: string): RoomLineView[] => {
    const latest = roomLines(roomId).slice(-5)
    const older = state.replay?.roomId === roomId ? state.replay.lines : []
    return mergeRoomLines([older, latest])
  }

  const roomHasOlder = (roomId: string): boolean => {
    const replay = state.replay?.roomId === roomId ? state.replay : null
    if (replay !== null) return replay.lines.length > 0 && !replay.exhausted
    return roomLines(roomId).length > 5
  }

  /**
   * Prepend one bounded replay window (≤50 lines) before the visible stream.
   * `truncated` is the seam's honest retention report, never inferred here.
   */
  const loadOlder = async (roomId: string): Promise<void> => {
    if (state.replayBusy) return
    const oldest = roomVisibleLines(roomId)[0]
    if (oldest === undefined) return
    state.replayBusy = true
    render()
    try {
      const result = asReplayResult(
        await deps.fetchJson(ROUTE.replay(roomId, Math.max(0, oldest.seq - 1)))
      )
      if (destroyed) return
      if (result === null) {
        state.notice = 'older history unavailable'
        return
      }
      const prior = state.replay?.roomId === roomId ? state.replay : null
      const older = result.lines
        .filter((line) => line.seq < oldest.seq)
        .sort((a, b) => a.seq - b.seq)
        .slice(-50)
      state.replay = {
        roomId,
        lines: mergeRoomLines([prior?.lines ?? [], older]),
        truncated: prior?.truncated === true || result.truncated === true,
        exhausted: older.length === 0,
      }
    } catch {
      state.notice = 'older history unavailable'
    } finally {
      state.replayBusy = false
      if (!destroyed) render()
    }
  }

  const postJson = async (path: string, body: unknown): Promise<unknown> => {
    // lib.dom's `fetch` is optional at runtime (old Chromium); read it through one guarded const.
    const runtime = globalThis as typeof globalThis & { fetch?: typeof fetch }
    const fetchFn = runtime.fetch
    if (typeof fetchFn === 'function') {
      const response = await fetchFn(path, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!response.ok) throw new Error(`POST ${path} failed: ${response.status}`)
      if (response.status === 204) return undefined
      return response.json().catch(() => undefined)
    }
    return deps.fetchJson(path)
  }

  const refresh = async (): Promise<void> => {
    if (destroyed) return
    state.loading = true
    if (state.rooms === null && state.roster === null) render()
    await authReady
    if (destroyed) return
    if (authFailed) {
      state.loading = false
      render()
      return
    }
    const [roomsResult, rosterResult, metaResult, inboxResult, schedulerResult, delegationResult] =
      await Promise.allSettled([
        deps.fetchJson(ROUTE.rooms),
        deps.fetchJson(ROUTE.roster),
        deps.fetchJson(ROUTE.meta),
        deps.fetchJson(ROUTE.inbox),
        deps.fetchJson(SCHEDULER_ROUTES.state),
        deps.fetchJson(DELEGATION_ROUTES.state),
      ])
    if (destroyed) return
    state.rooms = roomsResult.status === 'fulfilled' ? asRoomSnapshot(roomsResult.value) : null
    state.roster = rosterResult.status === 'fulfilled' ? asRosterSnapshot(rosterResult.value) : null
    state.meta = metaResult.status === 'fulfilled' ? asMeta(metaResult.value) : null
    state.inbox = inboxResult.status === 'fulfilled' ? asInboxSnapshot(inboxResult.value) : null
    if (schedulerResult.status === 'fulfilled') {
      const scheduler = asSchedulerSnapshot(schedulerResult.value)
      state.scheduler = scheduler
      // A malformed payload is no more trustworthy than a failed read.
      state.schedulerUnavailable = scheduler === null
    } else {
      state.scheduler = null
      // 404 means the flag is off: keep today's pane, no footer note.
      state.schedulerUnavailable = httpStatus(schedulerResult.reason) !== 404
    }
    if (delegationResult.status === 'fulfilled') {
      const delegation = asDelegationSnapshot(delegationResult.value)
      state.delegation = delegation
      // A malformed payload is no more trustworthy than a failed read.
      state.delegationUnavailable = delegation === null
    } else {
      state.delegation = null
      // 404 means the flag is off: hide the section, no footer note.
      state.delegationUnavailable = httpStatus(delegationResult.reason) !== 404
    }
    if (focusBootPending) {
      focusBootPending = false
      // Exactly one boot read, after the token exchange; a failure is reported
      // honestly instead of guessing which room streams.
      try {
        const focus = asFocusState(await deps.fetchJson(ROUTE.focus))
        state.focusRoomId = focus?.roomId ?? null
        state.focusError = null
      } catch {
        state.focusRoomId = null
        state.focusError = 'stream unavailable'
      }
      if (destroyed) return
    }
    state.fetchedAt = Date.now()
    state.loading = false
    render()
  }

  const openPreview = (peer: UiPeer): void => {
    const cta = gatedCta(peer)
    if (cta === null || 'note' in cta || cta.disabled) return
    if (!peopleVisible()) return
    const scopeRoom =
      state.scope?.kind === 'room'
        ? joinedRooms().find((room) => room.roomId === state.scope?.value)
        : undefined
    const roomId = scopeRoom?.roomId ?? joinedRooms()[0]?.roomId ?? null
    const handle = stableName(peer.handle)
    const prompt =
      roomId === null
        ? `Join a room to receive the VizShow shared with @${handle}.`
        : `Open the ${roomLabel(roomId)} room stream to view the VizShow shared with @${handle}.`
    state.selectedHandle = peer.handle
    state.scope = { kind: 'sender', value: peer.handle }
    state.preview = { peer, roomId, prompt }
    render()
  }

  const closePreview = (): void => {
    state.preview = null
  }

  const clearSelection = (): void => {
    state.preview = null
    state.selectedHandle = null
    state.scope = null
    state.notice = null
  }

  const toggleRead = (): void => {
    const target = scopedMessages()
      .filter(isMessageUnread)
      .sort((a, b) => b.seq - a.seq)[0]
    if (target === undefined) return
    state.spoolRead.add(target.seq)
    render()
  }

  const moveSelection = (delta: number): void => {
    const peers = visiblePeers()
    if (peers.length === 0) return
    const current = peers.findIndex((peer) => peer.handle === state.selectedHandle)
    const next =
      current === -1 ? (delta > 0 ? 0 : peers.length - 1) : (current + delta + peers.length) % peers.length
    const peer = peers[next]
    if (peer === undefined) return
    state.selectedHandle = peer.handle
    state.scope = { kind: 'sender', value: peer.handle }
    pendingFocusPeer = peer.handle
    render()
  }

  const selectPeer = (handle: string): void => {
    state.selectedHandle = handle
    state.scope = { kind: 'sender', value: handle }
    state.preview = null
    render()
  }

  const selectRoom = (roomId: string): void => {
    state.selectedHandle = null
    state.scope = state.scope?.kind === 'room' && state.scope.value === roomId ? null : { kind: 'room', value: roomId }
    state.preview = null
    render()
  }

  /**
   * One focus transition. Invalid ids never reach the server; a failed POST
   * keeps the previous projection and reports `stream unavailable` in the footer.
   */
  const applyFocus = async (roomId: string | null): Promise<void> => {
    if (roomId !== null && !FOCUS_ROOM_ID_PATTERN.test(roomId)) return
    if (state.focusBusy) return
    state.focusBusy = true
    try {
      const request: FocusRequest = { roomId }
      const focus = asFocusState(await postJson(ROUTE.focus, request))
      state.focusRoomId = focus !== null ? focus.roomId : roomId
      state.focusError = null
      if (roomId !== null) {
        state.scope = { kind: 'room', value: roomId }
        state.selectedHandle = null
        state.preview = null
      }
    } catch {
      state.focusError = 'stream unavailable'
    } finally {
      state.focusBusy = false
      if (!destroyed) render()
    }
  }

  const toggleFocus = (roomId: string): void => {
    if (!FOCUS_ROOM_ID_PATTERN.test(roomId)) return
    void applyFocus(state.focusRoomId === roomId ? null : roomId)
  }

  const joinRoom = async (roomId: string): Promise<void> => {
    if (mode() !== 'online' && mode() !== 'no-room') return
    try {
      await postJson(ROUTE.join(roomId), {})
      await refresh()
    } catch {
      state.notice = 'join failed'
      render()
    }
  }

  /** RULED: prompt shares need sig2; any missing meta fails closed. */
  const promptSharesAllowed = (): boolean => state.meta?.sharing?.promptShares === true

  const sendPreview = async (): Promise<void> => {
    const preview = state.preview
    if (preview === null || preview.roomId === null || state.sending) return
    if (!peopleVisible()) return
    if (state.showId === null) return
    state.sending = true
    render()
    // Pointer-only when sig2 is absent: a plain frame plus the ref tag (the
    // SDK's annotation schema requires a prompt, so no annotation may ship).
    const body: RoomSendRequest = promptSharesAllowed()
      ? {
          text: `VizShow share for @${stableName(preview.peer.handle)}`,
          class: 'notice',
          annotation: { kind: 'share', prompt: preview.prompt, output: { ref: `vizshow:${state.showId}` } },
        }
      : {
          text: `show reference ${state.showId} for @${stableName(preview.peer.handle)}`,
          class: 'notice',
          annotation: { kind: 'share', output: { ref: `vizshow:${state.showId}` } },
        }
    try {
      await postJson(ROUTE.send(preview.roomId), body)
      state.preview = null
      state.notice = 'shared'
      await refresh()
    } catch {
      state.notice = 'send failed'
    } finally {
      state.sending = false
      if (!destroyed) render()
    }
  }

  /** Pause-all/resume-all. The response is the new snapshot; never invent a paused flag. */
  const toggleSchedulerPause = async (): Promise<void> => {
    const current = state.scheduler
    if (current === null || current.state === 'off') return
    const paused = !current.paused
    try {
      const next = asSchedulerSnapshot(await postJson(SCHEDULER_ROUTES.pause, { paused }))
      if (next !== null) {
        state.scheduler = next
        state.schedulerUnavailable = false
      } else {
        await refresh()
      }
    } catch {
      await refresh()
    }
    if (!destroyed) render()
  }

  /** One rule run; publish is refused until a dry run has completed. */
  const runSchedulerRule = async (id: string, mode: 'dry-run' | 'publish'): Promise<void> => {
    const rule = state.scheduler?.rules.find((candidate) => candidate.id === id)
    if (rule === undefined) return
    if (mode === 'publish' && !rule.dryRunCompleted) return
    try {
      const path = mode === 'dry-run' ? SCHEDULER_ROUTES.dryRun(id) : SCHEDULER_ROUTES.run(id)
      await postJson(path, {})
    } catch {
      state.notice = 'scheduler run failed'
      if (!destroyed) render()
      return
    }
    await refresh()
  }

  /** One policy write; the route returns the new snapshot, never a guess. */
  const updateDelegationPolicy = async (roomId: string, mode: DelegationMode): Promise<void> => {
    try {
      const next = asDelegationSnapshot(await postJson(DELEGATION_ROUTES.policy(roomId), { mode }))
      if (next !== null) {
        state.delegation = next
        state.delegationUnavailable = false
        if (!destroyed) render()
        return
      }
    } catch {
      // Fall through to the honest re-read.
    }
    await refresh()
  }

  const openClient = (): void => {
    deps.openExternal(state.meta?.webDoorUrl ?? WEB_DOOR)
  }

  const onClick = (event: Event): void => {
    const target = event.target as Element | null
    const actionEl = target?.closest<HTMLElement>('[data-act]')
    if (actionEl === null || actionEl === undefined) return
    const act = actionEl.dataset.act
    if (act === 'preview') {
      const peer = allPeers().find((candidate) => candidate.handle === actionEl.dataset.peer)
      if (peer !== undefined) openPreview(peer)
      return
    }
    if (act === 'peer') {
      const handle = actionEl.dataset.peer
      if (handle !== undefined) selectPeer(handle)
      return
    }
    if (act === 'room') {
      const roomId = actionEl.dataset.room
      if (roomId !== undefined) selectRoom(roomId)
      return
    }
    if (act === 'stream') {
      const roomId = actionEl.dataset.room
      if (roomId !== undefined) toggleFocus(roomId)
      return
    }
    if (act === 'join') {
      const roomId = actionEl.dataset.room
      if (roomId !== undefined) void joinRoom(roomId)
      return
    }
    if (act === 'older') {
      const roomId = actionEl.dataset.room
      if (roomId !== undefined) void loadOlder(roomId)
      return
    }
    if (act === 'chip') {
      const filter = actionEl.dataset.filter
      if (filter === 'all' || filter === 'humans' || filter === 'agents' || filter === 'h+a') {
        state.kind = filter
        render()
      }
      return
    }
    if (act === 'group') {
      const group = actionEl.dataset.group
      if (group === undefined) return
      if (state.collapsed.has(group)) state.collapsed.delete(group)
      else state.collapsed.add(group)
      render()
      return
    }
    if (act === 'scope-clear') {
      state.scope = null
      state.selectedHandle = null
      render()
      return
    }
    if (act === 'refresh') {
      void refresh()
      return
    }
    if (act === 'sched-pause') {
      void toggleSchedulerPause()
      return
    }
    if (act === 'sched-dry') {
      const id = actionEl.dataset.rule
      if (id !== undefined) void runSchedulerRule(id, 'dry-run')
      return
    }
    if (act === 'sched-run') {
      const id = actionEl.dataset.rule
      if (id !== undefined) void runSchedulerRule(id, 'publish')
      return
    }
    if (act === 'send') {
      void sendPreview()
      return
    }
    if (act === 'cancel') {
      closePreview()
      render()
      return
    }
    if (act === 'open-client') {
      event.preventDefault()
      openClient()
    }
  }

  const onChange = (event: Event): void => {
    const target = event.target as HTMLSelectElement | null
    if (target === null || target.dataset.act !== 'deleg-mode') return
    const roomId = target.dataset.room
    if (roomId === undefined || !isDelegationMode(target.value)) return
    void updateDelegationPolicy(roomId, target.value)
  }

  const onInput = (event: Event): void => {
    const target = event.target as HTMLInputElement | null
    if (target === null || target.dataset.filterInput === undefined) return
    state.query = target.value
    focusFilter = true
    render()
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (destroyed) return
    const target = event.target instanceof Element ? event.target : null
    const typing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA'
    const interactive = target !== null && target.closest('button, a, input, select, textarea') !== null

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault()
      focusFilter = true
      render()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      if (state.preview !== null) closePreview()
      else clearSelection()
      render()
      return
    }
    if (typing || interactive) return
    if (event.key === 'j' || event.key === 'J') {
      event.preventDefault()
      moveSelection(1)
      return
    }
    if (event.key === 'k' || event.key === 'K') {
      event.preventDefault()
      moveSelection(-1)
      return
    }
    if (event.key === 'Enter') {
      const peer = selectedPeer()
      if (peer !== null) {
        event.preventDefault()
        openPreview(peer)
      }
      return
    }
    if (event.key === 'u' || event.key === 'U') {
      event.preventDefault()
      toggleRead()
    }
  }

  const renderHeader = (current: Mode): string => {
    const count = onlineCount()
    const pill = current !== 'signed-out' && current !== 'degraded' && current !== 'offline' && count > 0
      ? `<span class="count-pill" aria-label="${count} online">· ${count}</span>`
      : ''
    const overflow =
      current === 'signed-out'
        ? ''
        : '<button class="overflow" type="button" aria-label="More actions">⋯</button>'
    return `<header class="pane-header"><span class="pane-title">People</span>${pill}${overflow}</header>`
  }

  const renderRooms = (current: Mode): string => {
    const rooms = (state.rooms?.rooms ?? []).slice().sort((a, b) => a.roomId.localeCompare(b.roomId))
    const joined = rooms.filter((room) => room.joined).length
    const cached = current === 'offline'
    const roomRows = rooms
      .map((room) => {
        const unread = room.unread
        const sync = cached ? 'cached' : room.sync === 'live' ? 'synced' : room.sync
        const selected = state.scope?.kind === 'room' && state.scope.value === room.roomId
        const focused = state.focusRoomId === room.roomId
        const unreadPill = unread > 0 ? `<span class="unread-badge">${unread}</span>` : ''
        const stream = `<button class="stream${focused ? ' streaming' : ''}" type="button" data-act="stream" data-room="${esc(room.roomId)}" aria-pressed="${focused}" title="${
          focused ? 'Stop focusing this stream' : 'Focus this stream'
        }">${focused ? 'streaming' : '▶ stream'}</button>`
        const join = room.joined
          ? ''
          : `<button class="join" type="button" data-act="join" data-room="${esc(room.roomId)}"${
              current === 'online' || current === 'no-room' ? '' : ' disabled title="nothing joins while cached"'
            }>join</button>`
        return `<div class="room-row${selected ? ' selected' : ''}${focused ? ' streaming' : ''}" role="row" data-act="room" data-room="${esc(room.roomId)}">
          <span class="room-chev" aria-hidden="true">▸</span>
          <span class="room-name">${esc(roomLabel(room.roomId))}</span>
          ${unreadPill}
          <span class="room-sync ${esc(sync)}">${esc(sync)}</span>
          ${stream}${join}
        </div>`
      })
      .join('')
    const hint =
      rooms.length === 0
        ? `<p class="join-hint">/join #room to open your first stream</p>`
        : ''
    // Room lines render HERE only; the spool below is the VClaw inbox, never room frames.
    const selectedRoomId = state.scope?.kind === 'room' ? state.scope.value : null
    const streamLines = selectedRoomId === null ? [] : roomVisibleLines(selectedRoomId)
    const replay = selectedRoomId !== null && state.replay?.roomId === selectedRoomId ? state.replay : null
    const olderControl =
      selectedRoomId === null || !roomHasOlder(selectedRoomId)
        ? ''
        : `<button class="load-older" type="button" data-act="older" data-room="${esc(selectedRoomId)}"${
            state.replayBusy ? ' disabled' : ''
          }>${state.replayBusy ? 'loading older…' : 'load older'}</button>`
    const truncatedNote =
      replay?.truncated === true
        ? '<p class="room-truncated" role="note">older history truncated · retention dropped earlier lines</p>'
        : ''
    const roomStream = selectedRoomId === null
      ? ''
      : `<div class="room-stream" aria-label="Room stream ${esc(roomLabel(selectedRoomId))}">${
          state.focusRoomId === selectedRoomId
            ? `<p class="room-focus-notice">now streaming ${esc(roomLabel(selectedRoomId))} · frames are shown above, never sent to the model</p>`
            : ''
        }${truncatedNote}${olderControl}${
          streamLines.length === 0
            ? '<p class="spool-empty">No room lines in this stream.</p>'
            : streamLines
                .map(
                  (line) => `<div class="room-line"><span class="room-line-from">@${esc(stableName(line.from))}</span><span class="room-line-text">${esc(line.text.replace(/\n/g, ' · '))}</span></div>`
                )
                .join('')
        }</div>`
    const networkNote = cached ? 'cached tree · nothing sends offline' : `plane · nats · ${joined} joined`
    return `<section class="rooms" aria-label="Networks and rooms">
      <div class="section-title">Networks &amp; rooms</div>
      <div class="network-row">
        <span class="room-chev" aria-hidden="true">▾</span>
        <span class="network-name">vclawhub.com</span>
        <span class="badge nats">nats</span>
        <span class="network-note">${esc(networkNote)}</span>
        <span class="badge">${rooms.length} rooms</span>
      </div>
      ${roomRows}${hint}${roomStream}
    </section>`
  }

  const renderSchedulerRow = (rule: SchedulerRuleView): string => {
    const last = rule.lastRun
    const status = last?.status
    const statusClass = status === undefined ? 'none' : status === 'failed' ? 'failed danger' : status
    const error =
      status === 'failed' && typeof last?.error === 'string' && last.error !== ''
        ? `<span class="sched-error">${esc(last.error)}</span>`
        : ''
    const runAttrs = rule.dryRunCompleted ? '' : ' disabled title="dry-run required"'
    return `<div class="sched-row${rule.enabled ? '' : ' disabled'}" data-rule-row="${esc(rule.id)}">
      <div class="sched-line sched-line-main">
        <span class="sched-name">${esc(rule.name)}</span>
        <span class="sched-pill ${rule.enabled ? 'enabled' : 'off'}">${rule.enabled ? 'enabled' : 'disabled'}</span>
      </div>
      <div class="sched-line sched-line-meta">
        <span class="sched-trigger">${esc(triggerLabel(rule.trigger))}</span>
        <span class="sched-room">${esc(roomLabel(rule.targetRoom))}</span>
        <span class="sched-run ${statusClass}" title="${esc(status ?? 'never run')}">${esc(status ?? '—')}</span>
        <span class="sched-actions">
          <button class="sched-btn" type="button" data-act="sched-dry" data-rule="${esc(rule.id)}">dry-run</button>
          <button class="sched-btn run" type="button" data-act="sched-run" data-rule="${esc(rule.id)}"${runAttrs}>run</button>
        </span>
      </div>
      ${error}
    </div>`
  }

  /**
   * The scheduler section, directly under Rooms. A 404 is the flag-off pane:
   * `state.scheduler` stays null and this renders nothing at all.
   */
  const renderScheduler = (): string => {
    const scheduler = state.scheduler
    if (scheduler === null || scheduler.state === 'off') return ''
    const indexedAt = scheduler.index.lastIndexedAt
    const indexedMs = indexedAt === undefined ? Number.NaN : Date.parse(indexedAt)
    const lastIndexed = Number.isNaN(indexedMs) ? 'never' : `${relative(indexedMs)} ago`
    const rows =
      scheduler.rules.length === 0
        ? '<div class="sched-empty">no rules configured</div>'
        : scheduler.rules.map(renderSchedulerRow).join('')
    return `<section class="scheduler" aria-label="Scheduler">
      <div class="section-title">Scheduler · ${scheduler.rules.length} rules</div>
      <div class="sched-head">
        <span class="sched-index">index · ${scheduler.index.documents} documents · last ${esc(lastIndexed)}</span>
        <button class="sched-pause" type="button" data-act="sched-pause" aria-pressed="${scheduler.paused}">${scheduler.paused ? 'resume all' : 'pause all'}</button>
      </div>
      <div class="sched-table">${rows}</div>
    </section>`
  }

  /**
   * Delegation section, under Scheduler. A 404 or `state: 'off'` is the
   * flag-off pane: the section renders nothing at all.
   */
  const renderDelegation = (): string => {
    const delegation = state.delegation
    if (delegation === null || delegation.state === 'off') return ''

    const policies = delegation.policies
      .slice()
      .sort((a, b) => a.roomId.localeCompare(b.roomId))
    const modeOptions = (selected: DelegationMode): string =>
      ([
        ['off', 'Off'],
        ['observer', 'Observer'],
        ['copilot', 'Co-Pilot'],
        ['autonomous', 'Autonomous'],
      ] as const)
        .map(
          ([value, label]) =>
            `<option value="${value}"${selected === value ? ' selected' : ''}>${label}</option>`
        )
        .join('')

    const rows =
      policies.length === 0
        ? '<div class="deleg-empty">no room policies</div>'
        : policies
            .map((policy) => {
              const caps =
                policy.mode === 'autonomous'
                  ? `<span class="deleg-caps">≤ ${policy.caps.turnsPerHour}/h turns · ≤ ${policy.caps.publishesPerHour}/h publishes</span>`
                  : ''
              return `<div class="deleg-row" data-deleg-row="${esc(policy.roomId)}">
                <span class="deleg-room">${esc(roomLabel(policy.roomId))}</span>
                <select class="deleg-select" data-act="deleg-mode" data-room="${esc(policy.roomId)}" aria-label="Delegation policy for ${esc(roomLabel(policy.roomId))}">${modeOptions(policy.mode)}</select>
                <span class="deleg-tools">${esc(delegationToolsLabel(policy.mode))}</span>
                ${caps}
              </div>`
            })
            .join('')

    // Newest first, capped at ten lines; never reorder or invent entries.
    const auditRows = delegation.audit
      .slice()
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
      .slice(0, 10)
    const audit =
      auditRows.length === 0
        ? '<div class="deleg-empty">no audit lines</div>'
        : auditRows
            .map((entry) => {
              // Refused is the honest "failed" verdict; the pill carries that class.
              const pillClass = entry.outcome === 'refused' ? 'failed' : entry.outcome
              const detail =
                entry.detail === undefined ? '' : `<span class="deleg-detail">${esc(entry.detail)}</span>`
              return `<div class="deleg-audit-row">
                <span class="deleg-time">${esc(clockTime(entry.at))}</span>
                <span class="deleg-tool">${esc(DELEGATION_TOOL_SHORT[entry.tool])}</span>
                <span class="deleg-sep" aria-hidden="true">·</span>
                <span class="deleg-room">${esc(roomLabel(entry.roomId))}</span>
                <span class="deleg-sep" aria-hidden="true">·</span>
                <span class="deleg-pill ${esc(pillClass)}">${esc(entry.outcome)}</span>
                ${detail}
              </div>`
            })
            .join('')

    const degraded =
      delegation.degraded === undefined
        ? ''
        : `<span class="deleg-degraded">${esc(delegation.degraded)}</span>`
    return `<section class="delegation" aria-label="Delegation">
      <div class="section-title">Delegation · ${policies.length} rooms</div>
      <div class="deleg-head">
        <span class="deleg-state ${esc(delegation.state)}">${esc(delegation.state)}</span>
        ${degraded}
      </div>
      <div class="deleg-rows">${rows}</div>
      <div class="deleg-audit">
        <div class="deleg-audit-title">audit · last ${auditRows.length}</div>
        ${audit}
      </div>
    </section>`
  }

  const peerContext = (peer: UiPeer): string => {
    const extra = peer.context !== undefined && peer.context.trim() !== '' ? ` · ${peer.context}` : ''
    if (peer.live) return `online${extra}`
    return `last seen ${relative(peer.lastSeenMs)}${extra}`
  }

  const renderPeer = (peer: UiPeer): string => {
    const selected = state.selectedHandle === peer.handle
    const tab = selected || (state.selectedHandle === null && visiblePeers()[0]?.handle === peer.handle) ? '0' : '-1'
    const cta = gatedCta(peer)
    let action = ''
    if (cta !== null && 'label' in cta) {
      action = `<button class="cta${cta.disabled ? ' disabled' : ''}" type="button" data-act="preview" data-peer="${esc(peer.handle)}"${
        cta.disabled ? ' disabled' : ''
      }${cta.title === undefined ? '' : ` title="${esc(cta.title)}"`}>${esc(cta.label)}</button>`
    } else if (cta !== null) {
      action = `<span class="cta-note">${esc(cta.note)}</span>`
    }
    return `<div class="peer-row${selected ? ' selected' : ''}" role="listitem" tabindex="${tab}" data-act="peer" data-peer="${esc(peer.handle)}"${
      selected ? ' aria-current="true"' : ''
    } aria-label="${esc(`${stableName(peer.handle)} ${peer.kind} ${peerContext(peer)}`)}">
      <span class="dot ${peer.live ? 'live' : 'idle'}" aria-hidden="true"></span>
      <span class="peer-main">
        <span class="peer-handle">@${esc(stableName(peer.handle))}</span>
        <span class="peer-context">${esc(peerContext(peer))}</span>
      </span>
      <span class="kind-badge ${esc(peer.kind)}">${esc(peer.kind)}</span>
      ${action}
    </div>`
  }

  const renderPeople = (): string => {
    const chips: { key: KindFilter; label: string }[] = [
      { key: 'all', label: 'All' },
      { key: 'humans', label: 'Humans' },
      { key: 'agents', label: 'Agents' },
      { key: 'h+a', label: 'H+A' },
    ]
    const chipHtml = chips
      .map(
        (chip) =>
          `<button class="chip${state.kind === chip.key ? ' active' : ''}" type="button" data-act="chip" data-filter="${chip.key}" aria-pressed="${state.kind === chip.key}">${chip.label}</button>`
      )
      .join('')
    const groupHtml = groups()
      .map((group) => {
        const collapsed = state.collapsed.has(group.key)
        const rows = collapsed ? '' : group.peers.map(renderPeer).join('')
        return `<div class="peer-group" role="group" aria-label="${esc(group.label)}">
          <button class="group-header" type="button" data-act="group" data-group="${group.key}" aria-expanded="${!collapsed}">
            <span class="group-chev" aria-hidden="true">${collapsed ? '▸' : '▾'}</span>
            <span>${esc(group.label)} · ${group.peers.length}</span>
          </button>
          ${rows}
        </div>`
      })
      .join('')
    return `<section class="people" aria-label="People">
      <div class="people-caption">Who's online · ${onlineCount()} online</div>
      <div class="people-controls">
        <input class="filter-input" data-filter-input type="search" placeholder="Filter peers…" aria-label="Filter peers" value="${esc(state.query)}" />
        <div class="chips">${chipHtml}</div>
      </div>
      <p class="filter-hint">kind filter, not presence · ⌘K focuses the filter</p>
      <div class="peer-groups" role="list">${groupHtml}</div>
    </section>`
  }

  const renderCards = (): string => {
    // Ascending spool order; the `new` rule sits directly before the first unread row.
    const messages = scopedMessages().slice().sort((a, b) => a.seq - b.seq)
    if (messages.length === 0) return '<p class="spool-empty">No messages in this scope.</p>'
    let newRuleDue = messages.some(isMessageUnread)
    const parts: string[] = []
    for (const message of messages) {
      const unread = isMessageUnread(message)
      if (newRuleDue && unread) {
        parts.push('<div class="new-rule" role="separator"><span>new</span></div>')
        newRuleDue = false
      }
      const sender = (message.from ?? message.fromName ?? '').trim()
      const body = (message.body ?? '').trim()
      const subject = (message.subject ?? '').trim()
      const title = subject !== '' ? subject : excerpt(body)
      const senderLabel = sender === '' ? 'unknown sender' : `@${stableName(sender)}`
      parts.push(`<article class="card${unread ? ' unread' : ''}" data-inbox-seq="${message.seq}">
        <div class="card-meta">
          <span class="sender">${esc(senderLabel)}</span>
          <span class="asserted">(asserted)</span>
          <span class="seq">#${message.seq}</span>
          ${unread ? '<span class="unread-pill">unread</span>' : ''}
        </div>
        <p class="card-subject">${esc(title)}</p>
        ${body === '' ? '' : `<p class="card-body">${esc(body)}</p>`}
      </article>`)
    }
    return parts.join('')
  }

  const renderInbox = (): string => {
    const spool = spoolState()
    const snapshot = state.inbox
    const messages = inboxMessages()
    const scoped = scopedMessages()
    const unread = messages.filter(isMessageUnread).length
    const lastSeq = snapshot?.lastSeq ?? 0
    const scopeChip =
      state.scope?.kind === 'sender'
        ? `<div class="scope-row"><button class="scope-chip" type="button" data-act="scope-clear">from @${esc(stableName(state.scope.value))} <span aria-hidden="true">✕</span></button><span class="scope-count">${scoped.length} of ${messages.length} shown</span><span class="scope-hint">Esc clears</span></div>`
        : ''
    const refreshButton =
      '<button class="refresh" type="button" data-act="refresh" aria-label="Refresh spool">↻</button>'
    const notes: string[] = []
    if (spool === 'UNAVAILABLE') {
      notes.push('<p class="spool-empty">VClaw Inbox unavailable — connect /vclaw to receive messages.</p>')
    }
    if (spool === 'CACHED') {
      notes.push('<p class="retention">older entries may be gone after rotation</p>')
    }
    if (snapshot?.warning !== undefined && snapshot.warning !== '') {
      notes.push(`<p class="retention">${esc(snapshot.warning)}</p>`)
    }
    if (snapshot?.expiredThrough !== undefined) {
      notes.push(`<p class="retention">entries through seq ${snapshot.expiredThrough} are no longer retained</p>`)
    }
    if (spool === 'CACHED') {
      notes.push('<p class="cached-note">cached spool stays readable · sending is closed</p>')
    }
    return `<section class="inbox" aria-label="VClaw Inbox">
      <div class="inbox-header">
        <span class="inbox-title">VClaw Inbox</span>
        <span class="spool-state ${spool.toLowerCase()}">${spool}</span>
        <span class="inbox-counts">${messages.length} messages · ${unread} unread · last seq ${lastSeq}</span>
        ${refreshButton}
      </div>
      ${scopeChip}
      <div class="cards" aria-live="polite">${spool === 'UNAVAILABLE' ? '' : renderCards()}</div>
      ${notes.join('')}
    </section>`
  }

  const renderPreview = (): string => {
    const preview = state.preview
    if (preview === null) return ''
    const withPrompt = promptSharesAllowed()
    const bytes = new TextEncoder().encode(preview.prompt).length
    const canSend =
      preview.roomId !== null &&
      state.showId !== null &&
      !state.sending &&
      peopleVisible() &&
      spoolState() !== 'CACHED'
    const target = preview.roomId === null ? 'no room joined' : roomLabel(preview.roomId)
    const sendTitle = state.showId === null ? 'open a show first' : undefined
    const body = withPrompt
      ? `<p class="preview-label">prompt (room data)</p>
      <textarea class="preview-prompt-input" data-act="prompt-input" rows="3" aria-label="Prompt to share">${esc(preview.prompt)}</textarea>
      <p class="preview-meta">${bytes} / 8192 B · target ${esc(target)}</p>
      <p class="preview-warning">readable by members · replayable · not revocable</p>`
      : `<p class="preview-note" role="note">Prompt sharing requires sig2 — not available yet. This share sends a show reference only.</p>
      <p class="preview-meta">reference ${state.showId === null ? '—' : esc(state.showId)} · target ${esc(target)}</p>
      <p class="preview-warning">readable by members · replayable · not revocable</p>`
    return `<div class="preview" role="dialog" aria-label="Share preview">
      <div class="preview-head"><span>Share Show · @${esc(stableName(preview.peer.handle))}</span><button class="preview-close" type="button" data-act="cancel" aria-label="Close preview">✕</button></div>
      ${body}
      <div class="preview-actions">
        <button class="cancel" type="button" data-act="cancel">Cancel</button>
        <button class="send" type="button" data-act="send"${sendTitle === undefined ? '' : ` title="${sendTitle}"`}${canSend ? '' : ' disabled'}>Send</button>
      </div>
    </div>`
  }

  const renderFooter = (current: Mode): string => {
    const online = onlineCount()
    const refreshed =
      state.fetchedAt === 0 ? 'refreshed —' : `refreshed ${Math.max(0, Math.round((Date.now() - state.fetchedAt) / 1000))}s ago`
    const door = state.meta?.webDoorUrl ?? WEB_DOOR
    const focusStatus =
      state.focusError !== null
        ? `<span class="focus-status degraded">${esc(state.focusError)}</span>`
        : state.focusRoomId !== null
          ? `<span class="focus-status">streaming ${esc(roomLabel(state.focusRoomId))}</span>`
          : ''
    const schedulerStatus = state.schedulerUnavailable
      ? '<span class="scheduler-note degraded">scheduler unavailable</span>'
      : ''
    const delegationStatus = state.delegationUnavailable
      ? '<span class="delegation-note degraded">delegation unavailable</span>'
      : ''
    return `<footer class="pane-footer">
      <span class="roster-status">roster · ${current === 'signed-out' || current === 'degraded' || current === 'offline' ? 0 : online} online · ${refreshed}</span>
      ${schedulerStatus}
      ${delegationStatus}
      ${focusStatus}
      <a class="web-door" href="${esc(door)}" target="_blank" rel="noopener noreferrer" data-act="open-client">Open full client ↗</a>
      <span class="web-door-note">web client at arc.vclawhub.com · not embedded</span>
    </footer>`
  }

  const renderSignedOut = (): string =>
    `${renderHeader('signed-out')}
     <div class="banner" role="status">Roster and inbox are unavailable until you sign in.</div>
     ${renderFooter('signed-out')}`

  const render = (): void => {
    if (destroyed) return
    const current = mode()
    let body: string
    if (current === 'signed-out') {
      body = renderSignedOut()
    } else {
      const banner =
        current === 'degraded'
          ? '<div class="banner" role="status">Roster unavailable — connect /vclaw</div>'
          : ''
      const people = peopleVisible() ? renderPeople() : ''
      body = `${renderHeader(current)}${banner}${renderRooms(current)}${renderScheduler()}${renderDelegation()}${people}${renderInbox()}${renderPreview()}${renderFooter(current)}`
    }
    root.innerHTML = `<div class="people-pane mode-${current}">${body}</div>`
    root.dataset.mode = current
    if (state.notice !== null) {
      const notice = root.querySelector('.people-pane')
      notice?.insertAdjacentHTML('beforeend', `<p class="notice">${esc(state.notice)}</p>`)
    }
    if (focusFilter) {
      focusFilter = false
      const input = root.querySelector<HTMLInputElement>('[data-filter-input]')
      if (input !== null) {
        input.focus()
        const end = input.value.length
        input.setSelectionRange(end, end)
      }
    } else if (pendingFocusPeer !== null) {
      const peer = pendingFocusPeer
      pendingFocusPeer = null
      const row = root.querySelector<HTMLElement>(`[data-peer="${peer}"]`)
      row?.focus()
    }
  }

  root.addEventListener('click', onClick)
  root.addEventListener('change', onChange)
  root.addEventListener('input', onInput)
  document.addEventListener('keydown', onKeyDown)

  render()

  return {
    refresh,
    destroy(): void {
      destroyed = true
      root.removeEventListener('click', onClick)
      root.removeEventListener('change', onChange)
      root.removeEventListener('input', onInput)
      document.removeEventListener('keydown', onKeyDown)
      root.innerHTML = ''
      delete root.dataset.mode
    },
  }
}

/* ------------------------------------------------------------------ */
/* Standalone bootstrap (the loopback bundle mounts itself)            */
/* ------------------------------------------------------------------ */

async function readSameOrigin(path: string): Promise<unknown> {
  const runtime = globalThis as typeof globalThis & { fetch?: typeof fetch }
  const fetchFn = runtime.fetch
  if (typeof fetchFn !== 'function') throw new Error('fetch unavailable')
  const response = await fetchFn(path, {
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
  })
  if (!response.ok) {
    const error: Error & { status?: number } = new Error(`${path} → ${response.status}`)
    error.status = response.status
    throw error
  }
  if (response.status === 204) return undefined
  return response.json()
}

function autoMount(): void {
  if (typeof document === 'undefined') return
  const root = document.getElementById('root')
  if (root === null || root.dataset.peopleMounted !== undefined) return
  root.dataset.peopleMounted = '1'
  const ui = createPeopleUi(root, {
    fetchJson: readSameOrigin,
    openExternal(url: string): void {
      window.open(url, '_blank', 'noopener')
    },
  })
  void ui.refresh()
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', autoMount, { once: true })
  else autoMount()
}
