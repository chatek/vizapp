import { generateKeyPairSync, sign as rsaSign } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { VIZSHOW_API_BASE } from '../../electron/main/vizshare/api'
import {
  isSharePage,
  startVizShare,
  type VizShareApp,
  type VizShareHandle,
  type VizShareWebContents,
} from '../../electron/main/vizshare/index'
import { OIDC_CLIENT_ID, OIDC_ISSUER, OIDC_JWKS_URI, OIDC_SCOPES, OIDC_TOKEN_ENDPOINT, type SafeStorageLike, type VizShareFetch } from '../../electron/main/vizshare/oidc'

// Behavioural pins for the Electron-side share broker entry point
// (vizshare/index.ts): the loopback server lifecycle, the two capability
// files (userData + ~/.vizmaster), the per-webContents capability injection
// and revocation, and the full human sign-in round trip through the real
// loopback HTTP surface. Electron objects are structural: `app`, `session`,
// `shell` and `safeStorage` are fakes; `fetch` is routed to the IdP and
// registry stubs. `HOME` is pointed at a temp directory so the C1 home-file
// delivery never touches the real user home.

const signingKeys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const signingJwk = {
  ...(signingKeys.publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
  kid: 'test-key',
  use: 'sig',
}

const plainSafeStorage: SafeStorageLike = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(value, 'utf8'),
  decryptString: (buffer: Buffer) => buffer.toString('utf8'),
}

const DASHBOARD_ORIGIN = 'http://localhost:5173'
const DASHBOARD_URL = `${DASHBOARD_ORIGIN}/dashboard`
const REGISTRY_MINE_URL = `${VIZSHOW_API_BASE}/api/vizshows/mine`

interface GuestContents extends VizShareWebContents {
  emit(event: string): void
  scripts: string[]
  url: string
  destroyed: boolean
  getUrlThrows: boolean
  executeRejects: boolean
  capturedRects: Array<{ x: number; y: number; width: number; height: number } | undefined>
}

function fakeContents(id: number, url: string): GuestContents {
  const listeners = new Map<string, Array<() => void>>()
  const contents: GuestContents = {
    id,
    url,
    destroyed: false,
    getUrlThrows: false,
    executeRejects: false,
    scripts: [],
    capturedRects: [],
    isDestroyed: () => contents.destroyed,
    getURL: () => {
      if (contents.getUrlThrows) throw new Error('webContents is gone')
      return contents.url
    },
    executeJavaScript: (code: string) => {
      contents.scripts.push(code)
      return contents.executeRejects ? Promise.reject(new Error('injection refused')) : Promise.resolve(null)
    },
    capturePage: async (rect: { x: number; y: number; width: number; height: number }) => {
      contents.capturedRects.push(rect)
      return { toDataURL: () => 'data:image/png;base64,QUJD' }
    },
    on: (event, listener) => {
      const current = listeners.get(event) ?? []
      current.push(listener)
      listeners.set(event, current)
    },
    emit: (event: string) => {
      for (const listener of listeners.get(event) ?? []) listener()
    },
  }
  return contents
}

type WebContentsCreatedHandler = (event: unknown, contents: VizShareWebContents) => void

interface FakeApp extends VizShareApp {
  handlers: Map<string, Set<WebContentsCreatedHandler>>
}
function fakeApp(userData: string): FakeApp {
  const handlers = new Map<string, Set<WebContentsCreatedHandler>>()
  return {
    handlers,
    getPath: (name: 'userData') => {
      if (name !== 'userData') throw new Error(`unexpected app.getPath('${name}')`)
      return userData
    },
    on: (event: 'web-contents-created', handler: WebContentsCreatedHandler) => {
      const current = handlers.get(event) ?? new Set()
      current.add(handler)
      handlers.set(event, current)
    },
    removeListener: (event: 'web-contents-created', handler: WebContentsCreatedHandler) => {
      handlers.get(event)?.delete(handler)
    },
  }
}

interface RecordedCall {
  url: string
  init: RequestInit | undefined
}

interface Started {
  handle: VizShareHandle
  app: FakeApp
  shellUrls: string[]
  calls: RecordedCall[]
}

