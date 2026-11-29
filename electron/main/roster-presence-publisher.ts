import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { vclawHumanStorePath } from './vclaw-sdk-root'

/**
 * Roster presence publisher (People §7.3 probe hook, S1 — 2026-11-30).
 *
 * Opt-in (`VIZMASTER_ROSTER_PUBLISH=1`) publisher of this desktop's heartbeat
 * onto the ARC mesh through `@vclawhub/agent/arc`'s `createArcClient`
 * (publishPresence: true). SDK citation (commit+digest, never the version
 * string — both revisions self-report 2.5.0): agent-sdk@0378869, bundle
 * assets/extensions/vclaw-agent.js SHA-256 bcf24c5d1b0d6ee1d9d5d39ba3771c70
 * 041a77b914dd50d35c3e332bb031074b (vendor/vclawhub-agent-2.5.0.md:41).
 * FAIL-CLOSED: with the flag off, or when the human
 * store carries no usable session, the publisher is INERT — constructed, never
 * connecting, never publishing (mirrors roster-service.ts's flag-off posture).
 * Every SDK call is wrapped: a dead mesh logs and leaves the publisher inert
 * rather than crashing the app.
 *
 * Credential material (natsJwt / nkeySeed) is NEVER logged or returned; only
 * `hbLive()` timestamps cross this module's surface.
 */

export const PUBLISH_FLAG = 'VIZMASTER_ROSTER_PUBLISH'
/** The client beats every 30 s (arc client HB_INTERVAL_MS); we mirror the constant for payload/derived values. */
export const HB_INTERVAL_S = 30
/** Bundle defaults — mirrored locally, never imported from the bundle internals. */
export const DEFAULT_MESH_URL = 'nats://127.0.0.1:14222'
export const DEFAULT_HOST_NS = 'omp'
export const DEFAULT_FABRIC = 'local'
/** Own-beat tracking cadence: the arc client beats immediately at start, then every HB_INTERVAL_S. */
export const OWN_BEAT_INTERVAL_MS = HB_INTERVAL_S * 1000
/** Human-store re-read cadence (adopt a re-minted natsJwt). */
export const STORE_REREAD_MS = 60_000

export function publishEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[PUBLISH_FLAG] === '1'
}

/**
 * The heartbeat subject the arc client publishes when `publishPresence` is on
 * (arc subjects.ts `hbSubjectWith`; verified against dist/arc/index.js:3924).
 */
export function hbSubject(agentParticle: string, owner: string, name: string): string {
  return `agents.hb.${agentParticle}.${owner}.${name}`
}

/**
 * The heartbeat payload shape the arc client publishes (dist/arc/index.js
 * startHeartbeats): `{agent, owner, instance_id?, ts, interval_s, session?}`.
 * Pure — no clock, no network.
 */
export function heartbeatPayload(input: {
  agentParticle: string
  owner: string
  sessionId?: string
  tsIso?: string
  intervalS?: number
}): Record<string, unknown> {
  const { agentParticle, owner, sessionId, tsIso, intervalS = HB_INTERVAL_S } = input
  return {
    agent: agentParticle,
    owner,
    ...(sessionId ? { instance_id: sessionId } : {}),
    ts: tsIso ?? new Date().toISOString(),
    interval_s: intervalS,
    ...(sessionId ? { session: sessionId } : {}),
  }
}

/** Mirror of the bundle's sanitizeHumanNamePart (vclaw-agent.js:34260-34272). */
export function sanitizeHumanNamePart(value: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
  return cleaned.length > 0 ? cleaned : 'human'
}

/** Identity fields this publisher needs from the human store. */
export interface HumanIdentity {
  owner: string
  name: string
  natsJwt: string
  nkeySeed: string
}

/**
 * Mirror of the bundle's version-gated human-store parse
 * (vclaw-agent.js:30246-30253) narrowed to what a presence identity needs:
 * `segment` (fallback 'personal'), human `name` = sanitized email local part +
 * '-h' (bundle humanIdentity :34269-34272), the session `natsJwt`, and the
 * device `nkeySeed` (`device.seed`, the pairing the bundle's openRoomClient
 * passes as `credentials.nkeySeed`). Older-parse, missing session, or missing
 * natsJwt ⇒ null (inert). Never includes more than the fields above.
 */
