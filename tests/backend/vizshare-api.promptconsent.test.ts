import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createVizShowApi,
  parseDraft,
  parseDraftCompletion,
  parseSubmission,
  type VizDraftCompletion,
  type VizShowDraft,
  type VizShareSubmission,
} from '../../electron/main/vizshare/api'
import {
  createVizShareBroker,
  type VizShareBrokerOptions,
  type VizShareRequestListener,
} from '../../electron/main/vizshare/broker'

const DRAFT_ID = '01TESTVIZSHOWID0000000000'
const BUILD_ID = '20260101T000000Z-unit-circle-ab12'

// `Promise.withResolvers` is not in this project's test lib (ES2023); the executor
// form is the same deferred with no extra dependency.
function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise })
  return { promise, resolve }
}

function submission(): VizShareSubmission {
  return {
    tutorialId: 'unit-circle',
    kind: 'elucim',
    params: { angle: Math.PI / 3 },
    frame: 17,
    reproducible: true,
    title: 'Unit circle at sixty degrees',
    blurb:
      'A radius turns to sixty degrees while the matching sine height is traced onto the wave beside it.',
    tags: ['trigonometry'],
    subject: 'geometry',
    grade: 10,
    lang: 'en',
    provenance: { kind: 'human' },
    consent: { publicListing: true, adult: true, guardian: false },
    poster: { dataUrl: 'data:image/png;base64,aGVsbG8=' },
  }
}

function wireSubmission(): Record<string, unknown> {
  return submission() as unknown as Record<string, unknown>
}

function draftWire(): Record<string, unknown> {
  return {
    buildId: BUILD_ID,
    tutorialId: 'unit-circle',
    kind: 'elucim',
    params: { angle: Math.PI / 3 },
    frame: 17,
    reproducible: true,
    title: 'Unit circle at sixty degrees',
    blurb:
      'A radius turns to sixty degrees while the matching sine height is traced onto the wave beside it.',
    tags: ['trigonometry'],
    subject: 'geometry',
    grade: 10,
    lang: 'en',
  }
}

async function serve(makeBroker: (port: number) => VizShareRequestListener): Promise<{ server: Server; port: number }> {
  const server = createServer()
  const listen = deferred<void>()
  server.listen(0, '127.0.0.1', () => listen.resolve())
  await listen.promise
  const { port } = server.address() as AddressInfo
  server.on('request', makeBroker(port))
  return { server, port }
}

async function closeDown(server: Server): Promise<void> {
  server.closeAllConnections()
  const closed = deferred<void>()
  server.close(() => closed.resolve())
  await closed.promise
}

async function errorOf(response: Response): Promise<string | undefined> {
  const body = (await response.json()) as { error?: string }
  return body.error
}

function brokerOptions(overrides: Partial<VizShareBrokerOptions> = {}): VizShareBrokerOptions {
  return {
    port: 4599,
    oidc: {
      status: async () => ({ signedIn: true, user: null, expiresAt: null }),
      beginSignIn: async () => '',
      completeSignIn: async () => ({ sub: 'user', groups: ['vcc'] }),
    },
    api: {
      listMine: async () => [],
      listSharedWithMe: async () => ({ ok: true, shows: [] }),
      searchMembers: async () => ({ members: [], canManageAccess: false }),
      listShares: async () => ({ shares: [], access: null, canManageAccess: false }),
      share: async () => ({ access: 'recipient' as const, granteeSubHmac: 'a'.repeat(64), grantedAt: '2026-12-01T00:00:00.000Z' }),
      unshare: async () => {},
      getShareAccess: async () => null,
      setShareAccess: async () => ({ showId: 'show', access: 'member' as const, createdAt: '2026-12-01T00:00:00.000Z', unlisted: true as const }),
      clearShareAccess: async () => {},
      withdraw: async () => ({ revision: 2 }),
      createDraftOnly: async () => ({ id: DRAFT_ID, revision: 1 }),
      uploadPoster: async () => ({ revision: 2 }),
      submitViz: async () => ({ id: DRAFT_ID, state: 'submitted', revision: 3 }),
      submitDraft: async () => ({ id: DRAFT_ID, state: 'submitted', revision: 4 }),
    },
    openExternal: async () => {},
    isCapValid: (cap: string) => cap === 'page-cap',
    capturePage: async () => null,
    ...overrides,
  }
}

