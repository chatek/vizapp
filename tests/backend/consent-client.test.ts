import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  consentReadGate,
  createConsentClient,
  CONSENT_READ_FLAG,
  DEFAULT_VGATE_URL_FALLBACK,
} from '../../electron/main/consent-client'

const ok = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200 })
const status = (code: number): Response => new Response('nope', { status: code })

afterEach(() => {
  vi.useRealTimers()
})

describe('consent read gate', () => {
  it('only the literal 1 opts in, and the URL env falls back to the default endpoint', () => {
    expect(consentReadGate({ [CONSENT_READ_FLAG]: '1' }).enabled).toBe(true)
    expect(consentReadGate({}).enabled).toBe(false)
    expect(consentReadGate({ [CONSENT_READ_FLAG]: 'true' }).enabled).toBe(false)
    expect(consentReadGate({}).vgateUrl).toBe(DEFAULT_VGATE_URL_FALLBACK)
    expect(consentReadGate({ VIZMASTER_VGATE_URL: 'https://vgate.staging' }).vgateUrl).toBe('https://vgate.staging')
    expect(consentReadGate({ VIZMASTER_VGATE_URL: '' }).vgateUrl).toBe(DEFAULT_VGATE_URL_FALLBACK)
  })

  it('disabled client: null without any fetch (counter-pinned)', async () => {
    const fetchImpl = vi.fn()
    const client = createConsentClient({ enabled: false, vgateUrl: 'https://vgate.example', fetchImpl })
    await expect(client.read('node:x')).resolves.toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('consent read client', () => {
  it('a 200 {verdict} payload resolves the verdict, hits the endpoint once within the TTL', async () => {
    const fetchImpl = vi.fn(async () => ok({ verdict: 'allowed' }))
    const client = createConsentClient({ enabled: true, vgateUrl: 'https://vgate.example', fetchImpl })
    await expect(client.read('node:alice')).resolves.toEqual({ verdict: 'allowed' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://vgate.example/v1/arc/consent/active?peer=node%3Aalice',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    // Second call inside the TTL: cache hit, zero additional fetches.
    await expect(client.read('node:alice')).resolves.toEqual({ verdict: 'allowed' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('accepts the {state:} shape and a bare string body (case-insensitive, trimmed)', async () => {
    const stateClient = createConsentClient({
      enabled: true,
      vgateUrl: 'https://vgate.example',
      fetchImpl: vi.fn(async () => ok({ state: 'Mutual-Required ' })),
    })
    await expect(stateClient.read('node:a')).resolves.toEqual({ verdict: 'mutual-required' })
    const stringClient = createConsentClient({
      enabled: true,
      vgateUrl: 'https://vgate.example',
      fetchImpl: vi.fn(async () => new Response('"blocked"', { status: 200 })),
    })
    await expect(stringClient.read('node:b')).resolves.toEqual({ verdict: 'blocked' })
  })

  it('parses an optional direction and normalizes peer_to_viewer→incoming, viewer_to_peer→outgoing', async () => {
    const cases: Array<[Record<string, unknown>, object]> = [
      [{ verdict: 'mutual-required', direction: ' Peer_To_Viewer ' }, { verdict: 'mutual-required', direction: 'incoming' }],
      [{ verdict: 'mutual-required', orientation: 'VIEWER_TO_PEER' }, { verdict: 'mutual-required', direction: 'outgoing' }],
      [{ verdict: 'mutual-required', direction: 'INCOMING' }, { verdict: 'mutual-required', direction: 'incoming' }],
    ]
    for (const [body, expected] of cases) {
      const client = createConsentClient({
        enabled: true,
        vgateUrl: 'https://vgate.example',
        fetchImpl: vi.fn(async () => ok(body)),
      })
      await expect(client.read('node:pending')).resolves.toEqual(expected)
    }
  })

  it('an unknown or absent direction is not invented, and the whole reading is cached', async () => {
    const fetchImpl = vi.fn(async () => ok({ verdict: 'mutual-required', direction: 'sideways' }))
    const client = createConsentClient({ enabled: true, vgateUrl: 'https://vgate.example', fetchImpl })
    await expect(client.read('node:x')).resolves.toEqual({ verdict: 'mutual-required' })
    await expect(client.read('node:x')).resolves.toEqual({ verdict: 'mutual-required' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('the cache preserves the direction; a bare string body carries none', async () => {
    const fetchImpl = vi.fn(async () => ok({ verdict: 'mutual-required', direction: 'incoming' }))
    const client = createConsentClient({ enabled: true, vgateUrl: 'https://vgate.example', fetchImpl })
    await expect(client.read('node:in')).resolves.toEqual({ verdict: 'mutual-required', direction: 'incoming' })
    await expect(client.read('node:in')).resolves.toEqual({ verdict: 'mutual-required', direction: 'incoming' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    const stringClient = createConsentClient({
      enabled: true,
      vgateUrl: 'https://vgate.example',
      fetchImpl: vi.fn(async () => new Response('"mutual-required"', { status: 200 })),
    })
    await expect(stringClient.read('node:bare')).resolves.toEqual({ verdict: 'mutual-required' })
  })

  it('an unknown verdict string answers null and is NOT cached (retried next call)', async () => {
    const fetchImpl = vi.fn(async () => ok({ verdict: 'maybe' }))
    const client = createConsentClient({ enabled: true, vgateUrl: 'https://vgate.example', fetchImpl })
    await expect(client.read('node:x')).resolves.toBeNull()
    await expect(client.read('node:x')).resolves.toBeNull()
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('a clean 200 without a verdict value answers "absent" and IS cached', async () => {
    const fetchImpl = vi.fn(async () => ok({}))
    const client = createConsentClient({ enabled: true, vgateUrl: 'https://vgate.example', fetchImpl })
    await expect(client.read('node:quiet')).resolves.toEqual({ verdict: 'absent' })
    await expect(client.read('node:quiet')).resolves.toEqual({ verdict: 'absent' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('failure shapes answer null, never throw, and are retried on the next call', async () => {
    const failures = [
      vi.fn(async () => status(500)),
      vi.fn(async (): Promise<Response> => {
        throw new Error('network down')
      }),
      vi.fn(async () => new Response('not json', { status: 200 })),
    ]
    for (const fetchImpl of failures) {
      const client = createConsentClient({ enabled: true, vgateUrl: 'https://vgate.example', fetchImpl })
      await expect(client.read('node:x')).resolves.toBeNull()
      await expect(client.read('node:x')).resolves.toBeNull()
      expect(fetchImpl).toHaveBeenCalledTimes(2)
    }
  })

  it('a hanging fetch aborts at timeoutMs and answers null', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn(
      (_input: string | URL | Request, init?: RequestInit): Promise<Response> =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    )
    const client = createConsentClient({
      enabled: true,
      vgateUrl: 'https://vgate.example',
      fetchImpl,
      timeoutMs: 1_000,
    })
    const pending = client.read('node:slow')
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(pending).resolves.toBeNull()
  })

  it('the ttlMs option bounds the positive cache', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn(async () => ok({ verdict: 'allowed' }))
    const client = createConsentClient({
      enabled: true,
      vgateUrl: 'https://vgate.example',
      fetchImpl,
      ttlMs: 1_000,
    })
    await expect(client.read('node:x')).resolves.toEqual({ verdict: 'allowed' })
    vi.advanceTimersByTime(999)
    await expect(client.read('node:x')).resolves.toEqual({ verdict: 'allowed' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    await expect(client.read('node:x')).resolves.toEqual({ verdict: 'allowed' })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })
})