export function humanIdentityFromStore(value: unknown): HumanIdentity | null {
  if (typeof value !== 'object' || value === null) return null
  const root = value as Record<string, unknown>
  if (root.version !== 1) return null
  if (typeof root.device !== 'object' || root.device === null) return null
  const device = root.device as Record<string, unknown>
  if (typeof device.nkeyPublic !== 'string' || typeof device.seed !== 'string') return null
  if (typeof root.session !== 'object' || root.session === null) return null
  const row = root.session as Record<string, unknown>
  // Same required session fields as the bundle's parse: without them the row
  // predates the current schema (older-parse ⇒ inert).
  if (
    typeof row.humanUuid !== 'string'
    || typeof row.email !== 'string'
    || typeof row.idToken !== 'string'
    || typeof row.idTokenExpiresAt !== 'number'
  ) {
    return null
  }
  const natsJwt = typeof row.natsJwt === 'string' ? row.natsJwt.trim() : ''
  if (natsJwt.length === 0) return null
  const segment = typeof row.segment === 'string' && row.segment.trim().length > 0
    ? row.segment.trim()
    : 'personal'
  const localPart = row.email.split('@')[0] ?? ''
  return {
    owner: segment,
    name: `${sanitizeHumanNamePart(localPart)}-h`,
    natsJwt,
    nkeySeed: device.seed,
  }
}

type ArcClientLike = {
  configure(input: { rooms?: string[]; peers?: string[] }): void
  start(): Promise<void>
  stop(): Promise<void>
  presence(): ReadonlyArray<{ owner: string; name: string; lastSeenMs: number }>
  connectionState(): string
}

type ArcModule = {
  createArcClient(options: {
    identity: { owner: string; name: string; sessionId: string }
    credentials: { jwt: string; nkeySeed?: string }
    url: string
    membership: { ns: string; fabric: string }
    publishPresence: boolean
    agentParticle: string
  }): ArcClientLike
}

export interface RosterPresencePublisherOptions {
  publishEnabled: boolean
  rosterEnabled: boolean
  /** The pinned agent-sdk root (vclawSdkRootDirectory()); null = legacy layout. */
  sdkRoot: string | null
  /** Called after each own-beat flush so the roster service can refresh presence between polls. */
  onBeat?: () => void
  log?: (message: string) => void
}

/**
 * Own beat + live map. Keys are `owner.name` (dot-joined, matching the arc
 * client's presenceMap keys). The arc client self-skips its own heartbeats in
 * `onHeartbeat` (dist/arc/index.js onHeartbeat), so the map alone never shows
 * this desktop — the publisher merges its own local beat timestamp. Empty
 * until connected.
 */
export function hbLiveFrom(
  presence: ReadonlyArray<{ owner: string; name: string; lastSeenMs: number }>,
  own: { key: string; ts: number } | null,
): ReadonlyMap<string, { ts: number }> {
  const map = new Map<string, { ts: number }>()
  for (const entry of presence) {
    if (Number.isFinite(entry.lastSeenMs)) map.set(`${entry.owner}.${entry.name}`, { ts: entry.lastSeenMs })
  }
  if (own && Number.isFinite(own.ts)) map.set(own.key, { ts: own.ts })
  return map
}

export class RosterPresencePublisher {
  private readonly enabled: boolean
  private readonly log: (message: string) => void
  private readonly sdkRoot: string | null
  private readonly onBeat: (() => void) | undefined
  private started = false
  private stopped = false
  private client: ArcClientLike | null = null
  private identity: HumanIdentity | null = null
  private sessionId: string | null = null
  private lastOwnBeatMs = 0
  private ownBeatTimer: NodeJS.Timeout | null = null
  private storeTimer: NodeJS.Timeout | null = null
  private adoptedJwt: string | null = null

  constructor(options: RosterPresencePublisherOptions) {
    // Inert unless BOTH publish and the roster read path are enabled: publish
    // implies read (the live map needs the same fabric visibility).
    this.enabled = options.publishEnabled && options.rosterEnabled
    this.sdkRoot = options.sdkRoot
    this.onBeat = options.onBeat
    this.log = options.log ?? ((message) => console.error(`[roster-presence] ${message}`))
  }

  get isEnabled(): boolean {
    return this.enabled
  }

  /** Live presence map: the client's presence entries PLUS this desktop's own beat. Empty until connected. */
  hbLive(): ReadonlyMap<string, { ts: number }> {
    if (!this.client || !this.identity) return new Map()
    let presence: ReadonlyArray<{ owner: string; name: string; lastSeenMs: number }> = []
    try {
      presence = this.client.presence()
    } catch (error) {
      this.log(`presence read failed; reporting empty map: ${boundedMessage(error)}`)
    }
    const own = this.client.connectionState() === 'connected' && this.lastOwnBeatMs > 0
      ? { key: `${this.identity.owner}.${this.identity.name}`, ts: this.lastOwnBeatMs }
      : null
    return hbLiveFrom(presence, own)
  }

  async start(): Promise<void> {
    if (this.started || this.stopped || !this.enabled) return
    this.started = true
    await this.launch('start')
    if (!this.stopped) {
      this.storeTimer = setInterval(() => void this.reReadStore(), STORE_REREAD_MS)
      this.storeTimer.unref?.()
    }
  }

  async stop(): Promise<void> {
    this.stopped = true
    if (this.ownBeatTimer) { clearInterval(this.ownBeatTimer); this.ownBeatTimer = null }
    if (this.storeTimer) { clearInterval(this.storeTimer); this.storeTimer = null }
    const client = this.client
    this.client = null
    this.identity = null
    this.sessionId = null
    this.lastOwnBeatMs = 0
    if (!client) return
    try {
      await client.stop() // single drain
    } catch (error) {
      this.log(`arc client stop failed during shutdown: ${boundedMessage(error)}`)
    }
  }

