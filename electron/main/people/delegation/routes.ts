/**
 * S6 routes — the HTTP face of delegation policies, served on the S0 loopback
 * server's `onApiRequest` seam (cookie + Origin + Host + body caps already
 * enforced there, before this handler runs).
 *
 * Deliberately structural: this module depends on the `DelegationBackend`
 * shape, not on the policy store, so the routes stay pure and their tests can
 * inject a fake. Nothing here touches the mesh or the socket.
 *
 * Response bodies are exactly the contract shapes — the snapshot itself for
 * state/policy and `{ audit }` for the audit tail — and a backend failure never
 * leaks its message or stack: every throw becomes `500 { error: 'internal' }`.
 */

import { isRecord } from '../../validation'
import {
  DELEGATION_ROUTES,
  type DelegationCaps,
  type DelegationMode,
  type DelegationSnapshot,
} from './contract'
import {
  DELEGATION_CAPS_MAX,
  DELEGATION_CAPS_MIN,
  DELEGATION_ROOM_ID_PATTERN,
} from './policy'

/** The policy seam the store implements; structural so tests inject a fake. */
export interface DelegationBackend {
  snapshot(): DelegationSnapshot
  setPolicy(roomId: string, mode: DelegationMode, caps?: Partial<DelegationCaps>): Promise<DelegationSnapshot>
}

export interface DelegationApiRequest {
  method: 'GET' | 'POST'
  /** Pathname (a query string may be appended and is ignored). */
  pathname: string
  body: unknown
}

export interface DelegationApiResult {
  status: number
  json: unknown
}

/** Bounds for `caps` in a policy body; absent caps fields keep the store default. */
export const DELEGATION_CAP_BOUNDS = {
  turnsPerHour: { min: DELEGATION_CAPS_MIN, max: DELEGATION_CAPS_MAX },
  publishesPerHour: { min: DELEGATION_CAPS_MIN, max: DELEGATION_CAPS_MAX },
} as const

const MODES: readonly DelegationMode[] = ['off', 'observer', 'copilot', 'autonomous']
const POLICY_KEYS: Record<string, true> = { mode: true, caps: true }
const CAP_KEYS: Record<string, true> = { turnsPerHour: true, publishesPerHour: true }

type RouteMatch =
  | { kind: 'state'; method: 'GET' }
  | { kind: 'audit'; method: 'GET' }
  | { kind: 'policy'; method: 'POST'; encodedRoomId: string }

/** `null` means no route at this path (404); matching is exact. */
function matchRoute(pathname: string): RouteMatch | null {
  // The pane's own contract paths are the single source of truth.
  if (pathname === DELEGATION_ROUTES.state) return { kind: 'state', method: 'GET' }
  if (pathname === DELEGATION_ROUTES.audit) return { kind: 'audit', method: 'GET' }

  const segments = pathname.split('/')
  // `/api/delegation/rooms/<encodedRoomId>/policy`
  if (segments[0] !== '' || segments[1] !== 'api' || segments[2] !== 'delegation') return null
  if (segments.length === 6 && segments[3] === 'rooms' && segments[5] === 'policy') {
    return { kind: 'policy', method: 'POST', encodedRoomId: segments[4] }
  }
  return null
}

/** Decode + validate; `null` is a 400. Malformed escapes never throw out. */
function decodeRoomId(encoded: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(encoded)
  } catch {
    return null
  }
  return DELEGATION_ROOM_ID_PATTERN.test(decoded) ? decoded : null
}

function isMode(value: unknown): value is DelegationMode {
  return typeof value === 'string' && (MODES as readonly string[]).includes(value)
}

interface ParsedPolicy {
  mode: DelegationMode
  caps?: Partial<DelegationCaps>
}

/**
 * `{ mode, caps? }` is the only accepted policy body. `mode` must be one of the
 * four contract modes; `caps` admits only the two bounded integers. Anything
 * else is `null`, i.e. a 400 `invalid_policy`.
 */
function parsePolicyBody(body: unknown): ParsedPolicy | null {
  if (!isRecord(body)) return null
  for (const key of Object.keys(body)) {
    if (POLICY_KEYS[key] !== true) return null
  }
  if (!isMode(body.mode)) return null

  const parsed: ParsedPolicy = { mode: body.mode }
  if (!('caps' in body)) return parsed

  const raw = body.caps
  if (!isRecord(raw)) return null
  for (const key of Object.keys(raw)) {
    if (CAP_KEYS[key] !== true) return null
  }

  const caps: Partial<DelegationCaps> = {}
  for (const key of ['turnsPerHour', 'publishesPerHour'] as const) {
    if (!(key in raw)) continue
    const value = raw[key]
    const bounds = DELEGATION_CAP_BOUNDS[key]
    if (typeof value !== 'number' || !Number.isInteger(value)) return null
    if (value < bounds.min || value > bounds.max) return null
    caps[key] = value
  }
  if (Object.keys(caps).length > 0) parsed.caps = caps
  return parsed
}

/**
 * Build the handler the loopback server calls after auth. Never throws: every
 * unexpected backend error becomes `500 { error: 'internal' }` with no detail.
 */
export function createDelegationApiHandler(
  backend: DelegationBackend
): (request: DelegationApiRequest) => Promise<DelegationApiResult> {
  return async (request) => {
    const queryAt = request.pathname.indexOf('?')
    const pathname = queryAt === -1 ? request.pathname : request.pathname.slice(0, queryAt)

    const route = matchRoute(pathname)
    if (route === null) return { status: 404, json: { error: 'not found' } }
    if (route.method !== request.method) return { status: 405, json: { error: 'method not allowed' } }

    if (route.kind === 'state') {
      try {
        return { status: 200, json: backend.snapshot() }
      } catch {
        return { status: 500, json: { error: 'internal' } }
      }
    }

    if (route.kind === 'audit') {
      try {
        return { status: 200, json: { audit: backend.snapshot().audit } }
      } catch {
        return { status: 500, json: { error: 'internal' } }
      }
    }

    const roomId = decodeRoomId(route.encodedRoomId)
    const policy = parsePolicyBody(request.body)
    if (roomId === null || policy === null) {
      return { status: 400, json: { error: 'invalid_policy' } }
    }

    try {
      return {
        status: 200,
        json: await backend.setPolicy(roomId, policy.mode, policy.caps),
      }
    } catch {
      return { status: 500, json: { error: 'internal' } }
    }
  }
}
