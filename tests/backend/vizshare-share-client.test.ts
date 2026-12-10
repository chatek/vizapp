import { describe, expect, it } from 'vitest'
import { VizShowApiError, createVizShowApi, type VizShareFetch, type VizShowApi } from '../../electron/main/vizshare/api'

const GRANTEE = 'b'.repeat(64)
const SHOW = 'show-1'
const GRANT = { access: 'recipient' as const, granteeSubHmac: GRANTEE, grantedAt: '2026-12-01T00:00:00.000Z' }
const LINK = { showId: SHOW, access: 'public' as const, createdAt: '2026-12-01T00:00:00.000Z', unlisted: true as const }

interface Call {
  url: string
  init: RequestInit
}

function jsonResponse(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function client(handler: (call: Call) => Response | Promise<Response>): { api: VizShowApi; calls: Call[] } {
  const calls: Call[] = []
  const fetchImpl: VizShareFetch = async (url, init = {}) => {
    const call = { url, init }
    calls.push(call)
    return handler(call)
  }
  return {
    api: createVizShowApi({ fetch: fetchImpl, getAccessToken: async () => 'secret-token' }),
    calls,
  }
}

describe('VizShowApi share client', () => {
  it('searches the member directory with the bearer token and drops malformed rows', async () => {
    const { api, calls } = client(() => jsonResponse(200, {
      members: [
        { subHmac: GRANTEE, displayName: ' Bea ' },
        { subHmac: 'not-a-digest', displayName: 'Broken' },
        { subHmac: 'c'.repeat(64), displayName: '' },
      ],
      canManageAccess: true,
    }))

    const result = await api.searchMembers('ada lovelace')

    expect(result).toEqual({ members: [{ subHmac: GRANTEE, displayName: 'Bea' }], canManageAccess: true })
    expect(calls[0]?.url).toBe('https://vizmaster.app/api/v1/members?q=ada%20lovelace')
    const headers = new Headers(calls[0]?.init.headers)
    expect(headers.get('authorization')).toBe('Bearer secret-token')
    expect(headers.get('accept')).toBe('application/json')
  })

  it('maps grants, listings and access-channel calls onto their registry routes', async () => {
    const { api, calls } = client(({ url, init }) => {
      const method = init.method ?? 'GET'
      if (url.endsWith('/share-access') && method === 'PUT') return jsonResponse(200, { share: LINK })
      if (url.endsWith('/share-access') && method === 'DELETE') return jsonResponse(204)
      if (url.endsWith('/share-access')) return jsonResponse(200, { share: null })
      if (url.endsWith('/shares') && method === 'GET') {
        return jsonResponse(200, { shares: [GRANT], access: LINK, canManageAccess: true })
      }
      if (method === 'PUT') return jsonResponse(201, { share: GRANT })
      if (method === 'DELETE') return jsonResponse(204)
      return jsonResponse(404, { error: { code: 'not_found', message: 'no route' } })
    })

    expect(await api.share(SHOW, GRANTEE)).toEqual(GRANT)
    expect(await api.listShares(SHOW)).toEqual({ shares: [GRANT], access: LINK, canManageAccess: true })
    await api.unshare(SHOW, GRANTEE)
    expect(await api.getShareAccess(SHOW)).toBeNull()
    expect(await api.setShareAccess(SHOW, 'public')).toEqual(LINK)
    await api.clearShareAccess(SHOW)

    expect(calls.map((call) => `${call.init.method ?? 'GET'} ${call.url}`)).toEqual([
      `PUT https://vizmaster.app/api/vizshows/${SHOW}/shares/${GRANTEE}`,
      `GET https://vizmaster.app/api/vizshows/${SHOW}/shares`,
      `DELETE https://vizmaster.app/api/vizshows/${SHOW}/shares/${GRANTEE}`,
      `GET https://vizmaster.app/api/vizshows/${SHOW}/share-access`,
      `PUT https://vizmaster.app/api/vizshows/${SHOW}/share-access`,
      `DELETE https://vizmaster.app/api/vizshows/${SHOW}/share-access`,
    ])
    expect(JSON.parse(String(calls[4]?.init.body))).toEqual({ access: 'public' })
    expect(new Headers(calls[4]?.init.headers).get('content-type')).toBe('application/json')
  })

  it('keeps a signed-out registry answer distinguishable from an unreachable one', async () => {
    const signedOut = client(() => jsonResponse(401, { error: { code: 'unauthorized', message: 'Sign in' } }))
    const signedOutError = await signedOut.api.searchMembers('ada').catch((error: unknown) => error)
    expect(signedOutError).toBeInstanceOf(VizShowApiError)
    expect(signedOutError).toMatchObject({ status: 401 })

    const unreachable = client(() => { throw new Error('connect ECONNREFUSED') })
    await expect(unreachable.api.listShares(SHOW)).rejects.toMatchObject({
      status: 502,
      code: 'registry_unreachable',
    })
  })

  it('refuses a grant response that carries no valid digest', async () => {
    const { api } = client(() => jsonResponse(200, { share: { granteeSubHmac: 'bad', grantedAt: 'x' } }))

    await expect(api.share(SHOW, GRANTEE)).rejects.toMatchObject({
      status: 502,
      code: 'invalid_response',
    })
  })
})
