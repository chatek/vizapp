import { request as httpRequest } from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startPeopleLoopbackServer, type PeopleLoopbackServer } from '../../electron/main/people/loopback-server'

// Spike B — the curl-matrix for the hardened loopback UI server, as unit
// tests against the real node:http listener on 127.0.0.1:<ephemeral>.
//
// Transport note: these tests use node:http, not fetch. The `Origin` header is
// a forbidden request header under the fetch spec — undici silently drops it —
// and a server whose whole CSRF story is `Origin` must be tested through a
// client that can actually send it (also `Host` for the DNS-rebinding row).
//
// Matrix rows: no cookie → 401; cookie + own Origin → 200; cookie + foreign
// Origin → 403; absent Origin (POST and protected GET) → 403; token exchange
// exactly once (second attempt 403); cookie attributes (HttpOnly,
// SameSite=Strict, Path=/, no Secure on loopback); body over cap → 413;
// non-JSON POST → 415; oversized URL → 414; no CORS headers; onApiRequest
// seam; close().

interface Reply {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

let server: PeopleLoopbackServer
let origin: string
let token: string
let cookie: string

beforeEach(async () => {
  server = await startPeopleLoopbackServer()
  origin = `http://127.0.0.1:${server.port}`
  const fragment = server.bootUrl.split('#')[1] ?? ''
  token = fragment.replace(/^token=/, '')
  cookie = ''
})

afterEach(async () => {
  await server.close()
})

/** One raw HTTP round-trip; headers are sent verbatim (Origin, Host, cookie). */
function call(
  path: string,
  options: { method?: 'GET' | 'POST'; port?: number; headers?: Record<string, string>; body?: string } = {}
): Promise<Reply> {
  const port = options.port ?? server.port
  return new Promise<Reply>((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method: options.method ?? 'GET',
        headers: options.headers ?? {}
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') })
        })
      }
    )
    req.on('error', reject)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

function ownOriginHeaders(port: number, extra: Record<string, string> = {}): Record<string, string> {
  return { origin: `http://127.0.0.1:${port}`, ...extra }
}

async function exchange(
  requestToken: string,
  requestOrigin: string | null,
  port: number = server.port
): Promise<Reply> {
  return call('/auth/exchange', {
    method: 'POST',
    port,
    headers: {
      'content-type': 'application/json',
      ...(requestOrigin === null ? {} : { origin: requestOrigin })
    },
    body: JSON.stringify({ token: requestToken })
  })
}

/** Full happy-path bootstrap: exchange the fragment token for the session cookie. */
async function bootstrap(): Promise<Reply> {
  const response = await exchange(token, origin)
  const setCookie = response.headers['set-cookie']
  const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie
  if (raw !== undefined) cookie = raw.split(';')[0] ?? ''
  return response
}

