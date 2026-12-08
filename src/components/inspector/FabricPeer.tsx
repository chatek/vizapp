import { useEffect, useState, type RefObject } from 'react'
import { Bot, Share2, User } from 'lucide-react'
import type { RosterConsentState } from '@vizmaster/schema'
import {
  publishConsentIntent,
  publishFabricRoster,
  publishShareShowIntent,
  subscribeFabricRoster,
  type FabricRosterEntry,
} from '@/lib/events'
import {
  isResolvedPeerKey,
  relativeLastSeen,
  rosterAvailability,
  rosterCounts,
  ROSTER_COPY,
  type RosterAvailability,
  type RosterCounts,
} from '@/lib/inbox-roster'
import { useFocusTrap } from '../ui'

/**
 * The roster half of the People surface: the `fabric:roster` subscription, the
 * row, the ruled CTA map, and the two-step Share Show preview. Extracted from
 * PeoplePanel so the tab can compose the roster and the VClaw Inbox spool
 * without either section owning the other.
 */

export interface FabricRosterState extends RosterCounts {
  entries: FabricRosterEntry[]
  /** True once a publisher has delivered any snapshot (even an empty one). */
  received: boolean
  availability: RosterAvailability
}

// DEV-only seam for the "no publisher" fixture world: there is no way to
// un-publish through `publishFabricRoster`, so the fixture control resets the
// subscription's local state instead. Production never subscribes.
const devRosterResetListeners = new Set<() => void>()

function subscribeDevRosterReset(listener: () => void): () => void {
  devRosterResetListeners.add(listener)
  return () => { devRosterResetListeners.delete(listener) }
}

function resetFabricRosterForDev(): void {
  if (!import.meta.env.DEV) return
  for (const listener of [...devRosterResetListeners]) listener()
}

/** Live roster model for the panel and the tab-strip badge. */
export function useFabricRoster(): FabricRosterState {
  const [entries, setEntries] = useState<FabricRosterEntry[]>([])
  const [received, setReceived] = useState(false)
  useEffect(() => {
    const unsubscribe = subscribeFabricRoster((next) => {
      setEntries(next)
      setReceived(true)
    })
    const unsubscribeReset = subscribeDevRosterReset(() => {
      setEntries([])
      setReceived(false)
    })
    return () => {
      unsubscribe()
      unsubscribeReset()
    }
  }, [])
  return {
    entries,
    received,
    availability: rosterAvailability(entries, received),
    ...rosterCounts(entries),
  }
}

/** 60 s presence tick (F10): dots and "last seen" ages decay without a data push. */
export function useNow(intervalMs: number = 60_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(id)
  }, [intervalMs])
  return now
}

/** One roster row: dot, display identity, kind, presence/activity, and the ruled CTA. */
export function FabricPeerRow({
  entry,
  showId,
  now,
  disabled,
  selected,
  onToggleSelect,
  onShare,
}: {
  entry: FabricRosterEntry
  showId: string | null
  now: number
  disabled: boolean
  selected: boolean
  onToggleSelect(): void
  onShare(): void
}) {
  const dispatch = (action: 'connect' | 'accept' | 'request') => {
    publishConsentIntent({ peerId: entry.nodeId, action })
  }
  const label = entry.handle !== null ? `@${entry.handle}` : entry.nodeId.slice(0, 8)
  return (
    <li className={`people-row${selected ? ' is-selected' : ''}`}>
      <span className={`people-dot${entry.online ? ' is-live' : ''}`} aria-hidden="true"/>
      {/* Row body: toggles the local read-only detail card. Visual selection
          only — this button never dispatches an intent; the CTA below does. */}
      <button
        type="button"
        className="people-row__main"
        aria-pressed={selected}
        onClick={onToggleSelect}
      >
        <span className="people-row__name">
          {label}
          <span className="people-kind-badge">{entry.kind === 'agent' ? <Bot size={11} strokeWidth={1.75}/> : <User size={11} strokeWidth={1.75}/>}{entry.kind === 'agent' ? 'Bot' : 'User'}</span>
        </span>
        <span className="people-row__context">
          {entry.online ? entry.currentActivity ?? entry.activeSegment ?? '' : `last seen ${relativeLastSeen(entry.lastSeenMs, now)}`}
        </span>
      </button>
      <span className="people-row__action">
        <FabricPeerCta entry={entry} disabled={disabled} showId={showId} onDispatch={dispatch} onShare={onShare}/>
      </span>
    </li>
  )
}

