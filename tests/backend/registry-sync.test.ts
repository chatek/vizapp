import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { listDue, readLink, writeLink, type LinkRecord } from '../../electron/main/dataset'
import { RegistrySyncService, deriveBlurb, deriveTitle, hashParams, type VizShareFetch } from '../../electron/main/registry-sync'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vizmaster-registry-sync-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

interface BuildManifest {
  status?: string
  prompt?: string
  intent?: {
    tutorialId?: string
    kind?: string
    params?: Record<string, unknown>
    frame?: number
  }
}

function writeBuild(root: string, buildId: string, manifest: BuildManifest): void {
  const directory = join(root, buildId)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'BUILD.json'), `${JSON.stringify(manifest, null, 2)}\n`)
}

function writeCap(path: string, value: string): void {
  writeFileSync(path, value)
}

function jsonResponse(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface BrokerCall {
  url: string
  init: RequestInit
}

function broker(handler: (call: BrokerCall) => Response | Promise<Response> = () => jsonResponse(201, { id: 'ulid-1' })) {
  const calls: BrokerCall[] = []
  const fetchImpl: VizShareFetch = async (url, init = {}) => {
    const call = { url, init }
    calls.push(call)
    return handler(call)
  }
  return { calls, fetchImpl }
}

function link(overrides: Partial<LinkRecord> = {}): LinkRecord {
  return {
    schemaVersion: 1,
    buildId: 'build-a',
    ulid: 'existing-ulid',
    revision: 1,
    status: 'draft',
    paramsHash: 'existing-hash',
    updatedAt: '2026-12-01T00:00:00.000Z',
    lastSyncedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

function service(
  options: { builds: string; registry: string; capPath: string; fetchImpl?: VizShareFetch },
): RegistrySyncService {
  return new RegistrySyncService({
    vizshowRoot: options.builds,
    registryRoot: options.registry,
    brokerUrl: 'http://127.0.0.1:4567/',
    capPath: options.capPath,
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
  })
}

const PROMPT = 'Render a labelled water-cycle diagram with evaporation and rainfall'

describe('RegistrySyncService.syncAll', () => {
  it('POSTs the draft body and records the returned link', async () => {
    const builds = tempDir()
    const registry = tempDir()
    const capPath = join(tempDir(), 'cap')
    writeCap(capPath, 'cap-raw')
    writeBuild(builds, 'build-a', {
      status: 'done',
      prompt: PROMPT,
      intent: { tutorialId: 'tutorial-1', kind: 'vectorplay', params: { beta: 'x', alpha: 1 } },
    })
    const stub = broker(() => jsonResponse(201, { id: '01JSYNcedULID' }))

    const results = await service({ builds, registry, capPath, fetchImpl: stub.fetchImpl }).syncAll()

    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ buildId: 'build-a', status: 'synced' })
    expect(results[0]?.link).toMatchObject({ ulid: '01JSYNcedULID', revision: 1, status: 'draft' })

    const saved = readLink('build-a', registry)
    expect(saved).toMatchObject({ ulid: '01JSYNcedULID', revision: 1, status: 'draft', buildId: 'build-a' })
    expect(saved?.paramsHash).toMatch(/^[a-f0-9]{64}$/)
    expect(Date.parse(saved!.lastSyncedAt)).not.toBeNaN()
    expect(saved?.updatedAt).toBe(saved?.lastSyncedAt)

    expect(stub.calls).toHaveLength(1)
    expect(stub.calls[0]?.url).toBe('http://127.0.0.1:4567/v1/draft')
    const headers = new Headers(stub.calls[0]?.init.headers)
    expect(headers.get('content-type')).toBe('application/json')
    expect(headers.get('x-vizshare-cap')).toBe('cap-raw')

    const body = JSON.parse(String(stub.calls[0]?.init.body)) as Record<string, unknown>
    expect(body).toMatchObject({
      buildId: 'build-a',
      tutorialId: 'tutorial-1',
      kind: 'vectorplay',
      params: { beta: 'x', alpha: 1 },
      reproducible: true,
      tags: ['vizshow'],
      subject: 'general',
      lang: 'en',
      promptPublished: false,
    })
    expect(String(body.title).length).toBeGreaterThanOrEqual(8)
    expect(String(body.title).length).toBeLessThanOrEqual(80)
    expect(String(body.blurb).length).toBeGreaterThanOrEqual(40)
    expect(String(body.blurb).length).toBeLessThanOrEqual(280)
  })

  it('reads the capability out of the broker JSON envelope', async () => {
    const builds = tempDir()
    const registry = tempDir()
    const capPath = join(tempDir(), 'cap')
    writeCap(capPath, JSON.stringify({ version: 1, pid: 123, port: 4567, cap: 'inner-cap' }))
    writeBuild(builds, 'build-a', {
      status: 'done',
      prompt: PROMPT,
      intent: { tutorialId: 'tutorial-1', kind: 'three', params: { angle: 45 } },
    })
    const stub = broker()

    await service({ builds, registry, capPath, fetchImpl: stub.fetchImpl }).syncAll()

    expect(new Headers(stub.calls[0]?.init.headers).get('x-vizshare-cap')).toBe('inner-cap')
  })

  it('reports auth_required on 401/403 without leaving a retry behind', async () => {
    const builds = tempDir()
    const registry = tempDir()
    const capPath = join(tempDir(), 'cap')
    writeCap(capPath, 'cap-raw')
    writeBuild(builds, 'build-a', {
      status: 'done',
      prompt: PROMPT,
      intent: { tutorialId: 'tutorial-1', kind: 'elucim', params: { fps: 30 }, frame: 4 },
    })
    const stub = broker(() => jsonResponse(401, { error: 'unauthorized' }))
    const sync = service({ builds, registry, capPath, fetchImpl: stub.fetchImpl })

    const results = await sync.syncAll()

    expect(results).toEqual([expect.objectContaining({ buildId: 'build-a', status: 'auth_required' })])
    expect(stub.calls).toHaveLength(1)
    expect(readLink('build-a', registry)).toBeNull()
    expect(listDue(Date.now(), registry)).toEqual([])
    expect(await sync.state()).toMatchObject({ links: [], authRequired: true })
  })

  it('enqueues an upsert and reports pending on any other failure', async () => {
    const builds = tempDir()
    const registry = tempDir()
    const capPath = join(tempDir(), 'cap')
    writeCap(capPath, 'cap-raw')
    writeBuild(builds, 'build-a', {
      status: 'done',
      prompt: PROMPT,
      intent: { tutorialId: 'tutorial-1', kind: 'vectorplay', params: { speed: 2 } },
    })
    const stub = broker(() => jsonResponse(500, { error: { code: 'boom', message: 'registry exploded' } }))

    const results = await service({ builds, registry, capPath, fetchImpl: stub.fetchImpl }).syncAll()

    expect(results[0]).toMatchObject({ buildId: 'build-a', status: 'pending' })
    expect(results[0]?.error).toContain('registry exploded')
    expect(readLink('build-a', registry)).toBeNull()

    const due = listDue(Date.now(), registry)
    expect(due).toHaveLength(1)
    expect(due[0]).toMatchObject({
      kind: 'upsert',
      buildId: 'build-a',
      attempts: 0,
      payload: expect.objectContaining({ buildId: 'build-a', tutorialId: 'tutorial-1' }),
    })
  })

  it('skips a build that already has a non-conflicting link', async () => {
    const builds = tempDir()
    const registry = tempDir()
    const capPath = join(tempDir(), 'cap')
    writeCap(capPath, 'cap-raw')
    writeBuild(builds, 'build-a', {
      status: 'done',
      prompt: PROMPT,
      intent: { tutorialId: 'tutorial-1', kind: 'vectorplay', params: { speed: 2 } },
    })
    const existing = writeLink(link(), registry)
    const stub = broker()

    const sync = service({ builds, registry, capPath, fetchImpl: stub.fetchImpl })
    const results = await sync.syncAll()

    expect(results).toEqual([expect.objectContaining({ buildId: 'build-a', status: 'skipped' })])
    expect(stub.calls).toHaveLength(0)
    expect(readLink('build-a', registry)).toEqual(existing)

    const state = await sync.state()
    expect(state.links).toHaveLength(1)
    expect(state.eligible).toEqual([{ buildId: 'build-a', kind: 'vectorplay', prompt: PROMPT }])
    expect(state.lastSyncedAt).toBe(existing.lastSyncedAt)
  })

  it('compares the local link structurally: a conflicting link is re-drafted', async () => {
    const builds = tempDir()
    const registry = tempDir()
    const capPath = join(tempDir(), 'cap')
    writeCap(capPath, 'cap-raw')
    writeBuild(builds, 'build-a', {
      status: 'done',
      prompt: PROMPT,
      intent: { tutorialId: 'tutorial-1', kind: 'vectorplay', params: { speed: 2 } },
    })
    writeLink(link({ conflict: { localRevision: 1, remoteRevision: 2, detectedAt: '2026-12-02T00:00:00.000Z' } }), registry)
    const stub = broker(() => jsonResponse(200, { id: 'fresh-ulid' }))

    const results = await service({ builds, registry, capPath, fetchImpl: stub.fetchImpl }).syncAll()

    expect(stub.calls).toHaveLength(1)
    expect(results[0]).toMatchObject({ buildId: 'build-a', status: 'synced' })
    expect(readLink('build-a', registry)?.conflict).toEqual({ localRevision: 1, remoteRevision: 2, detectedAt: '2026-12-02T00:00:00.000Z' })
  })
})

describe('draft copy bounds', () => {
  it('hashes params independent of key insertion order', () => {
    const hash = hashParams({ beta: 'x', alpha: 1 })
    expect(hash).toBe(hashParams({ alpha: 1, beta: 'x' }))
    expect(hash).toMatch(/^[a-f0-9]{64}$/)
  })

  it('truncates long prompts to the broker title/blurb maxima', () => {
    const prompt = 'x'.repeat(400)
    expect(deriveTitle(prompt, 'build-long')).toHaveLength(80)
    expect(deriveBlurb(prompt)).toHaveLength(280)
  })

  it('falls back to the build id and a descriptive blurb for short prompts', () => {
    expect(deriveTitle('hi', 'build-short')).toBe('VizShow build-short')
    expect(deriveTitle('', 'build-empty')).toBe('VizShow build-empty')
    const blurb = deriveBlurb('hi')
    expect(blurb.length).toBeGreaterThanOrEqual(40)
    expect(blurb.length).toBeLessThanOrEqual(280)
    expect(blurb).toContain('hi')
  })
})

describe('shared-with-me authentication mapping', () => {
  it('distinguishes a signed-out broker envelope from a fetch error', async () => {
    const builds = tempDir()
    const registry = tempDir()
    const capPath = join(tempDir(), 'cap')
    writeCap(capPath, 'cap-raw')

    const signedOut = broker(() => jsonResponse(200, { ok: false, reason: 'signed_out' }))
    const signedOutState = await service({ builds, registry, capPath, fetchImpl: signedOut.fetchImpl }).state()
    expect(signedOutState).toMatchObject({ sharedAuth: 'signed_out' })
    expect(signedOut.calls[0]?.url).toBe('http://127.0.0.1:4567/v1/shared-with-me')

    const failed = broker(() => jsonResponse(200, { ok: false, reason: 'error' }))
    const failedState = await service({ builds, registry, capPath, fetchImpl: failed.fetchImpl }).state()
    expect(failedState).toMatchObject({ sharedAuth: 'error' })

    const unreachable = broker(() => { throw new Error('connect ECONNREFUSED') })
    const unreachableState = await service({ builds, registry, capPath, fetchImpl: unreachable.fetchImpl }).state()
    expect(unreachableState).toMatchObject({ sharedAuth: 'error' })
  })

  it('keeps a successful snapshot and reports the shared rows', async () => {
    const builds = tempDir()
    const registry = tempDir()
    const capPath = join(tempDir(), 'cap')
    writeCap(capPath, 'cap-raw')
    const shows = [{ id: 'show-1', title: 'Shared shape', grantedAt: '2026-12-01T00:00:00.000Z' }]
    const stub = broker(() => jsonResponse(200, { shows }))

    const state = await service({ builds, registry, capPath, fetchImpl: stub.fetchImpl }).state()

    expect(state).toMatchObject({ sharedAuth: 'ok', shared: shows })
    expect(new Headers(stub.calls[0]?.init.headers).get('x-vizshare-cap')).toBe('cap-raw')
  })
})

describe('share bridge methods', () => {
  const grantee = 'b'.repeat(64)
  const grant = { access: 'recipient' as const, granteeSubHmac: grantee, grantedAt: '2026-12-01T00:00:00.000Z' }
  const link = { showId: 'show-1', access: 'public' as const, createdAt: '2026-12-01T00:00:00.000Z', unlisted: true as const }

  function shareSync(handler: (call: BrokerCall) => Response | Promise<Response>) {
    const capPath = join(tempDir(), 'cap')
    writeCap(capPath, 'cap-raw')
    const stub = broker(handler)
    const sync = service({ builds: tempDir(), registry: tempDir(), capPath, fetchImpl: stub.fetchImpl })
    return { stub, sync }
  }

  it('searches members and caches the permission fact in state()', async () => {
    const { stub, sync } = shareSync(() => jsonResponse(200, {
      members: [{ subHmac: grantee, displayName: 'Bea' }],
      canManageAccess: true,
    }))

    const result = await sync.searchMembers(' bea ')

    expect(result).toEqual({ members: [{ subHmac: grantee, displayName: 'Bea' }], canManageAccess: true })
    expect(stub.calls[0]?.url).toBe('http://127.0.0.1:4567/v1/members?q=bea')
    expect(new Headers(stub.calls[0]?.init.headers).get('x-vizshare-cap')).toBe('cap-raw')
    expect(await sync.state()).toMatchObject({ canManageAccess: true })
  })

  it('grants, lists and revokes through the broker paths', async () => {
    const { stub, sync } = shareSync((call) => {
      if (call.init.method === 'PUT') return jsonResponse(200, { share: grant })
      if (call.init.method === 'DELETE') return jsonResponse(204)
      return jsonResponse(200, { shares: [grant], access: null, canManageAccess: false })
    })

    expect(await sync.share('show-1', grantee)).toEqual(grant)
    expect(await sync.shares('show-1')).toEqual({ shares: [grant], access: null, canManageAccess: false })
    await sync.unshare('show-1', grantee)

    expect(stub.calls.map((call) => `${call.init.method} ${call.url}`)).toEqual([
      `PUT http://127.0.0.1:4567/v1/shows/show-1/shares/${grantee}`,
      'GET http://127.0.0.1:4567/v1/shows/show-1/shares',
      `DELETE http://127.0.0.1:4567/v1/shows/show-1/shares/${grantee}`,
    ])
  })

  it('sets and clears the unlisted access channel', async () => {
    const { stub, sync } = shareSync((call) => call.init.method === 'PUT'
      ? jsonResponse(200, { share: link })
      : jsonResponse(204))

    expect(await sync.setShareAccess('show-1', 'public')).toEqual(link)
    await sync.clearShareAccess('show-1')

    expect(stub.calls[0]?.url).toBe('http://127.0.0.1:4567/v1/shows/show-1/share-access')
    expect(JSON.parse(String(stub.calls[0]?.init.body))).toEqual({ access: 'public' })
    expect(stub.calls[1]?.init.method).toBe('DELETE')
  })

  it('surfaces a signed-out broker failure as a typed 401', async () => {
    const { sync } = shareSync(() => jsonResponse(401, { error: 'reauth_required', message: 'Sign in again' }))

    await expect(sync.share('show-1', grantee)).rejects.toMatchObject({
      status: 401,
      code: 'reauth_required',
    })
  })
})

describe('eligibility', () => {
  it('ignores unfinished builds, missing intents, and non-render kinds', async () => {
    const builds = tempDir()
    const registry = tempDir()
    const capPath = join(tempDir(), 'cap')
    writeCap(capPath, 'cap-raw')
    writeBuild(builds, 'done-render', {
      status: 'done',
      prompt: PROMPT,
      intent: { tutorialId: 'tutorial-1', kind: 'three', params: { angle: 45 } },
    })
    writeBuild(builds, 'not-done', {
      status: 'building',
      prompt: PROMPT,
      intent: { tutorialId: 'tutorial-2', kind: 'three', params: {} },
    })
    writeBuild(builds, 'no-intent', { status: 'done', prompt: PROMPT })
    writeBuild(builds, 'deck', {
      status: 'done',
      prompt: PROMPT,
      intent: { tutorialId: 'tutorial-3', kind: 'deck', params: {} },
    })
    writeBuild(builds, 'no-params', {
      status: 'done',
      prompt: PROMPT,
      intent: { tutorialId: 'tutorial-4', kind: 'elucim' },
    })

    const sync = service({ builds, registry, capPath })
    expect(sync.scanEligible().map((build) => build.buildId)).toEqual(['done-render'])
    expect((await sync.state()).eligible).toEqual([{ buildId: 'done-render', kind: 'three', prompt: PROMPT }])
  })

  it('returns an empty state when the build root does not exist', async () => {
    const builds = join(tempDir(), 'missing')
    const registry = tempDir()
    const capPath = join(tempDir(), 'cap')
    const sync = service({ builds, registry, capPath })

    expect(sync.scanEligible()).toEqual([])
    // No broker is reachable in this fixture: the shared-with-me read reports
    // `error` and omits the shared list entirely.
    expect(await sync.state()).toEqual({ links: [], eligible: [], lastSyncedAt: null, sharedAuth: 'error' })
  })
})
