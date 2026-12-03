/**
 * S4 share gate — the ruled sharing path (2026-12-03).
 *
 * RULING: prompt-bearing frames require `sig2`, and the pinned SDK (2.5.0) has
 * no `sig2` (see docs/lanes/2026-12-03-s0-sig2-contract-note.md). The SDK's
 * `ShareAnnotation.prompt` is REQUIRED, so with no `sig2` no legal annotation
 * can be built at all: prompt shares are refused with a typed code, and a
 * "show-reference share" ships as a PLAIN frame carrying the pointer as a tag
 * (`+arc.tikoly.com/ref`) — a pointer, never a proof.
 */
import { ROOM_LIMITS, utf8Bytes, type RoomAuditLine } from './rooms-contract'

export type ShareRefusal = Extract<
  NonNullable<RoomAuditLine['refusal']>,
  'prompt_requires_sig2' | 'prompt_too_large' | 'annotation_too_large' | 'registry_id_invalid'
>

export interface SharePolicy {
  /** Whether the SDK exposes sig2 (pinned 2.5.0: false). */
  sig2: boolean
}

/** The pinned reality: no sig2 until the SDK owner ships it. */
export const PINNED_SHARE_POLICY: SharePolicy = { sig2: false }

export interface ShareRequest {
  prompt?: string
  registryId?: string
  /** Bare ref, e.g. `vizshow:01M5…` or a bare id (defaults to vizshow). */
  outputRef?: string
}

export type ShareRefScheme = 'vizshow' | 'build' | 'poster'

export interface SharePlan {
  /** SDK annotation — present only when `sig2` exists (prompt is schema-required). */
  annotation?: {
    kind: 'share'
    prompt: string
    output?: { ref: { scheme: ShareRefScheme; id: string } }
    provenance: { agent: string; owner: string; verified: false }
    registryId?: string
  }
  /** Additive tags carried either way; `ref` is the pointer. */
  tags: Record<string, string>
  hasPrompt: boolean
  promptBytes: number
}

const REGISTRY_ID = /^[A-Za-z0-9._:-]{1,160}$/
const REF_SCHEME = /^(vizshow|build|poster):(.+)$/

/** Bare refs default to vizshow (the S1 contract carries a bare string). */
export function parseShareRef(ref: string): { scheme: ShareRefScheme; id: string } {
  const match = REF_SCHEME.exec(ref)
  if (match !== null) {
    const scheme = match[1]
    if (scheme === 'vizshow' || scheme === 'build' || scheme === 'poster') return { scheme, id: match[2] ?? '' }
  }
  return { scheme: 'vizshow', id: ref.replace(/^[A-Za-z]+:/, '') }
}
const REF_TAG = '+arc.tikoly.com/ref'
const TIP_TAG = '+arc.tikoly.com/tip'

export function planShare(
  input: ShareRequest,
  policy: SharePolicy,
  owner: string,
  limits: { promptMaxBytes: number; annotationMaxBytes: number } = ROOM_LIMITS
): { ok: true; plan: SharePlan } | { ok: false; refusal: ShareRefusal } {
  if (input.registryId !== undefined && !REGISTRY_ID.test(input.registryId)) {
    return { ok: false, refusal: 'registry_id_invalid' }
  }
  const promptBytes = input.prompt === undefined ? 0 : utf8Bytes(input.prompt)
  if (input.prompt !== undefined) {
    // Gate first: never silently strip a prompt the caller sent.
    if (!policy.sig2) return { ok: false, refusal: 'prompt_requires_sig2' }
    if (promptBytes > limits.promptMaxBytes) return { ok: false, refusal: 'prompt_too_large' }
  }
  const tags: Record<string, string> = { [TIP_TAG]: 'share' }
  // The pointer survives even without an annotation: `registryId` first, then
  // the bare output ref (show-reference shares have no annotation at all).
  const pointer = input.registryId ?? input.outputRef
  if (pointer !== undefined) tags[REF_TAG] = pointer
  if (input.prompt === undefined) {
    return { ok: true, plan: { tags, hasPrompt: false, promptBytes: 0 } }
  }
  const annotation: NonNullable<SharePlan['annotation']> = {
    kind: 'share',
    prompt: input.prompt,
    provenance: { agent: 'vizmaster', owner, verified: false },
    ...(input.outputRef !== undefined ? { output: { ref: parseShareRef(input.outputRef) } } : {}),
    ...(input.registryId !== undefined ? { registryId: input.registryId } : {}),
  }
  if (utf8Bytes(JSON.stringify(annotation)) > limits.annotationMaxBytes) {
    return { ok: false, refusal: 'annotation_too_large' }
  }
  return { ok: true, plan: { annotation, tags, hasPrompt: true, promptBytes } }
}
