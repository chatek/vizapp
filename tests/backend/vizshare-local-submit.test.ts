import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createVizShowApi, parseLocalSubmission, type VizShareFetch, VizSharePayloadError } from '../../electron/main/vizshare/api'
import { createVizShareBroker, type VizShareBrokerOptions, type VizShareRequestListener } from '../../electron/main/vizshare/broker'
import { buildRootSha256, LocalBuildError, readLocalBuild } from '../../electron/main/vizshare/local-build'
import { deriveTutorialId, type LocalSubmitApi } from '../../electron/main/vizshare/local-submit'
import { ReauthRequiredError } from '../../electron/main/vizshare/oidc'

const tempDirs: string[] = []
const LOCAL_CAP = 'local-main-capability'
const AGENT_CAP = 'agent-file-capability'
const PAGE_CAP = 'page-capability'
const DRAFT_ID = '01LOCALSUBMITTEDVIZSHOWID0'
const POSTER_DATA_URL = 'data:image/png;base64,iVBORw0KGgo='
const PROMPT = 'Render a labelled water-cycle diagram with evaporation and rainfall'

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vizmaster-local-submit-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function writeFile(path: string, contents: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, contents)
}

function writeBuild(root: string, buildId: string, manifest: Record<string, unknown>, files: Record<string, string>): void {
  const directory = join(root, buildId)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'BUILD.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  for (const [relative, contents] of Object.entries(files)) writeFile(join(directory, relative), contents)
}

function readyBuild(root: string, buildId: string): void {
  writeBuild(
    root,
    buildId,
    {
      id: buildId,
      status: 'done',
      entry: 'index.html',
      lesson: 'lessons/water-cycle.md',
      prompt: PROMPT,
      intent: { tutorialId: 'legacy-tutorial', kind: 'three', params: { angle: 45 } },
    },
    {
      'index.html': '<!doctype html><html><body><canvas id="c"></canvas></body></html>',
      'app.js': 'console.log("water")',
      'style.css': 'body { margin: 0; }',
      'assets/pic.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
      '.hidden': 'secret',
      'notes.txt': 'not an allowlisted suffix',
    },
  )
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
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

interface LocalApiCalls {
  draft: Array<Record<string, unknown>>
  patch: Array<{ id: string; revision: number; patch: Record<string, unknown> }>
  poster: Array<{ id: string; bytes: Buffer; ifMatch: string | undefined }>
  build: Array<{ id: string; files: unknown; ifMatch: string }>
  submit: Array<{ id: string; ifMatch: string | undefined }>
}

function localApi(overrides: Partial<LocalSubmitApi> = {}) {
  const calls: LocalApiCalls = { draft: [], patch: [], poster: [], build: [], submit: [] }
  const api: LocalSubmitApi = {
    createDraftOnly:
      overrides.createDraftOnly ??
      (async (draft) => {
        calls.draft.push(draft as unknown as Record<string, unknown>)
        return { id: DRAFT_ID, revision: 1 }
      }),
    patchRecord:
      overrides.patchRecord ??
      (async (id, revision, patch) => {
        calls.patch.push({ id, revision, patch: patch as unknown as Record<string, unknown> })
        return { revision: 2 }
      }),
    uploadPoster:
      overrides.uploadPoster ??
      (async (id, poster, ifMatch) => {
        calls.poster.push({ id, bytes: poster.bytes, ifMatch })
        return { revision: 3 }
      }),
    uploadBuild:
      overrides.uploadBuild ??
      (async (id, files, ifMatch) => {
        calls.build.push({ id, files, ifMatch })
        return { revision: 4, rootSha256: 'root-sha' }
      }),
    submit:
      overrides.submit ??
      (async (id, ifMatch) => {
        calls.submit.push({ id, ifMatch })
        return { revision: 5, status: 'submitted' }
      }),
  }
  return { api, calls }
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
      withdraw: async () => ({ revision: 2 }),
      createDraftOnly: async () => ({ id: DRAFT_ID, revision: 1 }),
      uploadPoster: async () => ({ revision: 2 }),
      submitViz: async () => ({ id: DRAFT_ID, state: 'submitted', revision: 3 }),
      submitDraft: async () => ({ id: DRAFT_ID, state: 'submitted', revision: 4 }),
    },
    openExternal: async () => {},
    isCapValid: (cap: string) => cap === PAGE_CAP,
    isAgentCapValid: (cap: string) => cap === AGENT_CAP,
    isLocalCapValid: (cap: string) => cap === LOCAL_CAP,
    capturePage: async () => null,
    ...overrides,
  }
}

function formBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    buildId: 'build-1',
    title: 'Water cycle diagram',
    blurb: 'A labelled water cycle diagram showing evaporation, condensation and rainfall over the sea.',
    tags: ['vizshow'],
    subject: 'general',
    lang: 'en',
    consent: { publicListing: true, adult: true, guardian: false },
    ...overrides,
  }
}

describe('readLocalBuild', () => {
  it('reads allowlisted files, excludes BUILD.json and dotfiles, and pins a manifest', () => {
    const root = tempDir()
    readyBuild(root, 'build-1')

    const build = readLocalBuild(root, 'build-1')

    expect(build.files.map((file) => file.path)).toEqual(['app.js', 'assets/pic.svg', 'index.html', 'style.css'])
    expect(build.files.map((file) => file.contentType)).toEqual(['application/javascript', 'image/svg+xml', 'text/html', 'text/css'])
    expect(build.intent).toEqual({ tutorialId: 'legacy-tutorial', kind: 'three', params: { angle: 45 } })
    expect(build.lesson).toBe('lessons/water-cycle.md')
    expect(build.entry).toBe('index.html')
    expect(build.prompt).toBe(PROMPT)
    expect(build.manifest.rootSha256).toBe(buildRootSha256(build.manifest.files))
    expect(build.manifest.bytes).toBe(build.files.reduce((total, file) => total + file.bytes, 0))
    expect(Buffer.from(build.files.find((file) => file.path === 'app.js')!.data, 'base64').toString('utf8')).toBe('console.log("water")')
  })

  it('rejects a build without index.html or a finished manifest', () => {
    const root = tempDir()
    writeBuild(root, 'no-index', { id: 'no-index', status: 'done', entry: 'index.html' }, { 'app.js': 'x' })
    writeBuild(root, 'unfinished', { id: 'unfinished', status: 'building', entry: 'index.html' }, { 'index.html': '<html>' })

    expect(() => readLocalBuild(root, 'no-index')).toThrow(LocalBuildError)
    try {
      readLocalBuild(root, 'no-index')
    } catch (error) {
      expect(error).toMatchObject({ status: 422, code: 'invalid_build' })
    }
    try {
      readLocalBuild(root, 'unfinished')
    } catch (error) {
      expect(error).toMatchObject({ status: 422, code: 'invalid_build' })
    }
  })
})

describe('deriveTutorialId', () => {
  it('uses the lesson stem, then the build slug', () => {
    expect(deriveTutorialId('lessons/water-cycle.md', 'build-1')).toBe('water-cycle')
    expect(deriveTutorialId(undefined, 'build-1')).toBe('build-1')
    expect(deriveTutorialId('  ', 'build_2')).toBe('build_2')
    expect(deriveTutorialId('lessons/01 Intro!.md', 'build-1')).toBe('01-Intro-')
  })
})

