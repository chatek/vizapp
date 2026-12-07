import { homedir } from 'node:os'
import { join } from 'node:path'
import type { VclawInboxMessage, VclawInboxSnapshot } from './inbox-spool'
import { vclawSdkRootDirectory } from './vclaw-sdk-root'
import { isRecord } from './validation'
import type { ConsentReading } from './consent-client'
import type { IdentityResolver } from './identity-resolver'
import type { VclawRosterPeer, VclawRosterSnapshot } from '../../src/types/roster'

/**
 * VClaw roster service (People surface §1, option B; ruling 2026-11-30).
 *
 * Lifecycle mirrors `VclawInboxService`: a main-process service computes ONE
 * snapshot and the IPC layer fans it out to trusted renderers. The difference is
 * the source: an advisory room membership poll (`vclaw names <room> --json`)
 * over the existing in-process verb runner. Construction is inert; `start()` is
 * the only thing that can poll or publish.
 *
 * Flag resolution (`VIZMASTER_ROSTER`), member profile DEFAULT-ON:
 *   - explicit '1' enables the service on ANY profile (`VIZMASTER_ROSTER=1`);
 *   - explicit '0' disables it on ANY profile, the member profile included;
 *   - unset (or any other value, e.g. 'true') enables it only when the active
 *     product profile is `vizmaster`.
 * With the service disabled it publishes nothing at all, opens no connection,
 * and never polls, so the renderer stays fail-closed exactly as it does with
 * no publisher. Publisher/resolver/consent stay opt-in on their own flags.
 *
 * NO DEFAULT ROOM (ruling 2): VizApp must never silently join or poll
 * `#vcc-viz`. The bundle at 2.5.0 exposes membership only PER ROOM
 * (`vclaw names <room>`) — neither `status --deep` nor `who` reports a joined
 * room, and there is no `rooms`/`joined` verb in the `VERBS` registry. `list`
 * enumerates site-fabric streams, not this identity's joins. The honest seam is
 * therefore an explicit `room` option with no default; when it is absent the
 * snapshot falls back to spool-claimed senders. Upstream must expose a
 * machine-readable joined-room report before VizApp can discover one.
 *
 * Presence precedence (ruling 1), derived ONCE here:
 *   AGENT_CARDS KV (45 s TTL) > bundle `agents.hb.>` (90 s TTL) > 'unknown'.
 * Only the hb half ships today; `agentCards` is an injected seam for ARC R6.
 */

export const ROSTER_FLAG = 'VIZMASTER_ROSTER'
export const ROSTER_ROOM_ENV = 'VIZMASTER_ROSTER_ROOM'
export const ROSTER_POLL_INTERVAL_MS = 60_000
export const AGENT_CARDS_TTL_MS = 45_000
export const HB_TTL_MS = 90_000
export const NO_JOINED_ROOM_DEGRADED =
  'no joined room — run /vclaw join <room>; the installed vclaw CLI reports no joined room, so the room is configured explicitly'

export type RosterPresence = VclawRosterPeer['presence']

export interface PresenceVerdict {
  presence: RosterPresence
  lastSeenMs: number | null
}

export function rosterEnabled(env: NodeJS.ProcessEnv = process.env, profileId?: string): boolean {
  const flag = env[ROSTER_FLAG]
  if (flag === '1') return true
  if (flag === '0') return false
  return profileId === 'vizmaster'
}

export function disabledRosterSnapshot(nowMs: number = Date.now()): VclawRosterSnapshot {
  return {
    source: 'room-roster-kv',
    observedAt: new Date(nowMs).toISOString(),
    degraded: `roster disabled — set ${ROSTER_FLAG}=1 to enable on any profile, ${ROSTER_FLAG}=0 to force it off; unset enables only the vizmaster profile`,
    peers: [],
  }
}

export function emptyRosterSnapshot(reason: string, nowMs: number = Date.now()): VclawRosterSnapshot {
  return { source: 'room-roster-kv', observedAt: new Date(nowMs).toISOString(), degraded: reason, peers: [] }
}

function freshestTimestamp(values: Array<number | undefined>): number | null {
  let freshest: number | null = null
  for (const value of values) {
    if (value === undefined || !Number.isFinite(value)) continue
    if (freshest === null || value > freshest) freshest = value
  }
  return freshest
}

