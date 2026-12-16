import { createServer, request as httpRequest, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it } from 'vitest'
import {
  createVizShareBroker,
  type VizShareBrokerOptions,
  type VizShareRequestListener,
} from '../../electron/main/vizshare/broker'
import type { SharedWithMeResult } from '../../electron/main/vizshare/api'

// Behavioural pins for the loopback `GET /v1/shared-with-me` route (broker.ts):
// reachable with the file-delivered agent capability, gated by the Origin
// allow-list for renderer traffic, and returning the registry's sanitized
// `shows` projection or the broker's coarse `{ ok: false, reason }` failure
// envelope — never a raw registry error body and never a swallowed capability.

const DRAFT_ID = '01TESTVIZSHOWID0000000000'
const AGENT_CAP = 'agent-cap-token'
const PAGE_CAP = 'page-cap'

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise })
  return { promise, resolve }
}

/**
 * One shared-with-me display row (the registry projection: no author.subHmac,
 * consent, or prompt fields). Any leak of extra keys would show up in the
 * exact equality below.
 */
function sharedRecord(): Record<string, unknown> {
  return {
    id: DRAFT_ID,
    tutorialId: 'unit-circle',
    title: 'Unit circle at sixty degrees',
    blurb: 'A radius turns to sixty degrees while the matching sine height is traced onto the wave beside it.',
    tags: ['trigonometry'],
    author: { name: 'Fixture Author' },
    sharedBy: 'Fixture Sharer',
    sharedAt: '2026-01-02T03:04:05.000Z',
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

/** Raw HTTP request so a non-loopback Host header can be forced (fetch strips it). */
function requestWithHost(port: number, path: string, host: string): Promise<{ status: number; body: string }> {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path, method: 'GET', headers: { host, 'x-vizshare-cap': AGENT_CAP } },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => { body += chunk })
        res.on('end', () => resolvePromise({ status: res.statusCode ?? 0, body }))
      },
    )
    req.on('error', reject)
    req.end()
  })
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
    capturePage: async () => null,
    ...overrides,
  }
}