describe('POST /v1/local/submit', () => {
  it('orchestrates draft → consent patch → poster → build → submit with the supplied poster', async () => {
    const root = tempDir()
    readyBuild(root, 'build-1')
    const { api, calls } = localApi()
    const { server, port } = await serve((brokerPort) =>
      createVizShareBroker(
        brokerOptions({
          port: brokerPort,
          localApi: api,
          readLocalBuild: (buildId) => readLocalBuild(root, buildId),
        }),
      ),
    )
    try {
      const response = await fetch(`http://127.0.0.1:${port}/v1/local/submit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-vizshare-cap': LOCAL_CAP },
        body: JSON.stringify(formBody({ poster: { dataUrl: POSTER_DATA_URL } })),
      })

      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ id: DRAFT_ID, state: 'submitted', revision: 5, status: 'submitted' })
      expect(calls.draft).toHaveLength(1)
      expect(calls.draft[0]).toMatchObject({
        buildId: 'build-1',
        tutorialId: 'water-cycle',
        kind: 'three',
        params: { angle: 45 },
        reproducible: true,
        title: 'Water cycle diagram',
        subject: 'general',
        lang: 'en',
        promptExcerpt: PROMPT,
      })
      expect(calls.patch).toHaveLength(1)
      expect(calls.patch[0]).toMatchObject({
        id: DRAFT_ID,
        revision: 1,
        patch: {
          consent: { publicListing: true, adult: true, guardian: false },
          title: 'Water cycle diagram',
          promptPublished: false,
        },
      })
      expect(calls.patch[0]?.patch).not.toHaveProperty('prompt')
      expect(calls.poster).toHaveLength(1)
      expect(calls.poster[0]).toMatchObject({ id: DRAFT_ID, ifMatch: 'W/"2"' })
      expect(calls.build).toHaveLength(1)
      expect(calls.build[0]).toMatchObject({ id: DRAFT_ID, ifMatch: 'W/"3"' })
      expect(calls.build[0]?.files).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'index.html', contentType: 'text/html' })]))
      expect(calls.submit).toEqual([{ id: DRAFT_ID, ifMatch: 'W/"4"' }])
    } finally {
      await closeDown(server)
    }
  })

  it('captures the poster from the build when the form supplies none and honors prompt consent', async () => {
    const root = tempDir()
    readyBuild(root, 'build-1')
    const { api, calls } = localApi()
    const captured: string[] = []
    const { server, port } = await serve((brokerPort) =>
      createVizShareBroker(
        brokerOptions({
          port: brokerPort,
          localApi: api,
          readLocalBuild: (buildId) => readLocalBuild(root, buildId),
          captureBuildPoster: async (buildId) => {
            captured.push(buildId)
            return POSTER_DATA_URL
          },
        }),
      ),
    )
    try {
      const response = await fetch(`http://127.0.0.1:${port}/v1/local/submit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-vizshare-cap': LOCAL_CAP },
        body: JSON.stringify(formBody({ promptPublished: true })),
      })

      expect(response.status).toBe(200)
      expect(captured).toEqual(['build-1'])
      expect(calls.poster).toHaveLength(1)
      expect(calls.patch[0]?.patch).toMatchObject({ prompt: PROMPT, promptPublished: true })
    } finally {
      await closeDown(server)
    }
  })

  it('refuses agent and page capabilities on the local route', async () => {
    const root = tempDir()
    readyBuild(root, 'build-1')
    const { api, calls } = localApi()
    const { server, port } = await serve((brokerPort) =>
      createVizShareBroker(
        brokerOptions({
          port: brokerPort,
          localApi: api,
          readLocalBuild: (buildId) => readLocalBuild(root, buildId),
        }),
      ),
    )
    try {
      const agent = await fetch(`http://127.0.0.1:${port}/v1/local/submit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-vizshare-cap': AGENT_CAP },
        body: JSON.stringify(formBody()),
      })
      expect(agent.status).toBe(403)

      const page = await fetch(`http://127.0.0.1:${port}/v1/local/submit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:5173', 'x-vizshare-cap': PAGE_CAP },
        body: JSON.stringify(formBody()),
      })
      expect(page.status).toBe(403)
      expect(await page.json()).toMatchObject({ error: 'invalid_cap' })
      expect(calls.draft).toHaveLength(0)
    } finally {
      await closeDown(server)
    }
  })

  it('requires public listing consent in the payload', async () => {
    const root = tempDir()
    readyBuild(root, 'build-1')
    const { api, calls } = localApi()
    const { server, port } = await serve((brokerPort) =>
      createVizShareBroker(
        brokerOptions({
          port: brokerPort,
          localApi: api,
          readLocalBuild: (buildId) => readLocalBuild(root, buildId),
        }),
      ),
    )
    try {
      const response = await fetch(`http://127.0.0.1:${port}/v1/local/submit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-vizshare-cap': LOCAL_CAP },
        body: JSON.stringify(formBody({ consent: { publicListing: false, adult: true, guardian: false } })),
      })
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: 'invalid_payload' })
      expect(calls.draft).toHaveLength(0)
    } finally {
      await closeDown(server)
    }
  })

  it('maps a human reauth failure to 401 and an unavailable poster to 422', async () => {
    const root = tempDir()
    readyBuild(root, 'build-1')
    const authFailure = localApi({
      patchRecord: async () => {
        throw new ReauthRequiredError()
      },
    })
    const { server, port } = await serve((brokerPort) =>
      createVizShareBroker(
        brokerOptions({
          port: brokerPort,
          localApi: authFailure.api,
          readLocalBuild: (buildId) => readLocalBuild(root, buildId),
        }),
      ),
    )
    try {
      const response = await fetch(`http://127.0.0.1:${port}/v1/local/submit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-vizshare-cap': LOCAL_CAP },
        body: JSON.stringify(formBody()),
      })
      expect(response.status).toBe(401)
      expect(await response.json()).toMatchObject({ error: 'reauth_required' })
    } finally {
      await closeDown(server)
    }

    const noPoster = localApi()
    const second = await serve((brokerPort) =>
      createVizShareBroker(
        brokerOptions({
          port: brokerPort,
          localApi: noPoster.api,
          readLocalBuild: (buildId) => readLocalBuild(root, buildId),
          captureBuildPoster: async () => null,
        }),
      ),
    )
    try {
      const response = await fetch(`http://127.0.0.1:${second.port}/v1/local/submit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-vizshare-cap': LOCAL_CAP },
        body: JSON.stringify(formBody()),
      })
      expect(response.status).toBe(422)
      expect(await response.json()).toMatchObject({ error: 'poster_unavailable' })
      expect(noPoster.calls.poster).toHaveLength(0)
      expect(noPoster.calls.build).toHaveLength(0)
      expect(noPoster.calls.submit).toHaveLength(0)
    } finally {
      await closeDown(second.server)
    }
  })
})

describe('local submit API client methods', () => {
  it('PUTs the build files and PATCHes the consent with If-Match', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    const fetchImpl: VizShareFetch = async (url, init = {}) => {
      calls.push({ url, init })
      if (url.endsWith('/build')) {
        return new Response(JSON.stringify({ rootSha256: 'root', files: 1, bytes: 5 }), {
          status: 200,
          headers: { 'content-type': 'application/json', etag: 'W/"4"' },
        })
      }
      if (init.method === 'PATCH') {
        return new Response(JSON.stringify({ id: DRAFT_ID }), {
          status: 200,
          headers: { 'content-type': 'application/json', etag: 'W/"2"' },
        })
      }
      return new Response(JSON.stringify({ id: DRAFT_ID, status: 'submitted' }), {
        status: 200,
        headers: { 'content-type': 'application/json', etag: 'W/"5"' },
      })
    }
    const api = createVizShowApi({ fetch: fetchImpl, getAccessToken: async () => 'token', baseUrl: 'https://registry.test' })

    const patched = await api.patchRecord(DRAFT_ID, 1, { consent: { publicListing: true, adult: true, guardian: false }, title: 'Water cycle diagram' })
    expect(patched.revision).toBe(2)
    expect(calls[0]?.url).toBe(`https://registry.test/api/vizshows/${DRAFT_ID}`)
    expect(calls[0]?.init.method).toBe('PATCH')
    expect(new Headers(calls[0]?.init.headers).get('if-match')).toBe('W/"1"')

    const uploaded = await api.uploadBuild(DRAFT_ID, [{ path: 'index.html', contentType: 'text/html', data: 'PGh0bWw+' }], 'W/"3"')
    expect(uploaded).toEqual({ revision: 4, rootSha256: 'root' })
    expect(calls[1]?.url).toBe(`https://registry.test/api/vizshows/${DRAFT_ID}/build`)
    expect(calls[1]?.init.method).toBe('PUT')
    expect(new Headers(calls[1]?.init.headers).get('if-match')).toBe('W/"3"')
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({
      files: [{ path: 'index.html', contentType: 'text/html', data: 'PGh0bWw+' }],
    })

    const submitted = await api.submit(DRAFT_ID, 'W/"4"')
    expect(submitted).toEqual({ revision: 5, status: 'submitted' })
    expect(new Headers(calls[2]?.init.headers).get('if-match')).toBe('W/"4"')
  })

  it('validates the local submission payload consent union', () => {
    expect(() => parseLocalSubmission(formBody())).not.toThrow()
    expect(() => parseLocalSubmission(formBody({ consent: { publicListing: false, adult: true, guardian: false } }))).toThrow(VizSharePayloadError)
    expect(() => parseLocalSubmission(formBody({ prompt: 'renderer-supplied' }))).toThrow(VizSharePayloadError)
  })
})
