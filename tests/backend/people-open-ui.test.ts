import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import {
  closePeopleFocusBridge,
  closePeopleUiWindow,
  openPeopleUiWindow,
  setPeopleRoomsConsent,
  type PeopleUiWindow,
  type PeopleUiWindowDeps,
  type PeopleUiWindowOptions,
} from '../../electron/main/people/open-ui'
import { startRoomsService } from '../../electron/main/people/rooms-service'
import type { PeopleUiServer } from '../../electron/main/people/people-ui-contract'
import type { StartPeopleUiServerOptions } from '../../electron/main/people/ui-server'

vi.mock('../../electron/main/people/rooms-service', () => ({
  startRoomsService: vi.fn(async () => ({ mocked: true })),
}))

// S2 chrome matrix: the module never touches `electron`; every unit it needs
// (server, window, asset dir, rooms service) is injected. `bootUrl` is opaque.

const BOOT_URL = 'http://127.0.0.1:4321/bootstrap#token=boot-secret'
const ASSET_DIR = '/tmp/people-dist-ui'

interface FakeWindow extends PeopleUiWindow {
  close: Mock
  isMinimized: Mock
  restore: Mock
  loadURL: Mock
  focus: Mock
  on: Mock
  closedListeners: Array<() => void>
}

function fakeWindow(): FakeWindow {
  const closedListeners: Array<() => void> = []
  return {
    loadURL: vi.fn(async () => {}),
    on: vi.fn((event: 'closed', listener: () => void) => {
      if (event === 'closed') closedListeners.push(listener)
    }),
    focus: vi.fn(),
    isMinimized: vi.fn(() => false),
    restore: vi.fn(),
    close: vi.fn(() => {
      for (const listener of closedListeners.splice(0)) listener()
    }),
    closedListeners,
  }
}

function fakeServer(bootUrl = BOOT_URL): PeopleUiServer {
  return { port: 4321, bootUrl, close: vi.fn(async () => {}) }
}

function fakeInbox() {
  return { read: vi.fn(async () => undefined), refresh: vi.fn(async () => {}), stop: vi.fn() }
}

function harness(deps: Partial<PeopleUiWindowDeps> = {}) {
  const server = fakeServer()
  const startServer = vi.fn(async (_options: StartPeopleUiServerOptions) => server)
  const windows: FakeWindow[] = []
  const createWindow = vi.fn((_options: PeopleUiWindowOptions) => {
    const window = fakeWindow()
    windows.push(window)
    return window
  })
  const roomsServiceFactory = vi.fn(async () => ({ rooms: true }))
  const inbox = fakeInbox()
  const inboxServiceFactory = vi.fn(async () => inbox)
  const fullDeps: PeopleUiWindowDeps = {
    startServer,
    createWindow,
    resolveAssetDir: () => ASSET_DIR,
    version: '2.4.6',
    roomsServiceFactory,
    inboxServiceFactory,
    ...deps,
  }
  return { server, startServer, createWindow, windows, roomsServiceFactory, inbox, inboxServiceFactory, deps: fullDeps }
}

afterEach(async () => {
  await closePeopleUiWindow()
  await closePeopleFocusBridge()
})

