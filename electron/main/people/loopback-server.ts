/**
 * Spike B — hardened loopback UI server for the People app.
 *
 * Threat model (full note: docs/lanes/2026-12-03-s0-spike-b-loopback.md):
 * the listener is reachable by every other local process and by any origin
 * loaded in the Browser pane. Defences, in request order:
 *
 * 1. Bind 127.0.0.1 only, ephemeral port — nothing exposed off-host.
 * 2. The boot URL carries the per-boot 32-byte token in the URL *fragment*,
 *    which browsers never transmit, so it never lands in server logs,
 *    proxies or Referer headers.
 * 3. The bootstrap page (the ONLY unauthenticated route) POSTs the fragment
 *    token to /auth/exchange; the server swaps it exactly once for an
 *    opaque, HttpOnly, SameSite=Strict, Path=/ session cookie. Scripts in
 *    other origins cannot read a HttpOnly cookie; SameSite=Strict stops
 *    cross-site requests from carrying it at all.
 * 4. Every authenticated or state-changing request must present BOTH the
 *    cookie (else 401) AND `Origin: http://127.0.0.1:<port>` exactly (else
 *    403) — so a foreign origin that steals nothing still cannot act, and a
 *    forged Origin (DNS rebinding serves a name that resolves here) fails
 *    the exact-string check. The Host header is held to the same value as
 *    a second rebinding guard.
 * 5. Bounds: 1 MiB body cap (413), URL length cap (414), JSON-only POST
 *    bodies (415). No CORS headers are ever emitted; no `runInPage`; no
 *    filesystem reads — the only served bytes are the embedded bootstrap
 *    page.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

const HOSTNAME = '127.0.0.1'
const TOKEN_BYTES = 32
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024
const DEFAULT_MAX_URL_LENGTH = 2048
const SESSION_COOKIE_NAME = 'people_session'
const BOOTSTRAP_PATH = '/bootstrap'
const EXCHANGE_PATH = '/auth/exchange'
const SESSION_PATH = '/api/session'

/** Minimal default page: reads the fragment token, exchanges it, then probes the session. */
const DEFAULT_BOOTSTRAP_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>People</title>
</head>
<body>
<p id="status">starting…</p>
<script>
(function () {
  var status = document.getElementById('status')
  var match = /^#token=([A-Za-z0-9_-]+)$/.exec(window.location.hash)
  if (!match) {
    status.textContent = 'missing token'
    return
  }
  fetch('/auth/exchange', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: match[1] })
  }).then(function (res) {
    if (!res.ok) throw new Error('exchange failed: ' + res.status)
    return fetch('/api/session', { credentials: 'same-origin' })
  }).then(function (res) {
    if (!res.ok) throw new Error('session check failed: ' + res.status)
    status.textContent = 'ready'
  }).catch(function (err) {
    status.textContent = String(err)
  })
})()
</script>
</body>
</html>`

export interface PeopleApiRequest {
  method: 'GET' | 'POST'
  /** Path plus query string (e.g. `/api/room/x/replay?sinceSeq=7`). */
  pathname: string
  /** Parsed JSON body for POSTs; undefined for GETs. */
  body: unknown
}

export interface PeopleApiResponse {
  status: number
  /** JSON payload to return (if any). */
  json?: unknown
}

export interface PeopleLoopbackAsset {
  body: string
  contentType: string
}

export interface PeopleLoopbackOptions {
  /** Replaces the embedded bootstrap page. Must be self-contained HTML. */
  bootstrapHtml?: string
  /**
   * Unauthenticated static assets served on exact paths (`/app.js`, `/`, …).
   * When supplied, a non-`/api/*` path that is neither an asset nor the
   * bootstrap page is a 404 instead of falling through to the auth gate.
   */
  assets?: Record<string, PeopleLoopbackAsset>
  /** POST body cap in bytes. Default 1 MiB. */
  maxBodyBytes?: number
  /** Request-target length cap. Default 2048. */
  maxUrlLength?: number
  /**
   * Optional seam for authenticated API routes (the S1 extension wiring).
   * Runs only after cookie + Origin checks pass. Throwing yields a 500 with
   * no error detail.
   */
  onApiRequest?: (request: PeopleApiRequest) => PeopleApiResponse | Promise<PeopleApiResponse>
}

export interface PeopleLoopbackServer {
  /** Bound port on 127.0.0.1. */
  port: number
  /**
   * Boot URL with the single-use token in the FRAGMENT. Hand to the shell to
   * open once; the fragment never reaches this server's logs.
   */
  bootUrl: string
  /** Stops the listener and destroys all open connections. */
  close: () => Promise<void>
}

