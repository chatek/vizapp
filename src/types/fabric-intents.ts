/**
 * Typed People-surface intent channel (renderer→main dispatch + main→renderer
 * result). The renderer publishes intents through `lib/events.ts`; main's
 * `FabricIntentExecutor` consumes them over ONE one-way channel and answers
 * with a typed result event. No secrets, NKeys, or raw routing subjects cross
 * this boundary.
 *
 * The intent key is always `nodeId` (ruling 3); a display handle is never an
 * intent key. Today most roster rows are unresolved (`owner/name` /
 * sender-asserted claims), so the executor fails closed with
 * `unresolved_identity` rather than inventing an identity.
 */
export type FabricIntent =
  | { kind: 'consent'; peerId: string; action: 'connect' | 'accept' | 'request' }
  | { kind: 'share-show'; peerId: string; showId: string | null }

/**
 * Why an intent did not execute. `verb_failed` means the verb RAN and exited
 * non-zero; the other codes mean nothing was executed. There is deliberately
 * no `pending`/`sent` code: no delivery ack exists on this fabric.
 */
export type FabricIntentFailureCode =
  | 'invalid_intent'
  | 'unknown_peer'
  | 'unresolved_identity'
  | 'verb_failed'
  | 'arc_target_not_built'
  | 'no_show'
  | 'peer_share_not_built'

export interface FabricIntentResult {
  /** Echo of the dispatched intent; absent only for `invalid_intent`. */
  intent?: FabricIntent
  ok: boolean
  code?: FabricIntentFailureCode
  /** Human-readable, redacted diagnostic (never a raw path or credential). */
  detail?: string
  /** The verb that actually ran, when one did. */
  verb?: 'follow'
  /** Exact argv handed to the in-process runner (tests + audit). */
  argv?: string[]
  stdout?: string
  stderr?: string
}

/** `window.prime.fabricIntents` — one dispatch channel, one result event. */
export interface FabricIntentsApi {
  /** Fire-and-forget: the executor answers on `onResult`, never on a promise. */
  dispatch(intent: FabricIntent): void
  onResult(callback: (result: FabricIntentResult) => void): () => void
}

declare module './api' {
  interface PrimeWorkApi {
    fabricIntents: FabricIntentsApi
  }
}