describe('openPeopleUiWindow', () => {
  it('starts the server once and loads its bootUrl into the hardened window', async () => {
    const h = harness()

    const result = await openPeopleUiWindow(h.deps)

    expect(result).toEqual({ alreadyOpen: false })
    expect(h.startServer).toHaveBeenCalledOnce()
    expect(h.startServer).toHaveBeenCalledWith({
      assetDir: ASSET_DIR,
      version: '2.4.6',
      rooms: { rooms: true },
      inbox: h.inbox,
      focus: expect.objectContaining({ socketPath: expect.any(String) }),
    })
    expect(h.createWindow).toHaveBeenCalledOnce()
    expect(h.createWindow).toHaveBeenCalledWith({
      width: 980,
      height: 760,
      webPreferences: {
        partition: 'persist:prime-work-browser',
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webviewTag: false,
      },
    })
    expect(h.windows).toHaveLength(1)
    expect(h.windows[0]?.loadURL).toHaveBeenCalledOnce()
    expect(h.windows[0]?.loadURL).toHaveBeenCalledWith(BOOT_URL)
  })

  it('passes the composed consent clients into the default rooms factory', async () => {
    const identityResolver = { resolve: vi.fn(async () => 'node-a') }
    const consentReader = { read: vi.fn(async () => ({ verdict: 'allowed' })) }
    setPeopleRoomsConsent({ identityResolver, consentReader })
    try {
      const h = harness({ roomsServiceFactory: undefined })

      await openPeopleUiWindow(h.deps)

      expect(startRoomsService).toHaveBeenCalledWith(expect.objectContaining({
        identityResolver,
        consentReader,
        onFrame: expect.any(Function),
      }))
      expect(h.startServer.mock.calls[0]?.[0].rooms).toEqual({ mocked: true })
    } finally {
      setPeopleRoomsConsent(undefined)
    }
  })

  it('focuses the existing window on a second open without restarting anything', async () => {
    const h = harness()
    await openPeopleUiWindow(h.deps)

    const result = await openPeopleUiWindow(h.deps)

    expect(result).toEqual({ alreadyOpen: true })
    expect(h.startServer).toHaveBeenCalledOnce()
    expect(h.createWindow).toHaveBeenCalledOnce()
    expect(h.windows).toHaveLength(1)
    expect(h.windows[0]?.focus).toHaveBeenCalledOnce()
    expect(h.windows[0]?.loadURL).toHaveBeenCalledOnce()
  })

  it('restores a minimized window before focusing it', async () => {
    const h = harness()
    await openPeopleUiWindow(h.deps)
    const window = h.windows[0]
    window?.isMinimized.mockReturnValue(true)

    await openPeopleUiWindow(h.deps)

    expect(window?.restore).toHaveBeenCalledOnce()
    expect(window?.focus).toHaveBeenCalledOnce()
  })

  it('recreates the window after closed but reuses the server', async () => {
    const h = harness()
    await openPeopleUiWindow(h.deps)
    const first = h.windows[0]
    first?.closedListeners.splice(0).forEach((listener) => { listener() })

    const result = await openPeopleUiWindow(h.deps)

    expect(result).toEqual({ alreadyOpen: false })
    expect(h.startServer).toHaveBeenCalledOnce()
    expect(h.createWindow).toHaveBeenCalledTimes(2)
    expect(h.windows).toHaveLength(2)
    expect(h.windows[1]?.loadURL).toHaveBeenCalledWith(BOOT_URL)
  })

  it('shares the in-flight open across concurrent calls', async () => {
    const h = harness()

    const [first, second] = await Promise.all([
      openPeopleUiWindow(h.deps),
      openPeopleUiWindow(h.deps),
    ])

    expect([first.alreadyOpen, second.alreadyOpen]).toEqual([false, true])
    expect(h.startServer).toHaveBeenCalledOnce()
    expect(h.createWindow).toHaveBeenCalledOnce()
    expect(h.windows[0]?.focus).toHaveBeenCalledOnce()
  })

  it('boots the server without rooms when the rooms service factory throws', async () => {
    const h = harness({
      roomsServiceFactory: async () => {
        throw new Error('rooms unavailable')
      },
    })

    const result = await openPeopleUiWindow(h.deps)

    expect(result).toEqual({ alreadyOpen: false })
    expect(h.startServer).toHaveBeenCalledOnce()
    expect(h.startServer.mock.calls[0]?.[0].rooms).toBeUndefined()
    expect(h.windows[0]?.loadURL).toHaveBeenCalledWith(BOOT_URL)
  })

  it('boots the server without an inbox when the inbox service factory throws', async () => {
    const h = harness({
      inboxServiceFactory: async () => {
        throw new Error('spool unavailable')
      },
    })

    const result = await openPeopleUiWindow(h.deps)

    expect(result).toEqual({ alreadyOpen: false })
    expect(h.startServer).toHaveBeenCalledOnce()
    expect(h.startServer.mock.calls[0]?.[0].inbox).toBeUndefined()
    expect(h.windows[0]?.loadURL).toHaveBeenCalledWith(BOOT_URL)
  })
})

describe('closePeopleUiWindow', () => {
  it('closes the open window and the server, and is idempotent', async () => {
    const h = harness()
    await openPeopleUiWindow(h.deps)
    const window = h.windows[0]

    await closePeopleUiWindow()

    expect(window?.close).toHaveBeenCalledOnce()
    expect(h.server.close).toHaveBeenCalledOnce()
    expect(h.inbox.stop).toHaveBeenCalledOnce()

    await closePeopleUiWindow()

    expect(window?.close).toHaveBeenCalledOnce()
    expect(h.server.close).toHaveBeenCalledOnce()
    expect(h.inbox.stop).toHaveBeenCalledOnce()
  })

  it('is a no-op when nothing was opened', async () => {
    await expect(closePeopleUiWindow()).resolves.toBeUndefined()
  })
})
