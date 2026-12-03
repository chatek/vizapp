/**
 * S2 — composes the S0 hardened listener with the S1 rooms routes into the
 * People UI server the Electron pane opens (`bootUrl`).
 *
 * The listener stays generic: this module owns the asset table, the static
 * `/api/people/meta` route, and the single read of the built bundle. No boot
 * secret is ever written into the served HTML/JS/CSS — the token lives only
 * in the boot URL fragment and the cookie is HttpOnly.
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  PEOPLE_UI_ASSETS,
  PEOPLE_UI_META_ROUTE,
  PEOPLE_WEB_DOOR_URL,
  type PeopleUiMeta,
  type PeopleUiServer,
  type PeopleUiServerOptions,
} from './people-ui-contract'
import {
  startPeopleLoopbackServer,
  type PeopleApiRequest,
  type PeopleApiResponse,
  type PeopleLoopbackAsset,
  type PeopleLoopbackOptions,
  type PeopleLoopbackServer,
} from './loopback-server'
import { createRoomsApiHandler, type RoomsBackend } from './rooms-routes'
import { createSchedulerApiHandler, type SchedulerBackend } from './scheduler/routes'
import { createInboxApiHandler, type InboxReader } from './inbox-routes'
import { createDelegationApiHandler, type DelegationBackend } from './delegation/routes'
import { FOCUS_ROOM_ID_PATTERN, PEOPLE_FOCUS_ROUTE, type FocusRequest, type FocusState } from './focus-contract'
import type { FocusBridge } from './focus-bridge'

export type StartPeopleUiServerOptions = PeopleUiServerOptions & {
  /** The S1 seam; absent ⇒ rooms are `off` and only `/api/people/meta` answers. */
  rooms?: RoomsBackend
  /** The VClaw spool seam; absent ⇒ `/api/inbox*` falls through to 404. */
  inbox?: InboxReader
  /** The S3 main↔extension channel; absent ⇒ `/api/focus` falls through to 404. */
  focus?: FocusBridge
  /** The S5 scheduler seam; absent ⇒ `/api/scheduler*` falls through to 404. */
  scheduler?: SchedulerBackend
  /** The S6 delegation seam; absent ⇒ `/api/delegation*` falls through to 404. */
  delegation?: DelegationBackend
  /** Shown in the pane footer; `0.0.0` when the caller has nothing better. */
  version?: string
}

type LoopbackFactory = (options: PeopleLoopbackOptions) => Promise<PeopleLoopbackServer>

async function readAsset(assetDir: string, file: string): Promise<string> {
  const path = join(assetDir, file)
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'read failed'
    throw new Error(`People UI asset missing: ${path} (${reason})`)
  }
}

/** Strict `{ roomId: string | null }`; anything else is a 400 at the route. */
function parseFocusRequest(body: unknown): FocusRequest | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const record = body as Record<string, unknown>
  if (Object.keys(record).length !== 1 || !('roomId' in record)) return null
  const roomId = record.roomId
  if (roomId === null) return { roomId: null }
  if (typeof roomId !== 'string' || !FOCUS_ROOM_ID_PATTERN.test(roomId)) return null
  return { roomId }
}

function focusResponse(focus: FocusBridge, request: { method: 'GET' | 'POST'; body: unknown }): { status: number; json: unknown } {
  if (request.method === 'GET') return { status: 200, json: focus.state() }
  const parsed = parseFocusRequest(request.body)
  if (parsed === null) return { status: 400, json: { error: 'invalid_room' } }
  const state: FocusState = focus.setFocus(parsed.roomId)
  return { status: 200, json: state }
}

function metaFor(rooms: RoomsBackend | undefined, version: string): PeopleUiMeta {
  const snapshot = rooms?.snapshot()
  const meta: PeopleUiMeta = {
    version,
    rooms: snapshot?.state ?? 'off',
    webDoorUrl: PEOPLE_WEB_DOOR_URL,
    // RULED 2026-12-03: sig2 is mandatory for prompt-bearing frames; the pinned
    // SDK has none, so only show-reference shares ship. DM rooms are deferred.
    sharing: { sig2: false, promptShares: false, roomOnly: true },
  }
  if (snapshot?.degraded !== undefined) meta.degraded = snapshot.degraded
  return meta
}

