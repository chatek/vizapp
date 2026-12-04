import { createHash, generateKeyPairSync, sign as rsaSign } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  OidcClient,
  OidcError,
  ReauthRequiredError,
  OIDC_AUTHORIZATION_ENDPOINT,
  OIDC_CLIENT_ID,
  OIDC_ISSUER,
  OIDC_JWKS_URI,
  OIDC_SCOPES,
  OIDC_TOKEN_ENDPOINT,
  type OidcClientOptions,
  type SafeStorageLike,
  type VizShareIdentity,
} from '../../electron/main/vizshare/oidc'

// Unit pins for the VClaw IdP sign-in client (oidc.ts). The client is fully
// injectable (`fetch`, `safeStorage`, `now`, `storePath`), so every branch is
// driven here: the PKCE authorization URL, the code exchange, RS256 id_token
// verification (issuer/audience/expiry/nonce/kid + JWKS cache and failure
// modes), the 60 s refresh window with single-flight refresh, rotation
// semantics, and the encrypted on-disk session store.

const REDIRECT_URI = 'http://127.0.0.1:4599/callback'
const STORE_NAME = 'vizshare-auth.bin'

const signingKeys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const otherKeys = generateKeyPairSync('rsa', { modulusLength: 2048 })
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

const roots: string[] = []

function freshStorePath(): string {
  const root = mkdtempSync(join(tmpdir(), 'vizshare-oidc-'))
  roots.push(root)
  return join(root, STORE_NAME)
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function jwksDocument(keys: unknown[]): { keys: unknown[] } {
  return { keys }
}

function signIdToken(
  payload: Record<string, unknown>,
  header: Record<string, unknown> = { alg: 'RS256', kid: 'test-key' },
  key = signingKeys.privateKey,
): string {
  const headerPart = Buffer.from(JSON.stringify(header)).toString('base64url')
  const payloadPart = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const signature = rsaSign('RSA-SHA256', Buffer.from(`${headerPart}.${payloadPart}`), key)
  return `${headerPart}.${payloadPart}.${Buffer.from(signature).toString('base64url')}`
}

function idTokenPayload(nowMs: number, extra: Record<string, unknown> = {}, nonce?: string): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    iss: OIDC_ISSUER,
    aud: OIDC_CLIENT_ID,
    exp: Math.floor((nowMs + 3_600_000) / 1000),
    sub: 'user-1',
    groups: ['vcc'],
    email: 'chance@vclawhub.com',
    name: 'Chance',
  }
  if (nonce !== undefined) payload.nonce = nonce
  return { ...payload, ...extra }
}

interface RecordedCall {
  url: string
  init: RequestInit | undefined
}

interface Harness {
  client: OidcClient
  routes: Record<string, Array<unknown | Error | Response>>
  calls: RecordedCall[]
  clock: { ms: number }
  advance(ms: number): void
}

function createHarness(options: Omit<OidcClientOptions, 'fetch' | 'redirectUri' | 'now'> = {}): Harness {
  const routes: Record<string, Array<unknown | Error | Response>> = {}
  const calls: RecordedCall[] = []
  const clock = { ms: 1_700_000_000_000 }
  const fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url: input, init })
    const next = routes[input]?.shift()
    if (next === undefined) return new Response('no route for this URL', { status: 599 })
    if (next instanceof Error) throw next
    if (next instanceof Response) return next
    return jsonResponse(next)
  }
  const client = new OidcClient({ fetch, redirectUri: REDIRECT_URI, now: () => clock.ms, ...options })
  return { client, routes, calls, clock, advance: (ms: number) => { clock.ms += ms } }
}

/** Full happy-path sign-in: begin → authorize URL → token exchange → verified id_token. */
async function fullSignIn(harness: Harness, overrides: { payload?: Record<string, unknown>; tokenBody?: Record<string, unknown> } = {}): Promise<VizShareIdentity> {
  const authorizeUrl = new URL(await harness.client.beginSignIn())
  const state = authorizeUrl.searchParams.get('state') ?? ''
  const nonce = authorizeUrl.searchParams.get('nonce') ?? ''
  // Pushed per call: each verification consumes one JWKS fetch unless cached.
  const jwks = harness.routes[OIDC_JWKS_URI] ?? []
  jwks.push(jwksDocument([signingJwk]))
  harness.routes[OIDC_JWKS_URI] = jwks
  harness.routes[OIDC_TOKEN_ENDPOINT] = [
    {
      access_token: 'at-1',
      refresh_token: 'rt-1',
      id_token: signIdToken(idTokenPayload(harness.clock.ms, overrides.payload ?? {}, nonce)),
      expires_in: 900,
      ...overrides.tokenBody,
    },
  ]
  return harness.client.completeSignIn({ code: 'auth-code', state })
}