  private async launch(phase: string): Promise<void> {
    try {
      const identity = await this.readIdentity()
      if (!identity) return // inert: one precise log already emitted
      const changedJwt = this.adoptedJwt !== null && this.adoptedJwt !== identity.natsJwt
      this.identity = identity
      this.adoptedJwt = identity.natsJwt
      if (this.client) {
        if (!changedJwt) return // same session; current client stays
        await this.swapClient() // re-minted jwt: stop + NEW instance (the arc client has no reconnect path)
        return
      }
      await this.startClient(identity, phase)
    } catch (error) {
      this.log(`presence publish ${phase} failed; staying inert: ${boundedMessage(error)}`)
    }
  }

  /**
   * One store read + parse. Every failure is a single precise log line and an
   * inert publisher — never a throw out of start() (fail-safe ladder).
   */
  private async readIdentity(): Promise<HumanIdentity | null> {
    // Same fallback ladder as the CLI: member profile root first
    // (~/.<profile>/config/human.json), then the generic app's legacy root
    // (~/.config/vclaw/human.json) — the operator's live session lives on
    // whichever root the SDK settled on (measured 2026-11-30: the approved
    // session is on the LEGACY root while the member root is absent).
    const home = homedir()
    const candidates = [vclawHumanStorePath(homedir()), join(home, '.config', 'vclaw', 'human.json')]
    const problems: string[] = []
    for (const candidate of candidates) {
      let raw: string
      try {
        raw = await readFile(candidate, 'utf8')
      } catch {
        problems.push(`${candidate}: absent`)
        continue // try the next root
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        problems.push(`${candidate}: not valid JSON`)
        continue
      }
      const identity = humanIdentityFromStore(parsed)
      if (identity) return identity
      // The store exists but carries no usable session (no natsJwt) — keep the
      // precise reason and FALL THROUGH to the next root instead of stopping.
      problems.push(`${candidate}: no usable session (older parse or missing natsJwt)`)
    }
    this.log(`no usable human store — presence publish stays inert (${problems.join('; ')})`)
    return null
  }

  private async startClient(identity: HumanIdentity, phase: string): Promise<void> {
    // DYNAMIC IMPORT IS REQUIRED (measured rule of roster-service.ts:278 /
    // fabric-intents.ts:108): the vendored @vclawhub/agent lives inside app.asar
    // and its ./arc subpath only resolves through the package's exports map at
    // runtime; a static specifier cannot name the dist sibling, and importing
    // at module init would pull the nats transports even when publish is off
    // (fail-closed lazy load).
    const entryUrl = import.meta.resolve('@vclawhub/agent/arc')
    const arc = await import(entryUrl) as unknown as ArcModule
    const meshUrl = process.env.SYNADIA_LOCAL_NATS_URL?.trim() || DEFAULT_MESH_URL
    const ns = process.env.SYNADIA_HOST_NS?.trim() || DEFAULT_HOST_NS
    const fabric = process.env.SYNADIA_FABRIC?.trim() || DEFAULT_FABRIC
    this.sessionId = randomUUID()
    const client = arc.createArcClient({
      identity: { owner: identity.owner, name: identity.name, sessionId: this.sessionId },
      credentials: { jwt: identity.natsJwt, nkeySeed: identity.nkeySeed },
      url: meshUrl,
      membership: { ns, fabric },
      publishPresence: true,
      agentParticle: 'vizmaster',
    })
    client.configure({ rooms: [] })
    await client.start()
    this.client = client
    // The client beats immediately, then every 30 s; mirror that clock locally
    // for the own-beat merge (the client's own beats never appear in its map).
    this.lastOwnBeatMs = Date.now()
    this.ownBeatTimer = setInterval(() => { this.lastOwnBeatMs = Date.now(); this.onBeat?.() }, OWN_BEAT_INTERVAL_MS)
    this.ownBeatTimer.unref?.()
    this.onBeat?.()
    this.log(`presence publishing as ${hbSubject('vizmaster', identity.owner, identity.name)} via ${meshUrl}`)
    void phase
  }

  private async swapClient(): Promise<void> {
    const old = this.client
    this.client = null
    const identity = this.identity
    if (identity) await this.startClient(identity, 're-adopt')
    if (old) {
      try {
        await old.stop()
      } catch (error) {
        this.log(`previous arc client stop failed: ${boundedMessage(error)}`)
      }
    }
  }

  /** 60 s human-store re-read: adopt a re-minted natsJwt by restarting the client. */
  private async reReadStore(): Promise<void> {
    await this.launch('store re-read')
  }
}

function boundedMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.length > 200 ? `${message.slice(0, 197)}…` : message
}
