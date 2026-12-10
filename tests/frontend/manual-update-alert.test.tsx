// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DISMISSED_UPDATE_STORAGE_KEY, Sidebar } from '../../src/components/Sidebar'
import type { ProjectRecord, SessionRecord } from '../../src/types/api'
import type { ManualUpdateAvailability } from '../../src/types/manual-update'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const project: ProjectRecord = {
  id: 'project', harness: 'prime', name: 'Project', path: '/project', folders: ['/project'], primaryFolder: '/project',
  pinned: false, createdAt: '2026-01-01T00:00:00.000Z', lastOpenedAt: '2026-01-01T00:00:00.000Z', sessionCount: 1,
}
const session: SessionRecord = {
  id: 'session', harness: 'prime', filePath: '/sessions/session.jsonl', projectPath: '/project', title: 'Session',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', status: 'idle', depth: 0,
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  window.localStorage.clear()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  window.localStorage.clear()
  vi.restoreAllMocks()
})

const noop = () => undefined

async function press(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

function availability(overrides: Partial<ManualUpdateAvailability> = {}): ManualUpdateAvailability {
  return { currentVersion: '1.2.0', latestVersion: '1.3.0', available: true, release: null, signing: null, ...overrides }
}

async function renderSidebar(manualUpdate?: ManualUpdateAvailability | null, onGetLatest?: () => void) {
  await act(async () => {
    root.render(
      <Sidebar
        projects={[project]} sessions={[session]} activeView="session" onGetLatest={onGetLatest} manualUpdate={manualUpdate}
        onSelectProject={noop} onSelectSession={noop} onNavigate={noop} onNewSession={noop} onAddProject={noop} onRemoveProject={noop}
        onClose={noop} onOpenPalette={noop} onRenameSession={async () => undefined} onArchiveSession={async () => undefined} onDeleteSession={async () => undefined}
      />,
    )
  })
}

describe('sidebar manual update alert', () => {
  it('announces the named newer version above the persistent manual CTA', async () => {
    await renderSidebar(availability())

    const alert = container.querySelector<HTMLElement>('.sidebar-update-alert')
    const latest = container.querySelector<HTMLButtonElement>('.sidebar__footer .sidebar__latest')
    expect(alert).not.toBeNull()
    expect(alert?.querySelector('[role="status"]')?.textContent).toContain('1.3.0')
    expect(alert?.querySelector('.sidebar-update-alert__update')?.textContent).toBe('Update VizApp')
    expect(latest).not.toBeNull()
    expect(alert!.compareDocumentPosition(latest!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('renders no alert when the check is unavailable, equal, older, or missing', async () => {
    const cases: Array<ManualUpdateAvailability | null | undefined> = [
      availability({ available: false }),
      availability({ currentVersion: '1.3.0', latestVersion: '1.3.0' }),
      availability({ currentVersion: '1.3.0', latestVersion: '1.2.9' }),
      availability({ latestVersion: '' }),
      null,
      undefined,
    ]
    for (const manualUpdate of cases) {
      await renderSidebar(manualUpdate)
      expect(container.querySelector<HTMLElement>('.sidebar-update-alert')).toBeNull()
      expect(container.querySelector<HTMLButtonElement>('.sidebar__footer .sidebar__latest')?.textContent).toContain('Get latest VizApp')
    }
  })

  it('dismisses, persists only that version, and re-shows for a later release', async () => {
    await renderSidebar(availability({ latestVersion: '1.3.0' }))
    const dismiss = container.querySelector<HTMLElement>('.sidebar-update-alert')?.querySelector('.sidebar-update-alert__dismiss')
    expect(dismiss).not.toBeUndefined()

    await press(dismiss!)
    expect(container.querySelector<HTMLElement>('.sidebar-update-alert')).toBeNull()
    expect(JSON.parse(window.localStorage.getItem(DISMISSED_UPDATE_STORAGE_KEY) ?? 'null')).toEqual({ version: '1.3.0' })

    await renderSidebar(availability({ latestVersion: '1.4.0' }))
    expect(container.querySelector<HTMLElement>('.sidebar-update-alert')?.textContent).toContain('1.4.0')
  })

  it('stays hidden on launch for a version dismissed in an earlier session', async () => {
    window.localStorage.setItem(DISMISSED_UPDATE_STORAGE_KEY, JSON.stringify({ version: '1.3.0' }))

    await renderSidebar(availability({ latestVersion: '1.3.0' }))
    expect(container.querySelector<HTMLElement>('.sidebar-update-alert')).toBeNull()

    await renderSidebar(availability({ latestVersion: '1.5.0' }))
    expect(container.querySelector<HTMLElement>('.sidebar-update-alert')?.textContent).toContain('1.5.0')
  })

  it('opens the same manual update dialog from its primary control', async () => {
    const onGetLatest = vi.fn()
    await renderSidebar(availability(), onGetLatest)

    const update = container.querySelector<HTMLElement>('.sidebar-update-alert')?.querySelector('.sidebar-update-alert__update')
    expect(update).not.toBeUndefined()
    await press(update!)

    expect(onGetLatest).not.toHaveBeenCalled()
    expect(document.body.querySelector('[role="dialog"] h2')?.textContent).toBe('Manual update')
    const primary = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] .modal__footer button'))
      .find((button) => button.textContent === 'Open vizmaster.app')
    expect(primary).not.toBeUndefined()
    expect(primary?.classList.contains('button--primary')).toBe(true)
  })
})
