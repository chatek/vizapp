import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it } from 'vitest'
import {
  createVizShareBroker,
  type VizShareBrokerOptions,
  type VizShareRequestListener,
} from '../../electron/main/vizshare/broker'

// Behavioural pins for the loopback `GET /v1/mine` route (broker.ts): reachable
// with the file-delivered agent capability, gated by the Origin allow-list for
// everyone else. The route brief described the agent response as VERBATIM
// ("unprojected today, author.subHmac included") with the projection ruling
// still to land — but this checkout already projects agent-path rows through
// projectRecordForAgent (AGENT_HIDDEN_RECORD_KEYS + author.subHmac stripped;
// broker commit d8011570). The assertions below therefore pin the CURRENT
// split — projected rows for the agent, verbatim rows for the renderer — and
// the fixture row carries every projected-away field so any further projection
// change shows up here as a loud diff.

const DRAFT_ID = '01TESTVIZSHOWID0000000000'
const AGENT_CAP = 'agent-cap-token'

// `Promise.withResolvers` is not in this project's test lib (ES2023); the executor
// form is the same deferred with no extra dependency.
function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise })
  return { promise, resolve }
}

/**
 * A fake registry draft row. `author.subHmac` is fixture filler — never real
 * credential material — and the consent/prompt fields are present exactly so
 * the agent projection must strip them.
 */
function mineRecord(): Record<string, unknown> {
  return {
    id: DRAFT_ID,
    tutorialId: 'unit-circle',
    status: 'draft',
    revision: 1,
    title: 'Unit circle at sixty degrees',
    blurb: 'A radius turns to sixty degrees while the matching sine height is traced onto the wave beside it.',
    tags: ['trigonometry'],
    author: { name: 'Fixture Author', subHmac: 'fake-sub-hmac-not-a-credential' },
    consent: { publicListing: true, adult: true, guardian: false },
    promptExcerpt: 'Show me the unit circle with a traced sine wave',
    prompt: 'Show me the unit circle, in full',
    promptPublished: true,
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
    isAgentCapValid: (cap: string) => cap === AGENT_CAP,
    capturePage: async () => null,
    ...overrides,
  }
}