/**
 * Boots the loopback listener and resolves once it is accepting connections.
 * Rejects when a required bundle file is unreadable.
 */
export async function startPeopleUiServer(options: StartPeopleUiServerOptions): Promise<PeopleUiServer> {
  const version = options.version ?? '0.0.0'
  const [indexHtml, js, css] = await Promise.all([
    readAsset(options.assetDir, PEOPLE_UI_ASSETS.index),
    readAsset(options.assetDir, PEOPLE_UI_ASSETS.js),
    readAsset(options.assetDir, PEOPLE_UI_ASSETS.css),
  ])

  const assets: Record<string, PeopleLoopbackAsset> = {
    '/': { body: indexHtml, contentType: 'text/html; charset=utf-8' },
    [`/${PEOPLE_UI_ASSETS.js}`]: { body: js, contentType: 'text/javascript; charset=utf-8' },
    [`/${PEOPLE_UI_ASSETS.css}`]: { body: css, contentType: 'text/css; charset=utf-8' },
  }

  const roomsHandler = options.rooms === undefined ? undefined : createRoomsApiHandler(options.rooms)
  const inboxHandler = options.inbox === undefined ? undefined : createInboxApiHandler(options.inbox)
  const schedulerHandler = options.scheduler === undefined ? undefined : createSchedulerApiHandler(options.scheduler)
  const delegationHandler = options.delegation === undefined ? undefined : createDelegationApiHandler(options.delegation)
  const fallbackHandler = options.apiHandler ?? roomsHandler

  const onApiRequest = async (request: PeopleApiRequest): Promise<PeopleApiResponse> => {
    const queryAt = request.pathname.indexOf('?')
    const pathname = queryAt === -1 ? request.pathname : request.pathname.slice(0, queryAt)
    if (request.method === 'GET' && pathname === PEOPLE_UI_META_ROUTE) {
      return { status: 200, json: metaFor(options.rooms, version) }
    }
    if (options.focus !== undefined && pathname === PEOPLE_FOCUS_ROUTE) {
      return focusResponse(options.focus, request)
    }
    // The scheduler owns `/api/scheduler` and everything below it; composed
    // ahead of the rooms fallback so a malformed path there still 404s.
    if (schedulerHandler !== undefined && (pathname === '/api/scheduler' || pathname.startsWith('/api/scheduler/'))) {
      return schedulerHandler({ method: request.method, pathname: request.pathname, body: request.body })
    }
    // Delegation owns `/api/delegation` and everything below it; composed
    // ahead of the rooms fallback so an unknown delegation path still 404s.
    if (delegationHandler !== undefined && (pathname === '/api/delegation' || pathname.startsWith('/api/delegation/'))) {
      return delegationHandler({ method: request.method, pathname: request.pathname, body: request.body })
    }
    // The spool routes own `/api/inbox` and everything below it. With no inbox
    // seam the fallback handler answers (404), so an absent spool never looks live.
    if (inboxHandler !== undefined && (pathname === '/api/inbox' || pathname.startsWith('/api/inbox/'))) {
      return inboxHandler({ method: request.method, pathname: request.pathname, body: request.body })
    }
    if (fallbackHandler === undefined) {
      return { status: 404, json: { error: 'not found' } }
    }
    return fallbackHandler({ method: request.method, pathname: request.pathname, body: request.body })
  }

  const factory: LoopbackFactory = options.serverFactory ?? startPeopleLoopbackServer
  const server = await factory({ bootstrapHtml: indexHtml, assets, onApiRequest })

  let closePromise: Promise<void> | undefined
  return {
    port: server.port,
    bootUrl: server.bootUrl,
    close(): Promise<void> {
      closePromise ??= server.close()
      return closePromise
    },
  }
}
