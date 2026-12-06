import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electronMocks = vi.hoisted(() => ({
  app: {},
  ipcMain: {
    removeHandler: vi.fn(),
    handle: vi.fn(),
    on: vi.fn(),
    removeAllListeners: vi.fn(),
  },
  shell: { openExternal: vi.fn(), showItemInFolder: vi.fn() },
}))

vi.mock('electron', () => electronMocks)

import { registerIpc } from '../../electron/main/ipc'
import type { A2uiService } from '../../electron/main/people/a2ui-service'
import type { A2uiSendPersonCardResult, A2uiSurfaceEvent } from '../../src/types/a2ui'

type RegisterIpcServices = Parameters<typeof registerIpc>[0]
type ServiceFixtures = { [Key in keyof RegisterIpcServices]: unknown } & Record<string, unknown>

const EXPECTED_URL = 'prime-work://app/'

function serviceStub(): Record<string, unknown> {
  return new Proxy({}, { get: () => vi.fn(async () => undefined) })
}

/** Everything registerIpc touches except the surface under test. */
function baseServices(overrides: Record<string, unknown> = {}): ServiceFixtures {
  return {
    meta: {},
    refreshHarnesses: vi.fn(async () => undefined),
    popupApplicationMenu: vi.fn(() => false),
    setTitleBarTheme: vi.fn(() => false),
    projects: serviceStub(),
    checkouts: { prime: serviceStub(), omp: serviceStub(), pi: serviceStub() },
    sessions: { ...serviceStub(), onDidChange: vi.fn(() => () => undefined) },
    agents: serviceStub(),
    terminals: serviceStub(),
    git: serviceStub(),
    plugins: serviceStub(),
    providers: serviceStub(),
    settings: serviceStub(),
    updates: serviceStub(),
    cuaDriver: serviceStub(),
    heartbeats: serviceStub(),
    schedules: { ...serviceStub(), onDidChange: vi.fn(() => () => undefined) },
    browser: { ...serviceStub(), onDidChange: vi.fn(() => () => undefined), onPointer: vi.fn(() => () => undefined), onActivity: vi.fn(() => () => undefined) },
    voice: serviceStub(),
    pets: serviceStub(),
    inbox: { ...serviceStub(), onSnapshot: vi.fn(() => () => undefined) },
    providerSetup: null,
    vizshow: { ...serviceStub(), onChanged: vi.fn(() => () => undefined) },
    shows: { ...serviceStub(), onChanged: vi.fn(() => () => undefined) },
    omp: { projects: serviceStub(), sessions: { ...serviceStub(), onDidChange: vi.fn(() => () => undefined) }, agents: serviceStub(), catalog: serviceStub(), plugins: serviceStub() },
    pi: { projects: serviceStub(), sessions: { ...serviceStub(), onDidChange: vi.fn(() => () => undefined) }, agents: serviceStub(), catalog: serviceStub(), plugins: serviceStub() },
    ...overrides,
  } satisfies ServiceFixtures
}

interface Registered {
  registration: ReturnType<typeof registerIpc>
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
  sender: Record<string, unknown>
}

function harness(services: ServiceFixtures): Registered {
  electronMocks.ipcMain.handle.mockClear()
  electronMocks.ipcMain.on.mockClear()
  const registration = registerIpc(services as never, EXPECTED_URL)
  const sender = {
    id: 11,
    getURL: () => EXPECTED_URL,
    mainFrame: { url: EXPECTED_URL },
    isDestroyed: () => false,
    send: vi.fn(),
  }
  registration.authorize(sender as never)
  const invoke = (channel: string, ...args: unknown[]): Promise<unknown> => {
    const handler = electronMocks.ipcMain.handle.mock.calls.find(([name]) => name === channel)?.[1] as
      | ((event: unknown, ...args: unknown[]) => Promise<unknown>)
      | undefined
    if (!handler) throw new Error(`no handler registered for ${channel}`)
    return handler({ sender, senderFrame: sender.mainFrame }, ...args)
  }
  return { registration, invoke, sender }
}