/**
 * The single presence fold (ruling 1). Keys are shared between both maps and
 * the roster rows (`owner/name` today). A fresh AGENT_CARDS entry wins outright;
 * otherwise the heartbeat map decides: under 60 s is `active`, under the 90 s
 * TTL is `recent`, anything older loses its authority and becomes `unknown`
 * while still reporting the last observed timestamp. Absent keys are absent
 * from the result — the caller maps a missing verdict to `unknown`.
 */
export function derivePresence(
  agentCards: ReadonlyMap<string, { ts: number }> | undefined,
  hb: ReadonlyMap<string, { ts: number }> | undefined,
  now: number,
): Map<string, PresenceVerdict> {
  const keys = new Set<string>([...(agentCards?.keys() ?? []), ...(hb?.keys() ?? [])])
  const out = new Map<string, PresenceVerdict>()
  for (const key of keys) {
    const card = agentCards?.get(key)
    const cardAge = card !== undefined && Number.isFinite(card.ts) ? Math.max(0, now - card.ts) : Number.POSITIVE_INFINITY
    if (card !== undefined && cardAge < AGENT_CARDS_TTL_MS) {
      out.set(key, { presence: 'active', lastSeenMs: card.ts })
      continue
    }
    const beat = hb?.get(key)
    const beatAge = beat !== undefined && Number.isFinite(beat.ts) ? Math.max(0, now - beat.ts) : Number.POSITIVE_INFINITY
    if (beat !== undefined && beatAge < 60_000) {
      out.set(key, { presence: 'active', lastSeenMs: beat.ts })
      continue
    }
    if (beat !== undefined && beatAge < HB_TTL_MS) {
      out.set(key, { presence: 'recent', lastSeenMs: beat.ts })
      continue
    }
    out.set(key, {
      presence: 'unknown',
      lastSeenMs: freshestTimestamp([card?.ts, beat?.ts]),
    })
  }
  return out
}

/**
 * The spool fallback (design §1 source A): distinct ASSERTED senders from the
 * inbox snapshot. The sender string is the key because nothing is verified;
 * rows are always `claimedOnly`, `presence: 'unknown'`, and carry no `nodeId`
 * (a sender-asserted nkey is never an identity claim).
 *
 * Display contract: `displayName` (and `handle`) is the sender-asserted
 * `fromName`; a later record from the same sender that asserts no name keeps
 * the previous claim, and with no name at all the key is the readable fallback.
 * The key stays the bare asserted sender (no slash) so the renderer bridge can
 * append its `/claimed` resolution marker — `isResolvedPeerKey` then keeps the
 * consent CTA disabled without inventing a `nodeId`.
 */
export function spoolFallbackPeers(messages: readonly VclawInboxMessage[]): VclawRosterPeer[] {
  const bySender = new Map<string, string | null>()
  for (const message of messages) {
    const from = typeof message.from === 'string' ? message.from.trim() : ''
    const fromName = typeof message.fromName === 'string' ? message.fromName.trim() : ''
    const key = from || fromName
    if (!key) continue
    const previous = bySender.get(key)
    const displayName = fromName || previous || null
    bySender.set(key, displayName)
  }
  return [...bySender.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, displayName]) => ({
      key,
      handle: displayName,
      displayName: displayName ?? key,
      // Spool senders are A2A agent nkeys; `fromName` is a display claim beside one.
      kind: 'agent' as const,
      presence: 'unknown' as const,
      lastSeenMs: null,
      claimedOnly: true,
      source: 'spool-claim' as const,
    }))
}