/**
 * The ruled CTA map. Blocked/closed are calm copy with no button; the actionable
 * states are gated by the identity ruling: an unresolved (`owner/name`) key can
 * never dispatch an intent, and Share Show additionally needs a resolved node_id.
 */
export function FabricPeerCta({
  entry,
  disabled,
  showId,
  onDispatch,
  onShare,
}: {
  entry: FabricRosterEntry
  disabled: boolean
  showId: string | null
  onDispatch(action: 'connect' | 'accept' | 'request'): void
  onShare(): void
}) {
  const unresolved = !isResolvedPeerKey(entry.nodeId)
  const gateTitle = unresolved ? ROSTER_COPY.identityPending : undefined

  if (entry.consent === 'blocked') return <span className="people-cta-copy">{ROSTER_COPY.blockedByPeer}</span>
  if (entry.consent === 'closed') return <span className="people-cta-copy">{ROSTER_COPY.notAccepting}</span>
  if (entry.consent === 'mutual') {
    const noShow = showId === null
    return (
      <button
        type="button"
        className="people-cta"
        disabled={disabled || noShow || unresolved}
        title={unresolved ? gateTitle : noShow ? ROSTER_COPY.openShowFirst : undefined}
        onClick={onShare}
      >
        <Share2 size={12} strokeWidth={1.75}/> Share Show
      </button>
    )
  }
  if (entry.consent === 'pending-outgoing') {
    return <button type="button" className="people-cta" disabled title={ROSTER_COPY.waitingForPeer}>Requested</button>
  }
  if (entry.consent === 'pending-incoming') {
    return (
      <button type="button" className="people-cta" disabled={disabled || unresolved} title={gateTitle} onClick={() => onDispatch('accept')}>
        Accept
      </button>
    )
  }
  if (entry.consent === 'pending-curated') {
    return (
      <button type="button" className="people-cta" disabled title={ROSTER_COPY.needsCurator}>
        Request
      </button>
    )
  }
  // 'none' — and fail-closed 'unavailable' keeps its label but disabled.
  return (
    <button
      type="button"
      className="people-cta"
      disabled={disabled || unresolved}
      title={unresolved ? gateTitle : disabled ? ROSTER_COPY.rosterUnavailable : undefined}
      onClick={() => onDispatch('connect')}
    >
      Connect
    </button>
  )
}

/**
 * Two-step share preview (UI_STYLE_GUIDE §5.3): the exact payload — show
 * reference id and recipient — is inspectable before anything dispatches.
 * Send dispatches the typed share intent exactly once and closes; Cancel just
 * closes. Focus-trapped overlay, closes on Esc.
 */
export function SharePreview({
  entry,
  showId,
  onClose,
}: {
  entry: FabricRosterEntry
  showId: string | null
  onClose(): void
}) {
  const overlayRef = useFocusTrap<HTMLElement>(true, onClose)
  const recipient = entry.handle !== null ? `@${entry.handle}` : entry.nodeId.slice(0, 8)
  const send = () => {
    if (showId === null) return // belt and braces: never dispatch a null-showId intent
    publishShareShowIntent({ peerId: entry.nodeId, showId })
    onClose()
  }
  return (
    <div className="people-share-backdrop" ref={overlayRef as RefObject<HTMLDivElement>}>
      <div className="people-share-preview" role="dialog" aria-modal="true" aria-label="Share show preview">
        <h3 className="people-share-preview__title">Share show</h3>
        <p className="people-share-preview__line">
          To <strong>{recipient}</strong>
        </p>
        <p className="people-share-preview__line">
          Show reference: <code>{showId ?? 'none attached'}</code>
        </p>
        <p className="people-share-preview__note">
          The prompt itself is attached by the broker on publication consent — it never leaves the renderer from here.
        </p>
        <div className="people-share-preview__actions">
          <button type="button" className="people-cta" onClick={onClose}>Cancel</button>
          <button type="button" className="people-cta people-cta--primary" onClick={send}>Send</button>
        </div>
      </div>
    </div>
  )
}

