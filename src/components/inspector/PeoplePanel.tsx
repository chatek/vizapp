import { useEffect, useState, type RefObject } from 'react'
import { Bot, Share2, User } from 'lucide-react'
import {
  publishConsentIntent,
  publishShareShowIntent,
  subscribeConsentIntents,
  subscribeFabricRoster,
  subscribeShareShowIntents,
  type FabricConsentState,
  type FabricRosterEntry,
} from '@/lib/events'
import { useFocusTrap } from '../ui'

/**
 * People tab (F1, review doc §1 ruling). Feature-detected: subscribes to the
 * `fabric:roster` typed projection; with no publisher (F2 BLOCKED upstream)
 * nothing ever arrives and the panel renders the fail-closed state — one calm
 * banner plus the blueprint's empty copy, no invented rows, no fake presence,
 * no fake counts (G5). Every consent state renders exactly its ruled CTA;
 * blocked/closed rows render calm copy with no button at all.
 */

/** Live roster count for the tab-strip badge (0 ⇒ badge hidden upstream). */
export function useFabricRosterCount(): number {
  const [count, setCount] = useState(0)
  useEffect(() => subscribeFabricRoster((entries) => setCount(entries.length)), [])
  return count
}

/** Compact relative time from epoch ms: `2h ago`; anything unparseable is `recently`. */
function relativeLastSeen(lastSeenMs: number | null, now: number = Date.now()): string {
  if (lastSeenMs === null || !Number.isFinite(lastSeenMs)) return 'recently'
  const seconds = Math.round((now - lastSeenMs) / 1000)
  if (seconds < 60) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}

interface PeoplePanelProps {
  /** Reference id of the show the share preview would send, when one exists. */
  showId?: string
}

export function PeoplePanel({ showId }: PeoplePanelProps) {
  const [entries, setEntries] = useState<FabricRosterEntry[]>([])
  const [received, setReceived] = useState(false)
  const [sharing, setSharing] = useState<FabricRosterEntry | null>(null)
  useEffect(
    () =>
      subscribeFabricRoster((next) => {
        setEntries(next)
        setReceived(true)
      }),
    [],
  )

  // Fail-closed: no snapshot has ever arrived ⇒ banner + empty copy, zero CTAs.
  const unavailable = !received || entries.some((entry) => entry.consent === 'unavailable')

  return (
    <div className="people-panel">
      {unavailable ? (
        <p className="people-banner" role="status">
          Roster unavailable — connect /vclaw
        </p>
      ) : null}
      {entries.length === 0 ? (
        <p className="people-empty">Local-only mode — connect /vclaw to see online peers.</p>
      ) : (
        <ul className="people-list">
          {entries.map((entry) => (
            <PeopleRow
              key={entry.nodeId}
              entry={entry}
              showId={showId ?? null}
              disabled={entry.consent === 'unavailable'}
              onShare={() => setSharing(entry)}
            />
          ))}
        </ul>
      )}
      {sharing !== null ? (
        <SharePreview
          entry={sharing}
          showId={showId ?? null}
          onClose={() => setSharing(null)}
        />
      ) : null}
    </div>
  )
}

function PeopleRow({
  entry,
  showId,
  disabled,
  onShare,
}: {
  entry: FabricRosterEntry
  showId: string | null
  disabled: boolean
  onShare(): void
}) {
  const dispatch = (action: 'connect' | 'accept' | 'request') => {
    publishConsentIntent({ peerId: entry.nodeId, action })
  }
  const label = entry.handle !== null ? `@${entry.handle}` : entry.nodeId.slice(0, 8)
  return (
    <li className="people-row">
      <span className={`people-dot${entry.online ? ' is-live' : ''}`} aria-hidden="true"/>
      <span className="people-row__main">
        <span className="people-row__name">
          {label}
          <span className="people-kind-badge">{entry.kind === 'agent' ? <Bot size={11} strokeWidth={1.75}/> : <User size={11} strokeWidth={1.75}/>}{entry.kind === 'agent' ? 'Bot' : 'User'}</span>
        </span>
        <span className="people-row__context">
          {entry.online ? entry.currentActivity ?? entry.activeSegment ?? '' : `last seen ${relativeLastSeen(entry.lastSeenMs)}`}
        </span>
      </span>
      <span className="people-row__action">
        <ConsentCta entry={entry} disabled={disabled} showId={showId} onDispatch={dispatch} onShare={onShare}/>
      </span>
    </li>
  )
}

function ConsentCta({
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
  // blocked / closed: calm copy, deliberately no button — never invent a reason.
  if (entry.consent === 'blocked') return <span className="people-cta-copy">Blocked by this peer</span>
  if (entry.consent === 'closed') return <span className="people-cta-copy">This node is not accepting requests</span>
  if (entry.consent === 'mutual') {
    const noShow = showId === null
    return (
      <button
        type="button"
        className="people-cta"
        disabled={disabled || noShow}
        title={noShow ? 'open a show first' : undefined}
        onClick={onShare}
      >
        <Share2 size={12} strokeWidth={1.75}/> Share Show
      </button>
    )
  }
  if (entry.consent === 'pending_outgoing') {
    return <button type="button" className="people-cta" disabled title="Waiting for this peer to accept">Requested</button>
  }
  if (entry.consent === 'pending_incoming') {
    return (
      <button type="button" className="people-cta" disabled={disabled} onClick={() => onDispatch('accept')}>
        Accept
      </button>
    )
  }
  if (entry.consent === 'pending_curated') {
    return (
      <button type="button" className="people-cta" disabled title="needs curator approval">
        Request
      </button>
    )
  }
  // 'none' — and fail-closed 'unavailable' keeps its label but disabled.
  return (
    <button
      type="button"
      className="people-cta"
      disabled={disabled}
      title={disabled ? 'Roster unavailable — connect /vclaw' : undefined}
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
function SharePreview({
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

// Re-exported so tests (and a future main-plane seam) can subscribe to the
// typed intents next to the projection they answer.
export { subscribeConsentIntents, subscribeShareShowIntents }

export type { FabricConsentState, FabricRosterEntry }
