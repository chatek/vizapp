/**
 * S1 routes — the HTTP face of the ARC room seam, served on the S0 loopback
 * server's `onApiRequest` seam (cookie + Origin + Host + body caps already
 * enforced there, before this handler runs).
 *
 * Deliberately structural: this module depends on the `RoomsBackend` shape,
 * not on U1's concrete `RoomsService`, so the routes stay pure and their
 * tests can inject a fake. Nothing here touches the mesh.
 *
 * Response bodies are exactly the contract shapes — `{ snapshot }`,
 * `{ roster }`, `{ frameId }`, `{ result }` — and errors carry only a typed
 * code. A service failure never leaks its message or stack.
 */

import { isRecord } from '../validation'
import {
  checkBounds,
  type RoomAuditLine,
  type RoomReplayResult,
  type RoomSendRequest,
  type RoomSnapshot,
  type RosterSnapshot,
} from './rooms-contract'

/** The room seam U1 implements; structural so tests inject a fake. */
export interface RoomsBackend {
  snapshot(): RoomSnapshot
  roster(): RosterSnapshot
  join(roomId: string): Promise<void>
  leave(roomId: string): Promise<void>
  send(roomId: string, input: RoomSendRequest): Promise<{ frameId: string }>
  replay(roomId: string, sinceSeq: number): RoomReplayResult
}

export interface RoomsApiRequest {
  method: 'GET' | 'POST'
  /** Pathname (query string may be appended, e.g. `?sinceSeq=7`). */
  pathname: string
  body: unknown
}

export interface RoomsApiResult {
  status: number
  json: unknown
}

const ROOM_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/
const SEND_KEYS: Record<string, true> = { text: true, class: true, annotation: true, tags: true }
const ANNOTATION_KEYS: Record<string, true> = { kind: true, prompt: true, output: true, registryId: true }
const OUTPUT_KEYS: Record<string, true> = { ref: true }

type RouteMatch =
  | { kind: 'rooms'; method: 'GET' }
  | { kind: 'roster'; method: 'GET' }
  | { kind: 'join'; method: 'POST'; encodedRoomId: string }
  | { kind: 'leave'; method: 'POST'; encodedRoomId: string }
  | { kind: 'send'; method: 'POST'; encodedRoomId: string }
  | { kind: 'replay'; method: 'GET'; encodedRoomId: string }

