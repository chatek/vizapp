// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Sidebar } from '../../src/components/Sidebar'
import type { ProjectRecord, SessionRecord } from '../../src/types/api'
import { MANUAL_UPDATE_INSTRUCTIONS, MANUAL_UPDATE_PRESERVATION, MANUAL_UPDATE_STEPS, VIZAPP_DOWNLOAD_URL } from '../../src/types/manual-update'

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
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

const noop = () => undefined

async function press(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

async function renderSidebar(onGetLatest?: () => void) {
  await act(async () => {
    root.render(
      <Sidebar
        projects={[project]} sessions={[session]} activeView="session" onGetLatest={onGetLatest}
        onSelectProject={noop} onSelectSession={noop} onNavigate={noop} onNewSession={noop} onAddProject={noop} onRemoveProject={noop}
        onClose={noop} onOpenPalette={noop} onRenameSession={async () => undefined} onArchiveSession={async () => undefined} onDeleteSession={async () => undefined}
      />,
    )
  })
}

function dialogButton(label: string) {
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')
  return Array.from(dialog?.querySelectorAll<HTMLButtonElement>('.modal__footer button') ?? [])
    .find((button) => button.textContent === label)
}

describe('sidebar manual VizApp download', () => {
  it('is a persistent footer affordance that opens instructions instead of leaving the app', async () => {
    const onGetLatest = vi.fn()
    await renderSidebar(onGetLatest)

    const latest = container.querySelector<HTMLButtonElement>('.sidebar__footer .sidebar__latest')
    const settings = container.querySelector('.sidebar__footer button[title="Settings"]')
    expect(latest).not.toBeNull()
    expect(latest?.nextElementSibling).toBe(settings)
    expect(latest?.textContent).toContain('Get latest VizApp')
    expect(VIZAPP_DOWNLOAD_URL).toBe('https://vizmaster.app/')

    await press(latest!)
    expect(onGetLatest).not.toHaveBeenCalled()
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()
  })

  it('shows the full manual replacement workflow and the data-preservation assurance', async () => {
    await renderSidebar(noop)

    const latest = container.querySelector<HTMLButtonElement>('.sidebar__footer .sidebar__latest')
    const copy = `${latest?.getAttribute('title') ?? ''} ${latest?.getAttribute('aria-label') ?? ''}`
    expect(copy).toContain('Quit VizApp')
    expect(copy).toContain('Download the latest from vizmaster.app')
    expect(copy).toContain('Replace the app in Applications')
    expect(copy).toContain('Reopen VizApp')
    expect(copy).toContain('Local VizShows, settings, and credentials are stored outside the app and are preserved')
    expect(latest?.getAttribute('aria-label')).toContain(MANUAL_UPDATE_INSTRUCTIONS)

    await press(latest!)
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.querySelector('h2')?.textContent).toBe('Manual update')
    const text = dialog?.textContent ?? ''
    for (const step of MANUAL_UPDATE_STEPS) expect(text).toContain(step)
    expect(text).toContain(MANUAL_UPDATE_PRESERVATION)
    expect(dialogButton('Open vizmaster.app')).not.toBeUndefined()
    expect(dialogButton('Cancel')).not.toBeUndefined()
  })

  it('cancels the dialog without leaving the app', async () => {
    const onGetLatest = vi.fn()
    await renderSidebar(onGetLatest)

    const latest = container.querySelector<HTMLButtonElement>('.sidebar__footer .sidebar__latest')
    await press(latest!)
    const cancel = dialogButton('Cancel')
    expect(cancel).not.toBeUndefined()
    await press(cancel!)

    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(onGetLatest).not.toHaveBeenCalled()
  })

  it('calls the landing-site action only from the primary button', async () => {
    const onGetLatest = vi.fn()
    await renderSidebar(onGetLatest)

    const latest = container.querySelector<HTMLButtonElement>('.sidebar__footer .sidebar__latest')
    await press(latest!)
    expect(onGetLatest).not.toHaveBeenCalled()

    const primary = dialogButton('Open vizmaster.app')
    expect(primary?.classList.contains('button--primary')).toBe(true)
    await press(primary!)

    expect(onGetLatest).toHaveBeenCalledOnce()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  })

  it('leaves no automatic update lifecycle in the sidebar', async () => {
    await renderSidebar(noop)

    expect(container.querySelector('.sidebar-update')).toBeNull()
    expect(container.querySelector('.sidebar__footer [role="status"]')).toBeNull()
    const text = container.textContent ?? ''
    for (const label of ['Checking for updates', 'Download 0.2.0', 'Downloading', 'Restart for', 'Install update', 'Retry update', 'Automatic updates']) {
      expect(text).not.toContain(label)
    }
  })
})