function parseIsoMs(value: string): number | null {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

/**
 * The roomless fallback (ruling 2026-11-30): rows from `vclaw peers --tier all`,
 * the cached local peer directory. The bundle's `peers` verb has no `--json`
 * flag (unlike `names`), so this parses the fixed-width table defensively:
 * two-or-more-space column runs, `—` for absent cells, header/separator lines
 * skipped, rows with an empty id dropped.
 *
 * Rows are cached directory entries, NOT sender claims: `claimedOnly: false`,
 * `source: 'peer-cache'`, and still no `nodeId` (ruling 3 keeps consent CTAs
 * disabled until the R10 resolver lands). Presence stays `unknown` — the peer
 * cache carries no live heartbeat authority, so ruling 1 precedence is intact.
 */
export function peersFallbackPeers(output: string): VclawRosterPeer[] {
  const rows: VclawRosterPeer[] = []
  for (const rawLine of output.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    // Header and the ─ separator row both contain box-drawing/dash runs; skip
    // any line whose cells are not a usable row (defensive: don't index cells
    // before the split guarantees at least an id).
    if (line.startsWith('─') || line.startsWith('—')) continue
    const cells = line.split(/\s{2,}/).map((cell) => cell.trim())
    // A real row carries all six columns (id, name, tier, buddy, last seen,
    // source); title lines ("vclaw peers …  (cached)") and "(none)" have too
    // few cells and are dropped defensively.
    if (cells.length < 6) continue
    if (cells[0] === 'id') continue // header row
    const [id, name, , , lastSeen] = cells
    if (!id || id === '—') continue
    const displayName = name && name !== '—' ? name : id
    rows.push({
      key: id,
      handle: name && name !== '—' ? name : null,
      displayName,
      kind: 'agent',
      presence: 'unknown',
      lastSeenMs: parseIsoMs(lastSeen ?? ''),
      claimedOnly: false,
      source: 'peer-cache',
    })
  }
  return rows
}

export interface VclawRosterRunResult {
  state: string
  exit: number
  data?: Record<string, unknown>
  text: string
}

export type VclawRosterRunner = (argv: string[]) => Promise<VclawRosterRunResult>

export interface VclawRosterServiceOptions {
  /**
   * Resolved by `rosterEnabled`: explicit `VIZMASTER_ROSTER=1` on any profile,
   * explicit `0` off on any profile, unset only for the `vizmaster` profile.
   * Off means no polling, no connection, no publication.
   */
  enabled: boolean
  /** Explicit room — deliberately NO default (ruling 2). */
  room?: string
  /** TRUE while a harness session is open on this host; room polling runs only then. */
  isSessionOpen: () => boolean
  /** Spool fallback source; absent means zero fallback rows. */
  inboxSnapshot?: () => VclawInboxSnapshot | undefined
  /** ARC R6 seam; today always absent (only the hb half of presence ships). */
  agentCards?: () => ReadonlyMap<string, { ts: number }> | undefined
  /**
   * Live-heartbeat seam (ARC R6): the presence publisher hands over its
   * freshest `owner.name -> { ts }` heartbeat readings between polls. Treated
   * purely as an extra hb input — merged freshest-ts-wins with the names-fold
   * heartbeats, so ruling-1 precedence (agentCards > hb > unknown) is intact.
   */
  hbLive?: () => ReadonlyMap<string, { ts: number }>
  /**
   * R10 identity-resolution seam (People-tab completeness): claimed-only rows
   * whose `owner/name` key vgate can verify gain a `nodeId` and clear
   * `claimedOnly`; absent/disabled resolvers and null verdicts leave the row
   * honestly `claimedOnly` (ruling 3 — no consent key is ever invented).
   */
  identityResolver?: IdentityResolver
  /**
   * Consent-READ seam (D-1, People-tab completeness): for every row WITH a
   * `nodeId` the injected reader supplies the registry verdict, raced against a
   * 3 s bound. Absent ⇒ no consent fields anywhere (byte-for-byte the
   * pre-consent behavior). A null answer is an ATTEMPTED read that failed and
   * is carried as `consentVerdict: null` so the UI maps it to 'unavailable'.
   * A reading's `direction` is carried only when the endpoint supplied one.
   */
  consentReader?: { read(peerNodeId: string): Promise<ConsentReading | null> }
  /** Injected in tests; defaults to the vendored CLI's in-process runner. */
  runner?: VclawRosterRunner
  now?: () => number
  pollIntervalMs?: number
  onChange?: (snapshot: VclawRosterSnapshot) => void
}

type VclawRunModule = {
  runVclaw(argv: string[]): Promise<{
    result: { state: string; data?: Record<string, unknown> }
    exit: number
    text: string
  }>
}

let defaultRunnerPromise: Promise<VclawRosterRunner> | null = null

/**
 * Pins the member-profile agent-sdk root around an in-process verb run, exactly
 * as the identity flow does: a member profile must not let the CLI's default
 * `~/.config/vclaw` paths win over `<root>/config`.
 */
async function withProfileSdkEnvironment<T>(run: () => Promise<T>): Promise<T> {
  const sdkRoot = vclawSdkRootDirectory()
  if (!sdkRoot) return run()
  const root = join(homedir(), sdkRoot)
  const previousHome = process.env.VCLAW_HOME
  const previousCredsDir = process.env.VCLAW_CREDS_DIR
  process.env.VCLAW_HOME = root
  process.env.VCLAW_CREDS_DIR = join(root, 'config')
  try {
    return await run()
  } finally {
    if (previousHome === undefined) delete process.env.VCLAW_HOME
    else process.env.VCLAW_HOME = previousHome
    if (previousCredsDir === undefined) delete process.env.VCLAW_CREDS_DIR
    else process.env.VCLAW_CREDS_DIR = previousCredsDir
  }
}

function loadDefaultRunner(): Promise<VclawRosterRunner> {
  defaultRunnerPromise ??= (async () => {
    // DYNAMIC IMPORT IS REQUIRED: the verbs module's URL only exists after the
    // package's exports map resolves at runtime (the package is vendored inside
    // app.asar; a static specifier cannot name the dist sibling from here).
    // Same measured rule as vclaw-identity.
    const entryUrl = import.meta.resolve('@vclawhub/agent')
    const module = await import(new URL('./vclaw/run.js', entryUrl).href) as VclawRunModule
    return async (argv) => {
      const { result, exit, text } = await withProfileSdkEnvironment(() => module.runVclaw(argv))
      return { state: result.state, exit, data: result.data ?? {}, text }
    }
  })()
  return defaultRunnerPromise
}

function boundedMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.length > 200 ? `${message.slice(0, 197)}…` : message
}