let traceRoot: string | null = null
let previousEnv: string | undefined

afterEach(async () => {
  if (previousEnv === undefined) delete process.env['VIZMASTER_VIZSHOW_DIR']
  else process.env['VIZMASTER_VIZSHOW_DIR'] = previousEnv
  if (traceRoot !== null) await rm(traceRoot, { recursive: true, force: true })
  traceRoot = null
})

async function writeLocalBuild(): Promise<string> {
  previousEnv = process.env['VIZMASTER_VIZSHOW_DIR']
  traceRoot = await mkdtemp(join(tmpdir(), 'vizshare-consent-'))
  process.env['VIZMASTER_VIZSHOW_DIR'] = traceRoot
  await mkdir(join(traceRoot, BUILD_ID), { recursive: true })
  await writeFile(
    join(traceRoot, BUILD_ID, 'BUILD.json'),
    `${JSON.stringify({
      id: BUILD_ID,
      prompt: 'Show me the unit circle with a traced sine wave',
      createdAt: '2026-01-01T00:00:00.000Z',
      toolsUsed: ['renderUnitCircleTutorial'],
      lesson: 'src/lessons/unit-circle.tsx',
      entry: 'index.html',
      status: 'done',
    })}\n`,
    'utf8',
  )
  return BUILD_ID
}

describe('promptPublished parsing (boolean only; prompt is never a renderer claim)', () => {
  it('keeps the consent boolean and rejects a non-boolean or forged prompt on /v1/submit', () => {
    const parsed = parseSubmission({ ...wireSubmission(), promptPublished: true })
    expect(parsed.promptPublished).toBe(true)
    expect('prompt' in parsed).toBe(false)
    expect(parseSubmission({ ...wireSubmission(), promptPublished: false }).promptPublished).toBe(false)
    expect(() => parseSubmission({ ...wireSubmission(), promptPublished: 'yes' })).toThrow(/promptPublished must be a boolean/)
    expect(() => parseSubmission({ ...wireSubmission(), prompt: 'forged prompt' })).toThrow(
      /the prompt is attached by the desktop, not the renderer/,
    )
  })

  it('refuses an agent-supplied prompt but carries the consent flag on /v1/draft', () => {
    expect(() => parseDraft({ ...draftWire(), prompt: 'forged' })).toThrow(/prompt is attached by the desktop/)
    const draft = parseDraft({ ...draftWire(), promptPublished: true })
    expect(draft.promptPublished).toBe(true)
    expect(() => parseDraft({ ...draftWire(), promptPublished: 'yes' })).toThrow(/promptPublished must be a boolean/)
  })

  it('carries the consent boolean and refuses a prompt on draft completion', () => {
    const completion = parseDraftCompletion({
      consent: { publicListing: true, adult: true, guardian: false },
      promptPublished: true,
    })
    expect(completion.promptPublished).toBe(true)
    expect(() =>
      parseDraftCompletion({
        consent: { publicListing: true, adult: true, guardian: false },
        prompt: 'forged',
      }),
    ).toThrow(/the prompt is attached by the desktop, not the renderer/)
  })
})