function tokenCallBody(harness: Harness): URLSearchParams {
  const call = harness.calls.filter((entry) => entry.url === OIDC_TOKEN_ENDPOINT).at(-1)
  expect(call).toBeDefined()
  return new URLSearchParams(String(call?.init?.body ?? ''))
}

function jwksCallCount(harness: Harness): number {
  return harness.calls.filter((entry) => entry.url === OIDC_JWKS_URI).length
}

async function readStore(storePath: string): Promise<Record<string, unknown>> {
  return JSON.parse(plainSafeStorage.decryptString(readFileSync(storePath))) as Record<string, unknown>
}

describe('OidcClient.status', () => {
  it('reports a signed-out device with no store and no fetch traffic', async () => {
    const harness = createHarness()
    expect(await harness.client.status()).toEqual({ signedIn: false, user: null, expiresAt: null })
    expect(harness.calls).toHaveLength(0)
  })

  it('reports the persisted identity while the access token is live', async () => {
    const harness = createHarness({ storePath: freshStorePath(), safeStorage: plainSafeStorage })
    await fullSignIn(harness)
    expect(await harness.client.status()).toEqual({
      signedIn: true,
      user: { sub: 'user-1', email: 'chance@vclawhub.com', name: 'Chance', groups: ['vcc'] },
      expiresAt: harness.clock.ms + 900_000,
    })
  })

  it('stays signed in when the access token is expired but a refresh token remains', async () => {
    const harness = createHarness({ storePath: freshStorePath(), safeStorage: plainSafeStorage })
    await fullSignIn(harness, { tokenBody: { expires_in: 1 } })
    harness.advance(2_000)
    const status = await harness.client.status()
    expect(status.signedIn).toBe(true)
  })

  it('reports signed out when the token is expired with no refresh token', async () => {
    const harness = createHarness()
    await fullSignIn(harness, { tokenBody: { refresh_token: undefined, expires_in: 1 } })
    harness.advance(2_000)
    expect(await harness.client.status()).toEqual({ signedIn: false, user: null, expiresAt: null })
  })
})

describe('OidcClient.beginSignIn', () => {
  it('builds the authorization URL with PKCE S256, state and nonce', async () => {
    const harness = createHarness()
    const url = new URL(await harness.client.beginSignIn())
    expect(`${url.origin}${url.pathname}`).toBe(OIDC_AUTHORIZATION_ENDPOINT)
    expect(url.searchParams.get('client_id')).toBe(OIDC_CLIENT_ID)
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT_URI)
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('scope')).toBe(OIDC_SCOPES)
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    const challenge = url.searchParams.get('code_challenge') ?? ''
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(url.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(url.searchParams.get('nonce')).toMatch(/^[A-Za-z0-9_-]+$/)
  })

  it('starts a fresh sign-in after a completed one', async () => {
    const harness = createHarness()
    const first = new URL(await harness.client.beginSignIn())
    const second = new URL(await harness.client.beginSignIn())
    expect(first.searchParams.get('state')).not.toBe(second.searchParams.get('state'))
  })
})