function firstLine(text: string): string {
  return text.split('\n').map((line) => line.trim()).find((line) => line.length > 0) ?? ''
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key]
  return typeof value === 'string' ? value.trim() : ''
}

function roomRowKey(record: Record<string, unknown>): string | null {
  const owner = stringField(record, 'owner')
  const name = stringField(record, 'name')
  if (!owner || !name) return null
  return `${owner}/${name}`
}

/** Heartbeat half of presence, read from the bundle's folded `names --json` rows. */
function heartbeatMap(members: readonly Record<string, unknown>[], nowMs: number): Map<string, { ts: number }> {
  const map = new Map<string, { ts: number }>()
  for (const row of members) {
    const key = roomRowKey(row)
    if (key === null) continue
    let ts: number | undefined
    if (typeof row.lastSeenMs === 'number' && Number.isFinite(row.lastSeenMs)) {
      ts = row.lastSeenMs
    } else if (typeof row.lastSeenMinute === 'number' && Number.isFinite(row.lastSeenMinute) && row.lastSeenMinute >= 0) {
      ts = nowMs - row.lastSeenMinute * 60_000
    } else if (typeof row.lastSeenAt === 'string') {
      const parsed = Date.parse(row.lastSeenAt)
      if (Number.isFinite(parsed)) ts = parsed
    }
    if (ts !== undefined) map.set(key, { ts })
  }
  return map
}

function nodeIdOf(row: Record<string, unknown>): string | undefined {
  const candidate = stringField(row, 'nodeId') || stringField(row, 'node_id')
  return candidate || undefined
}

function roomPeer(
  row: Record<string, unknown>,
  verdicts: ReadonlyMap<string, PresenceVerdict>,
): VclawRosterPeer | null {
  const key = roomRowKey(row)
  if (key === null) return null
  const name = stringField(row, 'name')
  const nodeId = nodeIdOf(row)
  const verdict = verdicts.get(key)
  const kind = row.kind === 'human' || row.kind === 'agent' ? row.kind : 'agent'
  return {
    key,
    handle: name,
    displayName: name,
    kind,
    presence: verdict?.presence ?? 'unknown',
    lastSeenMs: verdict?.lastSeenMs ?? null,
    claimedOnly: nodeId === undefined,
    source: 'room-roster-kv',
    ...(nodeId === undefined ? {} : { nodeId }),
  }
}

/**
 * Resolves a renderer intent key against one snapshot. A resolved peer is
 * addressed by `nodeId`; unresolved rows are addressed by their raw `key`
 * (`owner/name` or a sender-asserted claim) so the executor can report
 * `unresolved_identity` instead of `unknown_peer`. Unknown keys stay unknown —
 * the lookup never fuzzy-matches a display handle.
 */
export function findRosterPeer(
  peers: readonly VclawRosterPeer[],
  peerId: string,
): VclawRosterPeer | undefined {
  const id = peerId.trim()
  if (id === '') return undefined
  return peers.find((peer) => peer.nodeId === id || peer.key === id)
}