function a2uiServiceStub(): A2uiService & { onSurfaces: ReturnType<typeof vi.fn>; publishPersonCard: ReturnType<typeof vi.fn>; publishSurface: ReturnType<typeof vi.fn>; surfaces: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> } {
  return {
    publishPersonCard: vi.fn(async (): Promise<A2uiSendPersonCardResult> => ({ ok: true, surfaceId: 's', frameId: 'f' })),
    publishSurface: vi.fn(async (): Promise<A2uiSendPersonCardResult> => ({ ok: true, surfaceId: 's', frameId: 'f' })),
    onSurfaces: vi.fn(() => () => undefined),
    surfaces: vi.fn(() => []),
    stop: vi.fn(async () => undefined),
  }
}

describe('a2ui IPC', () => {
  beforeEach(() => {
    electronMocks.ipcMain.handle.mockReset()
    electronMocks.ipcMain.on.mockReset()
    electronMocks.ipcMain.removeHandler.mockReset()
    electronMocks.ipcMain.removeAllListeners.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('answers fail-closed when the service is absent', async () => {
    const { invoke, registration } = harness(baseServices())
    expect(await invoke('a2ui:send-person-card', { roomId: 'r', name: 'n', handle: 'h' }))
      .toEqual({ ok: false, error: 'disabled' })
    // No publisher: nothing could have subscribed.
    expect(electronMocks.ipcMain.handle.mock.calls.some(([channel]) => channel === 'a2ui:send-person-card')).toBe(true)
    registration.dispose()
  })

  it('delegates valid payloads to the service', async () => {
    let unsubscribed = false
    const a2ui = a2uiServiceStub()
    a2ui.onSurfaces = vi.fn(() => () => { unsubscribed = true })
    const input = { roomId: 'room-1', name: 'Alice', handle: 'personal/alice-h' }
    const { invoke, registration } = harness(baseServices({ a2ui }))
    await expect(invoke('a2ui:send-person-card', input)).resolves.toEqual({ ok: true, surfaceId: 's', frameId: 'f' })
    expect(a2ui.publishPersonCard).toHaveBeenCalledOnce()
    expect(a2ui.publishPersonCard).toHaveBeenCalledWith(input)
    // The publisher IS registered for a present service, and dispose releases it.
    expect(a2ui.onSurfaces).toHaveBeenCalledTimes(1)
    expect(unsubscribed).toBe(false)
    registration.dispose()
    expect(unsubscribed).toBe(true)
  })

  it('rejects non-object payloads without touching the service', async () => {
    const a2ui = a2uiServiceStub()
    const { invoke, registration } = harness(baseServices({ a2ui }))
    expect(await invoke('a2ui:send-person-card', 'nope')).toEqual({ ok: false, error: 'invalid_input' })
    expect(await invoke('a2ui:send-person-card', null)).toEqual({ ok: false, error: 'invalid_input' })
    expect(a2ui.publishPersonCard).not.toHaveBeenCalled()
    registration.dispose()
  })

  it('fans surfaces out to authorized trusted windows only, and unsubscribes on dispose', () => {
    const a2ui = a2uiServiceStub()
    let listener: ((event: A2uiSurfaceEvent) => void) | undefined
    a2ui.onSurfaces = vi.fn((callback: (event: A2uiSurfaceEvent) => void) => {
      listener = callback
      return () => { listener = undefined }
    })
    const { registration, sender } = harness(baseServices({ a2ui }))
    expect(a2ui.onSurfaces).toHaveBeenCalledTimes(1)

    const stranger = {
      id: 22,
      getURL: () => 'https://evil.example/',
      mainFrame: { url: 'https://evil.example/' },
      isDestroyed: () => false,
      send: vi.fn(),
    }
    registration.authorize(stranger as never)

    const event: A2uiSurfaceEvent = {
      surface: { surfaceId: 's', frameId: 'f', publishedAt: '2026-12-06T00:00:00.000Z', messages: [] },
    }
    listener?.(event)
    expect(sender.send).toHaveBeenCalledWith('a2ui:surfaces', event)
    expect(stranger.send).not.toHaveBeenCalled()

    registration.dispose()
    expect(listener).toBeUndefined()
  })
})