/** `null` means no route at this path (404); matching is exact. */
function matchRoute(pathname: string): RouteMatch | null {
  const segments = pathname.split('/')
  // Every path starts with '/', so segments[0] is the empty string.
  if (segments[0] !== '' || segments[1] !== 'api') return null
  if (segments.length === 3) {
    if (segments[2] === 'rooms') return { kind: 'rooms', method: 'GET' }
    if (segments[2] === 'roster') return { kind: 'roster', method: 'GET' }
    return null
  }
  if (segments.length === 5 && segments[2] === 'room') {
    const action = segments[4]
    if (action === 'join') return { kind: 'join', method: 'POST', encodedRoomId: segments[3] }
    if (action === 'leave') return { kind: 'leave', method: 'POST', encodedRoomId: segments[3] }
    if (action === 'send') return { kind: 'send', method: 'POST', encodedRoomId: segments[3] }
    if (action === 'replay') return { kind: 'replay', method: 'GET', encodedRoomId: segments[3] }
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
  return ROOM_ID_PATTERN.test(decoded) ? decoded : null
}

type SendValidation = { ok: true; value: RoomSendRequest } | { ok: false; error: string }

function isLineClass(value: unknown): value is NonNullable<RoomSendRequest['class']> {
  return value === 'notice' || value === 'msg' || value === 'control' || value === 'a2ui'
}

/** Strict body admission: known keys only, real types, then the shared bounds. */
function validateSendBody(body: unknown): SendValidation {
  if (!isRecord(body)) return { ok: false, error: 'invalid_body' }
  for (const key of Object.keys(body)) {
    if (SEND_KEYS[key] !== true) return { ok: false, error: 'invalid_body' }
  }

  const text = body.text
  if (typeof text !== 'string' || text.length === 0) return { ok: false, error: 'invalid_body' }

  let lineClass: RoomSendRequest['class']
  if ('class' in body) {
    if (!isLineClass(body.class)) return { ok: false, error: 'invalid_body' }
    lineClass = body.class
  }

  let annotation: RoomSendRequest['annotation']
  if ('annotation' in body) {
    const raw = body.annotation
    if (!isRecord(raw)) return { ok: false, error: 'invalid_annotation' }
    for (const key of Object.keys(raw)) {
      if (ANNOTATION_KEYS[key] !== true) return { ok: false, error: 'invalid_annotation' }
    }
    if (raw.kind !== 'share') return { ok: false, error: 'invalid_annotation' }
    // S4: a pointer-only annotation is legal (no sig2 ⇒ no prompt may ship);
    // the seam's share gate enforces prompt/size/sig2 rules, not this parser.
    if ('prompt' in raw && typeof raw.prompt !== 'string') return { ok: false, error: 'invalid_annotation' }
    if (!('prompt' in raw) && !('output' in raw) && !('registryId' in raw)) {
      return { ok: false, error: 'invalid_annotation' }
    }

    let output: { ref: string } | undefined
    if ('output' in raw) {
      if (!isRecord(raw.output)) return { ok: false, error: 'invalid_annotation' }
      for (const key of Object.keys(raw.output)) {
        if (OUTPUT_KEYS[key] !== true) return { ok: false, error: 'invalid_annotation' }
      }
      if (typeof raw.output.ref !== 'string') return { ok: false, error: 'invalid_annotation' }
      output = { ref: raw.output.ref }
    }

    let registryId: string | undefined
    if ('registryId' in raw) {
      if (typeof raw.registryId !== 'string') return { ok: false, error: 'invalid_annotation' }
      registryId = raw.registryId
    }

    annotation = {
      kind: 'share',
      ...('prompt' in raw ? { prompt: raw.prompt as string } : {}),
      ...(output === undefined ? {} : { output }),
      ...(registryId === undefined ? {} : { registryId }),
    }
  }

  let tags: Record<string, string> | undefined
  if ('tags' in body) {
    if (!isRecord(body.tags)) return { ok: false, error: 'invalid_body' }
    const copy: Record<string, string> = {}
    for (const [key, value] of Object.entries(body.tags)) {
      if (typeof value !== 'string') return { ok: false, error: 'invalid_body' }
      copy[key] = value
    }
    tags = copy
  }

  const request: RoomSendRequest = {
    text,
    ...(lineClass === undefined ? {} : { class: lineClass }),
    ...(annotation === undefined ? {} : { annotation }),
    ...(tags === undefined ? {} : { tags }),
  }
  const refusal = checkBounds(request)
  if (refusal !== null && refusal !== undefined) return { ok: false, error: refusal }
  return { ok: true, value: request }
}

/** Parse `sinceSeq`; missing, empty, negative, fractional and unsafe are all null. */
function parseSinceSeq(search: string): number | null {
  const raw = new URLSearchParams(search).get('sinceSeq')
  if (raw === null || !/^\d+$/.test(raw)) return null
  const value = Number(raw)
  return Number.isSafeInteger(value) ? value : null
}

/**
 * Refusal codes the seam may raise. `rooms_off` is U1's fail-closed state
 * (flag off / no identity); it is still a typed refusal, never a 500.
 */
type RefusalCode = NonNullable<RoomAuditLine['refusal']> | 'rooms_off'

function asRefusalCode(value: unknown): RefusalCode | null {
  switch (value) {
    case 'unauthorized':
    case 'room_not_joined':
    case 'annotation_too_large':
    case 'text_too_large':
    case 'invalid_annotation':
    case 'rooms_off':
      return value
    default:
      return null
  }
}

/** A thrown error carrying a refusal: U1's `.code` or the bare `.refusal` shape. */
function refusalCode(error: unknown): RefusalCode | null {
  if (typeof error !== 'object' || error === null) return null
  if ('refusal' in error) {
    const code = asRefusalCode(error.refusal)
    if (code !== null) return code
  }
  if ('code' in error) {
    const code = asRefusalCode(error.code)
    if (code !== null) return code
  }
  return null
}

function failureResult(error: unknown): RoomsApiResult {
  const refusal = refusalCode(error)
  return refusal === null
    ? { status: 500, json: { error: 'internal' } }
    : { status: 422, json: { error: refusal } }
}

/**
 * Build the handler the loopback server calls after auth. Never throws: every
 * unexpected error becomes `500 { error: 'internal' }` with no detail.
 */
export function createRoomsApiHandler(
  backend: RoomsBackend
): (request: RoomsApiRequest) => Promise<RoomsApiResult> {
  return async (request) => {
    const queryAt = request.pathname.indexOf('?')
    const pathname = queryAt === -1 ? request.pathname : request.pathname.slice(0, queryAt)
    const search = queryAt === -1 ? '' : request.pathname.slice(queryAt + 1)

    const route = matchRoute(pathname)
    if (route === null) return { status: 404, json: { error: 'not found' } }
    if (route.method !== request.method) return { status: 405, json: { error: 'method not allowed' } }

    if (route.kind === 'rooms') {
      try {
        return { status: 200, json: { snapshot: backend.snapshot() } }
      } catch (error) {
        return failureResult(error)
      }
    }
    if (route.kind === 'roster') {
      try {
        return { status: 200, json: { roster: backend.roster() } }
      } catch (error) {
        return failureResult(error)
      }
    }

    const roomId = decodeRoomId(route.encodedRoomId)
    if (roomId === null) return { status: 400, json: { error: 'invalid_room_id' } }

    if (route.kind === 'replay') {
      const sinceSeq = parseSinceSeq(search)
      if (sinceSeq === null) return { status: 400, json: { error: 'invalid_since_seq' } }
      try {
        return { status: 200, json: { result: backend.replay(roomId, sinceSeq) } }
      } catch (error) {
        return failureResult(error)
      }
    }

    if (route.kind === 'send') {
      const validation = validateSendBody(request.body)
      if (!validation.ok) return { status: 400, json: { error: validation.error } }
      try {
        const { frameId } = await backend.send(roomId, validation.value)
        return { status: 200, json: { frameId } }
      } catch (error) {
        return failureResult(error)
      }
    }

    try {
      if (route.kind === 'join') await backend.join(roomId)
      else await backend.leave(roomId)
      return { status: 204, json: undefined }
    } catch (error) {
      return failureResult(error)
    }
  }
}