/** A claimed-row resolution may never stall a snapshot (R10 wiring). */
const IDENTITY_RESOLVE_TIMEOUT_MS = 2_000

/** A consent read may never stall a snapshot either (D-1 wiring). */
const CONSENT_READ_TIMEOUT_MS = 3_000

/**
 * One row's consent verdict, raced against the 3 s bound. A hanging endpoint,
 * a throw, or the timeout all fold to null (attempted-and-failed) — compute()
 * must always complete.
 */
async function readPeerConsent(
  reader: { read(peerNodeId: string): Promise<ConsentReading | null> },
  nodeId: string,
): Promise<ConsentReading | null> {
  try {
    return await Promise.race([
      Promise.resolve(reader.read(nodeId)),
      new Promise<null>((resolve) => {
        const timer = setTimeout(() => resolve(null), CONSENT_READ_TIMEOUT_MS)
        timer.unref?.()
      }),
    ])
  } catch {
    return null
  }
}

/** Splits an `owner/name` intent key; bare (slash-free) sender claims are unresolvable. */
function splitOwnerName(key: string): [string, string] | null {
  const parts = key.split('/')
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null
  return [parts[0], parts[1]]
}

/**
 * One claimed row → `nodeId` or null. The 2 s `Promise.race` bounds a hanging
 * endpoint, and a throwing resolver folds to null exactly like any negative —
 * compute() must always complete.
 */
async function resolveClaimedPeer(resolver: IdentityResolver, peer: VclawRosterPeer): Promise<string | null> {
  const identity = splitOwnerName(peer.key)
  if (identity === null) return null
  const [owner, name] = identity
  try {
    return await Promise.race([
      Promise.resolve(resolver.resolve(owner, name)),
      new Promise<null>((resolve) => {
        const timer = setTimeout(() => resolve(null), IDENTITY_RESOLVE_TIMEOUT_MS)
        timer.unref?.()
      }),
    ])
  } catch {
    return null
  }
}

export class VclawRosterService {
  private readonly enabled: boolean
  private readonly room: string | undefined
  private readonly isSessionOpen: () => boolean
  private readonly inboxSnapshot: (() => VclawInboxSnapshot | undefined) | undefined
  private readonly agentCards: (() => ReadonlyMap<string, { ts: number }> | undefined) | undefined
  private readonly hbLive: (() => ReadonlyMap<string, { ts: number }>) | undefined
  private readonly identityResolver: IdentityResolver | undefined
  private readonly consentReader: { read(peerNodeId: string): Promise<ConsentReading | null> } | undefined
  private readonly runner: VclawRosterRunner | undefined
  private readonly now: () => number
  private readonly pollIntervalMs: number
  private readonly onChange: ((snapshot: VclawRosterSnapshot) => void) | undefined
  private readonly listeners = new Set<(snapshot: VclawRosterSnapshot) => void>()
  private snapshotValue: VclawRosterSnapshot
  private started = false
  private timer: NodeJS.Timeout | undefined
  private inFlight: Promise<VclawRosterSnapshot> | null = null
  private hasPublished = false
  /**
   * Source rows from the last successful compute, so a presence tick can
   * recompute presence without re-running any verb. `names` keeps the raw
   * poll result (the fold, incl. the hbLive merge, reruns over it); `peers`
   * keeps the already-parsed directory rows; `spool` keeps the degraded note.
   */
  private lastSource:
    | { kind: 'names'; result: VclawRosterRunResult; room: string }
    | { kind: 'peers'; peers: VclawRosterPeer[] }
    | { kind: 'spool'; degraded: string }
    | null = null

  constructor(options: VclawRosterServiceOptions) {
    this.enabled = options.enabled
    this.room = options.room?.trim() || undefined
    this.isSessionOpen = options.isSessionOpen
    this.inboxSnapshot = options.inboxSnapshot
    this.agentCards = options.agentCards
    this.hbLive = options.hbLive
    this.identityResolver = options.identityResolver
    this.consentReader = options.consentReader
    this.runner = options.runner
    this.now = options.now ?? (() => Date.now())
    this.pollIntervalMs = options.pollIntervalMs ?? ROSTER_POLL_INTERVAL_MS
    this.onChange = options.onChange
    this.snapshotValue = options.enabled
      ? { source: 'room-roster-kv', observedAt: new Date(this.now()).toISOString(), degraded: 'roster not polled yet', peers: [] }
      : disabledRosterSnapshot(this.now())
  }