describe('GET /v1/mine', () => {
  it('serves the listMine rows to the file-delivered agent capability, projected for the agent', async () => {
    const { server, port } = await serve((brokerPort) =>
      createVizShareBroker(
        brokerOptions({
          port: brokerPort,
          api: {
            listMine: async () => [mineRecord()],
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
        }),
      ),
    )
    try {
      // The agent caller is not a browser fetch: no Origin header at all.
      // agentDirect (valid agent cap + GET /v1/mine) skips the Origin gate.
      const response = await fetch(`http://127.0.0.1:${port}/v1/mine`, {
        headers: { 'x-vizshare-cap': AGENT_CAP },
      })
      expect(response.status).toBe(200)
      // Envelope key is `shows`. Every ordinary field rides verbatim from the
      // listMine source, but the agent projection has removed the consent /
      // prompt facts AND `author.subHmac` (fixture fake). Before the
      // projection ruling this response carried the full row; if the
      // projection shifts again, this equality is the loud diff.
      expect(await response.json()).toEqual({
        shows: [
          {
            id: DRAFT_ID,
            tutorialId: 'unit-circle',
            status: 'draft',
            revision: 1,
            title: 'Unit circle at sixty degrees',
            blurb: 'A radius turns to sixty degrees while the matching sine height is traced onto the wave beside it.',
            tags: ['trigonometry'],
            author: { name: 'Fixture Author' },
          },
        ],
      })

      // A wrong Origin does not block the agent path: the agent capability is
      // the alternative to the Origin allow-list on exactly this route
      // (it never relaxes /callback or /v1/capture).
      const wrongOrigin = await fetch(`http://127.0.0.1:${port}/v1/mine`, {
        headers: { origin: 'http://evil.example', 'x-vizshare-cap': AGENT_CAP },
      })
      expect(wrongOrigin.status).toBe(200)
    } finally {
      await closeDown(server)
    }
  })

  it('returns the registry row verbatim to the renderer (dashboard origin + page cap)', async () => {
    const { server, port } = await serve((brokerPort) =>
      createVizShareBroker(
        brokerOptions({
          port: brokerPort,
          api: {
            listMine: async () => [mineRecord()],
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
        }),
      ),
    )
    try {
      const response = await fetch(`http://127.0.0.1:${port}/v1/mine`, {
        headers: { origin: 'http://localhost:5174', 'x-vizshare-cap': 'page-cap' },
      })
      expect(response.status).toBe(200)
      // VERBATIM on the human path: the row — including consent/prompt facts
      // and author.subHmac (fixture fake) — is exactly what listMine handed
      // over; the projection applies only to the agent capability path.
      expect(await response.json()).toEqual({ shows: [mineRecord()] })
    } finally {
      await closeDown(server)
    }
  })

  it('refuses missing or invalid capabilities per the broker origin rules', async () => {
    const { server, port } = await serve((brokerPort) => createVizShareBroker(brokerOptions({ port: brokerPort })))
    try {
      // No capability and no Origin: refused at the Origin gate.
      const anonymous = await fetch(`http://127.0.0.1:${port}/v1/mine`)
      expect(anonymous.status).toBe(403)
      expect(await errorOf(anonymous)).toBe('forbidden_origin')

      // Dashboard Origin but an invalid page cap: refused with invalid_cap.
      const badPageCap = await fetch(`http://127.0.0.1:${port}/v1/mine`, {
        headers: { origin: 'http://localhost:5174', 'x-vizshare-cap': 'wrong-page-cap' },
      })
      expect(badPageCap.status).toBe(403)
      expect(await errorOf(badPageCap)).toBe('invalid_cap')

      // An unknown agent-cap token is not agentDirect, so without an Origin it
      // lands on the Origin gate too.
      const badAgentCap = await fetch(`http://127.0.0.1:${port}/v1/mine`, {
        headers: { 'x-vizshare-cap': 'wrong-agent-cap' },
      })
      expect(badAgentCap.status).toBe(403)
      expect(await errorOf(badAgentCap)).toBe('forbidden_origin')

      // Same unknown token with a dashboard Origin: past the origin gate, but
      // it is neither a valid page cap nor agentDirect → invalid_cap.
      const badAgentCapWithOrigin = await fetch(`http://127.0.0.1:${port}/v1/mine`, {
        headers: { origin: 'http://localhost:5174', 'x-vizshare-cap': 'wrong-agent-cap' },
      })
      expect(badAgentCapWithOrigin.status).toBe(403)
      expect(await errorOf(badAgentCapWithOrigin)).toBe('invalid_cap')
    } finally {
      await closeDown(server)
    }
  })

  it('refuses origins outside the dashboard allow-list', async () => {
    const { server, port } = await serve((brokerPort) => createVizShareBroker(brokerOptions({ port: brokerPort })))
    try {
      for (const origin of ['http://evil.example', 'http://localhost:5175']) {
        const response = await fetch(`http://127.0.0.1:${port}/v1/mine`, {
          headers: { origin, 'x-vizshare-cap': 'page-cap' },
        })
        expect(response.status).toBe(403)
        expect(await errorOf(response)).toBe('forbidden_origin')
      }
    } finally {
      await closeDown(server)
    }
  })

  it('answers an empty or non-array listMine source with an empty shows envelope', async () => {
    let source: unknown = []
    const { server, port } = await serve((brokerPort) =>
      createVizShareBroker(
        brokerOptions({
          port: brokerPort,
          api: {
            listMine: async () => source,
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
        }),
      ),
    )
    try {
      const empty = await fetch(`http://127.0.0.1:${port}/v1/mine`, {
        headers: { 'x-vizshare-cap': AGENT_CAP },
      })
      expect(empty.status).toBe(200)
      expect(await empty.json()).toEqual({ shows: [] })

      // The route guard maps a non-array source to the same empty envelope.
      source = null
      const nonArray = await fetch(`http://127.0.0.1:${port}/v1/mine`, {
        headers: { 'x-vizshare-cap': AGENT_CAP },
      })
      expect(nonArray.status).toBe(200)
      expect(await nonArray.json()).toEqual({ shows: [] })
    } finally {
      await closeDown(server)
    }
  })
})