describe('GET /v1/shared-with-me', () => {
  it('serves the listSharedWithMe rows to the file-delivered agent capability with no Origin', async () => {
    const { server, port } = await serve((brokerPort) =>
      createVizShareBroker(
        brokerOptions({
          port: brokerPort,
          api: {
            ...brokerOptions().api,
            listSharedWithMe: async () => ({ ok: true, shows: [sharedRecord()] }),
          },
        }),
      ),
    )
    try {
      // The agent caller is not a browser fetch: no Origin header at all.
      const response = await fetch(`http://127.0.0.1:${port}/v1/shared-with-me`, {
        headers: { 'x-vizshare-cap': AGENT_CAP },
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ shows: [sharedRecord()] })
    } finally {
      await closeDown(server)
    }
  })

  it('only accepts the exact loopback Host authority', async () => {
    const { server, port } = await serve((brokerPort) =>
      createVizShareBroker(
        brokerOptions({
          port: brokerPort,
          api: {
            ...brokerOptions().api,
            listSharedWithMe: async () => ({ ok: true, shows: [sharedRecord()] }),
          },
        }),
      ),
    )
    try {
      const ok = await requestWithHost(port, '/v1/shared-with-me', `127.0.0.1:${port}`)
      expect(ok.status).toBe(200)
      expect(JSON.parse(ok.body)).toEqual({ shows: [sharedRecord()] })

      for (const host of [`localhost:${port}`, 'evil.example', `127.0.0.1:${port + 1}`]) {
        const refused = await requestWithHost(port, '/v1/shared-with-me', host)
        expect(refused.status).toBe(403)
        expect(JSON.parse(refused.body)).toEqual({ error: 'forbidden_host' })
      }
    } finally {
      await closeDown(server)
    }
  })

  it('allows the allow-listed renderer origin with a page capability and refuses other origins', async () => {
    const { server, port } = await serve((brokerPort) =>
      createVizShareBroker(
        brokerOptions({
          port: brokerPort,
          api: {
            ...brokerOptions().api,
            listSharedWithMe: async () => ({ ok: true, shows: [sharedRecord()] }),
          },
        }),
      ),
    )
    try {
      const renderer = await fetch(`http://127.0.0.1:${port}/v1/shared-with-me`, {
        headers: { origin: 'http://localhost:5174', 'x-vizshare-cap': PAGE_CAP },
      })
      expect(renderer.status).toBe(200)
      expect(await renderer.json()).toEqual({ shows: [sharedRecord()] })

      for (const origin of ['http://evil.example', 'http://localhost:5175']) {
        const refused = await fetch(`http://127.0.0.1:${port}/v1/shared-with-me`, {
          headers: { origin, 'x-vizshare-cap': PAGE_CAP },
        })
        expect(refused.status).toBe(403)
        const text = await refused.text()
        expect(JSON.parse(text)).toEqual({ error: 'forbidden_origin' })
        expect(text).not.toContain(PAGE_CAP)
      }
    } finally {
      await closeDown(server)
    }
  })

  it('refuses missing or invalid page and agent capabilities without echoing them', async () => {
    const { server, port } = await serve((brokerPort) => createVizShareBroker(brokerOptions({ port: brokerPort })))
    try {
      // No capability and no Origin: refused at the Origin gate.
      const anonymous = await fetch(`http://127.0.0.1:${port}/v1/shared-with-me`)
      expect(anonymous.status).toBe(403)
      expect(await errorOf(anonymous)).toBe('forbidden_origin')

      // Dashboard Origin but a missing page cap: past the Origin gate, invalid_cap.
      const missingPageCap = await fetch(`http://127.0.0.1:${port}/v1/shared-with-me`, {
        headers: { origin: 'http://localhost:5174' },
      })
      expect(missingPageCap.status).toBe(403)
      expect(await errorOf(missingPageCap)).toBe('invalid_cap')

      // Dashboard Origin but an invalid page cap: invalid_cap.
      const badPageCap = await fetch(`http://127.0.0.1:${port}/v1/shared-with-me`, {
        headers: { origin: 'http://localhost:5174', 'x-vizshare-cap': 'wrong-page-cap' },
      })
      expect(badPageCap.status).toBe(403)
      const badPageCapText = await badPageCap.text()
      expect(JSON.parse(badPageCapText)).toEqual({ error: 'invalid_cap' })
      expect(badPageCapText).not.toContain('wrong-page-cap')

      // An unknown agent-cap token without an Origin is not agentDirect, so it
      // lands on the Origin gate too.
      const badAgentCap = await fetch(`http://127.0.0.1:${port}/v1/shared-with-me`, {
        headers: { 'x-vizshare-cap': 'wrong-agent-cap' },
      })
      expect(badAgentCap.status).toBe(403)
      const badAgentCapText = await badAgentCap.text()
      expect(JSON.parse(badAgentCapText)).toEqual({ error: 'forbidden_origin' })
      expect(badAgentCapText).not.toContain('wrong-agent-cap')

      // Same unknown token with a dashboard Origin: past the origin gate, but
      // it is neither a valid page cap nor agentDirect → invalid_cap.
      const badAgentCapWithOrigin = await fetch(`http://127.0.0.1:${port}/v1/shared-with-me`, {
        headers: { origin: 'http://localhost:5174', 'x-vizshare-cap': 'wrong-agent-cap' },
      })
      expect(badAgentCapWithOrigin.status).toBe(403)
      const badAgentCapWithOriginText = await badAgentCapWithOrigin.text()
      expect(JSON.parse(badAgentCapWithOriginText)).toEqual({ error: 'invalid_cap' })
      expect(badAgentCapWithOriginText).not.toContain('wrong-agent-cap')
    } finally {
      await closeDown(server)
    }
  })

  it('maps listSharedWithMe failures to the broker coarse failure envelope', async () => {
    let result: SharedWithMeResult = { ok: false, reason: 'signed_out' }
    let shouldReject = false
    const { server, port } = await serve((brokerPort) =>
      createVizShareBroker(
        brokerOptions({
          port: brokerPort,
          api: {
            ...brokerOptions().api,
            listSharedWithMe: async () => {
              if (shouldReject) throw new Error('registry leaked secret token')
              return result
            },
          },
        }),
      ),
    )
    try {
      const signedOut = await fetch(`http://127.0.0.1:${port}/v1/shared-with-me`, {
        headers: { 'x-vizshare-cap': AGENT_CAP },
      })
      expect(signedOut.status).toBe(200)
      expect(await signedOut.json()).toEqual({ ok: false, reason: 'signed_out' })

      result = { ok: false, reason: 'error' }
      const errored = await fetch(`http://127.0.0.1:${port}/v1/shared-with-me`, {
        headers: { 'x-vizshare-cap': AGENT_CAP },
      })
      expect(errored.status).toBe(200)
      expect(await errored.json()).toEqual({ ok: false, reason: 'error' })

      // A thrown listSharedWithMe is caught by the route and collapsed to the
      // same coarse reason — no exception message crosses the loopback.
      shouldReject = true
      const thrown = await fetch(`http://127.0.0.1:${port}/v1/shared-with-me`, {
        headers: { 'x-vizshare-cap': AGENT_CAP },
      })
      expect(thrown.status).toBe(200)
      expect(await thrown.json()).toEqual({ ok: false, reason: 'error' })
    } finally {
      await closeDown(server)
    }
  })
})