  async start(): Promise<void> {
    if (!this.enabled || this.started) return
    this.started = true
    // The tick is a no-op while no session is open: `compute()` never reaches
    // the runner then, so a closed desktop opens no connection at any interval.
    this.timer = setInterval(() => {
      void this.refresh()
    }, this.pollIntervalMs)
    this.timer.unref?.()
    await this.refresh(true)
  }

  stop(): void {
    this.started = false
    clearInterval(this.timer)
    this.timer = undefined
  }

  snapshot(): VclawRosterSnapshot {
    return this.snapshotValue
  }

  /**
   * Presence-publisher seam (ARC R6): the publisher calls this right after it
   * flushes new readings into `hbLive` (rate-limited to a few seconds on its
   * side), so presence verdicts move between the 60 s room polls without
   * touching that poll cadence. Fire-safe and change-detected: a tick with no
   * difference publishes nothing, and the 60 s poll path is unchanged.
   */
  refreshFromPresence(): void {
    if (!this.enabled || !this.started) return
    void this.recomputeFromCachedSource().catch(() => {})
  }

  /**
   * Presence tick without verbs: rebuilds the snapshot from the cached source
   * rows and republishes only if the derived content actually changed. With no
   * cache yet (tick before the first poll completed) it falls back to a full
   * compute, exactly as the poll path would.
   */
  private async recomputeFromCachedSource(): Promise<void> {
    const cached = this.lastSource
    if (cached === null) {
      await this.computeAndPublish(false)
      return
    }
    const nowMs = this.now()
    const next =
      cached.kind === 'names'
        ? this.snapshotFromNames(cached.result, cached.room, nowMs)
        : cached.kind === 'peers'
          ? { source: 'peer-cache' as const, observedAt: new Date(nowMs).toISOString(), peers: cached.peers }
          : this.spoolSnapshot(nowMs, cached.degraded)
    // Same R10 fold as compute(): the rebuild must not un-resolve identities.
    // Same D-1 fold: consent verdicts re-attach on the presence tick.
    const resolved = await this.withConsentVerdicts(await this.withResolvedIdentities(next))
    // Identical rows + identical hbLive ⇒ identical content ⇒ no publish.
    // (observedAt moves every rebuild, so content — not JSON — is compared.)
    if (this.hasPublished && this.snapshotContentMatches(resolved)) return
    this.publish(resolved, false)
  }

  /** Change detection on derived content only; `observedAt` is ignored. */
  private snapshotContentMatches(next: VclawRosterSnapshot): boolean {
    const current = this.snapshotValue
    return (
      next.source === current.source &&
      next.roomId === current.roomId &&
      next.degraded === current.degraded &&
      JSON.stringify(next.peers) === JSON.stringify(current.peers)
    )
  }

  /** The executor's read-only peer lookup (see `findRosterPeer`). */
  findPeer(peerId: string): VclawRosterPeer | undefined {
    return findRosterPeer(this.snapshotValue.peers, peerId)
  }

