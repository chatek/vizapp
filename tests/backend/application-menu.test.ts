import type { MenuItemConstructorOptions } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  buildFromTemplate: vi.fn((template: unknown) => ({ template })),
  setApplicationMenu: vi.fn(),
}))

vi.mock('electron', () => ({
  app: { name: 'VizMaster' },
  Menu: electron,
}))

import { buildApplicationMenuTemplate, installApplicationMenu } from '../../electron/main/application-menu'

function submenu(item: MenuItemConstructorOptions | undefined) {
  return item && Array.isArray(item.submenu) ? item.submenu : []
}

beforeEach(() => {
  electron.buildFromTemplate.mockClear()
  electron.setApplicationMenu.mockClear()
})

describe('manual VizApp download menu', () => {
  it('offers the latest VizApp in the app menu on macOS instead of an update check', () => {
    const getLatest = vi.fn()
    const template = buildApplicationMenuTemplate({ platform: 'darwin', appName: 'VizMaster', getLatest, closeWindow: vi.fn() })
    const appMenu = template[0]
    const items = submenu(appMenu)
    const latestItem = items.find((item) => item.label === 'Get the Latest VizApp…')

    expect(appMenu?.label).toBe('VizMaster')
    expect(items.some((item) => item.label === 'Check for Updates…')).toBe(false)
    expect(latestItem).toBeDefined()
    expect(latestItem?.toolTip).toContain('Replace the app in Applications')
    expect(latestItem?.toolTip).toContain('Local VizShows, settings, and credentials are stored outside the app and are preserved')
    latestItem?.click?.(undefined as never, undefined as never, undefined as never)
    expect(getLatest).toHaveBeenCalledOnce()
  })

  it('offers the latest VizApp in Help on Windows and Linux', () => {
    for (const platform of ['win32', 'linux'] as const) {
      const getLatest = vi.fn()
      const template = buildApplicationMenuTemplate({ platform, appName: 'VizMaster', getLatest, closeWindow: vi.fn() })
      const helpMenu = template.at(-1)
      expect(helpMenu?.role).toBe('help')
      const items = submenu(helpMenu)
      expect(items.some((item) => item.label === 'Check for Updates…')).toBe(false)
      const latestItem = items.find((item) => item.label === 'Get the Latest VizApp…')
      expect(latestItem).toBeDefined()
      latestItem?.click?.(undefined as never, undefined as never, undefined as never)
      expect(getLatest).toHaveBeenCalledOnce()
    }
  })

  it('installs the native application menu', () => {
    installApplicationMenu({ platform: 'linux', appName: 'VizMaster', getLatest: vi.fn(), closeWindow: vi.fn() })
    expect(electron.buildFromTemplate).toHaveBeenCalledOnce()
    expect(electron.setApplicationMenu).toHaveBeenCalledWith(electron.buildFromTemplate.mock.results[0]?.value)
  })

  it('routes macOS Command-Q through the main-window close path', () => {
    const closeWindow = vi.fn()
    const template = buildApplicationMenuTemplate({ platform: 'darwin', appName: 'VizMaster', getLatest: vi.fn(), closeWindow })
    const quitItem = submenu(template[0]).find((item) => item.label === 'Quit VizMaster')

    expect(quitItem?.role).toBeUndefined()
    expect(quitItem?.accelerator).toBe('CommandOrControl+Q')
    quitItem?.click?.(undefined as never, undefined as never, undefined as never)
    expect(closeWindow).toHaveBeenCalledOnce()
  })
})
