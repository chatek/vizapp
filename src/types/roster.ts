/**
 * Typed VClaw roster projection (People surface contract §1). Main derives the
 * snapshot ONCE; the renderer consumes it through `window.prime.roster` and the
 * existing `fabric:roster` / `fabric:presence` seams. No secrets, NKeys, or raw
 * routing subjects ever appear here.
 *
 * Identity rule (ruling 3): `nodeId` is the only consent/share key. Until the
 * R10 resolver lands, room rows carry `key = owner/name` and `claimedOnly: true`
 * with no `nodeId`, so no consent intent may fire on them; spool-derived rows
 * are sender-asserted claims and always `claimedOnly`.
 */
export interface VclawRosterPeer {
  /** `${owner}/${name}` today; `node_id` when the R10 resolver lands. */
  key: string
  /** Display-only, never an edge or intent key. */
  handle: string | null
  displayName: string
  kind: 'human' | 'agent'
  /** Bundle vocabulary; 'unknown' for spool-only rows and expired presence. */
  presence: 'active' | 'recent' | 'stale' | 'unknown'
  /** Epoch ms of the last observed heartbeat, null when none was observed. */
  lastSeenMs: number | null
  /** Spool-derived rows: sender-asserted identity, rendered as a claim. */
  claimedOnly: boolean
  source: 'room-roster-kv' | 'spool-claim' | 'srv-info' | 'peer-cache'
  /** Present only when identity resolution succeeded (never a display handle). */
  nodeId?: string
  /**
   * Consent-READ fold (D-1): the registry verdict for this peer's edge, present
   * only when the consent reader is wired AND the row carries a `nodeId`.
   * `null` means the read was ATTEMPTED and FAILED — never a healthy verdict —
   * so the UI maps it to 'unavailable'; absent field = reader off (today's
   * forced-'none' behavior, byte-identical).
   */
  consentVerdict?: 'allowed' | 'blocked' | 'closed' | 'mutual-required' | 'curated-required' | 'absent' | null
  /**
   * G2 direction of a pending edge, whenever the consent read supplies one:
   * `incoming` = peer→viewer (Accept), `outgoing` = viewer→peer (Requested).
   * Absent when the endpoint gave no direction — never invented.
   */
  consentDirection?: 'incoming' | 'outgoing'
}

export interface VclawRosterSnapshot {
  source: VclawRosterPeer['source']
  roomId?: string
  observedAt: string
  /** The honest note when roster-KV (or the poll) is unavailable — never fabricated rows. */
  degraded?: string
  peers: VclawRosterPeer[]
}

/** The preload surface: `window.prime.roster.{read,refresh,onChanged}`. */
export interface VclawRosterApi {
  read(): Promise<VclawRosterSnapshot>
  refresh(): Promise<VclawRosterSnapshot>
  onChanged(callback: (snapshot: VclawRosterSnapshot) => void): () => void
}

/**
 * The preload object is typed as `PrimeWorkApi`; this augmentation adds the
 * roster domain without editing the shared API module (the implementation
 * merges structurally at every import site in `tsconfig.web`/`tsconfig.node`).
 */
declare module './api' {
  interface PrimeWorkApi {
    roster: VclawRosterApi
  }
}