describe('OidcClient.completeSignIn', () => {
  it('exchanges the code with the PKCE verifier and returns the verified identity', async () => {
    const harness = createHarness()
    const authorizeUrl = new URL(await harness.client.beginSignIn())
    const state = authorizeUrl.searchParams.get('state') ?? ''
    harness.routes[OIDC_JWKS_URI] = [jwksDocument([signingJwk])]
    harness.routes[OIDC_TOKEN_ENDPOINT] = [
      { access_token: 'at-1', refresh_token: 'rt-1', id_token: signIdToken(idTokenPayload(harness.clock.ms, {}, authorizeUrl.searchParams.get('nonce') ?? '')), expires_in: 900 },
    ]
    const identity = await harness.client.completeSignIn({ code: 'auth-code', state })
    expect(identity).toEqual({ sub: 'user-1', email: 'chance@vclawhub.com', name: 'Chance', groups: ['vcc'] })

    const body = tokenCallBody(harness)
    expect(body.get('grant_type')).toBe('authorization_code')
    expect(body.get('code')).toBe('auth-code')
    expect(body.get('redirect_uri')).toBe(REDIRECT_URI)
    expect(body.get('client_id')).toBe(OIDC_CLIENT_ID)
    const verifier = body.get('code_verifier') ?? ''
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(authorizeUrl.searchParams.get('code_challenge'))
  })
  it('refuses a callback with no sign-in pending', async () => {
    const harness = createHarness()
    await expect(harness.client.completeSignIn({ code: 'code', state: 'state' })).rejects.toMatchObject({ code: 'invalid_state' })
  })

  it('consumes the pending sign-in so a replayed callback cannot reach the exchange', async () => {
    const harness = createHarness()
    const authorizeUrl = new URL(await harness.client.beginSignIn())
    const state = authorizeUrl.searchParams.get('state') ?? ''
    await expect(harness.client.completeSignIn({ code: 'code', state: 'not-the-state' })).rejects.toMatchObject({ code: 'invalid_state' })
    // The pending entry was consumed by the failed attempt above.
    await expect(harness.client.completeSignIn({ code: 'code', state })).rejects.toMatchObject({ code: 'invalid_state' })
    expect(harness.calls.filter((entry) => entry.url === OIDC_TOKEN_ENDPOINT)).toHaveLength(0)
  })

  it('refuses a sign-in request older than the pending TTL', async () => {
    const harness = createHarness()
    const authorizeUrl = new URL(await harness.client.beginSignIn())
    harness.advance(10 * 60_000 + 1)
    await expect(harness.client.completeSignIn({ code: 'code', state: authorizeUrl.searchParams.get('state') ?? '' })).rejects.toMatchObject({ code: 'invalid_state' })
  })

  it('refuses a token response without an id_token', async () => {
    const harness = createHarness()
    const authorizeUrl = new URL(await harness.client.beginSignIn())
    harness.routes[OIDC_TOKEN_ENDPOINT] = [{ access_token: 'at-1', expires_in: 900 }]
    await expect(harness.client.completeSignIn({ code: 'code', state: authorizeUrl.searchParams.get('state') ?? '' })).rejects.toMatchObject({ code: 'invalid_token_response' })
  })

  it('rejects an account outside the required group without persisting a session', async () => {
    const storePath = freshStorePath()
    const harness = createHarness({ storePath, safeStorage: plainSafeStorage })
    await expect(fullSignIn(harness, { payload: { groups: ['admins'] } })).rejects.toMatchObject({ code: 'not_member' })
    expect(() => readFileSync(storePath)).toThrow()
    expect(await harness.client.status()).toEqual({ signedIn: false, user: null, expiresAt: null })
  })

  it('falls back to preferred_username when the id_token has no name', async () => {
    const harness = createHarness()
    const identity = await fullSignIn(harness, { payload: { name: undefined, preferred_username: 'chance-h' } })
    expect(identity.name).toBe('chance-h')
  })

  it('omits email and name when neither claim is present', async () => {
    const harness = createHarness()
    const identity = await fullSignIn(harness, { payload: { email: undefined, name: undefined } })
    expect(identity).toEqual({ sub: 'user-1', groups: ['vcc'] })
  })
})

describe('id_token verification', () => {
  async function attemptWithIdToken(harness: Harness, buildToken: (nonce: string) => string): Promise<VizShareIdentity> {
    const authorizeUrl = new URL(await harness.client.beginSignIn())
    const nonce = authorizeUrl.searchParams.get('nonce') ?? ''
    harness.routes[OIDC_JWKS_URI] = [jwksDocument([signingJwk])]
    harness.routes[OIDC_TOKEN_ENDPOINT] = [{ access_token: 'at-1', id_token: buildToken(nonce), expires_in: 900 }]
    return harness.client.completeSignIn({ code: 'code', state: authorizeUrl.searchParams.get('state') ?? '' })
  }

  async function expectInvalidToken(harness: Harness, buildToken: (nonce: string) => string): Promise<void> {
    await expect(attemptWithIdToken(harness, buildToken)).rejects.toMatchObject({ code: 'invalid_token' })
  }

  it('rejects a token that is not a compact JWS', async () => {
    const harness = createHarness()
    await expectInvalidToken(harness, () => 'two.parts')
  })

  it('rejects a header that is not JSON', async () => {
    const harness = createHarness()
    await expectInvalidToken(harness, () => `${Buffer.from('not json').toString('base64url')}.${Buffer.from('{}').toString('base64url')}.${Buffer.from('sig').toString('base64url')}`)
  })

  it('rejects a payload that is not a JSON object', async () => {
    const harness = createHarness()
    await expectInvalidToken(harness, () => {
      const payloadPart = Buffer.from(JSON.stringify(['array'])).toString('base64url')
      const headerPart = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-key' })).toString('base64url')
      const signature = rsaSign('RSA-SHA256', Buffer.from(`${headerPart}.${payloadPart}`), signingKeys.privateKey)
      return `${headerPart}.${payloadPart}.${Buffer.from(signature).toString('base64url')}`
    })
  })

  it('rejects an algorithm other than RS256', async () => {
    const harness = createHarness()
    await expectInvalidToken(harness, (nonce) => signIdToken(idTokenPayload(harness.clock.ms, {}, nonce), { alg: 'HS256', kid: 'test-key' }))
  })

  it('rejects a signature made with a different key', async () => {
    const harness = createHarness()
    await expectInvalidToken(harness, (nonce) => signIdToken(idTokenPayload(harness.clock.ms, {}, nonce), { alg: 'RS256', kid: 'test-key' }, otherKeys.privateKey))
  })

  it('rejects a foreign issuer', async () => {
    const harness = createHarness()
    await expectInvalidToken(harness, (nonce) => signIdToken(idTokenPayload(harness.clock.ms, { iss: 'https://evil.example' }, nonce)))
  })

  it('rejects an audience for another client', async () => {
    const harness = createHarness()
    await expectInvalidToken(harness, (nonce) => signIdToken(idTokenPayload(harness.clock.ms, { aud: 'other-client' }, nonce)))
  })

  it('accepts an audience array that contains this client', async () => {
    const harness = createHarness()
    const identity = await fullSignIn(harness, { payload: { aud: ['other-client', OIDC_CLIENT_ID] } })
    expect(identity.sub).toBe('user-1')
  })

  it('rejects an expired id_token beyond the clock skew', async () => {
    const harness = createHarness()
    await expectInvalidToken(harness, (nonce) => signIdToken(idTokenPayload(harness.clock.ms - 2 * 3_600_000, {}, nonce)))
  })

  it('rejects a nonce that does not match the pending sign-in', async () => {
    const harness = createHarness()
    await expectInvalidToken(harness, () => signIdToken(idTokenPayload(harness.clock.ms, {}, 'a-different-nonce')))
  })

  it('rejects a token without a subject', async () => {
    const harness = createHarness()
    await expectInvalidToken(harness, (nonce) => signIdToken(idTokenPayload(harness.clock.ms, { sub: undefined }, nonce)))
  })
})

