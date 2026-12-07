import { isRecord } from './validation'

/**
 * R10 identity-resolution client seam (People-tab completeness). Asks vgate
 * whether an `owner/name` claim maps to a fabric node and returns its
 * `nodeId` — the only consent/share key (see `src/types/roster.ts`, ruling 3).
 *
 * Fail-closed by construction:
 *   - Flag-gated: `VIZMASTER_IDENTITY_RESOLVE=1` AND a non-empty vgate URL
 *     (`VIZMASTER_VGATE_URL`, default `https://api.vclawhub.com`). A disabled
 *     resolver answers null WITHOUT evaluating any fetch, so a flag-off
 *     desktop is byte-for-byte inert (no network module use at import time —
 *     this module references `fetch` only inside the enabled constructor).
 *   - The upstream endpoint is not deployed yet; every non-200 response,
 *     network error, or malformed payload answers null. resolve() NEVER throws.
 *   - Positive answers are cached in-memory for `ttlMs` (default 5 minutes);
 *     negative answers are NEVER cached, so a later deployment resolves
 *     without a restart.
 */
export const IDENTITY_RESOLVE_FLAG = 'VIZMASTER_IDENTITY_RESOLVE'
export const IDENTITY_VGATE_URL_ENV = 'VIZMASTER_VGATE_URL'
export const DEFAULT_VGATE_URL = 'https://api.vclawhub.com'
export const IDENTITY_RESOLVE_TTL_MS = 300_000

export interface IdentityResolver {
  resolve(owner: string, name: string): Promise<string | null>
}

export interface IdentityResolverOptions {
  enabled: boolean
  vgateUrl: string
  /** Injected in tests; defaults to the platform `fetch`. */
  fetchImpl?: typeof fetch
  ttlMs?: number
}

/**
 * The flag AND endpoint gate, read ONCE at construction time (main/index.ts).
 * The URL env falls back to the production vgate, so an empty override cannot
 * silently disable the flag — it lands on the default endpoint instead.
 */
export function identityResolveGate(env: NodeJS.ProcessEnv = process.env): { enabled: boolean; vgateUrl: string } {
  const vgateUrl = env[IDENTITY_VGATE_URL_ENV] || DEFAULT_VGATE_URL
  return { enabled: env[IDENTITY_RESOLVE_FLAG] === '1' && vgateUrl.length > 0, vgateUrl }
}

export function createIdentityResolver(options: IdentityResolverOptions): IdentityResolver {
  // Disabled: a pure null seam. The `fetch` reference below is never evaluated,
  // so a flag-off build performs no network setup of any kind.
  if (!options.enabled) {
    return { resolve: () => Promise.resolve(null) }
  }
  const fetchImpl = options.fetchImpl ?? fetch
  const ttlMs = options.ttlMs ?? IDENTITY_RESOLVE_TTL_MS
  const base = options.vgateUrl.replace(/\/+$/, '')
  const cache = new Map<string, { nodeId: string; expiresAt: number }>()
  return {
    async resolve(owner, name) {
      const cacheKey = `${owner}/${name}`
      const hit = cache.get(cacheKey)
      if (hit !== undefined) {
        if (hit.expiresAt > Date.now()) return hit.nodeId
        cache.delete(cacheKey)
      }
      let nodeId: string | null = null
      try {
        const url = `${base}/v1/arc/identity/resolve?owner=${encodeURIComponent(owner)}&name=${encodeURIComponent(name)}`
        const response = await fetchImpl(url)
        if (response.status === 200) {
          const payload: unknown = await response.json()
          if (isRecord(payload)) {
            const candidate = payload.nodeId
            if (typeof candidate === 'string' && candidate.trim() !== '') nodeId = candidate.trim()
          }
        }
      } catch {
        nodeId = null
      }
      if (nodeId !== null) cache.set(cacheKey, { nodeId, expiresAt: Date.now() + ttlMs })
      return nodeId
    },
  }
}