describe('broker prompt consent wiring', () => {
  it('attaches the build trace prompt to submissions under consent and strips it otherwise', async () => {
    await writeLocalBuild()
    let seenSubmission: VizShareSubmission | undefined
    const { server, port } = await serve((brokerPort) =>
      createVizShareBroker(
        brokerOptions({
          port: brokerPort,
          api: {
            listMine: async () => [],
            listSharedWithMe: async () => ({ ok: true, shows: [] }),
            searchMembers: async () => ({ members: [], canManageAccess: false }),
            listShares: async () => ({ shares: [], access: null, canManageAccess: false }),
            share: async () => ({ access: 'recipient' as const, granteeSubHmac: 'a'.repeat(64), grantedAt: '2026-12-01T00:00:00.000Z' }),
            unshare: async () => {},
            getShareAccess: async () => null,
            setShareAccess: async () => ({ showId: 'show', access: 'member' as const, createdAt: '2026-12-01T00:00:00.000Z', unlisted: true as const }),
            clearShareAccess: async () => {},
            withdraw: async () => ({ revision: 2 }),
            createDraftOnly: async () => ({ id: DRAFT_ID, revision: 1 }),
            uploadPoster: async () => ({ revision: 2 }),
            submitViz: async (received: VizShareSubmission) => {
              seenSubmission = received
              return { id: DRAFT_ID, state: 'submitted', revision: 3 }
            },
            submitDraft: async () => ({ id: DRAFT_ID, state: 'submitted', revision: 4 }),
          },
        }),
      ),
    )
    try {
      const trace = await fetch(`http://127.0.0.1:${port}/v1/build-trace?tutorialId=unit-circle`, {
        headers: { origin: 'http://localhost:5174', 'x-vizshare-cap': 'page-cap' },
      })
      expect(trace.status).toBe(200)
      expect(await trace.json()).toEqual({
        trace: {
          buildId: BUILD_ID,
          promptExcerpt: 'Show me the unit circle with a traced sine wave',
          toolsUsed: ['renderUnitCircleTutorial'],
          prompt: 'Show me the unit circle with a traced sine wave',
        },
      })

      // A renderer-claimed excerpt is overridden by the desktop-verified one;
      // consent + a matching trace: the full BUILD.json prompt rides.
      const response = await fetch(`http://127.0.0.1:${port}/v1/submit`, {
        method: 'POST',
        headers: { origin: 'http://localhost:5174', 'content-type': 'application/json', 'x-vizshare-cap': 'page-cap' },
        body: JSON.stringify({ ...wireSubmission(), promptExcerpt: 'forged excerpt', promptPublished: true }),
      })
      expect(response.status).toBe(200)
      expect(seenSubmission?.promptExcerpt).toBe('Show me the unit circle with a traced sine wave')
      expect(seenSubmission?.prompt).toBe('Show me the unit circle with a traced sine wave')
      expect(seenSubmission?.promptPublished).toBe(true)

      // No consent: both fields are stripped even though the trace exists.
      const withheld = await fetch(`http://127.0.0.1:${port}/v1/submit`, {
        method: 'POST',
        headers: { origin: 'http://localhost:5174', 'content-type': 'application/json', 'x-vizshare-cap': 'page-cap' },
        body: JSON.stringify(wireSubmission()),
      })
      expect(withheld.status).toBe(200)
      expect('prompt' in (seenSubmission ?? {})).toBe(false)
      expect('promptPublished' in (seenSubmission ?? {})).toBe(false)

      // Consent but no local build: both fields are stripped too.
      const untraced = await fetch(`http://127.0.0.1:${port}/v1/submit`, {
        method: 'POST',
        headers: { origin: 'http://localhost:5174', 'content-type': 'application/json', 'x-vizshare-cap': 'page-cap' },
        body: JSON.stringify({ ...wireSubmission(), tutorialId: 'no-such-lesson', promptPublished: true }),
      })
      expect(untraced.status).toBe(200)
      expect('prompt' in (seenSubmission ?? {})).toBe(false)
      expect('promptPublished' in (seenSubmission ?? {})).toBe(false)

      // A renderer-supplied prompt is a payload error, never a silent drop.
      const claimed = await fetch(`http://127.0.0.1:${port}/v1/submit`, {
        method: 'POST',
        headers: { origin: 'http://localhost:5174', 'content-type': 'application/json', 'x-vizshare-cap': 'page-cap' },
        body: JSON.stringify({ ...wireSubmission(), promptPublished: true, prompt: 'forged prompt' }),
      })
      expect(claimed.status).toBe(400)
      expect(await errorOf(claimed)).toBe('invalid_payload')
    } finally {
      await closeDown(server)
    }
  })

  it('exposes the trace prompt only when the trace carries it', async () => {
    const { server, port } = await serve((brokerPort) =>
      createVizShareBroker(
        brokerOptions({
          port: brokerPort,
          getBuildTrace: async (tutorialId: string) =>
            tutorialId === 'unit-circle'
              ? {
                  buildId: BUILD_ID,
                  promptExcerpt: 'Show me the unit circle',
                  prompt: 'Show me the unit circle, in full',
                  toolsUsed: [],
                }
              : { buildId: '20260101T000000Z-bare-ab12', promptExcerpt: 'Excerpt only', toolsUsed: [] },
        }),
      ),
    )
    try {
      const withPrompt = await fetch(`http://127.0.0.1:${port}/v1/build-trace?tutorialId=unit-circle`, {
        headers: { origin: 'http://localhost:5174', 'x-vizshare-cap': 'page-cap' },
      })
      expect(withPrompt.status).toBe(200)
      expect(await withPrompt.json()).toEqual({
        trace: {
          buildId: BUILD_ID,
          promptExcerpt: 'Show me the unit circle',
          toolsUsed: [],
          prompt: 'Show me the unit circle, in full',
        },
      })

      // A trace without a prompt (injected; a done BUILD.json always has one)
      // omits the field rather than sending `prompt: undefined`.
      const without = await fetch(`http://127.0.0.1:${port}/v1/build-trace?tutorialId=bare-lesson`, {
        headers: { origin: 'http://localhost:5174', 'x-vizshare-cap': 'page-cap' },
      })
      expect(without.status).toBe(200)
      expect(await without.json()).toEqual({
        trace: { buildId: '20260101T000000Z-bare-ab12', promptExcerpt: 'Excerpt only', toolsUsed: [] },
      })
    } finally {
      await closeDown(server)
    }
  })

  it('carries the consent flag through the persisted draft on /v1/draft', async () => {
    await writeLocalBuild()
    let seenDraft: VizShowDraft | undefined
    const { server, port } = await serve((brokerPort) =>
      createVizShareBroker(
        brokerOptions({
          port: brokerPort,
          api: {
            listMine: async () => [],
            listSharedWithMe: async () => ({ ok: true, shows: [] }),
            searchMembers: async () => ({ members: [], canManageAccess: false }),
            listShares: async () => ({ shares: [], access: null, canManageAccess: false }),
            share: async () => ({ access: 'recipient' as const, granteeSubHmac: 'a'.repeat(64), grantedAt: '2026-12-01T00:00:00.000Z' }),
            unshare: async () => {},
            getShareAccess: async () => null,
            setShareAccess: async () => ({ showId: 'show', access: 'member' as const, createdAt: '2026-12-01T00:00:00.000Z', unlisted: true as const }),
            clearShareAccess: async () => {},
            withdraw: async () => ({ revision: 2 }),
            createDraftOnly: async (received: VizShowDraft) => {
              seenDraft = received
              return { id: DRAFT_ID, revision: 1 }
            },
            uploadPoster: async () => ({ revision: 2 }),
            submitViz: async () => ({ id: DRAFT_ID, state: 'submitted', revision: 3 }),
            submitDraft: async () => ({ id: DRAFT_ID, state: 'submitted', revision: 4 }),
          },
        }),
      ),
    )
    try {
      const response = await fetch(`http://127.0.0.1:${port}/v1/draft`, {
        method: 'POST',
        headers: { origin: 'http://localhost:5174', 'content-type': 'application/json', 'x-vizshare-cap': 'page-cap' },
        body: JSON.stringify({ ...draftWire(), promptExcerpt: 'forged excerpt', promptPublished: true }),
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({
        id: DRAFT_ID,
        state: 'draft',
        poster: 'pending-review',
        revision: 1,
      })
      expect(seenDraft?.promptExcerpt).toBe('Show me the unit circle with a traced sine wave')
      expect(seenDraft?.promptPublished).toBe(true)
    } finally {
      await closeDown(server)
    }
  })

  it('attaches the trace prompt to draft completion only under publish consent', async () => {
    const completions: VizDraftCompletion[] = []
    const { server, port } = await serve((brokerPort) =>
      createVizShareBroker(
        brokerOptions({
          port: brokerPort,
          api: {
            listMine: async () => [{ id: DRAFT_ID, revision: 1, status: 'draft', tutorialId: 'unit-circle' }],
            listSharedWithMe: async () => ({ ok: true, shows: [] }),
            searchMembers: async () => ({ members: [], canManageAccess: false }),
            listShares: async () => ({ shares: [], access: null, canManageAccess: false }),
            share: async () => ({ access: 'recipient' as const, granteeSubHmac: 'a'.repeat(64), grantedAt: '2026-12-01T00:00:00.000Z' }),
            unshare: async () => {},
            getShareAccess: async () => null,
            setShareAccess: async () => ({ showId: 'show', access: 'member' as const, createdAt: '2026-12-01T00:00:00.000Z', unlisted: true as const }),
            clearShareAccess: async () => {},
            withdraw: async () => ({ revision: 2 }),
            createDraftOnly: async () => ({ id: DRAFT_ID, revision: 1 }),
            uploadPoster: async () => ({ revision: 2 }),
            submitViz: async () => ({ id: DRAFT_ID, state: 'submitted', revision: 3 }),
            submitDraft: async (id: string, completion: VizDraftCompletion) => {
              completions.push(completion)
              return { id, state: 'submitted', revision: 4 }
            },
          },
          getBuildTrace: async (tutorialId: string) =>
            tutorialId === 'unit-circle'
              ? {
                  buildId: BUILD_ID,
                  promptExcerpt: 'Show me the unit circle',
                  prompt: 'Show me the unit circle, in full',
                  toolsUsed: [],
                }
              : null,
        }),
      ),
    )
    const complete = (extra: Record<string, unknown>) =>
      fetch(`http://127.0.0.1:${port}/v1/drafts/${DRAFT_ID}/submit`, {
        method: 'POST',
        headers: { origin: 'http://localhost:5174', 'content-type': 'application/json', 'x-vizshare-cap': 'page-cap' },
        body: JSON.stringify({ consent: { publicListing: true, adult: true, guardian: false }, ...extra }),
      })
    try {
      // Consent + a matching trace: the full BUILD.json prompt rides.
      const consented = await complete({ promptPublished: true })
      expect(consented.status).toBe(200)
      expect(completions[0]?.prompt).toBe('Show me the unit circle, in full')
      expect(completions[0]?.promptPublished).toBe(true)

      // No consent: both fields are stripped.
      const withheld = await complete({})
      expect(withheld.status).toBe(200)
      expect('prompt' in (completions[1] ?? {})).toBe(false)
      expect('promptPublished' in (completions[1] ?? {})).toBe(false)

      // The completion body can never carry the prompt text.
      const claimed = await complete({ promptPublished: true, prompt: 'forged prompt' })
      expect(claimed.status).toBe(400)
      expect(await errorOf(claimed)).toBe('invalid_payload')
      expect(completions.length).toBe(2)
    } finally {
      await closeDown(server)
    }
  })
})

describe('registry client prompt carriage', () => {
  it('createDraftOnly puts to the idempotent by-build route with build source', async () => {
    const calls: Array<{ path: string; method?: string; headers: Headers; body: unknown }> = []
    const api = createVizShowApi({
      getAccessToken: async () => 'desktop-token',
      fetch: async (input, init) => {
        calls.push({
          path: String(input).replace('https://vizmaster.app', ''),
          method: init?.method,
          headers: new Headers(init?.headers),
          body: init?.body,
        })
        return new Response(JSON.stringify({ id: DRAFT_ID }), { status: 201, headers: { etag: 'W/"1"' } })
      },
    })
    const { id, revision } = await api.createDraftOnly(parseDraft({ ...draftWire(), promptPublished: true }))
    expect(id).toBe(DRAFT_ID)
    expect(revision).toBe(1)
    expect(calls.length).toBe(1)
    expect(calls[0]?.path).toBe(`/api/vizshows/by-build/${encodeURIComponent(BUILD_ID)}`)
    expect(calls[0]?.method).toBe('PUT')
    expect(calls[0]?.headers.get('idempotency-key')).toBe(BUILD_ID)
    const body = JSON.parse(String(calls[0]?.body)) as Record<string, unknown>
    expect('consent' in body).toBe(false)
    expect('poster' in body).toBe(false)
    expect('provenance' in body).toBe(false)
    expect(body.buildId).toBe(BUILD_ID)
    expect(body.source).toEqual({ type: 'build', buildId: BUILD_ID })
    expect(body.tutorialId).toBe('unit-circle')
    expect(body.lang).toBe('en')
    expect(body.promptPublished).toBe(true)
    expect('prompt' in body).toBe(false)
  })

  it('createDraftOnly returns id and revision when the build already has a record', async () => {
    const api = createVizShowApi({
      getAccessToken: async () => 'desktop-token',
      fetch: async () =>
        new Response(JSON.stringify({ id: DRAFT_ID }), { status: 200, headers: { etag: 'W/"3"' } }),
    })
    const { id, revision } = await api.createDraftOnly(parseDraft(draftWire()))
    expect(id).toBe(DRAFT_ID)
    expect(revision).toBe(3)
  })

  it('submitDraft patches the prompt and consent flag onto the record', async () => {
    const calls: Array<{ path: string; method?: string; headers: Headers; body: unknown }> = []
    const api = createVizShowApi({
      getAccessToken: async () => 'desktop-token',
      fetch: async (input, init) => {
        const path = String(input).replace('https://vizmaster.app', '')
        calls.push({ path, method: init?.method, headers: new Headers(init?.headers), body: init?.body })
        const revision = calls.length
        if (path === '/api/vizshows/mine') {
          return Response.json([{ id: DRAFT_ID, revision: 1, status: 'draft' }])
        }
        return new Response(null, { status: 200, headers: { etag: `W/"${revision}"` } })
      },
    })

    const result = await api.submitDraft(
      DRAFT_ID,
      {
        consent: { publicListing: true, adult: false, guardian: true },
        edits: { title: 'Human retitled the draft', frame: 43 },
        poster: { dataUrl: 'data:image/png;base64,aGVsbG8=' },
        prompt: 'The full BUILD.json prompt',
        promptPublished: true,
      },
      'receipt-token',
    )

    expect(result).toEqual({ id: DRAFT_ID, state: 'submitted', revision: 4 })
    expect(calls.map((call) => `${call.method ?? 'GET'} ${call.path}`)).toEqual([
      'GET /api/vizshows/mine',
      `PATCH /api/vizshows/${DRAFT_ID}`,
      `PUT /api/vizshows/${DRAFT_ID}/poster`,
      `POST /api/vizshows/${DRAFT_ID}/submit`,
    ])
    const patchBody = JSON.parse(String(calls[1]?.body)) as Record<string, unknown>
    expect(patchBody.consent).toEqual({ publicListing: true, adult: false, guardian: true })
    expect(patchBody.title).toBe('Human retitled the draft')
    expect(patchBody.frame).toBe(43)
    expect(patchBody.prompt).toBe('The full BUILD.json prompt')
    expect(patchBody.promptPublished).toBe(true)
    expect(calls[1]?.headers.get('x-consent-receipt')).toBe(null)
    expect(calls[3]?.headers.get('x-consent-receipt')).toBe('receipt-token')
  })
})
