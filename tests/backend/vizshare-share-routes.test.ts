import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it } from 'vitest'
import {
  createVizShareBroker,
  type VizShareBrokerOptions,
  type VizShareRequestListener,
} from '../../electron/main/vizshare/broker'

const PAGE_ORIGIN = 'http://localhost:5174'
const PAGE_CAP = 'page-cap'
const GRANTEE = 'b'.repeat(64)
const SHOW = 'show-1'
const GRANT = { access: 'recipient' as const, granteeSubHmac: GRANTEE, grantedAt: '2026-12-01T00:00:00.000Z' }
const LINK = { showId: SHOW, access: 'member' as const, createdAt: '2026-12-01T00:00:00.000Z', unlisted: true as const }

// `Promise.withResolvers` is not in this project's test lib (ES2023); the executor
// form is the same deferred with no extra dependency.
function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise })
  return { promise, resolve }
}

async function serve(listener: (port: number) => VizShareRequestListener): Promise<{ server: Server; port: number }> {
  const server = createServer()
  const listen = deferred<void>()
  server.listen(0, '127.0.0.1', () => listen.resolve())
  await listen.promise
  const { port } = server.address() as AddressInfo
  server.on('request', listener(port))
  return { server, port }
}

async function closeDown(server: Server): Promise<void> {
  server.closeAllConnections()
  const closed = deferred<void>()
  server.close(() => closed.resolve())
  await closed.promise
}

interface ShareCall {
  method: string
  path: string
  args: unknown[]
}

function shareApi(calls: ShareCall[], overrides: Partial<VizShareBrokerOptions['api']> = {}): VizShareBrokerOptions['api'] {
  return {
    listMine: async () => [],
    listSharedWithMe: async () => ({ ok: true, shows: [] }),
    withdraw: async () => ({ revision: 2 }),
    createDraftOnly: async () => ({ id: SHOW, revision: 1 }),
    uploadPoster: async () => ({ revision: 2 }),
    submitViz: async () => ({ id: SHOW, state: 'submitted', revision: 3 }),
    submitDraft: async () => ({ id: SHOW, state: 'submitted', revision: 4 }),
    searchMembers: async (query) => {
      calls.push({ method: 'searchMembers', path: '/v1/members', args: [query] })
      return { members: [{ subHmac: GRANTEE, displayName: 'Bea' }], canManageAccess: true }
    },
    listShares: async (showId) => {
      calls.push({ method: 'listShares', path: `/v1/shows/${showId}/shares`, args: [showId] })
      return { shares: [GRANT], access: LINK, canManageAccess: true }
    },
    share: async (showId, grantee) => {
      calls.push({ method: 'share', path: `/v1/shows/${showId}/shares/${grantee}`, args: [showId, grantee] })
      return GRANT
    },
    unshare: async (showId, grantee) => {
      calls.push({ method: 'unshare', path: `/v1/shows/${showId}/shares/${grantee}`, args: [showId, grantee] })
    },
    getShareAccess: async (showId) => {
      calls.push({ method: 'getShareAccess', path: `/v1/shows/${showId}/share-access`, args: [showId] })
      return LINK
    },
    setShareAccess: async (showId, access) => {
      calls.push({ method: 'setShareAccess', path: `/v1/shows/${showId}/share-access`, args: [showId, access] })
      return { ...LINK, access }
    },
    clearShareAccess: async (showId) => {
      calls.push({ method: 'clearShareAccess', path: `/v1/shows/${showId}/share-access`, args: [showId] })
    },
    ...overrides,
  }
}

function options(port: number, calls: ShareCall[], overrides: Partial<VizShareBrokerOptions['api']> = {}): VizShareBrokerOptions {
  return {
    port,
    oidc: {
      status: async () => ({ signedIn: true, user: null, expiresAt: null }),
      beginSignIn: async () => '',
      completeSignIn: async () => ({ sub: 'user', groups: ['vcc'] }),
    },
    api: shareApi(calls, overrides),
    openExternal: async () => {},
    isCapValid: (cap) => cap === PAGE_CAP,
    capturePage: async () => null,
  }
}

function pageHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { origin: PAGE_ORIGIN, 'x-vizshare-cap': PAGE_CAP, ...extra }
}

