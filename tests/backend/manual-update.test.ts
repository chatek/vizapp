import { afterEach, describe, expect, it, vi } from 'vitest'

const electronMocks = vi.hoisted(() => ({ getVersion: vi.fn(() => '1.1.24') }))

vi.mock('electron', () => ({ app: { getVersion: electronMocks.getVersion } }))

import { getManualUpdateAvailability } from '../../electron/main/manual-update'
import { MANUAL_UPDATE_INDEX_URL, isNewerVersion } from '../../src/types/manual-update'

function response(body: unknown, ok = true): Response {
  return { ok, status: ok ? 200 : 500, json: async () => body } as unknown as Response
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  electronMocks.getVersion.mockReturnValue('1.1.24')
})

describe('manual update version comparator', () => {
  it('orders dotted numeric versions', () => {
    expect(isNewerVersion('1.1.25', '1.1.24')).toBe(true)
    expect(isNewerVersion('1.1.25', '1.1.25')).toBe(false)
    expect(isNewerVersion('1.1.24', '1.1.25')).toBe(false)
    expect(isNewerVersion('1.10.0', '1.9.9')).toBe(true)
    expect(isNewerVersion('1.1', '1.1.0')).toBe(false)
  })
})

describe('manual update availability', () => {
  it('offers a newer release and projects release and signing metadata', async () => {
    const fetchImpl = vi.fn(async () => response({
      release: '1.0.0+20261206.0a26134',
      vclawVersion: '1.1.25',
      signing: { status: 'unsigned', rehearsal: true },
    }))

    const result = await getManualUpdateAvailability({ fetchImpl: fetchImpl as unknown as typeof fetch })

    expect(result).toEqual({
      currentVersion: '1.1.24',
      latestVersion: '1.1.25',
      available: true,
      release: '1.0.0+20261206.0a26134',
      signing: { status: 'unsigned', rehearsal: true },
    })
    expect(fetchImpl).toHaveBeenCalledWith(MANUAL_UPDATE_INDEX_URL, expect.objectContaining({
      cache: 'no-store',
      signal: expect.any(AbortSignal),
    }))
  })

  it('does not offer an equal version', async () => {
    const fetchImpl = vi.fn(async () => response({ vclawVersion: '1.1.24' }))
    await expect(getManualUpdateAvailability({ fetchImpl: fetchImpl as unknown as typeof fetch })).resolves.toMatchObject({
      currentVersion: '1.1.24',
      latestVersion: '1.1.24',
      available: false,
    })
  })

  it('does not offer an older version', async () => {
    const fetchImpl = vi.fn(async () => response({ vclawVersion: '1.1.23' }))
    await expect(getManualUpdateAvailability({ fetchImpl: fetchImpl as unknown as typeof fetch })).resolves.toMatchObject({
      latestVersion: '1.1.23',
      available: false,
    })
  })

  it('keeps a failed HTTP response as a value', async () => {
    const fetchImpl = vi.fn(async () => response({ vclawVersion: '9.9.9' }, false))
    await expect(getManualUpdateAvailability({ fetchImpl: fetchImpl as unknown as typeof fetch })).resolves.toEqual({
      currentVersion: '1.1.24',
      latestVersion: '',
      available: false,
      release: null,
      signing: null,
    })
  })

  it('keeps invalid JSON as a value', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => { throw new SyntaxError('Unexpected token') },
    } as unknown as Response))
    await expect(getManualUpdateAvailability({ fetchImpl: fetchImpl as unknown as typeof fetch })).resolves.toEqual({
      currentVersion: '1.1.24',
      latestVersion: '',
      available: false,
      release: null,
      signing: null,
    })
  })

  it('treats a missing vclawVersion as unavailable', async () => {
    const fetchImpl = vi.fn(async () => response({ release: '1.0.0', vizmasterVersion: '9.9.9' }))
    await expect(getManualUpdateAvailability({ fetchImpl: fetchImpl as unknown as typeof fetch })).resolves.toMatchObject({
      latestVersion: '',
      available: false,
    })
  })

  it('aborts the fetch after the eight second deadline', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
    }))

    const pending = getManualUpdateAvailability({ fetchImpl: fetchImpl as unknown as typeof fetch })
    await vi.advanceTimersByTimeAsync(8_000)

    await expect(pending).resolves.toEqual({
      currentVersion: '1.1.24',
      latestVersion: '',
      available: false,
      release: null,
      signing: null,
    })
  })
})
