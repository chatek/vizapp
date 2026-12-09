import { describe, expect, it } from 'vitest'
import type { FabricRosterEntry } from '../../src/lib/events'
import {
  CONSENT_RANK,
  ROSTER_COPY,
  consentRank,
  groupRoster,
  isResolvedPeerKey,
  relativeLastSeen,
  rosterAvailability,
  rosterCounts,
  sortRosterEntries,
} from '../../src/lib/inbox-roster'

const NOW = Date.UTC(2026, 10, 30, 12, 0, 0)

const entry = (overrides: Partial<FabricRosterEntry> = {}): FabricRosterEntry => ({
  nodeId: 'node-alice-0001',
  key: 'node-alice-0001',
  handle: 'alice',
  displayName: 'Alice',
  kind: 'human',
  presence: 'active',
  online: true,
  lastSeenMs: NOW,
  claimedOnly: false,
  source: 'room-roster-kv',
  consent: 'none',
  ...overrides,
})

const FORBIDDEN = /offline|away|ttl/i

describe('inbox roster (pure)', () => {
  it('ranks consent exactly as ruled, actionable rows first and refusals last', () => {
    expect(CONSENT_RANK.mutual).toBe(0)
    expect(CONSENT_RANK['pending-incoming']).toBe(1)
    expect(CONSENT_RANK.none).toBe(2)
    expect(CONSENT_RANK['pending-outgoing']).toBe(3)
    expect(CONSENT_RANK['pending-curated']).toBe(4)
    expect(CONSENT_RANK.blocked).toBe(5)
    expect(CONSENT_RANK.closed).toBe(6)
    expect(consentRank('blocked')).toBe(5)
  })

  it('sorts by rank, then freshest last-seen, then the identity key', () => {
    const sorted = sortRosterEntries([
      entry({ nodeId: 'n-closed', consent: 'closed', lastSeenMs: NOW - 1000 }),
      entry({ nodeId: 'n-blocked', consent: 'blocked', lastSeenMs: NOW - 2000 }),
      entry({ nodeId: 'n-curated', consent: 'pending-curated', lastSeenMs: NOW - 3000 }),
      entry({ nodeId: 'n-outgoing', consent: 'pending-outgoing', lastSeenMs: NOW - 4000 }),
      entry({ nodeId: 'n-none-old', consent: 'none', lastSeenMs: NOW - 9000 }),
      entry({ nodeId: 'n-none-new', consent: 'none', lastSeenMs: NOW - 5000 }),
      entry({ nodeId: 'n-incoming', consent: 'pending-incoming', lastSeenMs: NOW - 6000 }),
      entry({ nodeId: 'n-mutual', consent: 'mutual', lastSeenMs: NOW - 7000 }),
    ])
    expect(sorted.map((item) => item.nodeId)).toEqual([
      'n-mutual',
      'n-incoming',
      'n-none-new',
      'n-none-old',
      'n-outgoing',
      'n-curated',
      'n-blocked',
      'n-closed',
    ])
  })

  it('breaks a rank + last-seen tie by the stable identity key and sinks null last-seen', () => {
    const sorted = sortRosterEntries([
      entry({ nodeId: 'n-zulu', consent: 'none', lastSeenMs: null }),
      entry({ nodeId: 'n-bravo', consent: 'none', lastSeenMs: NOW - 1 }),
      entry({ nodeId: 'n-alpha', consent: 'none', lastSeenMs: NOW - 1 }),
    ])
    expect(sorted.map((item) => item.nodeId)).toEqual(['n-alpha', 'n-bravo', 'n-zulu'])
  })

  it('partitions into Online / Last seen groups with counts, each group sorted', () => {
    const groups = groupRoster([
      entry({ nodeId: 'n-off-1', online: false, consent: 'closed', lastSeenMs: NOW - 10 }),
      entry({ nodeId: 'n-on-2', online: true, consent: 'none', lastSeenMs: NOW - 20 }),
      entry({ nodeId: 'n-off-2', online: false, consent: 'mutual', lastSeenMs: NOW - 30 }),
      entry({ nodeId: 'n-on-1', online: true, consent: 'mutual', lastSeenMs: NOW - 40 }),
    ])
    expect(groups.online.map((item) => item.nodeId)).toEqual(['n-on-1', 'n-on-2'])
    expect(groups.lastSeen.map((item) => item.nodeId)).toEqual(['n-off-2', 'n-off-1'])
    expect(groups.onlineCount).toBe(2)
    expect(groups.lastSeenCount).toBe(2)
    expect(groups.total).toBe(4)
  })

  it('counts online and last-seen rows independently of consent', () => {
    const counts = rosterCounts([
      entry({ nodeId: 'n-1', online: true }),
      entry({ nodeId: 'n-2', online: true }),
      entry({ nodeId: 'n-3', online: false }),
    ])
    expect(counts).toEqual({ online: 2, lastSeen: 1, total: 3 })
  })

  it('renders last-seen copy as just now / Nm / Nh / Nd and never an offline verdict', () => {
    const cases: Array<[number | null, string]> = [
      [NOW, 'just now'],
      [NOW - 30_000, 'just now'],
      [NOW - 5 * 60_000, '5m ago'],
      [NOW - 3 * 3_600_000, '3h ago'],
      [NOW - 2 * 86_400_000, '2d ago'],
      [null, 'recently'],
    ]
    for (const [lastSeenMs, expected] of cases) {
      const copy = relativeLastSeen(lastSeenMs, NOW)
      expect(copy).toBe(expected)
      expect(copy).not.toMatch(FORBIDDEN)
    }
    expect(relativeLastSeen(NOW, NOW)).toBe('just now')
  })

  it('keeps the three empty-state texts distinct', () => {
    const distinct = new Set([ROSTER_COPY.failClosed, ROSTER_COPY.liveEmpty, ROSTER_COPY.signedOutBody])
    expect(distinct.size).toBe(3)
    for (const text of distinct) expect(text).not.toMatch(FORBIDDEN)
    expect(JSON.stringify(ROSTER_COPY)).not.toMatch(FORBIDDEN)
  })

  it('fails closed only when nothing was published or every entry is unavailable', () => {
    expect(rosterAvailability([], false)).toBe('unpublished')
    expect(rosterAvailability([entry({ consent: 'unavailable' })], false)).toBe('unpublished')
    expect(rosterAvailability([], true)).toBe('empty')
    expect(rosterAvailability([entry({ consent: 'unavailable' }), entry({ nodeId: 'n-2', consent: 'unavailable' })], true)).toBe('all-unavailable')
    expect(rosterAvailability([entry({ consent: 'unavailable' }), entry({ nodeId: 'n-2', consent: 'none' })], true)).toBe('rows')
  })

  it('treats room keys (owner/name) and empty keys as unresolved identity', () => {
    expect(isResolvedPeerKey('node-alice-0001')).toBe(true)
    expect(isResolvedPeerKey('NBXC4TENODE')).toBe(true)
    expect(isResolvedPeerKey('alice/viz')).toBe(false)
    expect(isResolvedPeerKey('')).toBe(false)
  })
})
