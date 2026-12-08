import type { RosterConsentState } from '@vizmaster/schema'
import type { FabricRosterEntry } from './events'

/**
 * The pure half of the People surface: grouping, consent rank, counts, and the
 * copy table. The panel and the row components stay dumb; every rule the
 * design doc §2 states is exercised here without a DOM.
 *
 * Presence is advisory (the design doc's F10 rule): rows say "last seen …",
 * never an offline verdict, and never a TTL number.
 */

/**
 * Consent rank per the ruling: actionable rows rise, refusals sink. `unavailable`
 * has no consent verdict of its own — it is a display state that disables the row —
 * so it inherits the neutral rank and keeps its place among normal rows.
 */
export const CONSENT_RANK: Record<RosterConsentState, number> = {
  mutual: 0,
  'pending-incoming': 1,
  none: 2,
  unavailable: 2,
  'pending-outgoing': 3,
  'pending-curated': 4,
  blocked: 5,
  closed: 6,
}

export function consentRank(state: RosterConsentState): number {
  return CONSENT_RANK[state]
}

/** `last seen` copy shared by the row and any other surface. Never "offline"/"away". */
export function relativeLastSeen(lastSeenMs: number | null, now: number = Date.now()): string {
  if (lastSeenMs === null || !Number.isFinite(lastSeenMs)) return 'recently'
  const seconds = Math.round((now - lastSeenMs) / 1000)
  if (seconds < 60) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}

/**
 * Identity gate (ruling answer 3). Room rows are keyed `owner/name` until the R10
 * `node_id` resolver lands; no consent CTA may fire and `Share Show` stays disabled
 * on such a key. Centralised here so every caller agrees on what "resolved" means.
 */
export function isResolvedPeerKey(key: string): boolean {
  return key.length > 0 && !key.includes('/')
}

/** Rank then freshest last-seen then the stable identity key. Null last-seen sinks. */
export function sortRosterEntries(entries: readonly FabricRosterEntry[]): FabricRosterEntry[] {
  return [...entries].sort((a, b) => {
    const rank = consentRank(a.consent) - consentRank(b.consent)
    if (rank !== 0) return rank
    const aSeen = a.lastSeenMs ?? Number.NEGATIVE_INFINITY
    const bSeen = b.lastSeenMs ?? Number.NEGATIVE_INFINITY
    if (aSeen !== bSeen) return bSeen - aSeen
    return a.nodeId.localeCompare(b.nodeId)
  })
}

export interface RosterGroups {
  online: FabricRosterEntry[]
  lastSeen: FabricRosterEntry[]
  onlineCount: number
  lastSeenCount: number
  total: number
}

/** Split into the two rendered groups; each group carries the shared sort. */
export function groupRoster(entries: readonly FabricRosterEntry[]): RosterGroups {
  const sorted = sortRosterEntries(entries)
  const online = sorted.filter((entry) => entry.online)
  const lastSeen = sorted.filter((entry) => !entry.online)
  return { online, lastSeen, onlineCount: online.length, lastSeenCount: lastSeen.length, total: sorted.length }
}

export interface RosterCounts {
  online: number
  lastSeen: number
  total: number
}

export function rosterCounts(entries: readonly FabricRosterEntry[]): RosterCounts {
  const online = entries.filter((entry) => entry.online).length
  return { online, lastSeen: entries.length - online, total: entries.length }
}

/**
 * The banner/empty decision. A roster is fail-closed only when nothing was ever
 * published or every published entry is individually unavailable — one broken
 * entry must not blank the healthy ones (the over-trigger the old panel had).
 */
export type RosterAvailability = 'unpublished' | 'empty' | 'all-unavailable' | 'rows'

export function rosterAvailability(entries: readonly FabricRosterEntry[], received: boolean): RosterAvailability {
  if (!received) return 'unpublished'
  if (entries.length === 0) return 'empty'
  return entries.every((entry) => entry.consent === 'unavailable') ? 'all-unavailable' : 'rows'
}

/**
 * The one copy table. `failClosed`, `liveEmpty` and `signedOutBody` are the three
 * distinct empty states; the signed-out block is one cause, one message.
 */
export const ROSTER_COPY = {
  who: "Who's online",
  banner: 'Roster unavailable — connect /vclaw',
  failClosed: 'Local-only mode — connect /vclaw to see online peers.',
  liveEmpty: 'No one else on this fabric yet.',
  signedOutTitle: "VClaw isn't set up on this host.",
  signedOutBody: 'No local identity, so there is no inbox to read and no roster to show.',
  signedOutAction: 'Run /vclaw in the composer to connect.',
  identityPending: 'waiting for identity resolution',
  rosterUnavailable: 'Roster unavailable — connect /vclaw',
  openShowFirst: 'open a show first',
  waitingForPeer: 'Waiting for this peer to accept',
  needsCurator: 'needs curator approval',
  blockedByPeer: 'Blocked by this peer',
  notAccepting: 'This node is not accepting requests',
} as const
