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

export interface ConsentClient {
  /**
   * The active consent verdict for `peerNodeId`, 'absent' for a clean
   * 200-without-verdict, or null when the read failed (not cached).
   */
  read(peerNodeId: string): Promise<ConsentVerdict | null>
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

/**
 * One 200 payload → a cached verdict ('allowed'…/'absent'), null (a nonempty
 * value that is not one of the six strings), or a thrown parse failure.
 * Accepted shapes: `{verdict: string}`, `{state: string}`, or a bare JSON
 * string body. Missing/empty value = a clean absent.
 */
async function verdictFromResponse(response: Response): Promise<ConsentVerdict | null> {
  let value: unknown
  try {
    const payload: unknown = await response.json()
    if (typeof payload === 'string') value = payload
    else if (isRecord(payload)) value = payload.verdict ?? payload.state
  } catch {
    return null
  }
  if (typeof value !== 'string' || value.trim() === '') return 'absent'
  const normalized = value.trim().toLowerCase()
  return (VERDICT_VALUES as readonly string[]).includes(normalized) ? (normalized as ConsentVerdict) : null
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
  const cache = new Map<string, { verdict: ConsentVerdict; expiresAt: number }>()
  return {
    async read(peerNodeId) {
      const id = peerNodeId.trim()
      if (id === '') return null
      const hit = cache.get(id)
      if (hit !== undefined) {
        if (hit.expiresAt > Date.now()) return hit.verdict
        cache.delete(id)
      }
      let verdict: ConsentVerdict | null
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      timer.unref?.()
      try {
        const url = `${base}/v1/arc/consent/active?peer=${encodeURIComponent(id)}`
        const response = await fetchImpl(url, { signal: controller.signal })
        verdict = response.status === 200 ? await verdictFromResponse(response) : null
      } catch {
        verdict = null
      } finally {
        clearTimeout(timer)
      }
      // Positive verdicts AND 'absent' are cached; null (failure) never is.
      if (verdict !== null) cache.set(id, { verdict, expiresAt: Date.now() + ttlMs })
      return verdict
    },
  }
}
