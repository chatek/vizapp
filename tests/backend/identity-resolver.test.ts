import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createIdentityResolver,
  DEFAULT_VGATE_URL,
  IDENTITY_RESOLVE_FLAG,
  IDENTITY_VGATE_URL_ENV,
  identityResolveGate,
} from '../../electron/main/identity-resolver'

const ok = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200 })
const status = (code: number): Response => new Response('nope', { status: code })

afterEach(() => {
  vi.useRealTimers()
})

describe('identity resolve gate', () => {
  it('only the literal 1 opts in', () => {
    expect(identityResolveGate({ [IDENTITY_RESOLVE_FLAG]: '1' }).enabled).toBe(true)
    expect(identityResolveGate({}).enabled).toBe(false)
    expect(identityResolveGate({ [IDENTITY_RESOLVE_FLAG]: 'true' }).enabled).toBe(false)
    expect(identityResolveGate({ [IDENTITY_RESOLVE_FLAG]: '0' }).enabled).toBe(false)
  })

  it('the URL env overrides; an empty one falls back to the default endpoint', () => {
    expect(identityResolveGate({}).vgateUrl).toBe(DEFAULT_VGATE_URL)
    expect(identityResolveGate({ [IDENTITY_VGATE_URL_ENV]: 'https://vgate.staging' }).vgateUrl).toBe('https://vgate.staging')
    expect(identityResolveGate({ [IDENTITY_VGATE_URL_ENV]: '' }).vgateUrl).toBe(DEFAULT_VGATE_URL)
  })

  it('disabled resolver: null without any fetch (counter-pinned)', async () => {
    const fetchImpl = vi.fn()
    const resolver = createIdentityResolver({ enabled: false, vgateUrl: 'https://vgate.example', fetchImpl })
    await expect(resolver.resolve('alice', 'alice-1')).resolves.toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('identity resolver client', () => {
  it('a 200 payload resolves the nodeId and caches it within the TTL', async () => {
    const fetchImpl = vi.fn(async () => ok({ nodeId: 'node:x' }))
    const resolver = createIdentityResolver({ enabled: true, vgateUrl: 'https://vgate.example', fetchImpl })
    await expect(resolver.resolve('alice', 'alice-1')).resolves.toBe('node:x')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl).toHaveBeenCalledWith('https://vgate.example/v1/arc/identity/resolve?owner=alice&name=alice-1')
    // Second call inside the TTL: cache hit, zero additional fetches.
    await expect(resolver.resolve('alice', 'alice-1')).resolves.toBe('node:x')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('encodes the query and trims a trailing slash off the vgate URL', async () => {
    const fetchImpl = vi.fn(async () => ok({ nodeId: 'node:x' }))
    const resolver = createIdentityResolver({ enabled: true, vgateUrl: 'https://vgate.example/', fetchImpl })
    await expect(resolver.resolve('own er', 'na me')).resolves.toBe('node:x')
    expect(fetchImpl).toHaveBeenCalledWith('https://vgate.example/v1/arc/identity/resolve?owner=own%20er&name=na%20me')
  })

  it('negative answers are never cached: each call fetches again', async () => {
    const fetchImpl = vi.fn(async () => status(404))
    const resolver = createIdentityResolver({ enabled: true, vgateUrl: 'https://vgate.example', fetchImpl })
    await expect(resolver.resolve('alice', 'alice-1')).resolves.toBeNull()
    await expect(resolver.resolve('alice', 'alice-1')).resolves.toBeNull()
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('every failure shape answers null without throwing', async () => {
    const fetches = [
      vi.fn(async () => status(404)),
      vi.fn(async () => status(500)),
      vi.fn(async (): Promise<Response> => {
        throw new Error('network down')
      }),
      vi.fn(async () => new Response('not json', { status: 200 })),
      vi.fn(async () => ok({})),
      vi.fn(async () => ok({ nodeId: '' })),
      vi.fn(async () => ok({ nodeId: 42 })),
    ]
    for (const fetchImpl of fetches) {
      const resolver = createIdentityResolver({ enabled: true, vgateUrl: 'https://vgate.example', fetchImpl })
      await expect(resolver.resolve('alice', 'alice-1')).resolves.toBeNull()
    }
  })

  it('the ttlMs option bounds the positive cache', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn(async () => ok({ nodeId: 'node:x' }))
    const resolver = createIdentityResolver({ enabled: true, vgateUrl: 'https://vgate.example', fetchImpl, ttlMs: 1_000 })
    await expect(resolver.resolve('alice', 'alice-1')).resolves.toBe('node:x')
    vi.advanceTimersByTime(999)
    await expect(resolver.resolve('alice', 'alice-1')).resolves.toBe('node:x')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    // One ms past the TTL the entry expires and the endpoint is asked again.
    vi.advanceTimersByTime(1)
    await expect(resolver.resolve('alice', 'alice-1')).resolves.toBe('node:x')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })
})