describe('people loopback server', () => {
  it('binds 127.0.0.1 on an ephemeral port and exposes a fragment boot URL', () => {
    expect(server.port).toBeGreaterThan(0)
    expect(server.bootUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/bootstrap#token=[A-Za-z0-9_-]{43}$/)
  })

  it('serves the bootstrap page unauthenticated with any or absent Origin', async () => {
    for (const origin_ of [origin, null, 'http://evil.example']) {
      const response = await call('/bootstrap', {
        headers: origin_ === null ? {} : { origin: origin_ }
      })
      expect(response.status).toBe(200)
      expect(String(response.headers['content-type'])).toContain('text/html')
      // The static page must not embed the token or the cookie secret.
      expect(response.body).not.toContain(token)
      if (cookie !== '') expect(response.body).not.toContain(cookie)
    }
  })

  it('rejects protected GET without a cookie → 401', async () => {
    await bootstrap()
    const response = await call('/api/session', { headers: ownOriginHeaders(server.port) })
    expect(response.status).toBe(401)
  })

  it('accepts protected GET with a valid cookie and own Origin → 200', async () => {
    await bootstrap()
    const response = await call('/api/session', {
      headers: ownOriginHeaders(server.port, { cookie })
    })
    expect(response.status).toBe(200)
    expect(JSON.parse(response.body)).toEqual({ ok: true })
  })

  it('rejects a valid cookie with a foreign Origin → 403', async () => {
    await bootstrap()
    const response = await call('/api/session', {
      headers: { origin: 'http://evil.example', cookie }
    })
    expect(response.status).toBe(403)
  })

  it('accepts an absent Origin on protected GET (safe method, SameSite=Strict) → 200', async () => {
    // Browsers do not send Origin on same-origin GET; requiring it would 403
    // the app's own UI. Safe methods are accepted without it.
    await bootstrap()
    const response = await call('/api/session', { headers: { cookie } })
    expect(response.status).toBe(200)
    expect(JSON.parse(response.body)).toEqual({ ok: true })
  })

  it('rejects a present-but-foreign Origin on protected GET → 403', async () => {
    await bootstrap()
    const response = await call('/api/session', { headers: { cookie, origin: 'http://evil.example' } })
    expect(response.status).toBe(403)
  })

  it('rejects an absent Origin on the exchange POST → 403', async () => {
    const response = await exchange(token, null)
    expect(response.status).toBe(403)
    expect(response.headers['set-cookie']).toBeUndefined()
  })

  it('exchanges the token exactly once; a second attempt is 403 without a cookie', async () => {
    const first = await bootstrap()
    expect(first.status).toBe(204)
    const setCookieHeader = first.headers['set-cookie']
    const setCookie = Array.isArray(setCookieHeader) ? setCookieHeader[0] ?? '' : setCookieHeader ?? ''
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('SameSite=Strict')
    expect(setCookie).toContain('Path=/')
    expect(setCookie).not.toContain('Secure')

    const second = await exchange(token, origin)
    expect(second.status).toBe(403)
    expect(second.headers['set-cookie']).toBeUndefined()
    expect(second.body).not.toContain(token)
  })

  it('rejects a wrong token → 403, no cookie issued, token stays live', async () => {
    const wrong = await exchange('A'.repeat(43), origin)
    expect(wrong.status).toBe(403)
    expect(wrong.headers['set-cookie']).toBeUndefined()
    const good = await exchange(token, origin)
    expect(good.status).toBe(204)
  })

  it('never echoes the token in any response body', async () => {
    await bootstrap()
    const probes = await Promise.all([
      call('/api/session', { headers: ownOriginHeaders(server.port, { cookie }) }),
      call('/api/session', { headers: ownOriginHeaders(server.port) }),
      call('/api/session', { headers: { origin: 'http://evil.example', cookie } }),
      call('/nope', { headers: ownOriginHeaders(server.port, { cookie }) })
    ])
    for (const probe of probes) {
      expect(probe.body).not.toContain(token)
    }
  })

  it('rejects POST bodies over the cap → 413', async () => {
    const huge = 'x'.repeat(1024 * 1024 + 1)
    const response = await call('/auth/exchange', {
      method: 'POST',
      headers: { ...ownOriginHeaders(server.port), 'content-type': 'application/json' },
      body: JSON.stringify({ token: huge })
    })
    expect(response.status).toBe(413)
  })

  it('rejects non-JSON POST content types → 415', async () => {
    const response = await call('/auth/exchange', {
      method: 'POST',
      headers: { ...ownOriginHeaders(server.port), 'content-type': 'text/plain' },
      body: token
    })
    expect(response.status).toBe(415)
  })

  it('rejects oversized URLs → 414', async () => {
    await bootstrap()
    const response = await call(`/api/session?pad=${'x'.repeat(3000)}`, {
      headers: ownOriginHeaders(server.port, { cookie })
    })
    expect(response.status).toBe(414)
  })

  it('emits no CORS headers on any route', async () => {
    await bootstrap()
    const responses = [
      await call('/bootstrap'),
      await call('/api/session', { headers: ownOriginHeaders(server.port, { cookie }) }),
      await call('/api/session', { headers: { origin: 'http://evil.example', cookie } })
    ]
    for (const response of responses) {
      expect(response.headers['access-control-allow-origin']).toBeUndefined()
      expect(response.headers['access-control-allow-credentials']).toBeUndefined()
    }
  })

  it('routes authenticated API calls through the onApiRequest seam', async () => {
    const calls: string[] = []
    const scoped = await startPeopleLoopbackServer({
      onApiRequest: (request) => {
        calls.push(`${request.method} ${request.pathname}`)
        return { status: 201, json: { echo: request.body } }
      }
    })
    try {
      const scopedToken = (scoped.bootUrl.split('#')[1] ?? '').replace(/^token=/, '')
      const exchanged = await exchange(scopedToken, `http://127.0.0.1:${scoped.port}`, scoped.port)
      const setCookieHeader = exchanged.headers['set-cookie']
      const scopedCookie =
        (Array.isArray(setCookieHeader) ? setCookieHeader[0] ?? '' : setCookieHeader ?? '').split(';')[0] ?? ''
      const response = await call('/api/rooms', {
        method: 'POST',
        port: scoped.port,
        headers: {
          ...ownOriginHeaders(scoped.port, { cookie: scopedCookie }),
          'content-type': 'application/json'
        },
        body: JSON.stringify({ hello: 'world' })
      })
      expect(response.status).toBe(201)
      expect(JSON.parse(response.body)).toEqual({ echo: { hello: 'world' } })
      // Built-in route still wins over the seam.
      const session = await call('/api/session', {
        port: scoped.port,
        headers: ownOriginHeaders(scoped.port, { cookie: scopedCookie })
      })
      expect(session.status).toBe(200)
      expect(calls).toEqual(['POST /api/rooms'])
    } finally {
      await scoped.close()
    }
  })

  it('close() stops the listener', async () => {
    await bootstrap()
    await server.close()
    await expect(
      call('/api/session', { headers: ownOriginHeaders(server.port, { cookie }) })
    ).rejects.toThrow()
    // A second close is a safe no-op resolution.
    await expect(server.close()).resolves.toBeUndefined()
  })

  it('rejects Host headers that do not match the bound address', async () => {
    await bootstrap()
    // DNS-rebinding shape: evil.example resolves to 127.0.0.1 and the page
    // from there carries the rebound Host.
    const response = await call('/api/session', {
      headers: ownOriginHeaders(server.port, { cookie, host: 'evil.example' })
    })
    expect(response.status).toBe(403)
  })
})