/** IdP + registry stubs; also serves as `session.defaultSession.fetch`. */
function stubFetch(shellUrls: string[], mineRows: unknown[]): VizShareFetch {
  return async (input: string, init?: RequestInit): Promise<Response> => {
    if (input === OIDC_TOKEN_ENDPOINT) {
      // The id_token is minted per request: exp tracks the wall clock and the
      // nonce matches the pending sign-in that produced the authorize URL.
      const nonce = shellUrls.length > 0 ? new URL(shellUrls[0]!).searchParams.get('nonce') : undefined
      const payload = {
        iss: OIDC_ISSUER,
        aud: OIDC_CLIENT_ID,
        exp: Math.floor((Date.now() + 3_600_000) / 1000),
        sub: 'user-1',
        groups: ['vcc'],
        email: 'chance@vclawhub.com',
        name: 'Chance',
        ...(nonce === null || nonce === undefined ? {} : { nonce }),
      }
      const headerPart = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-key' })).toString('base64url')
      const payloadPart = Buffer.from(JSON.stringify(payload)).toString('base64url')
      const signature = rsaSign('RSA-SHA256', Buffer.from(`${headerPart}.${payloadPart}`), signingKeys.privateKey)
      const idToken = `${headerPart}.${payloadPart}.${Buffer.from(signature).toString('base64url')}`
      return new Response(JSON.stringify({ access_token: 'at-1', id_token: idToken, expires_in: 900 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (input === OIDC_JWKS_URI) {
      return new Response(JSON.stringify({ keys: [signingJwk] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (input === REGISTRY_MINE_URL) {
      return new Response(JSON.stringify(mineRows), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response('no stub for this URL', { status: 599 })
  }
}

async function startWithStubbedIdp(options: { mineRows?: unknown[] } = {}): Promise<Started> {
  const calls: RecordedCall[] = []
  const shellUrls: string[] = []
  const recordingFetch: VizShareFetch = async (input: string, init?: RequestInit) => {
    const response = await stubFetch(shellUrls, options.mineRows ?? [])(input, init)
    calls.push({ url: input, init })
    return response
  }
  const userData = mkdtempSync(join(tmpdir(), 'vizshare-start-'))
  const app = fakeApp(userData)
  const handle = await startVizShare({
    app,
    session: { defaultSession: { fetch: recordingFetch } },
    shell: { openExternal: async (url: string) => { shellUrls.push(url) } },
    safeStorage: plainSafeStorage,
    fetch: recordingFetch,
  })
  return { handle, app, shellUrls, calls }
}

/** Register a fake guest and load it so the broker injects its capability. */
function loadGuest(started: Started, contents: GuestContents): string {
  const handler = [...(started.app.handlers.get('web-contents-created') ?? [])][0]
  expect(handler).toBeDefined()
  handler?.(null, contents)
  contents.emit('did-finish-load')
  return capabilityOf(contents.scripts.at(-1) ?? '')
}

/** The injected script freezes `{ port, cap }` onto `window.__vizshare`. */
function capabilityOf(script: string): string {
  const cap = /"cap":"([^"]+)"/.exec(script)?.[1] ?? ''
  expect(cap).toMatch(/^[A-Za-z0-9_-]{40,}$/)
  return cap
}

/** Reads and narrows the JSON capability file the broker delivers to agents. */
function readCapabilityFile(path: string): { version: number; pid: number; port: number; cap: string } {
  const payload: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (typeof payload !== 'object' || payload === null) throw new Error(`capability file at ${path} is not an object`)
  const { version, pid, port, cap } = payload as Record<string, unknown>
  if (typeof version !== 'number' || typeof pid !== 'number' || typeof port !== 'number' || typeof cap !== 'string') {
    throw new Error(`capability file at ${path} has the wrong shape`)
  }
  return { version, pid, port, cap }
}

/** A registry row carrying every agent-projected field (fixture filler only). */
function mineRecord(): Record<string, unknown> {
  return {
    id: '01TESTVIZSHOWID0000000000',
    tutorialId: 'unit-circle',
    status: 'draft',
    revision: 1,
    title: 'Unit circle at sixty degrees',
    author: { name: 'Fixture Author', subHmac: 'fake-sub-hmac-not-a-credential' },
    consent: { publicListing: true, adult: true, guardian: false },
    promptExcerpt: 'Show me the unit circle',
    prompt: 'Show me the unit circle, in full',
    promptPublished: true,
  }
}

const roots: string[] = []
const originalHome = process.env.HOME
let homeRoot: string

beforeEach(() => {
  homeRoot = mkdtempSync(join(tmpdir(), 'vizshare-home-'))
  roots.push(homeRoot)
  process.env.HOME = homeRoot
})

afterEach(() => {
  process.env.HOME = originalHome
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('isSharePage', () => {
  it('accepts exactly the dashboard dev origins', () => {
    for (const origin of ['http://localhost:5174', 'http://127.0.0.1:5174', 'http://localhost:5173', 'http://127.0.0.1:5173']) {
      expect(isSharePage(`${origin}/anything`)).toBe(true)
    }
    expect(isSharePage('https://localhost:5173/secure')).toBe(false)
    expect(isSharePage('http://localhost:9999/other-port')).toBe(false)
    expect(isSharePage('http://evil.example/5173')).toBe(false)
    expect(isSharePage('not a url at all')).toBe(false)
  })
})

describe('startVizShare', () => {
  it('binds a loopback server, writes both capability files, and exposes the redirect URI', async () => {
    const started = await startWithStubbedIdp()
    try {
      const { handle } = started
      expect(handle.port).toBeGreaterThan(0)
      expect(handle.redirectUri).toBe(`http://127.0.0.1:${handle.port}/callback`)
      for (const path of [handle.agentCapabilityPath, handle.agentCapabilityHomePath]) {
        expect(readCapabilityFile(path)).toMatchObject({ version: 1, pid: process.pid, port: handle.port })
        expect(readCapabilityFile(path).cap).toMatch(/^[A-Za-z0-9_-]{40,}$/)
        expect(statSync(path).mode & 0o777).toBe(0o600)
      }
      expect(handle.agentCapabilityHomePath).toBe(join(homeRoot, '.vizmaster', 'vizshare-agent-cap'))
      // No temporary sibling is left behind by the atomic replace.
      expect(readdirSync(join(homeRoot, '.vizmaster'))).toEqual(['vizshare-agent-cap'])
    } finally {
      await started.handle.close()
    }
  })

  it('gates dashboard routes on the Origin allow-list before the capability', async () => {
    const started = await startWithStubbedIdp()
    try {
      const base = `http://127.0.0.1:${started.handle.port}`
      const anonymous = await fetch(`${base}/v1/auth/status`)
      expect(anonymous.status).toBe(403)
      expect(await anonymous.json()).toMatchObject({ error: 'forbidden_origin' })

      const foreignOrigin = await fetch(`${base}/v1/auth/status`, { headers: { origin: 'http://evil.example' } })
      expect(foreignOrigin.status).toBe(403)
      expect(await foreignOrigin.json()).toMatchObject({ error: 'forbidden_origin' })

      const badCap = await fetch(`${base}/v1/auth/status`, {
        headers: { origin: DASHBOARD_ORIGIN, 'x-vizshare-cap': 'not-a-cap' },
      })
      expect(badCap.status).toBe(403)
      expect(await badCap.json()).toMatchObject({ error: 'invalid_cap' })

      // An OPTIONS preflight from a dashboard origin passes without a cap.
      const preflight = await fetch(`${base}/v1/auth/status`, {
        method: 'OPTIONS',
        headers: { origin: DASHBOARD_ORIGIN, 'access-control-request-method': 'GET' },
      })
      expect(preflight.status).toBe(204)
      expect(preflight.headers.get('access-control-allow-origin')).toBe(DASHBOARD_ORIGIN)
      expect(preflight.headers.get('access-control-allow-methods')).toBe('GET, POST, OPTIONS')
    } finally {
      await started.handle.close()
    }
  })

  it('injects a per-guest capability on did-finish-load and serves auth status with it', async () => {
    const started = await startWithStubbedIdp()
    try {
      const contents = fakeContents(7, DASHBOARD_URL)
      const cap = loadGuest(started, contents)
      const response = await fetch(`http://127.0.0.1:${started.handle.port}/v1/auth/status`, {
        headers: { origin: DASHBOARD_ORIGIN, 'x-vizshare-cap': cap },
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ signedIn: false, user: null, expiresAt: null })
      // The renderer only ever receives the frozen port + cap pair.
      expect(contents.scripts.at(-1)).toContain('"port"')
      expect(contents.scripts.at(-1)).toContain('Object.freeze')
    } finally {
      await started.handle.close()
    }
  })

  it('drops the capability when the guest navigates away', async () => {
    const started = await startWithStubbedIdp()
    try {
      const contents = fakeContents(8, DASHBOARD_URL)
      const cap = loadGuest(started, contents)
      contents.url = 'https://evil.example/away'
      contents.emit('did-navigate')
      const response = await fetch(`http://127.0.0.1:${started.handle.port}/v1/auth/status`, {
        headers: { origin: DASHBOARD_ORIGIN, 'x-vizshare-cap': cap },
      })
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ error: 'invalid_cap' })
    } finally {
      await started.handle.close()
    }
  })

  it('drops the capability when the guest webContents is destroyed', async () => {
    const started = await startWithStubbedIdp()
    try {
      const contents = fakeContents(9, DASHBOARD_URL)
      const cap = loadGuest(started, contents)
      contents.emit('destroyed')
      const response = await fetch(`http://127.0.0.1:${started.handle.port}/v1/auth/status`, {
        headers: { origin: DASHBOARD_ORIGIN, 'x-vizshare-cap': cap },
      })
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ error: 'invalid_cap' })
    } finally {
      await started.handle.close()
    }
  })

  it('drops the capability when getURL throws during injection', async () => {
    const started = await startWithStubbedIdp()
    try {
      const contents = fakeContents(10, DASHBOARD_URL)
      contents.getUrlThrows = true
      const handler = [...(started.app.handlers.get('web-contents-created') ?? [])][0]
      handler?.(null, contents)
      contents.emit('did-finish-load')
      expect(contents.scripts).toHaveLength(0)
    } finally {
      await started.handle.close()
    }
  })

  it('drops the capability when the injection script is refused', async () => {
    const started = await startWithStubbedIdp()
    try {
      const contents = fakeContents(11, DASHBOARD_URL)
      contents.executeRejects = true
      const handler = [...(started.app.handlers.get('web-contents-created') ?? [])][0]
      handler?.(null, contents)
      contents.emit('did-finish-load')
      const cap = capabilityOf(contents.scripts.at(-1) ?? '')
      // The rejection is handled asynchronously: `void ... .catch(() => dropCap)`.
      await new Promise((resolve) => setImmediate(resolve))
      const response = await fetch(`http://127.0.0.1:${started.handle.port}/v1/auth/status`, {
        headers: { origin: DASHBOARD_ORIGIN, 'x-vizshare-cap': cap },
      })
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ error: 'invalid_cap' })
    } finally {
      await started.handle.close()
    }
  })

  it('does not inject a capability for a non-share page load', async () => {
    const started = await startWithStubbedIdp()
    try {
      const contents = fakeContents(12, 'https://evil.example/nope')
      const handler = [...(started.app.handlers.get('web-contents-created') ?? [])][0]
      handler?.(null, contents)
      contents.emit('did-finish-load')
      expect(contents.scripts).toHaveLength(0)
    } finally {
      await started.handle.close()
    }
  })

  it('rotates to a fresh capability on a second load of the same guest', async () => {
    const started = await startWithStubbedIdp()
    try {
      const contents = fakeContents(13, DASHBOARD_URL)
      const firstCap = loadGuest(started, contents)
      contents.emit('did-finish-load')
      const secondCap = capabilityOf(contents.scripts.at(-1) ?? '')
      expect(secondCap).not.toBe(firstCap)

      // The old capability died with the rotation.
      const stale = await fetch(`http://127.0.0.1:${started.handle.port}/v1/auth/status`, {
        headers: { origin: DASHBOARD_ORIGIN, 'x-vizshare-cap': firstCap },
      })
      expect(stale.status).toBe(403)
      const fresh = await fetch(`http://127.0.0.1:${started.handle.port}/v1/auth/status`, {
        headers: { origin: DASHBOARD_ORIGIN, 'x-vizshare-cap': secondCap },
      })
      expect(fresh.status).toBe(200)
    } finally {
      await started.handle.close()
    }
  })

  it('completes a full human sign-in through the loopback surface', async () => {
    const started = await startWithStubbedIdp()
    try {
      const contents = fakeContents(14, DASHBOARD_URL)
      const cap = loadGuest(started, contents)
      const base = `http://127.0.0.1:${started.handle.port}`

      const signIn = await fetch(`${base}/v1/auth/sign-in`, {
        method: 'POST',
        headers: { origin: DASHBOARD_ORIGIN, 'x-vizshare-cap': cap },
      })
      expect(signIn.status).toBe(202)
      expect(await signIn.json()).toEqual({ started: true })

      // The authorize URL was handed to the OS browser, not the renderer.
      expect(started.shellUrls).toHaveLength(1)
      const authorizeUrl = new URL(started.shellUrls[0]!)
      expect(`${authorizeUrl.origin}${authorizeUrl.pathname}`).toBe('https://auth.vclawhub.com/api/oidc/authorization')
      expect(authorizeUrl.searchParams.get('client_id')).toBe(OIDC_CLIENT_ID)
      expect(authorizeUrl.searchParams.get('scope')).toBe(OIDC_SCOPES)
      expect(authorizeUrl.searchParams.get('redirect_uri')).toBe(`${base}/callback`)
      const state = authorizeUrl.searchParams.get('state') ?? ''
      expect(state).not.toBe('')

      // The browser redirect hits /callback with no Origin and no cap.
      const callback = await fetch(`${base}/callback?code=auth-code&state=${encodeURIComponent(state)}`)
      expect(callback.status).toBe(200)
      const page = await callback.text()
      expect(page).toContain('Signed in')
      expect(page).toContain('Chance')

      const status = await fetch(`${base}/v1/auth/status`, {
        headers: { origin: DASHBOARD_ORIGIN, 'x-vizshare-cap': cap },
      })
      const body: unknown = await status.json()
      expect(body).toEqual({
        signedIn: true,
        user: { sub: 'user-1', email: 'chance@vclawhub.com', name: 'Chance', groups: ['vcc'] },
        expiresAt: expect.any(Number),
      })
      expect(typeof (body as { expiresAt: number }).expiresAt === 'number' && (body as { expiresAt: number }).expiresAt > Date.now()).toBe(true)

      // The session survives a broker restart (encrypted on-disk store).
      expect(existsSync(join(started.app.getPath('userData'), 'vizshare-auth.bin'))).toBe(true)
    } finally {
      await started.handle.close()
    }
  })

  it('serves the file-delivered agent capability, projected for the agent', async () => {
    const started = await startWithStubbedIdp({ mineRows: [mineRecord()] })
    try {
      // Complete a sign-in so the OIDC leg of the registry token source serves.
      const contents = fakeContents(15, DASHBOARD_URL)
      const cap = loadGuest(started, contents)
      const signIn = await fetch(`http://127.0.0.1:${started.handle.port}/v1/auth/sign-in`, {
        method: 'POST',
        headers: { origin: DASHBOARD_ORIGIN, 'x-vizshare-cap': cap },
      })
      expect(signIn.status).toBe(202)
      const authorizeUrl = new URL(started.shellUrls[0]!)
      const state = authorizeUrl.searchParams.get('state') ?? ''
      const callback = await fetch(`http://127.0.0.1:${started.handle.port}/callback?code=agent-code&state=${encodeURIComponent(state)}`)
      expect(callback.status).toBe(200)

      // The agent reads its capability from the file — no Origin header at all.
      const agentCap = readCapabilityFile(started.handle.agentCapabilityHomePath).cap
      const mine = await fetch(`http://127.0.0.1:${started.handle.port}/v1/mine`, {
        headers: { 'x-vizshare-cap': agentCap },
      })
      expect(mine.status).toBe(200)
      expect(await mine.json()).toEqual({
        shows: [
          {
            id: '01TESTVIZSHOWID0000000000',
            tutorialId: 'unit-circle',
            status: 'draft',
            revision: 1,
            title: 'Unit circle at sixty degrees',
            author: { name: 'Fixture Author' },
          },
        ],
      })

      // The registry call carried the OIDC bearer token from the dual-mode
      // token source (assertion leg empty: nothing was pushed).
      const registryCall = started.calls.find((entry) => entry.url === REGISTRY_MINE_URL)
      expect(registryCall).toBeDefined()
      expect(new Headers(registryCall?.init?.headers).get('authorization')).toBe('Bearer at-1')
    } finally {
      await started.handle.close()
    }
  })

  it('captures the exact guest page for the page capability', async () => {
    const started = await startWithStubbedIdp()
    try {
      const contents = fakeContents(16, DASHBOARD_URL)
      const cap = loadGuest(started, contents)
      const response = await fetch(`http://127.0.0.1:${started.handle.port}/v1/capture`, {
        method: 'POST',
        headers: { origin: DASHBOARD_ORIGIN, 'x-vizshare-cap': cap, 'content-type': 'application/json' },
        body: JSON.stringify({ rect: { x: 0, y: 0, width: 800, height: 600 } }),
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ dataUrl: 'data:image/png;base64,QUJD' })
      expect(contents.capturedRects).toEqual([{ x: 0, y: 0, width: 800, height: 600 }])
    } finally {
      await started.handle.close()
    }
  })

  it('refuses invalid capture requests', async () => {
    const started = await startWithStubbedIdp()
    try {
      const contents = fakeContents(17, DASHBOARD_URL)
      const cap = loadGuest(started, contents)
      const base = `http://127.0.0.1:${started.handle.port}`

      const wrongMethod = await fetch(`${base}/v1/capture`, {
        method: 'GET',
        headers: { origin: DASHBOARD_ORIGIN, 'x-vizshare-cap': cap },
      })
      expect(wrongMethod.status).toBe(405)
      expect(wrongMethod.headers.get('allow')).toBe('POST')
      expect(await wrongMethod.json()).toMatchObject({ error: 'method_not_allowed' })

      const badRect = await fetch(`${base}/v1/capture`, {
        method: 'POST',
        headers: { origin: DASHBOARD_ORIGIN, 'x-vizshare-cap': cap, 'content-type': 'application/json' },
        body: JSON.stringify({ rect: { x: 0, y: 0, width: 0, height: 10 } }),
      })
      expect(badRect.status).toBe(400)
      expect(await badRect.json()).toMatchObject({ error: 'invalid_rect' })

      const notJson = await fetch(`${base}/v1/capture`, {
        method: 'POST',
        headers: { origin: DASHBOARD_ORIGIN, 'x-vizshare-cap': cap, 'content-type': 'application/json' },
        body: 'not json',
      })
      expect(notJson.status).toBe(400)
      expect(await notJson.json()).toMatchObject({ error: 'invalid_request' })

      // A destroyed webContents has nothing to capture.
      contents.destroyed = true
      const destroyed = await fetch(`${base}/v1/capture`, {
        method: 'POST',
        headers: { origin: DASHBOARD_ORIGIN, 'x-vizshare-cap': cap, 'content-type': 'application/json' },
        body: JSON.stringify({ rect: { x: 0, y: 0, width: 10, height: 10 } }),
      })
      expect(destroyed.status).toBe(502)
      expect(await destroyed.json()).toMatchObject({ error: 'capture_failed' })
    } finally {
      await started.handle.close()
    }
  })

  it('tears the broker down: server closed, files removed, listener detached', async () => {
    const started = await startWithStubbedIdp()
    const { handle, app } = started
    const registered = [...(app.handlers.get('web-contents-created') ?? [])]
    expect(registered).toHaveLength(1)
    await handle.close()
    expect(app.handlers.get('web-contents-created')?.size ?? 0).toBe(0)
    expect(existsSync(handle.agentCapabilityPath)).toBe(false)
    expect(existsSync(handle.agentCapabilityHomePath)).toBe(false)
    await expect(fetch(`http://127.0.0.1:${handle.port}/v1/auth/status`)).rejects.toThrow()
    // A second close is a no-op, not a crash.
    await handle.close()
  })
})
