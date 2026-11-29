// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Sidebar } from '../../src/components/Sidebar'
import type { ProjectRecord, SessionRecord } from '../../src/types/api'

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
async function rightClick(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
  })
}

function renderSidebar(onDeleteSession: (target: SessionRecord) => Promise<void>) {
  return act(async () => {
    root.render(
      <Sidebar
        projects={[project]} sessions={[session]} activeView="session"
        onSelectProject={noop} onSelectSession={noop} onNavigate={noop} onNewSession={noop} onAddProject={noop} onRemoveProject={noop}
        onClose={noop} onOpenPalette={noop} onRenameSession={async () => undefined} onArchiveSession={async () => undefined}
        onDeleteSession={onDeleteSession}
      />,
    )
  })
}

describe('sidebar delete confirmation', () => {
  it('deletes only after a second click and disarms when clicking elsewhere', async () => {
    const onDeleteSession = vi.fn(async () => undefined)
    await renderSidebar(onDeleteSession)

    await rightClick(container.querySelector('.session-row')!)
    const menu = container.querySelector('[aria-label="Session options"]')
    expect(menu).not.toBeNull()
    const deleteAction = container.querySelector('[aria-label="Delete Session"]')
    expect(deleteAction).not.toBeNull()
    expect(deleteAction?.querySelector('.lucide-trash-2')).not.toBeNull()

    await press(deleteAction!)
    expect(onDeleteSession).not.toHaveBeenCalled()
    expect(container.querySelector('[aria-label="Confirm delete Session"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="Session options"]')?.getAttribute('data-delete-confirming')).toBe('true')

    await act(async () => document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    expect(container.querySelector('[aria-label="Session options"]')).toBeNull()

    await rightClick(container.querySelector('.session-row')!)
    expect(container.querySelector('[aria-label="Delete Session"]')).not.toBeNull()
    await press(container.querySelector('[aria-label="Delete Session"]')!)
    await press(container.querySelector('[aria-label="Confirm delete Session"]')!)
    expect(onDeleteSession).toHaveBeenCalledOnce()
    expect(onDeleteSession).toHaveBeenCalledWith(session)
  })

  it('keeps Copy session UUID and Rename alongside Delete without deleting on the first click', async () => {
    const onDeleteSession = vi.fn(async () => undefined)
    await renderSidebar(onDeleteSession)

    await rightClick(container.querySelector('.session-row')!)
    const labels = [...container.querySelectorAll('[aria-label="Session options"] button')].map((button) => button.textContent)
    expect(labels.some((label) => label?.includes('Copy session UUID'))).toBe(true)
    expect(labels.some((label) => label?.includes('Rename'))).toBe(true)
    expect(labels.some((label) => label?.includes('Delete'))).toBe(true)
    expect(onDeleteSession).not.toHaveBeenCalled()
  })
})