/**
 * DEV-only fixture worlds (design doc §2's F2-blocked worlds). They are inline
 * here because the roster publisher does not ship yet; every world publishes
 * through the real typed seam, so the panel renders exactly its shipped markup.
 */
interface RosterFixtureWorld {
  id: string
  label: string
  /** The no-publisher world resets the subscription instead of publishing. */
  reset?: boolean
  entries?(): FabricRosterEntry[]
}

function fixtureEntry(overrides: Partial<FabricRosterEntry>): FabricRosterEntry {
  return {
    nodeId: 'fixture-node',
    key: 'fixture-node',
    handle: 'fixture',
    displayName: 'Fixture',
    kind: 'human',
    presence: 'active',
    online: true,
    lastSeenMs: Date.now(),
    claimedOnly: false,
    source: 'room-roster-kv',
    consent: 'none',
    ...overrides,
  }
}

export const ROSTER_FIXTURE_WORLDS: RosterFixtureWorld[] = import.meta.env.DEV ? [
  { id: 'no-publisher', label: 'no publisher', reset: true },
  { id: 'empty', label: 'empty', entries: () => [] },
  {
    id: 'online-mixed',
    label: 'online·mixed',
    entries: () => [
      fixtureEntry({ nodeId: 'node-alice-0001', handle: 'alice', displayName: 'Alice', consent: 'mutual' }),
      fixtureEntry({ nodeId: 'node-omp-math-1', handle: 'omp-math-1', displayName: 'OMP Math', kind: 'agent', consent: 'mutual', activeSegment: 'pi/omp', currentActivity: 'viewing' }),
      fixtureEntry({ nodeId: 'node-bob-0002', handle: 'bob', displayName: 'Bob', online: false, lastSeenMs: Date.now() - 2 * 3_600_000, consent: 'pending-incoming' }),
      fixtureEntry({ nodeId: 'alice/viz', handle: 'claimed-dana', displayName: 'Dana (claimed)', online: false, lastSeenMs: Date.now() - 86_400_000, consent: 'none' }),
      fixtureEntry({ nodeId: 'node-frank-0003', handle: 'frank', displayName: 'Frank', kind: 'agent', online: false, lastSeenMs: Date.now() - 5 * 86_400_000, consent: 'pending-curated' }),
    ],
  },
  {
    id: 'all-unavailable',
    label: 'all unavailable',
    entries: () => [
      fixtureEntry({ nodeId: 'node-kev-0004', handle: 'kev', displayName: 'Kev', consent: 'unavailable' }),
      fixtureEntry({ nodeId: 'node-eve-0005', handle: 'eve', displayName: 'Eve', consent: 'unavailable' }),
    ],
  },
  {
    id: 'blocked-heavy',
    label: 'blocked',
    entries: () => [
      fixtureEntry({ nodeId: 'node-blocked-0006', handle: 'mallory', displayName: 'Mallory', online: false, lastSeenMs: Date.now() - 3_600_000, consent: 'blocked' }),
      fixtureEntry({ nodeId: 'node-closed-0007', handle: 'eve', displayName: 'Eve', kind: 'agent', online: false, lastSeenMs: Date.now() - 86_400_000, consent: 'closed' }),
      fixtureEntry({ nodeId: 'node-mutual-0008', handle: 'alice', displayName: 'Alice', consent: 'mutual' }),
    ],
  },
] : []

/** DEV-only roster fixture control; the caption owns it in the merged tab. */
export function RosterFixtureBar() {
  const [selected, setSelected] = useState<string | null>(null)
  if (!import.meta.env.DEV) return null
  const apply = (world: RosterFixtureWorld) => {
    setSelected(world.id)
    if (world.reset) resetFabricRosterForDev()
    else publishFabricRoster(world.entries?.() ?? [])
  }
  return (
    <span className="inbox-fixture-bar people-roster-fixtures" role="group" aria-label="Roster fixtures (dev only)">
      <span className="inbox-fixture-bar__label">roster</span>
      {ROSTER_FIXTURE_WORLDS.map((world) => (
        <button type="button" key={world.id} className={selected === world.id ? 'is-active' : ''} aria-pressed={selected === world.id} onClick={() => apply(world)}>
          {world.label}
        </button>
      ))}
    </span>
  )
}

export type { RosterConsentState, FabricRosterEntry }
