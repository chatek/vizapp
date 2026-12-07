import type { FabricIntentResult, FabricIntentsApi } from '../types/fabric-intents'
import type { VclawRosterApi, VclawRosterPeer, VclawRosterSnapshot } from '../types/roster'

/**
 * Thin re-export so existing imports keep working. The implementation lives in
 * `events/parse.ts` (record coercion), `events/compaction.ts` (compaction
 * policy), `events/reduce.ts` (the reducers), and `events/ids.ts` (transcript
 * identity).
 */
export {
  applyPrimeEvent,
  createSteerAcceptedEvent,
  createSteerPickupEvent,
  createPrimeEventBuffer,
  replayPrimeEvents,
  type PrimeEventBuffer,
  type PrimeEventReplayStats,
} from './events/reduce'
export { resetTranscriptIdsForTests } from './events/ids'

/**
 * One roster entry's advisory presence from the `fabric:presence` typed event.
 * `online` = heartbeat answered within the TTL (~90 s); `lastSeenMs` is the
 * epoch ms of the last observed heartbeat, null when unknown. Advisory only:
 * the chip says `last seen`, never an offline verdict, and the dot is never
 * an identity claim (docs/lanes/VIZAPP_ARC_CLIENT_UX_2026-11-17.md §2.1).
 */
export interface FabricPresenceEntry {
  nodeId: string
  handle: string | null
  online: boolean
  lastSeenMs: number | null
}

/**
 * `fabric:presence` — renderer-subscribed typed event only for now.
 * Publisher lands with the fabric-service (ARC R6); until then no event is
 * ever emitted, so the PresenceChip renders nothing (stale hidden).
 */
type FabricPresenceListener = (entries: FabricPresenceEntry[]) => void

const fabricPresenceListeners = new Set<FabricPresenceListener>()

/** Subscribe to `fabric:presence`; returns the unsubscribe function. */
export function subscribeFabricPresence(listener: FabricPresenceListener): () => void {
  fabricPresenceListeners.add(listener)
  return () => {
    fabricPresenceListeners.delete(listener)
  }
}

/**
 * Delivery seam for the future fabric-service publisher (and tests): routes a
 * `fabric:presence` payload to every current subscriber. No-op with no
 * subscribers.
 */
export function publishFabricPresence(entries: FabricPresenceEntry[]): void {
  for (const listener of [...fabricPresenceListeners]) listener(entries)
}

/**
 * Registry-own consent UI state for one roster entry (review doc §1 — the
 * canonical verdict→state→CTA ruling). These names are VizRegistry vocabulary
 * mapped onto the social graph, explicitly NOT ARC vocabulary (UI_STYLE_GUIDE
 * §4): ARC implements `consent_mode` + directed edges; this projection is the
 * already-ruled UI view of a future consent read.
 */
export type FabricConsentState =
  | 'mutual'
  | 'pending_incoming'
  | 'pending_outgoing'
  | 'none'
  | 'blocked'
  | 'pending_curated'
  | 'closed'
  | 'unavailable'

/** Human creator vs autonomous agent (display only; never an identity claim). */
export type FabricPeerKind = 'human' | 'agent'

/**
 * One People-tab roster entry from the `fabric:roster` typed event.
 * `nodeId` is the identity key (node_id PK); `handle` is a mutable
 * display-only column and is never an edge or intent key. Presence is the
 * same advisory binary as `FabricPresenceEntry`. No secrets, NKeys, or raw
 * routing subjects ever appear here.
 */
export interface FabricRosterEntry {
  nodeId: string
  handle: string | null
  displayName: string
  kind: FabricPeerKind
  online: boolean
  lastSeenMs: number | null
  consent: FabricConsentState
  activeSegment?: string
  currentActivity?: string
}

/** Renderer→main consent intent, keyed by node_id only (never handle-keyed). */
export interface FabricConsentIntent {
  peerId: string
  action: 'connect' | 'accept' | 'request'
}

/**
 * Renderer→main share-show intent, keyed by node_id only. Carries the show
 * reference id (or null when the session has no current build); the prompt
 * itself never crosses the renderer boundary — prompt publication is
 * registry-owned (`promptPublished` boolean; the broker attaches the prompt).
 */
export interface FabricShareShowIntent {
  peerId: string
  showId: string | null
}

type FabricRosterListener = (entries: FabricRosterEntry[]) => void
type FabricConsentIntentListener = (intent: FabricConsentIntent) => void
type FabricShareShowIntentListener = (intent: FabricShareShowIntent) => void
type FabricIntentResultListener = (result: FabricIntentResult) => void

