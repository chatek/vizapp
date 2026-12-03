/**
 * S2 routes — the HTTP face of the REAL VClaw inbox spool, served on the S0
 * loopback server's `onApiRequest` seam (cookie + Origin + Host + body caps
 * already enforced there, before this handler runs).
 *
 * Structural on purpose: the handler depends on the `InboxReader` shape, not
 * on `VclawInboxService`, so its tests inject a fake and this module never
 * touches the filesystem or the watcher.
 *
 * `read()` returning `undefined` is NOT an empty inbox: the response carries
 * `snapshot: null`, and the UI renders UNAVAILABLE. A fabricated empty LIVE
 * snapshot would claim a session that does not exist.
 */

import type { VclawInboxSnapshot } from '../../../src/types/api'

/** The spool read seam; `VclawInboxService` is adapted to this by the caller. */
export interface InboxReader {
  /** The current snapshot, or `undefined` when the inbox cannot be read at all. */
  read(): Promise<VclawInboxSnapshot | undefined>
  /** Re-read the spool now; absent means the route reports 501. */
  refresh?(): Promise<unknown>
}

export interface InboxApiRequest {
  method: 'GET' | 'POST'
  /** Pathname (query string may be appended by the listener). */
  pathname: string
  body: unknown
}

export interface InboxApiResult {
  status: number
  json: unknown
}

const INBOX_PATH = '/api/inbox'
const REFRESH_PATH = '/api/inbox/refresh'

/**
 * Build the handler the loopback server calls after auth. Never throws:
 * a reader failure is `500 { error: 'internal' }` with no detail.
 *
 * The snapshot carries no secrets (no tokens, seeds or nkeys) — only the
 * state label, identity-source NAME, spool path, messages and counts.
 */
export function createInboxApiHandler(
  reader: InboxReader
): (request: InboxApiRequest) => Promise<InboxApiResult> {
  return async (request) => {
    const queryAt = request.pathname.indexOf('?')
    const pathname = queryAt === -1 ? request.pathname : request.pathname.slice(0, queryAt)

    if (pathname !== INBOX_PATH && pathname !== REFRESH_PATH) {
      return { status: 404, json: { error: 'not found' } }
    }

    if (pathname === INBOX_PATH) {
      if (request.method !== 'GET') return { status: 405, json: { error: 'method not allowed' } }
      try {
        const snapshot = await reader.read()
        return { status: 200, json: { snapshot: snapshot ?? null } }
      } catch {
        return { status: 500, json: { error: 'internal' } }
      }
    }

    if (request.method !== 'POST') return { status: 405, json: { error: 'method not allowed' } }
    if (reader.refresh === undefined) return { status: 501, json: { error: 'refresh unsupported' } }
    try {
      await reader.refresh()
      return { status: 204, json: undefined }
    } catch {
      return { status: 500, json: { error: 'internal' } }
    }
  }
}