  /** Fan-out for the IPC layer; returns an unsubscribe. */
  onSnapshot(listener: (snapshot: VclawRosterSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Polls (subject to the flag/session/room gates) and publishes when anything changed. */
  refresh(force = false): Promise<VclawRosterSnapshot> {
    if (this.inFlight !== null) return this.inFlight
    this.inFlight = this.computeAndPublish(force).finally(() => {
      this.inFlight = null
    })
    return this.inFlight
  }

  private async computeAndPublish(force: boolean): Promise<VclawRosterSnapshot> {
    const next = await this.compute()
    this.publish(next, force)
    return next
  }

  private publish(next: VclawRosterSnapshot, force: boolean): void {
    const changed = force || !this.hasPublished || JSON.stringify(next) !== JSON.stringify(this.snapshotValue)
    this.snapshotValue = next
    // Flag-off is silent by construction: no onChange, no listener, ever.
    if (this.enabled && changed) {
      this.hasPublished = true
      this.onChange?.(next)
      for (const listener of [...this.listeners]) listener(next)
    }
  }

  private async compute(): Promise<VclawRosterSnapshot> {
    const nowMs = this.now()
    if (!this.enabled) return disabledRosterSnapshot(nowMs)
    const snapshot =
      this.room !== undefined
        ? this.isSessionOpen()
          ? await this.pollRoom(nowMs, this.room)
          : this.spoolSnapshot(nowMs, 'no harness session is open — room roster not polled')
        : await this.peersSnapshot(nowMs)
    // R10 fold: claimed rows resolve to nodeIds here and in the presence-tick
    // rebuild below, so a resolved identity never flaps back to a bare claim.
    // D-1 fold: rows with a nodeId gain their consent verdict (reader-gated).
    return this.withConsentVerdicts(await this.withResolvedIdentities(snapshot))
  }

  /**
   * R10 identity fold: for every claimed-only row, ask the injected resolver
   * whether `owner/name` maps to a fabric node. A non-null verdict sets
   * `nodeId` and clears `claimedOnly`; an absent resolver, a disabled
   * resolver, a timeout, a throw, or a null verdict all leave the row honestly
   * `claimedOnly`. Rows with an unresolvable key (a bare sender claim with no
   * `owner/name` split) are skipped without a call.
   */
  private async withResolvedIdentities(snapshot: VclawRosterSnapshot): Promise<VclawRosterSnapshot> {
    const resolver = this.identityResolver
    if (resolver === undefined) return snapshot
    const targets = snapshot.peers.filter((peer) => peer.claimedOnly)
    if (targets.length === 0) return snapshot
    const verdicts = await Promise.all(targets.map((peer) => resolveClaimedPeer(resolver, peer)))
    const byKey = new Map<string, string>()
    for (const [index, verdict] of verdicts.entries()) {
      if (verdict !== null) byKey.set(targets[index].key, verdict)
    }
    if (byKey.size === 0) return snapshot
    return {
      ...snapshot,
      peers: snapshot.peers.map((peer) => {
        if (!peer.claimedOnly) return peer
        const nodeId = byKey.get(peer.key)
        return nodeId === undefined ? peer : { ...peer, claimedOnly: false, nodeId }
      }),
    }
  }

  /**
   * D-1 consent fold: for every row WITH a `nodeId` (resolved or
   * room-supplied), race the injected reader against the 3 s bound and attach
   * `consentVerdict`. A non-null verdict is the registry state; null is an
   * ATTEMPTED read that failed (timeout/throw/network) and is carried as
   * `consentVerdict: null` so the bridge maps it to 'unavailable' — a failed
   * read must never masquerade as a healthy 'none'. An absent reader returns
   * the snapshot untouched (no fields anywhere), rows without a `nodeId` never
   * get the fields, and `consentDirection` is attached only when the reading
   * carries one (the endpoint never gets an invented direction).
   */
  private async withConsentVerdicts(snapshot: VclawRosterSnapshot): Promise<VclawRosterSnapshot> {
    const reader = this.consentReader
    if (reader === undefined) return snapshot
    const targets = snapshot.peers.filter((peer) => peer.nodeId !== undefined)
    if (targets.length === 0) return snapshot
    const readings = await Promise.all(targets.map((peer) => readPeerConsent(reader, peer.nodeId as string)))
    const byNodeId = new Map<string, ConsentReading | null>()
    for (const [index, reading] of readings.entries()) byNodeId.set(targets[index].nodeId as string, reading)
    return {
      ...snapshot,
      peers: snapshot.peers.map((peer) => {
        if (peer.nodeId === undefined) return peer
        const reading = byNodeId.get(peer.nodeId)
        if (reading === undefined) return peer
        if (reading === null) return { ...peer, consentVerdict: null }
        return reading.direction === undefined
          ? { ...peer, consentVerdict: reading.verdict }
          : { ...peer, consentVerdict: reading.verdict, consentDirection: reading.direction }
      }),
    }
  }

  /**
   * Roomless fallback (ruling 2026-11-30, precedence 2): `peers --tier all` is
   * a cached, read-only directory read, so it runs without the human session.
   * Empty or failed ⇒ precedence 3, the spool-claim fallback; a failure
   * replaces the degraded note with the precise reason.
   */
  private async peersSnapshot(nowMs: number): Promise<VclawRosterSnapshot> {
    const spoolDegraded = this.isSessionOpen()
      ? NO_JOINED_ROOM_DEGRADED
      : 'no harness session is open — room roster not polled'
    let runner: VclawRosterRunner
    try {
      runner = this.runner ?? await loadDefaultRunner()
    } catch (error) {
      return this.spoolSnapshot(nowMs, `peers poll failed: ${boundedMessage(error)}`)
    }
    let result: VclawRosterRunResult
    try {
      result = await runner(['peers', '--tier', 'all'])
    } catch (error) {
      return this.spoolSnapshot(nowMs, `peers poll failed: ${boundedMessage(error)}`)
    }
    if (result.state === 'unavailable' || result.exit !== 0) {
      const reason = firstLine(result.text) || `exit ${result.exit}`
      return this.spoolSnapshot(nowMs, `peers poll failed: ${boundedMessage(reason)}`)
    }
    const peers = peersFallbackPeers(result.text ?? '')
    if (peers.length === 0) return this.spoolSnapshot(nowMs, spoolDegraded)
    this.lastSource = { kind: 'peers', peers }
    return {
      source: 'peer-cache',
      observedAt: new Date(nowMs).toISOString(),
      peers,
    }
  }

  private spoolSnapshot(nowMs: number, degraded: string): VclawRosterSnapshot {
    this.lastSource = { kind: 'spool', degraded }
    let messages: readonly VclawInboxMessage[] = []
    try {
      messages = this.inboxSnapshot?.()?.messages ?? []
    } catch {
      messages = []
    }
    return {
      source: 'spool-claim',
      observedAt: new Date(nowMs).toISOString(),
      degraded,
      peers: spoolFallbackPeers(messages),
    }
  }

  private degradedRoomSnapshot(nowMs: number, room: string, degraded: string): VclawRosterSnapshot {
    return {
      source: 'room-roster-kv',
      roomId: room,
      observedAt: new Date(nowMs).toISOString(),
      degraded,
      peers: [],
    }
  }

  private async pollRoom(nowMs: number, room: string): Promise<VclawRosterSnapshot> {
    let runner: VclawRosterRunner
    try {
      runner = this.runner ?? await loadDefaultRunner()
    } catch (error) {
      return this.degradedRoomSnapshot(nowMs, room, `room roster unavailable — ${boundedMessage(error)}`)
    }
    let result: VclawRosterRunResult
    try {
      result = await runner(['names', room, '--json'])
    } catch (error) {
      return this.degradedRoomSnapshot(nowMs, room, `room roster poll failed — ${boundedMessage(error)}`)
    }
    return this.snapshotFromNames(result, room, nowMs)
  }

  private snapshotFromNames(result: VclawRosterRunResult, room: string, nowMs: number): VclawRosterSnapshot {
    // Cache the raw poll result: a presence tick reruns the deterministic fold
    // over it (incl. the hbLive merge) without re-running the verb.
    this.lastSource = { kind: 'names', result, room }
    const data = result.data ?? {}
    const note = typeof data.note === 'string' && data.note.trim() ? data.note.trim() : undefined
    if (result.state === 'degraded') {
      return this.degradedRoomSnapshot(nowMs, room, note ?? 'roster-KV unavailable — no fabricated roster')
    }
    if (result.state === 'unavailable' || result.exit !== 0) {
      const reason = firstLine(result.text) || note || `room roster unavailable (exit ${result.exit})`
      return this.degradedRoomSnapshot(nowMs, room, reason)
    }
    if (!Array.isArray(data.members)) {
      return this.degradedRoomSnapshot(nowMs, room, 'roster response carried no member list — no fabricated roster')
    }
    const members = data.members.filter(isRecord)
    let cards: ReadonlyMap<string, { ts: number }> | undefined
    try {
      cards = this.agentCards?.()
    } catch {
      cards = undefined
    }
    const hb = heartbeatMap(members, nowMs)
    const merged = new Map(hb)
    try {
      const live = this.hbLive?.()
      if (live) {
        // Freshest ts wins per key; folded rows that the live map does not
        // know about keep their presence.
        for (const [key, beat] of live) {
          const existing = merged.get(key)
          if (existing === undefined || beat.ts > existing.ts) merged.set(key, beat)
        }
      }
    } catch {
      // A live-map failure must not degrade the folded hb authority.
    }
    const verdicts = derivePresence(cards, merged, nowMs)
    const peers: VclawRosterPeer[] = []
    for (const row of members) {
      const peer = roomPeer(row, verdicts)
      if (peer !== null) peers.push(peer)
    }
    if (members.length > 0 && peers.length === 0) {
      return this.degradedRoomSnapshot(nowMs, room, 'roster response carried no usable member rows — no fabricated roster')
    }
    return {
      source: 'room-roster-kv',
      roomId: room,
      observedAt: new Date(nowMs).toISOString(),
      peers,
    }
  }
}