const fabricRosterListeners = new Set<FabricRosterListener>()
const fabricConsentIntentListeners = new Set<FabricConsentIntentListener>()
const fabricShareShowIntentListeners = new Set<FabricShareShowIntentListener>()
const fabricIntentResultListeners = new Set<FabricIntentResultListener>()

/** Subscribe to `fabric:roster`; returns the unsubscribe function. */
export function subscribeFabricRoster(listener: FabricRosterListener): () => void {
  fabricRosterListeners.add(listener)
  return () => {
    fabricRosterListeners.delete(listener)
  }
}

/**
 * Delivery seam for the future fabric-service publisher (and tests): routes a
 * `fabric:roster` snapshot to every current subscriber. No-op with no
 * subscribers. Main-process signing/transport lands with the fabric
 * publisher (ARC R6) — this seam is typed intent dispatch only.
 */
export function publishFabricRoster(entries: FabricRosterEntry[]): void {
  for (const listener of [...fabricRosterListeners]) listener(entries)
}

/** Subscribe to renderer consent intents; returns the unsubscribe function. */
export function subscribeConsentIntents(listener: FabricConsentIntentListener): () => void {
  fabricConsentIntentListeners.add(listener)
  return () => {
    fabricConsentIntentListeners.delete(listener)
  }
}

/**
 * Dispatch a consent intent (Connect / Accept / Request). Transport and
 * signing land with the fabric publisher; until then this reaches only
 * in-process listeners (tests/dev), never the network.
 */
export function publishConsentIntent(intent: FabricConsentIntent): void {
  for (const listener of [...fabricConsentIntentListeners]) listener(intent)
}

/** Subscribe to renderer share-show intents; returns the unsubscribe function. */
export function subscribeShareShowIntents(listener: FabricShareShowIntentListener): () => void {
  fabricShareShowIntentListeners.add(listener)
  return () => {
    fabricShareShowIntentListeners.delete(listener)
  }
}

/**
 * Dispatch a share-show intent after the two-step preview is confirmed.
 * Transport and signing land with the fabric publisher; until then this
 * reaches only in-process listeners (tests/dev), never the network.
 */
export function publishShareShowIntent(intent: FabricShareShowIntent): void {
  for (const listener of [...fabricShareShowIntentListeners]) listener(intent)
}

/**
 * Subscribe to executor results (`fabric-intent:result`). Additive seam for a
 * future post-send aria-live line; the UI never treats `ok` as a delivery ack.
 */
export function subscribeFabricIntentResults(listener: FabricIntentResultListener): () => void {
  fabricIntentResultListeners.add(listener)
  return () => {
    fabricIntentResultListeners.delete(listener)
  }
}

/** Delivery seam for the executor result event (and tests). */
export function publishFabricIntentResult(result: FabricIntentResult): void {
  for (const listener of [...fabricIntentResultListeners]) listener(result)
}

/**
 * Forwards the renderer's two intent families to main's ONE executor channel.
 * `dispatch` is one-way (the executor answers on `fabric-intent:result`), so
 * this bridge never awaits and never mutates the roster optimistically.
 * Returns the teardown for all three subscriptions.
 */
export function startFabricIntentBridge(
  api: Pick<FabricIntentsApi, 'dispatch' | 'onResult'>,
): () => void {
  const unsubscribeConsent = subscribeConsentIntents((intent) => {
    api.dispatch({ kind: 'consent', peerId: intent.peerId, action: intent.action })
  })
  const unsubscribeShare = subscribeShareShowIntents((intent) => {
    api.dispatch({ kind: 'share-show', peerId: intent.peerId, showId: intent.showId })
  })
  const unsubscribeResult = api.onResult((result) => publishFabricIntentResult(result))
  return () => {
    unsubscribeConsent()
    unsubscribeShare()
    unsubscribeResult()
  }
}

/**
 * Bridge the main-process roster snapshot into the typed seams the People
 * surface already consumes (`fabric:roster` + `fabric:presence`).
 *
 * Listening is deliberate: with `VIZMASTER_ROSTER` off main publishes nothing,
 * so a bridge that only repaints on its own read would force a "live empty"
 * verdict. The one initial `read()` below is gated the same way — it repaints
 * only from a clean snapshot (or one with honest fallback rows), never from the
 * flag-off / not-yet-polled / roster-KV-down states, which all carry `degraded`
 * and zero peers.
 *
 * Identity gate (ruling 3) is carried by the KEY SHAPE the People surface
 * already enforces: `isResolvedPeerKey` refuses any key containing `/`. Room
 * rows are `owner/name`; a spool claim whose asserted sender has no slash gets
 * a `/claimed` resolution marker. Such rows render normally but their Connect /
 * Accept / Share Show CTA stays disabled ("waiting for identity resolution"),
 * and nothing can dispatch an intent keyed on a display or asserted identity.
 * Only a peer that actually carries `nodeId` maps to a resolved key.
 */