function statusResponse(res: ServerResponse, status: number, json?: unknown): void {
  const body = json === undefined ? '' : JSON.stringify(json)
  res.writeHead(status, {
    'content-type': json === undefined ? 'text/plain; charset=utf-8' : 'application/json',
    'content-length': String(Buffer.byteLength(body)),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  })
  res.end(body)
}

/** Length-independent comparison: sha-256 first so timingSafeEqual sees equal lengths. */
function secretEquals(a: Buffer, b: Buffer): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest())
}

function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>()
  if (header === undefined) return cookies
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const name = part.slice(0, eq).trim()
    const value = part.slice(eq + 1).trim()
    if (name.length > 0) cookies.set(name, value)
  }
  return cookies
}

export function startPeopleLoopbackServer(options: PeopleLoopbackOptions = {}): Promise<PeopleLoopbackServer> {
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const maxUrlLength = options.maxUrlLength ?? DEFAULT_MAX_URL_LENGTH
  const bootstrapHtml = options.bootstrapHtml ?? DEFAULT_BOOTSTRAP_HTML

  // Per-boot secrets. `token` is consumed (emptied) on first successful exchange.
  let token = randomBytes(TOKEN_BYTES)
  const sessionSecret = randomBytes(TOKEN_BYTES)

  let port = 0
  let closed = false

  const hasValidCookie = (req: IncomingMessage): boolean => {
    const value = parseCookies(req.headers.cookie).get(SESSION_COOKIE_NAME)
    // The cookie carries base64url text; compare the DECODED bytes with the secret.
    return value !== undefined && secretEquals(Buffer.from(value, 'base64url'), sessionSecret)
  }

  /**
   * Origin + Host gate for every route except the static bootstrap page.
   * Host must always match (DNS-rebinding guard). Origin is required for
   * state-changing methods: browsers send it on POST, so a cross-site form
   * post is rejected. Same-origin GET carries no Origin by spec — safe
   * methods are accepted without it, and the SameSite=Strict cookie already
   * stops a cross-site page from bringing the session along. A present-but-
   * foreign Origin is rejected on every method.
   */
  const passesOriginCheck = (req: IncomingMessage): boolean => {
    if (req.headers.host !== `${HOSTNAME}:${port}`) return false
    if (req.headers.origin === undefined) return req.method === 'GET'
    return req.headers.origin === `http://${HOSTNAME}:${port}`
  }

  const exchange = (res: ServerResponse, body: unknown): void => {
    const claimed = typeof body === 'object' && body !== null && 'token' in body ? body.token : undefined
    // The boot URL carries the token as base64url; decode before comparing.
    if (
      typeof claimed !== 'string' ||
      token.length === 0 ||
      !secretEquals(Buffer.from(claimed, 'base64url'), token)
    ) {
      statusResponse(res, 403, { error: 'forbidden' })
      return
    }
    token = Buffer.alloc(0) // single use: burn it
    res.writeHead(204, {
      'set-cookie': `${SESSION_COOKIE_NAME}=${sessionSecret.toString('base64url')}; HttpOnly; SameSite=Strict; Path=/`,
      'cache-control': 'no-store'
    })
    res.end()
  }

  const handleApi = (
    res: ServerResponse,
    method: 'GET' | 'POST',
    pathname: string,
    search: string,
    body: unknown
  ): void => {
    if (method === 'GET' && pathname === SESSION_PATH) {
      statusResponse(res, 200, { ok: true })
      return
    }
    const handler = options.onApiRequest
    if (handler === undefined) {
      statusResponse(res, 404, { error: 'not found' })
      return
    }
    // The seam receives path + query (`/api/room/x/replay?sinceSeq=7`); the
    // built-in session route above still matches on the bare pathname.
    const requestPath = `${pathname}${search}`
    const request: PeopleApiRequest =
      method === 'POST' ? { method, pathname: requestPath, body } : { method, pathname: requestPath, body: undefined }
    try {
      const result = handler(request)
      if (result instanceof Promise) {
        void result.then(
          (value) => statusResponse(res, value.status, value.json),
          () => statusResponse(res, 500, { error: 'internal' })
        )
      } else {
        statusResponse(res, result.status, result.json)
      }
    } catch {
      statusResponse(res, 500, { error: 'internal' })
    }
  }

  const server = createServer((req, res) => {
    const url = req.url ?? '/'
    if (url.length > maxUrlLength) {
      statusResponse(res, 414, { error: 'uri too long' })
      return
    }
    let pathname = '/'
    let search = ''
    try {
      const parsed = new URL(url, `http://${HOSTNAME}:${port}`)
      pathname = parsed.pathname
      search = parsed.search
    } catch {
      statusResponse(res, 400, { error: 'bad request target' })
      return
    }

    // Static assets (unauthenticated): exact-path lookup, GET only. The
    // bundle is generated at build time and contains no boot secrets.
    const asset = options.assets?.[pathname]
    if (asset !== undefined) {
      if (req.method !== 'GET') {
        statusResponse(res, 405, { error: 'method not allowed' })
        return
      }
      res.writeHead(200, {
        'content-type': asset.contentType,
        'content-length': String(Buffer.byteLength(asset.body)),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff'
      })
      res.end(asset.body)
      return
    }

    // The one static, unauthenticated asset. No Origin requirement: plain
    // navigations and prefetched loads carry none.
    if (pathname === BOOTSTRAP_PATH) {
      if (req.method !== 'GET') {
        statusResponse(res, 405, { error: 'method not allowed' })
      }
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-length': String(Buffer.byteLength(bootstrapHtml)),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff'
      })
      res.end(bootstrapHtml)
      return
    }

    // With a static asset tree configured, unknown non-API paths are 404s
    // (a missing bundle file), not auth failures. `/api/*` and the exchange
    // keep their existing gates.
    if (
      options.assets !== undefined &&
      pathname !== EXCHANGE_PATH &&
      pathname !== '/api' &&
      !pathname.startsWith('/api/')
    ) {
      statusResponse(res, 404, { error: 'not found' })
      return
    }

    if (req.method !== 'GET' && req.method !== 'POST') {
      statusResponse(res, 405, { error: 'method not allowed' })
      return
    }

    // Drain so the client can always read the response even on early rejects.
    const finishWithoutBody = (status: number, json?: unknown): void => {
      req.resume()
      statusResponse(res, status, json)
    }

    if (!passesOriginCheck(req)) {
      finishWithoutBody(403, { error: 'forbidden' })
      return
    }

    if (req.method === 'POST') {
      const contentType = req.headers['content-type']
      if (contentType === undefined || !/^application\/json\s*(;|$)/i.test(contentType.trim())) {
        finishWithoutBody(415, { error: 'json only' })
        return
      }
      const declared = req.headers['content-length']
      if (declared !== undefined && Number(declared) > maxBodyBytes) {
        finishWithoutBody(413, { error: 'payload too large' })
        return
      }
      const chunks: Buffer[] = []
      let received = 0
      let overCap = false
      req.on('data', (chunk: Buffer) => {
        received += chunk.length
        if (received > maxBodyBytes) {
          overCap = true
          statusResponse(res, 413, { error: 'payload too large' })
          req.destroy() // response already sent; do not buffer more
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => {
        if (overCap) return
        const raw = Buffer.concat(chunks)
        let body: unknown
        if (raw.length > 0) {
          try {
            body = JSON.parse(raw.toString('utf8'))
          } catch {
            statusResponse(res, 400, { error: 'invalid json' })
            return
          }
        }
        if (pathname === EXCHANGE_PATH) {
          exchange(res, body)
          return
        }
        if (hasValidCookie(req)) {
          handleApi(res, 'POST', pathname, search, body)
        } else {
          statusResponse(res, 401, { error: 'unauthorized' })
        }
      })
      return
    }

    // GET, past the Origin gate.
    if (hasValidCookie(req)) {
      handleApi(res, 'GET', pathname, search, undefined)
    } else {
      statusResponse(res, 401, { error: 'unauthorized' })
    }
  })

  server.on('clientError', (_err, socket) => {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
  })

  // ES2022 lib has no Promise.withResolvers; the executor form is required
  // by the tsconfig target here.
  return new Promise<PeopleLoopbackServer>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, HOSTNAME, () => {
      const address = server.address() as AddressInfo
      port = address.port
      resolve({
        port,
        bootUrl: `http://${HOSTNAME}:${port}${BOOTSTRAP_PATH}#token=${token.toString('base64url')}`,
        close: () =>
          new Promise<void>((resolveClose, rejectClose) => {
            // Idempotent: a second close is a safe no-op resolution.
            if (closed) {
              resolveClose()
              return
            }
            closed = true
            server.close((err) => (err === undefined ? resolveClose() : rejectClose(err)))
            server.closeAllConnections?.()
          })
      })
    })
  })
}
