/**
 * S5 routes — the HTTP face of the deterministic publish/index plane, served on
 * the S0 loopback server's `onApiRequest` seam (cookie + Origin + Host + body
 * caps already enforced there, before this handler runs).
 *
 * Deliberately structural: this module depends on the `SchedulerBackend` shape,
 * not on the engine's concrete service, so the routes stay pure and their tests
 * can inject a fake. Nothing here touches the mesh or the filesystem.
 *
 * Response bodies are exactly the contract shapes — the snapshot itself for
 * state/pause, `{ rules }` and `{ result }` for the rest — and a backend failure
 * never leaks its message or stack: every throw becomes `500 { error: 'internal' }`.
 */

import { isRecord } from '../../validation'
import type { RuleRunResult, SchedulerSnapshot } from './contract'

/** The publish/index seam the engine implements; structural so tests inject a fake. */
export interface SchedulerBackend {
  snapshot(): SchedulerSnapshot
  run(id: string, mode: 'dry-run' | 'publish'): Promise<RuleRunResult>
  pause(): SchedulerSnapshot
  resume(): SchedulerSnapshot
}

export interface SchedulerApiRequest {
  method: 'GET' | 'POST'
  /** Pathname (a query string may be appended and is ignored). */
  pathname: string
  body: unknown
}

export interface SchedulerApiResult {
  status: number
  json: unknown
}

const RULE_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/

type RouteMatch =
  | { kind: 'state'; method: 'GET' }
  | { kind: 'rules'; method: 'GET' }
  | { kind: 'pause'; method: 'POST' }
  | { kind: 'run'; method: 'POST'; encodedRuleId: string }
  | { kind: 'dry-run'; method: 'POST'; encodedRuleId: string }

/** `null` means no route at this path (404); matching is exact. */
function matchRoute(pathname: string): RouteMatch | null {
  const segments = pathname.split('/')
  // Every path starts with '/', so segments[0] is the empty string.
  if (segments[0] !== '' || segments[1] !== 'api' || segments[2] !== 'scheduler') return null
  if (segments.length === 3) return { kind: 'state', method: 'GET' }
  if (segments.length === 4) {
    if (segments[3] === 'rules') return { kind: 'rules', method: 'GET' }
    if (segments[3] === 'pause') return { kind: 'pause', method: 'POST' }
    return null
  }
  if (segments.length === 6 && segments[3] === 'rules') {
    const action = segments[5]
    if (action === 'run') return { kind: 'run', method: 'POST', encodedRuleId: segments[4] }
    if (action === 'dry-run') return { kind: 'dry-run', method: 'POST', encodedRuleId: segments[4] }
  }
  return null
}

/** Decode + validate; `null` is a 400. Malformed escapes never throw out. */
function decodeRuleId(encoded: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(encoded)
  } catch {
    return null
  }
  return RULE_ID_PATTERN.test(decoded) ? decoded : null
}

/**
 * `{ paused?: boolean }` is the only accepted pause body. An absent/empty body
 * means "pause" (default true); any other shape is `null`, i.e. a 400.
 */
function parsePauseBody(body: unknown): boolean | null {
  if (body === undefined || body === null) return true
  if (!isRecord(body)) return null
  for (const key of Object.keys(body)) {
    if (key !== 'paused') return null
  }
  if (!('paused' in body)) return true
  return typeof body.paused === 'boolean' ? body.paused : null
}

/**
 * Build the handler the loopback server calls after auth. Never throws: every
 * unexpected backend error becomes `500 { error: 'internal' }` with no detail.
 */
export function createSchedulerApiHandler(
  backend: SchedulerBackend
): (request: SchedulerApiRequest) => Promise<SchedulerApiResult> {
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

    if (route.kind === 'rules') {
      try {
        return { status: 200, json: { rules: backend.snapshot().rules } }
      } catch {
        return { status: 500, json: { error: 'internal' } }
      }
    }

    if (route.kind === 'pause') {
      const paused = parsePauseBody(request.body)
      if (paused === null) return { status: 400, json: { error: 'invalid_body' } }
      try {
        return { status: 200, json: paused ? backend.pause() : backend.resume() }
      } catch {
        return { status: 500, json: { error: 'internal' } }
      }
    }

    const ruleId = decodeRuleId(route.encodedRuleId)
    if (ruleId === null) return { status: 400, json: { error: 'invalid_rule_id' } }

    const mode: 'dry-run' | 'publish' = route.kind === 'dry-run' ? 'dry-run' : 'publish'
    try {
      return { status: 200, json: { result: await backend.run(ruleId, mode) } }
    } catch {
      return { status: 500, json: { error: 'internal' } }
    }
  }
}