export function startFabricRosterBridge(api: Pick<VclawRosterApi, 'read' | 'onChanged'>): () => void {
  /**
   * Consent-READ ruling (D-1): the registry verdict rules the UI state instead
   * of the forced 'none'. `null` on the row means the read was ATTEMPTED and
   * FAILED — it maps to 'unavailable', never a healthy 'none'. A row with NO
   * verdict field keeps today's forced 'none' (reader off / claimedOnly row).
   */
  const CONSENT_VERDICT_TO_STATE: Record<NonNullable<VclawRosterPeer['consentVerdict']>, FabricConsentState> = {
    'allowed': 'mutual',
    'blocked': 'blocked',
    'closed': 'closed',
    'mutual-required': 'pending_outgoing',
    'curated-required': 'pending_curated',
    // G2: 'absent' (no principal) hides the row — apply() filters it before
    // this map is reached, so no ninth-state UI is ever drawn.
    'absent': 'none',
  }
  const consentState = (peer: VclawRosterPeer): FabricConsentState => {
    if (peer.consentVerdict === null) return 'unavailable'
    if (peer.consentVerdict === 'mutual-required') {
      // G2 direction rule: only a peer→viewer (incoming) pending edge may
      // offer Accept. Every other shape — outgoing, or no direction at all
      // because the endpoint has not supplied one — falls back to the
      // conservative 'pending_outgoing' (Requested/disabled). The fallback
      // never fabricates an Accept; the endpoint MUST supply direction for
      // the incoming branch to render.
      return peer.consentDirection === 'incoming' ? 'pending_incoming' : 'pending_outgoing'
    }
    if (peer.consentVerdict !== undefined) return CONSENT_VERDICT_TO_STATE[peer.consentVerdict] ?? 'none'
    return 'none'
  }
  const toEntry = (peer: VclawRosterPeer): FabricRosterEntry => {
    const online = peer.presence === 'active' || peer.presence === 'recent'
    return {
      nodeId: peer.nodeId ?? (peer.key.includes('/') ? peer.key : `${peer.key}/claimed`),
      handle: peer.handle,
      displayName: peer.displayName,
      kind: peer.kind,
      online,
      lastSeenMs: peer.lastSeenMs,
      consent: consentState(peer),
    }
  }
  let appliedAt = ''
  const apply = (snapshot: VclawRosterSnapshot): void => {
    if (snapshot.observedAt < appliedAt) return
    // The typed roster seam has no degraded value. A degraded snapshot with no
    // rows must not be repainted as "live empty" — that is exactly the
    // fabricated-roster claim the docs forbid. Keep the rows already shown (or
    // the fail-closed banner) until a clean or fallback-bearing snapshot lands.
    if (snapshot.degraded !== undefined && snapshot.peers.length === 0) return
    appliedAt = snapshot.observedAt
    // G2: 'absent' = no principal behind the row. Drop it BEFORE building
    // entries, so counts, groups, the tab badge and presence all exclude it —
    // hiding the row is the whole contract; there is no ninth-state rendering.
    const renderedPeers = snapshot.peers.filter((peer) => peer.consentVerdict !== 'absent')
    publishFabricRoster(renderedPeers.map(toEntry))
    publishFabricPresence(
      renderedPeers.flatMap((peer) => peer.nodeId === undefined
        ? []
        : [{
            nodeId: peer.nodeId,
            handle: peer.handle,
            online: peer.presence === 'active' || peer.presence === 'recent',
            lastSeenMs: peer.lastSeenMs,
          }]),
    )
  }
  const unsubscribe = api.onChanged(apply)
  // A freshly loaded window missed whatever main published before this bridge
  // existed; one read catches it up without waiting for the next 60 s poll.
  // The first read can lose the authorize race (the window mounts and calls
  // IPC before the main process authorizes the loaded URL — measured
  // 2026-11-30: 'IPC sender is not authorized'), and a stable roster never
  // fires onChanged to recover, so the catch-up read retries with a short
  // backoff. Bounded: five attempts, then the 60 s poll path owns recovery.
  const catchUp = async (attempt = 0): Promise<void> => {
    try {
      apply(await api.read())
    } catch {
      if (attempt < 4) {
        setTimeout(() => { void catchUp(attempt + 1) }, 1000)
      }
    }
  }
  void catchUp()
  return unsubscribe
}
