import { useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import {
  groupRoster,
  ROSTER_COPY,
} from '@/lib/inbox-roster'
import type { RosterConsentState } from '@vizmaster/schema'
import { subscribeConsentIntents, subscribeShareShowIntents, type FabricRosterEntry } from '@/lib/events'
import { useInboxSnapshot } from '@/hooks/useInboxSnapshot'
import { InboxPanel } from './InboxPanel'
import { FabricPeerRow, RosterFixtureBar, SharePreview, useFabricRoster, useNow } from './FabricPeer'
import { PeopleA2uiDetail } from './PeopleA2uiDetail'

/**
 * People — the single VClaw social surface (design doc 2026-11-29 §2). One flex
 * column: the roster section on top (bounded, scrollable) and the VClaw Inbox
 * spool below a 1 px divider. The two data machines are independent; neither
 * gates the other. The only combined state is the signed-out block: no local
 * identity and no roster publisher is one cause, so it gets one message.
 */

/** Live roster count for the tab-strip badge (0 ⇒ badge hidden upstream). */
export function useFabricRosterCount(): number {
  return useFabricRoster().total
}

interface PeoplePanelProps {
  /** Reference id of the show the share preview would send, when one exists. */
  showId?: string | null
}

export function PeoplePanel({ showId }: PeoplePanelProps) {
  const inbox = useInboxSnapshot()
  const roster = useFabricRoster()
  const now = useNow()
  const [sharing, setSharing] = useState<FabricRosterEntry | null>(null)
  // Purely visual: which peer's read-only A2UI detail card is open. Toggling
  // never dispatches an intent.
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  const selected = selectedKey === null ? null : roster.entries.find((entry) => entry.nodeId === selectedKey) ?? null

  // Consolidated signed-out: the spool says there is no local identity AND the
  // roster never published. Both sections would only repeat the same cause.
  if (roster.availability === 'unpublished' && inbox.snapshot?.state === 'unavailable') {
    return (
      <div className="people-panel people-panel--signed-out">
        <p className="people-banner" role="status">
          {ROSTER_COPY.signedOutTitle}
          <br/>
          {ROSTER_COPY.signedOutBody}
          <br/>
          {ROSTER_COPY.signedOutAction}
        </p>
      </div>
    )
  }

  const failClosed = roster.availability === 'unpublished' || roster.availability === 'all-unavailable'
  const emptyCopy = failClosed
    ? ROSTER_COPY.failClosed
    : roster.availability === 'empty'
      ? ROSTER_COPY.liveEmpty
      : null
  const groups = groupRoster(roster.entries)

  return (
    <div className="people-panel">
      <section className="people-roster" aria-label="Online peers">
        <div className="people-caption">
          <span className="people-caption__title">{ROSTER_COPY.who} · {roster.online} online</span>
          <button
            type="button"
            className="people-caption__toggle"
            aria-expanded={!collapsed}
            aria-controls="people-roster-content"
            title={collapsed ? 'Show roster' : 'Collapse roster'}
            onClick={() => setCollapsed((value) => !value)}
          >
            {collapsed ? <ChevronRight size={13} strokeWidth={1.75}/> : <ChevronDown size={13} strokeWidth={1.75}/>}
          </button>
          <RosterFixtureBar/>
        </div>
        {collapsed ? null : (
          <div id="people-roster-content">
            {failClosed ? <p className="people-banner" role="status">{ROSTER_COPY.banner}</p> : null}
            {emptyCopy !== null ? <p className="people-empty">{emptyCopy}</p> : null}
            {roster.availability === 'rows' ? (
              <>
                {groups.online.length > 0 ? (
                  <>
                    <div className="people-group">Online · {groups.onlineCount}</div>
                    <ul className="people-list">
                      {groups.online.map((entry) => (
                        <FabricPeerRow
                          key={entry.nodeId}
                          entry={entry}
                          showId={showId ?? null}
                          now={now}
                          disabled={entry.consent === 'unavailable'}
                          selected={selectedKey === entry.nodeId}
                          onToggleSelect={() => setSelectedKey((key) => (key === entry.nodeId ? null : entry.nodeId))}
                          onShare={() => setSharing(entry)}
                        />
                      ))}
                    </ul>
                  </>
                ) : null}
                {groups.lastSeen.length > 0 ? (
                  <>
                    <div className="people-group">Last seen · {groups.lastSeenCount}</div>
                    <ul className="people-list">
                      {groups.lastSeen.map((entry) => (
                        <FabricPeerRow
                          key={entry.nodeId}
                          entry={entry}
                          showId={showId ?? null}
                          now={now}
                          disabled={entry.consent === 'unavailable'}
                          selected={selectedKey === entry.nodeId}
                          onToggleSelect={() => setSelectedKey((key) => (key === entry.nodeId ? null : entry.nodeId))}
                          onShare={() => setSharing(entry)}
                        />
                      ))}
                    </ul>
                  </>
                ) : null}
              </>
            ) : null}
          </div>
        )}
      </section>
      {collapsed ? null : <PeopleA2uiDetail peer={selected}/>}
      <div className="people-split"/>
      <InboxPanel inbox={inbox}/>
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

// Re-exported so tests (and a future main-plane seam) can subscribe to the
// typed intents next to the projection they answer.
export { subscribeConsentIntents, subscribeShareShowIntents }

export type { RosterConsentState, FabricRosterEntry }
