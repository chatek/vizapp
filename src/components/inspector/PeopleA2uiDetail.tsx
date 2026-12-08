import { useEffect, useMemo, useState, type ComponentType } from 'react'
import type { RosterConsentState } from '@vizmaster/schema'
import type { FabricRosterEntry } from '@/lib/events'
import { relativeLastSeen } from '@/lib/inbox-roster'
import type { A2uiSurfaceEvent } from '@/types/a2ui'
import {
  buildPeerDetailBatch,
  PEOPLE_DETAIL_CATALOG_ID,
  peerDetailSurfaceId,
} from './people-a2ui-card'

/**
 * The selected roster peer's read-only A2UI detail card. Fully local: the
 * batch is built from the roster entry alone — no IPC, no intents, no
 * network. The heavy A2UI runtime loads through the same dynamic `import()`
 * seam SurfaceHost uses, fed ONE synthetic surface event per selected peer.
 */

const CONSENT_DETAIL_COPY: Record<RosterConsentState, string> = {
  mutual: 'consent: connected',
  'pending-incoming': 'consent: request waiting on you',
  'pending-outgoing': 'consent: waiting for this peer to accept',
  'pending-curated': 'consent: needs curator approval',
  blocked: 'consent: blocked by this peer',
  closed: 'consent: this node is not accepting requests',
  unavailable: 'consent: roster unavailable',
  none: 'consent: not connected',
}

interface PeopleA2uiDetailProps {
  peer: FabricRosterEntry | null
}

export function PeopleA2uiDetail({ peer }: PeopleA2uiDetailProps) {
  const handle = peer?.handle ?? peer?.nodeId.slice(0, 8) ?? ''
  const [SurfaceList, setSurfaceList] = useState<ComponentType<{ events: A2uiSurfaceEvent[] }> | null>(null)

  const events = useMemo<A2uiSurfaceEvent[]>(() => {
    if (peer === null) return []
    const surfaceId = peerDetailSurfaceId(handle)
    const batch = buildPeerDetailBatch(
      {
        handle,
        kind: peer.kind,
        presenceLabel: peer.online ? (peer.currentActivity ?? peer.activeSegment ?? 'online') : `last seen ${relativeLastSeen(peer.lastSeenMs)}`,
        consentLabel: CONSENT_DETAIL_COPY[peer.consent],
        ...(peer.online ? { presence: 'online' as const } : {}),
      },
      surfaceId,
      PEOPLE_DETAIL_CATALOG_ID,
    )
    return [{ surface: { surfaceId, messages: batch, frameId: surfaceId, publishedAt: new Date(0).toISOString() } }]
  }, [peer, handle])

  const hasSurface = events.length > 0
  useEffect(() => {
    if (!hasSurface || SurfaceList) return
    let cancelled = false
    void import('@/a2ui/runtime').then((module) => {
      if (!cancelled) setSurfaceList(() => module.A2uiSurfaceList)
    })
    return () => {
      cancelled = true
    }
  }, [hasSurface, SurfaceList])

  if (peer === null || !SurfaceList || !hasSurface) return null
  return (
    <section className="people-a2ui-detail" aria-label={`A2UI DETAIL · ${handle}`}>
      <SurfaceList events={events}/>
    </section>
  )
}