describe('share routes through the loopback broker', () => {
  it('searches members for a dashboard page and forwards the query unchanged', async () => {
    const calls: ShareCall[] = []
    const { server, port } = await serve((brokerPort) => createVizShareBroker(options(brokerPort, calls)))
    try {
      const response = await fetch(`http://127.0.0.1:${port}/v1/members?q=bea`, { headers: pageHeaders() })

      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({
        members: [{ subHmac: GRANTEE, displayName: 'Bea' }],
        canManageAccess: true,
      })
      expect(calls).toEqual([{ method: 'searchMembers', path: '/v1/members', args: ['bea'] }])
      expect(response.headers.get('access-control-allow-methods')).toContain('DELETE')
    } finally {
      await closeDown(server)
    }
  })

  it('refuses the member directory without the page capability or from another origin', async () => {
    const calls: ShareCall[] = []
    const { server, port } = await serve((brokerPort) => createVizShareBroker(options(brokerPort, calls)))
    try {
      const noCap = await fetch(`http://127.0.0.1:${port}/v1/members`)
      expect(noCap.status).toBe(403)

      const foreign = await fetch(`http://127.0.0.1:${port}/v1/members`, {
        headers: { origin: 'http://evil.example', 'x-vizshare-cap': PAGE_CAP },
      })
      expect(foreign.status).toBe(403)
      expect(calls).toEqual([])
    } finally {
      await closeDown(server)
    }
  })

  it('lets the desktop bridge (file-delivered capability, no Origin) reach the same routes', async () => {
    const calls: ShareCall[] = []
    const { server, port } = await serve((brokerPort) => createVizShareBroker({
      ...options(brokerPort, calls),
      isAgentCapValid: (cap) => cap === 'agent-cap',
    }))
    try {
      const response = await fetch(`http://127.0.0.1:${port}/v1/members?q=bea`, {
        headers: { 'x-vizshare-cap': 'agent-cap' },
      })
      expect(response.status).toBe(200)
      expect(calls).toEqual([{ method: 'searchMembers', path: '/v1/members', args: ['bea'] }])
    } finally {
      await closeDown(server)
    }
  })

  it('grants, lists and revokes a recipient through its broker paths', async () => {
    const calls: ShareCall[] = []
    const { server, port } = await serve((brokerPort) => createVizShareBroker(options(brokerPort, calls)))
    try {
      const granted = await fetch(`http://127.0.0.1:${port}/v1/shows/${SHOW}/shares/${GRANTEE}`, {
        method: 'PUT',
        headers: pageHeaders(),
      })
      expect(granted.status).toBe(200)
      expect(await granted.json()).toEqual({ share: GRANT })

      const listed = await fetch(`http://127.0.0.1:${port}/v1/shows/${SHOW}/shares`, { headers: pageHeaders() })
      expect(listed.status).toBe(200)
      expect(await listed.json()).toEqual({ shares: [GRANT], access: LINK, canManageAccess: true })

      const revoked = await fetch(`http://127.0.0.1:${port}/v1/shows/${SHOW}/shares/${GRANTEE}`, {
        method: 'DELETE',
        headers: pageHeaders(),
      })
      expect(revoked.status).toBe(204)
      expect(calls.map((call) => call.method)).toEqual(['share', 'listShares', 'unshare'])
    } finally {
      await closeDown(server)
    }
  })

  it('rejects a malformed grantee digest before it reaches the registry client', async () => {
    const calls: ShareCall[] = []
    const { server, port } = await serve((brokerPort) => createVizShareBroker(options(brokerPort, calls)))
    try {
      const response = await fetch(`http://127.0.0.1:${port}/v1/shows/${SHOW}/shares/not-a-digest`, {
        method: 'PUT',
        headers: pageHeaders(),
      })
      expect(response.status).toBe(400)
      expect(calls).toEqual([])
    } finally {
      await closeDown(server)
    }
  })

  it('sets, reads and clears the unlisted access channel', async () => {
    const calls: ShareCall[] = []
    const { server, port } = await serve((brokerPort) => createVizShareBroker(options(brokerPort, calls)))
    try {
      const read = await fetch(`http://127.0.0.1:${port}/v1/shows/${SHOW}/share-access`, { headers: pageHeaders() })
      expect(await read.json()).toEqual({ share: LINK })

      const set = await fetch(`http://127.0.0.1:${port}/v1/shows/${SHOW}/share-access`, {
        method: 'PUT',
        headers: pageHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ access: 'public' }),
      })
      expect(set.status).toBe(200)
      expect(await set.json()).toEqual({ share: { ...LINK, access: 'public' } })

      const cleared = await fetch(`http://127.0.0.1:${port}/v1/shows/${SHOW}/share-access`, {
        method: 'DELETE',
        headers: pageHeaders(),
      })
      expect(cleared.status).toBe(204)
      expect(calls.map((call) => call.method)).toEqual(['getShareAccess', 'setShareAccess', 'clearShareAccess'])
      expect(calls[1]?.args).toEqual([SHOW, 'public'])
    } finally {
      await closeDown(server)
    }
  })

  it('rejects an access channel other than member or public', async () => {
    const calls: ShareCall[] = []
    const { server, port } = await serve((brokerPort) => createVizShareBroker(options(brokerPort, calls)))
    try {
      const response = await fetch(`http://127.0.0.1:${port}/v1/shows/${SHOW}/share-access`, {
        method: 'PUT',
        headers: pageHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ access: 'recipient' }),
      })
      expect(response.status).toBe(400)
      expect(calls).toEqual([])
    } finally {
      await closeDown(server)
    }
  })
})
