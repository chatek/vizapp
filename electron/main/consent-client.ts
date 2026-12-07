import { isRecord } from './validation'
import type { VclawRosterPeer } from '../../src/types/roster'

/**
 * Consent-READ client seam (People-tab completeness, wave 2 / D-1). Asks vgate
 * for the active consent edge between THIS node and one fabric peer, so the
 * People tab renders real registry states instead of the forced 'none'.
 *
 * Fail-closed by construction, exactly like the R10 identity resolver:
 *   - Flag-gated: `VIZMASTER_CONSENT_READ=1` AND a non-empty vgate URL
 *     (`VIZMASTER_VGATE_URL`, default `https://api.vclawhub.com`). A disabled
 *     client answers null WITHOUT evaluating any fetch (counter-pinned).
 *   - The upstream endpoint is not deployed yet; every non-200 response,
 *     network error, timeout (default 4 s, AbortController), or malformed
 *     payload answers null. read() NEVER throws.
 *   - The distinction that matters downstream: a CLEAN 200 without a verdict
 *     value answers 'absent' (a real verdict — cached); a null answer always
 *     means "the read failed" and is NEVER cached, so a failed read is retried
 *     on the next poll and the UI can map it to 'unavailable' instead of
 *     masquerading as a healthy 'none'.
 */
export const CONSENT_READ_FLAG = 'VIZMASTER_CONSENT_READ'
export const CONSENT_READ_TTL_MS = 120_000
export const CONSENT_READ_TIMEOUT_MS = 4_000
export const DEFAULT_VGATE_URL_FALLBACK = 'https://api.vclawhub.com'

/** The six registry verdict strings (case-insensitive on the wire, trimmed). */
export type ConsentVerdict = Exclude<VclawRosterPeer['consentVerdict'], null | undefined>

const VERDICT_VALUES: readonly string[] = [
  'allowed',
  'blocked',
  'closed',
  'mutual-required',
  'curated-required',
  'absent',
]

/** Direction of a pending consent edge, normalized to the viewer's frame. */
export type ConsentDirection = 'incoming' | 'outgoing'

/**
 * One consent read: the verdict plus an OPTIONAL edge direction. `direction`
 * is present only when the endpoint supplied a recognizable one — an absent or
 * unknown direction stays absent so the UI never invents an Accept.
 */
export interface ConsentReading {
  verdict: ConsentVerdict
  direction?: ConsentDirection
}

export interface ConsentClient {
  /**
   * The active consent reading for `peerNodeId` ('absent' verdict for a clean
   * 200-without-verdict), or null when the read failed (not cached).
   */
  read(peerNodeId: string): Promise<ConsentReading | null>
}

export interface ConsentClientOptions {
  enabled: boolean
  vgateUrl: string
  /** Injected in tests; defaults to the platform `fetch`. */
  fetchImpl?: typeof fetch
  timeoutMs?: number
  ttlMs?: number
}

/**
 * The flag AND endpoint gate, read ONCE at construction time (main/index.ts).
 * Same URL rule as the identity resolver: an empty override lands on the
 * default endpoint rather than silently disabling the flag.
 */
export function consentReadGate(env: NodeJS.ProcessEnv = process.env): { enabled: boolean; vgateUrl: string } {
  const vgateUrl = env.VIZMASTER_VGATE_URL || DEFAULT_VGATE_URL_FALLBACK
  return { enabled: env[CONSENT_READ_FLAG] === '1' && vgateUrl.length > 0, vgateUrl }
}

const DIRECTION_VALUES: Readonly<Record<string, ConsentDirection>> = {
  incoming: 'incoming',
  outgoing: 'outgoing',
  peer_to_viewer: 'incoming',
  viewer_to_peer: 'outgoing',
}

/** A wire verdict string → the six-verdict closed set (empty = clean absent). */
function normalizeVerdict(value: unknown): ConsentVerdict | null {
  if (typeof value !== 'string' || value.trim() === '') return 'absent'
  const normalized = value.trim().toLowerCase()
  return (VERDICT_VALUES as readonly string[]).includes(normalized) ? (normalized as ConsentVerdict) : null
}

/** A wire direction (`direction` or `orientation`) → the viewer-frame axis. */
function normalizeDirection(value: unknown): ConsentDirection | undefined {
  if (typeof value !== 'string') return undefined
  return DIRECTION_VALUES[value.trim().toLowerCase()]
}

/**
 * One 200 payload → a cached reading ('allowed'…/'absent' plus an optional
 * direction), null (a nonempty value that is not one of the six strings), or
 * a thrown parse failure. Accepted shapes: `{verdict|state: string, direction|
 * orientation?: string}`, or a bare JSON string body (verdict only — no
 * direction can be invented there). Missing/empty verdict = a clean absent.
 */
async function readingFromResponse(response: Response): Promise<ConsentReading | null> {
  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    return null
  }
  if (typeof payload === 'string') {
    const verdict = normalizeVerdict(payload)
    return verdict === null ? null : { verdict }
  }
  if (!isRecord(payload)) return { verdict: 'absent' }
  const verdict = normalizeVerdict(payload.verdict ?? payload.state)
  if (verdict === null) return null
  const direction = normalizeDirection(payload.direction ?? payload.orientation)
  return direction === undefined ? { verdict } : { verdict, direction }
}

export function createConsentClient(options: ConsentClientOptions): ConsentClient {
  // Disabled: a pure null seam. The `fetch` reference below is never evaluated,
  // so a flag-off build performs no network setup of any kind.
  if (!options.enabled) {
    return { read: () => Promise.resolve(null) }
  }
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? CONSENT_READ_TIMEOUT_MS
  const ttlMs = options.ttlMs ?? CONSENT_READ_TTL_MS
  const base = options.vgateUrl.replace(/\/+$/, '')
  const cache = new Map<string, { reading: ConsentReading; expiresAt: number }>()
  return {
    async read(peerNodeId) {
      const id = peerNodeId.trim()
      if (id === '') return null
      const hit = cache.get(id)
      if (hit !== undefined) {
        if (hit.expiresAt > Date.now()) return hit.reading
        cache.delete(id)
      }
      let reading: ConsentReading | null
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      timer.unref?.()
      try {
        const url = `${base}/v1/arc/consent/active?peer=${encodeURIComponent(id)}`
        const response = await fetchImpl(url, { signal: controller.signal })
        reading = response.status === 200 ? await readingFromResponse(response) : null
      } catch {
        reading = null
      } finally {
        clearTimeout(timer)
      }
      // Positive readings AND 'absent' are cached whole; null (failure) never is.
      if (reading !== null) cache.set(id, { reading, expiresAt: Date.now() + ttlMs })
      return reading
    },
  }
}