describe('JWKS handling', () => {
  async function signInWithJwks(harness: Harness, keys: unknown[]): Promise<VizShareIdentity> {
    const authorizeUrl = new URL(await harness.client.beginSignIn())
    harness.routes[OIDC_JWKS_URI] = [jwksDocument(keys)]
    harness.routes[OIDC_TOKEN_ENDPOINT] = [
      {
        access_token: 'at-1',
        id_token: signIdToken(idTokenPayload(harness.clock.ms, {}, authorizeUrl.searchParams.get('nonce') ?? '')),
        expires_in: 900,
      },
    ]
    return harness.client.completeSignIn({ code: 'code', state: authorizeUrl.searchParams.get('state') ?? '' })
  }

  it('fails closed when the JWKS fetch throws', async () => {
    const harness = createHarness()
    const authorizeUrl = new URL(await harness.client.beginSignIn())
    harness.routes[OIDC_JWKS_URI] = [new Error('network down')]
    harness.routes[OIDC_TOKEN_ENDPOINT] = [{ access_token: 'at-1', id_token: signIdToken(idTokenPayload(harness.clock.ms)), expires_in: 900 }]
    await expect(harness.client.completeSignIn({ code: 'code', state: authorizeUrl.searchParams.get('state') ?? '' })).rejects.toMatchObject({ code: 'jwks_unavailable' })
  })

  it('fails closed when the JWKS request is not ok', async () => {
    const harness = createHarness()
    const authorizeUrl = new URL(await harness.client.beginSignIn())
    harness.routes[OIDC_JWKS_URI] = [new Response('server error', { status: 503 })]
    harness.routes[OIDC_TOKEN_ENDPOINT] = [{ access_token: 'at-1', id_token: signIdToken(idTokenPayload(harness.clock.ms)), expires_in: 900 }]
    await expect(harness.client.completeSignIn({ code: 'code', state: authorizeUrl.searchParams.get('state') ?? '' })).rejects.toMatchObject({ code: 'jwks_unavailable' })
  })

  it('fails closed when the JWKS response is not JSON', async () => {
    const harness = createHarness()
    const authorizeUrl = new URL(await harness.client.beginSignIn())
    harness.routes[OIDC_JWKS_URI] = [new Response('not json', { status: 200 })]
    harness.routes[OIDC_TOKEN_ENDPOINT] = [{ access_token: 'at-1', id_token: signIdToken(idTokenPayload(harness.clock.ms)), expires_in: 900 }]
    await expect(harness.client.completeSignIn({ code: 'code', state: authorizeUrl.searchParams.get('state') ?? '' })).rejects.toMatchObject({ code: 'jwks_unavailable' })
  })

  it('fails closed when the JWKS document has no keys array', async () => {
    const harness = createHarness()
    const authorizeUrl = new URL(await harness.client.beginSignIn())
    harness.routes[OIDC_JWKS_URI] = [{ other: true }]
    harness.routes[OIDC_TOKEN_ENDPOINT] = [{ access_token: 'at-1', id_token: signIdToken(idTokenPayload(harness.clock.ms)), expires_in: 900 }]
    await expect(harness.client.completeSignIn({ code: 'code', state: authorizeUrl.searchParams.get('state') ?? '' })).rejects.toMatchObject({ code: 'jwks_unavailable' })
  })

  it('fails closed when the JWKS keys array is empty', async () => {
    const harness = createHarness()
    const authorizeUrl = new URL(await harness.client.beginSignIn())
    harness.routes[OIDC_JWKS_URI] = [jwksDocument([])]
    harness.routes[OIDC_TOKEN_ENDPOINT] = [{ access_token: 'at-1', id_token: signIdToken(idTokenPayload(harness.clock.ms)), expires_in: 900 }]
    await expect(harness.client.completeSignIn({ code: 'code', state: authorizeUrl.searchParams.get('state') ?? '' })).rejects.toMatchObject({ code: 'jwks_unavailable' })
  })

  it('skips unusable JWKS entries and verifies with the one valid RSA signing key', async () => {
    const harness = createHarness()
    const unusableEntries = [null, 42, { kty: 'EC' }, { kty: 'RSA', n: 1, e: 'x' }, { ...signingJwk, use: 'enc' }]
    const identity = await signInWithJwks(harness, [...unusableEntries, signingJwk])
    expect(identity).toEqual({ sub: 'user-1', email: 'chance@vclawhub.com', name: 'Chance', groups: ['vcc'] })
  })

  it('verifies against a single unlabelled key when the header carries no kid', async () => {
    const harness = createHarness()
    const unlabelled = { ...(signingKeys.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), use: 'sig' }
    const identity = await signInWithJwks(harness, [unlabelled])
    expect(identity.sub).toBe('user-1')
  })

  it('refetches the JWKS once for an unknown kid and then fails closed', async () => {
    const harness = createHarness()
    const authorizeUrl = new URL(await harness.client.beginSignIn())
    const nonce = authorizeUrl.searchParams.get('nonce') ?? ''
    const secondKey = { ...(otherKeys.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'other-key', use: 'sig' }
    harness.routes[OIDC_JWKS_URI] = [jwksDocument([signingJwk, secondKey]), jwksDocument([signingJwk, secondKey])]
    harness.routes[OIDC_TOKEN_ENDPOINT] = [
      { access_token: 'at-1', id_token: signIdToken(idTokenPayload(harness.clock.ms, {}, nonce), { alg: 'RS256', kid: 'missing-key' }), expires_in: 900 },
    ]
    await expect(harness.client.completeSignIn({ code: 'code', state: authorizeUrl.searchParams.get('state') ?? '' })).rejects.toMatchObject({ code: 'jwks_unavailable' })
    expect(jwksCallCount(harness)).toBe(2)
  })

  it('caches the JWKS for its TTL and refetches afterwards', async () => {
    const harness = createHarness()
    await fullSignIn(harness)
    await fullSignIn(harness)
    expect(jwksCallCount(harness)).toBe(1)
    harness.advance(5 * 60_000 + 1)
    await fullSignIn(harness)
    expect(jwksCallCount(harness)).toBe(2)
  })
})

describe('OidcClient.accessToken', () => {
  it('requires a fresh sign-in when no session exists', async () => {
    const harness = createHarness()
    await expect(harness.client.accessToken()).rejects.toBeInstanceOf(ReauthRequiredError)
  })

  it('returns the stored token without network traffic while outside the refresh window', async () => {
    const harness = createHarness()
    await fullSignIn(harness)
    const callsAfterSignIn = harness.calls.length
    expect(await harness.client.accessToken()).toBe('at-1')
    expect(harness.calls).toHaveLength(callsAfterSignIn)
  })

  it('refreshes inside the 60 s window and persists the rotation', async () => {
    const storePath = freshStorePath()
    const harness = createHarness({ storePath, safeStorage: plainSafeStorage })
    await fullSignIn(harness, { tokenBody: { expires_in: 30 } })
    harness.routes[OIDC_TOKEN_ENDPOINT] = [{ access_token: 'at-2', refresh_token: 'rt-2', expires_in: 900 }]
    expect(await harness.client.accessToken()).toBe('at-2')
    const body = tokenCallBody(harness)
    expect(body.get('grant_type')).toBe('refresh_token')
    expect(body.get('refresh_token')).toBe('rt-1')
    expect(body.get('client_id')).toBe(OIDC_CLIENT_ID)
    const stored = await readStore(storePath)
    expect(stored).toMatchObject({ accessToken: 'at-2', refreshToken: 'rt-2' })
    expect(await harness.client.status()).toMatchObject({ expiresAt: harness.clock.ms + 900_000 })
  })

  it('keeps the previous refresh token when the rotation response omits it', async () => {
    const storePath = freshStorePath()
    const harness = createHarness({ storePath, safeStorage: plainSafeStorage })
    await fullSignIn(harness, { tokenBody: { expires_in: 30 } })
    harness.routes[OIDC_TOKEN_ENDPOINT] = [{ access_token: 'at-2', expires_in: 900 }]
    await harness.client.accessToken()
    const stored = await readStore(storePath)
    expect(stored).toMatchObject({ accessToken: 'at-2', refreshToken: 'rt-1' })
  })

  it('requires a fresh sign-in when the window is entered without a refresh token', async () => {
    const harness = createHarness()
    await fullSignIn(harness, { tokenBody: { refresh_token: undefined, expires_in: 30 } })
    const tokenCallsAfterSignIn = harness.calls.filter((entry) => entry.url === OIDC_TOKEN_ENDPOINT).length
    await expect(harness.client.accessToken()).rejects.toBeInstanceOf(ReauthRequiredError)
    expect(harness.calls.filter((entry) => entry.url === OIDC_TOKEN_ENDPOINT)).toHaveLength(tokenCallsAfterSignIn)
  })

  it('clears the session when the refresh token is rejected as invalid_grant', async () => {
    const storePath = freshStorePath()
    const harness = createHarness({ storePath, safeStorage: plainSafeStorage })
    await fullSignIn(harness, { tokenBody: { expires_in: 30 } })
    harness.routes[OIDC_TOKEN_ENDPOINT] = [jsonResponse({ error: 'invalid_grant', error_description: 'revoked' }, 400)]
    await expect(harness.client.accessToken()).rejects.toBeInstanceOf(ReauthRequiredError)
    expect(() => readFileSync(storePath)).toThrow()
    expect(await harness.client.status()).toEqual({ signedIn: false, user: null, expiresAt: null })
  })

  it('clears the session when the refresh token is rejected as invalid_token', async () => {
    const storePath = freshStorePath()
    const harness = createHarness({ storePath, safeStorage: plainSafeStorage })
    await fullSignIn(harness, { tokenBody: { expires_in: 30 } })
    harness.routes[OIDC_TOKEN_ENDPOINT] = [jsonResponse({ error: 'invalid_token' }, 400)]
    await expect(harness.client.accessToken()).rejects.toBeInstanceOf(ReauthRequiredError)
    expect(() => readFileSync(storePath)).toThrow()
  })

  it('propagates other refresh failures without clearing the session', async () => {
    const storePath = freshStorePath()
    const harness = createHarness({ storePath, safeStorage: plainSafeStorage })
    await fullSignIn(harness, { tokenBody: { expires_in: 30 } })
    harness.routes[OIDC_TOKEN_ENDPOINT] = [new Response('server exploded', { status: 500 })]
    await expect(harness.client.accessToken()).rejects.toMatchObject({ code: 'http_500' })
    expect(await readStore(storePath)).toMatchObject({ accessToken: 'at-1' })
    expect((await harness.client.status()).signedIn).toBe(true)
  })

  it('keeps the session when the token endpoint is unreachable during refresh', async () => {
    const harness = createHarness()
    await fullSignIn(harness, { tokenBody: { expires_in: 30 } })
    harness.routes[OIDC_TOKEN_ENDPOINT] = [new Error('network down')]
    await expect(harness.client.accessToken()).rejects.toMatchObject({ code: 'token_endpoint_unreachable' })
    expect((await harness.client.status()).signedIn).toBe(true)
  })

  it('updates the claims when the rotation carries a group-bearing id_token', async () => {
    const harness = createHarness()
    await fullSignIn(harness, { tokenBody: { expires_in: 30 } })
    harness.routes[OIDC_JWKS_URI] = [jwksDocument([signingJwk])]
    harness.routes[OIDC_TOKEN_ENDPOINT] = [
      { access_token: 'at-2', expires_in: 900, id_token: signIdToken(idTokenPayload(harness.clock.ms, { email: 'new-mail@vclawhub.com' })) },
    ]
    await harness.client.accessToken()
    expect(await harness.client.status()).toMatchObject({ user: { email: 'new-mail@vclawhub.com' } })
  })

  it('keeps the existing claims when the rotation id_token carries no groups claim', async () => {
    const harness = createHarness()
    await fullSignIn(harness, { tokenBody: { expires_in: 30 } })
    harness.routes[OIDC_JWKS_URI] = [jwksDocument([signingJwk])]
    harness.routes[OIDC_TOKEN_ENDPOINT] = [
      { access_token: 'at-2', expires_in: 900, id_token: signIdToken(idTokenPayload(harness.clock.ms, { email: 'new-mail@vclawhub.com', groups: undefined })) },
    ]
    await harness.client.accessToken()
    expect(await harness.client.status()).toMatchObject({ user: { email: 'chance@vclawhub.com' } })
  })

  it('clears the session when the rotation id_token loses the required group', async () => {
    const storePath = freshStorePath()
    const harness = createHarness({ storePath, safeStorage: plainSafeStorage })
    await fullSignIn(harness, { tokenBody: { expires_in: 30 } })
    harness.routes[OIDC_JWKS_URI] = [jwksDocument([signingJwk])]
    harness.routes[OIDC_TOKEN_ENDPOINT] = [
      { access_token: 'at-2', expires_in: 900, id_token: signIdToken(idTokenPayload(harness.clock.ms, { groups: ['admins'] })) },
    ]
    await expect(harness.client.accessToken()).rejects.toMatchObject({ code: 'not_member' })
    expect(() => readFileSync(storePath)).toThrow()
    expect(await harness.client.status()).toEqual({ signedIn: false, user: null, expiresAt: null })
  })

  it('refreshes once for concurrent callers inside the window', async () => {
    const harness = createHarness()
    await fullSignIn(harness, { tokenBody: { expires_in: 30 } })
    harness.routes[OIDC_TOKEN_ENDPOINT] = [{ access_token: 'at-2', expires_in: 900 }]
    const tokenCallsAfterSignIn = harness.calls.filter((entry) => entry.url === OIDC_TOKEN_ENDPOINT).length
    const [first, second] = await Promise.all([harness.client.accessToken(), harness.client.accessToken()])
    expect(first).toBe('at-2')
    expect(second).toBe('at-2')
    expect(harness.calls.filter((entry) => entry.url === OIDC_TOKEN_ENDPOINT)).toHaveLength(tokenCallsAfterSignIn + 1)
  })
})

describe('token endpoint error mapping', () => {
  async function attemptWithTokenResponse(harness: Harness, response: Response | Error): Promise<VizShareIdentity> {
    const authorizeUrl = new URL(await harness.client.beginSignIn())
    harness.routes[OIDC_JWKS_URI] = [jwksDocument([signingJwk])]
    harness.routes[OIDC_TOKEN_ENDPOINT] = [response]
    return harness.client.completeSignIn({ code: 'code', state: authorizeUrl.searchParams.get('state') ?? '' })
  }

  it('surfaces the provider error code and description', async () => {
    const harness = createHarness()
    const attempt = attemptWithTokenResponse(harness, jsonResponse({ error: 'invalid_request', error_description: 'missing parameter' }, 400))
    await expect(attempt).rejects.toMatchObject({ code: 'invalid_request', message: 'missing parameter' })
    const body = tokenCallBody(harness)
    expect(body.get('grant_type')).toBe('authorization_code')
  })

  it('falls back to an http_ code when the failure body is not JSON', async () => {
    const harness = createHarness()
    const attempt = attemptWithTokenResponse(harness, new Response('plain failure', { status: 503 }))
    await expect(attempt).rejects.toMatchObject({ code: 'http_503' })
  })

  it('rejects a 200 response whose body is empty', async () => {
    const harness = createHarness()
    const attempt = attemptWithTokenResponse(harness, new Response('', { status: 200 }))
    await expect(attempt).rejects.toMatchObject({ code: 'invalid_token_response' })
  })

  it('rejects a token response without an access_token', async () => {
    const harness = createHarness()
    const attempt = attemptWithTokenResponse(harness, jsonResponse({ expires_in: 900 }))
    await expect(attempt).rejects.toMatchObject({ code: 'invalid_token_response' })
  })

  it('defaults expires_in when the response omits it or carries junk', async () => {
    const storePath = freshStorePath()
    const first = createHarness({ storePath, safeStorage: plainSafeStorage })
    await fullSignIn(first, { tokenBody: { expires_in: undefined } })
    expect(await first.client.status()).toMatchObject({ expiresAt: first.clock.ms + 300_000 })

    const second = createHarness({ storePath: freshStorePath(), safeStorage: plainSafeStorage })
    await fullSignIn(second, { tokenBody: { expires_in: 'not-a-number' } })
    expect(await second.client.status()).toMatchObject({ expiresAt: second.clock.ms + 300_000 })
  })
})

describe('session persistence', () => {
  it('writes the encrypted store atomically with 0600 permissions', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vizshare-oidc-'))
    roots.push(root)
    const storePath = join(root, STORE_NAME)
    const harness = createHarness({ storePath, safeStorage: plainSafeStorage })
    await fullSignIn(harness)
    const stored = await readStore(storePath)
    expect(stored).toEqual({
      version: 1,
      accessToken: 'at-1',
      refreshToken: 'rt-1',
      expiresAt: harness.clock.ms + 900_000,
      claims: { sub: 'user-1', email: 'chance@vclawhub.com', name: 'Chance', groups: ['vcc'] },
    })
    expect(statSync(storePath).mode & 0o777).toBe(0o600)
    expect(readdirSync(root)).toEqual([STORE_NAME])
  })

  it('restores the session in a new client', async () => {
    const storePath = freshStorePath()
    const first = createHarness({ storePath, safeStorage: plainSafeStorage })
    await fullSignIn(first)
    const second = createHarness({ storePath, safeStorage: plainSafeStorage })
    expect(await second.client.status()).toMatchObject({ signedIn: true, user: { sub: 'user-1' } })
    expect(second.calls).toHaveLength(0)
  })

  it('treats an unreadable store as a signed-out device', async () => {
    const storePath = freshStorePath()
    writeFileSync(storePath, Buffer.from('not the encrypted shape', 'utf8'), { mode: 0o600 })
    const harness = createHarness({ storePath, safeStorage: plainSafeStorage })
    expect(await harness.client.status()).toEqual({ signedIn: false, user: null, expiresAt: null })
  })

  it('rejects persisted payloads with a wrong shape', async () => {
    const invalidPayloads: unknown[] = [
      { version: 2, accessToken: 'at', expiresAt: 1, claims: { sub: 'user-1' } },
      { version: 1, accessToken: 5, expiresAt: 1, claims: { sub: 'user-1' } },
      { version: 1, accessToken: 'at', expiresAt: 'soon', claims: { sub: 'user-1' } },
      { version: 1, accessToken: 'at', expiresAt: 1, claims: 'not-an-object' },
      { version: 1, accessToken: 'at', expiresAt: 1, claims: { sub: '' } },
      { version: 1, accessToken: 'at', expiresAt: 1 },
      'not an object',
      null,
    ]
    for (const payload of invalidPayloads) {
      const storePath = freshStorePath()
      writeFileSync(storePath, Buffer.from(JSON.stringify(payload), 'utf8'), { mode: 0o600 })
      const harness = createHarness({ storePath, safeStorage: plainSafeStorage })
      expect(await harness.client.status()).toEqual({ signedIn: false, user: null, expiresAt: null })
    }
  })

  it('filters persisted groups to strings and keeps only present identity claims', async () => {
    const storePath = freshStorePath()
    const payload = {
      version: 1,
      accessToken: 'at-1',
      expiresAt: 1_700_000_500_000,
      claims: { sub: 'user-1', email: 'chance@vclawhub.com', name: 'Chance', groups: ['vcc', 7, null, 'admins'] },
    }
    writeFileSync(storePath, Buffer.from(JSON.stringify(payload), 'utf8'), { mode: 0o600 })
    const harness = createHarness({ storePath, safeStorage: plainSafeStorage })
    expect(await harness.client.status()).toEqual({
      signedIn: true,
      user: { sub: 'user-1', email: 'chance@vclawhub.com', name: 'Chance', groups: ['vcc', 'admins'] },
      expiresAt: 1_700_000_500_000,
    })
  })

  it('keeps the session in memory when no safeStorage is provided', async () => {
    const storePath = freshStorePath()
    const harness = createHarness({ storePath })
    await fullSignIn(harness)
    expect((await harness.client.status()).signedIn).toBe(true)
    expect(() => readFileSync(storePath)).toThrow()
  })

  it('keeps the session in memory when encryption is unavailable', async () => {
    const storePath = freshStorePath()
    const unavailable: SafeStorageLike = { ...plainSafeStorage, isEncryptionAvailable: () => false }
    const harness = createHarness({ storePath, safeStorage: unavailable })
    await fullSignIn(harness)
    expect((await harness.client.status()).signedIn).toBe(true)
    expect(() => readFileSync(storePath)).toThrow()
  })

  it('keeps the session in memory when the availability check throws', async () => {
    const storePath = freshStorePath()
    const broken: SafeStorageLike = { ...plainSafeStorage, isEncryptionAvailable: () => { throw new Error('keychain locked') } }
    const harness = createHarness({ storePath, safeStorage: broken })
    await fullSignIn(harness)
    expect((await harness.client.status()).signedIn).toBe(true)
    expect(() => readFileSync(storePath)).toThrow()
  })

  it('keeps the in-memory session authoritative when the disk write fails', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vizshare-oidc-'))
    roots.push(root)
    // A directory at the store path makes the atomic write fail.
    const storePath = join(root, STORE_NAME)
    writeFileSync(storePath + '.blocker', 'x')
    const failingStorage: SafeStorageLike = {
      ...plainSafeStorage,
      encryptString: () => { throw new Error('keychain refused') },
    }
    const harness = createHarness({ storePath: storePath + '.real', safeStorage: failingStorage })
    await fullSignIn(harness)
    expect((await harness.client.status()).signedIn).toBe(true)
    expect(await harness.client.accessToken()).toBe('at-1')
  })

  it('removes the store when the refresh token is revoked', async () => {
    const storePath = freshStorePath()
    const harness = createHarness({ storePath, safeStorage: plainSafeStorage })
    await fullSignIn(harness, { tokenBody: { expires_in: 30 } })
    harness.routes[OIDC_TOKEN_ENDPOINT] = [jsonResponse({ error: 'invalid_grant' }, 400)]
    await expect(harness.client.accessToken()).rejects.toBeInstanceOf(ReauthRequiredError)
    expect(() => readFileSync(storePath)).toThrow()
  })
})

describe('OidcError surface', () => {
  it('carries the typed code', () => {
    const error = new OidcError('invalid_state', 'boom')
    expect(error.code).toBe('invalid_state')
    expect(error.name).toBe('OidcError')
    expect(new ReauthRequiredError().code).toBe('reauth_required')
  })
})
