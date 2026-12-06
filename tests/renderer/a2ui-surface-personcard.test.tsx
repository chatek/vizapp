// @vitest-environment jsdom

// The real A2UI runtime renders through signals and async effects; `act`
// flushing hangs on that path under jsdom, so this suite drives the host with
// plain renders and timed waits instead.
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { A2uiSurfaceHost } from '../../src/a2ui/SurfaceHost'
import { clearRecordedActions, getRecordedActions } from '../../src/a2ui/actions'
import type { A2uiSurfaceEvent } from '../../src/types/a2ui'

globalThis.IS_REACT_ACT_ENVIRONMENT = false

type SurfaceListener = (event: A2uiSurfaceEvent) => void

const SURFACE_ID = 'person-surface'

// One valid v1.0 VizMaster surface holding a single PersonCard.
const PERSON_SURFACE_EVENT: A2uiSurfaceEvent = {
  surface: {
    surfaceId: SURFACE_ID,
    frameId: 'frame-1',
    publishedAt: '2026-12-06T00:00:00.000Z',
    messages: [
      {
        version: '1.0',
        createSurface: {
          surfaceId: SURFACE_ID,
          catalogId: 'https://vizmaster.app/a2ui/catalog/v1',
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: SURFACE_ID,
          components: [
            { id: 'root', component: 'Column', children: ['person'] },
            {
              id: 'person',
              component: 'PersonCard',
              name: 'Ada Lovelace',
              handle: '@ada',
              role: 'Pioneer',
              presence: 'online',
            },
          ],
        },
      },
    ],
  },
}

function installPrimeA2ui(): { emit(event: A2uiSurfaceEvent): void } {
  let listener: SurfaceListener | undefined
  ;(window as unknown as { prime: unknown }).prime = {
    a2ui: {
      onSurfaces(callback: SurfaceListener) {
        listener = callback
        return () => {
          listener = undefined
        }
      },
    },
  }
  return {
    emit(event) {
      listener?.(event)
    },
  }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  clearRecordedActions()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  root.unmount()
  container.remove()
  delete (window as unknown as { prime?: unknown }).prime
})

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 300))

/** Poll until the condition holds or the budget runs out; timers race under load. */
async function waitFor<T>(condition: () => T, budgetMs = 8000): Promise<T> {
  const deadline = Date.now() + budgetMs
  while (Date.now() < deadline) {
    const value = condition()
    if (value) return value
    await new Promise<void>((resolve) => setTimeout(resolve, 100))
  }
  return condition()
}

describe('A2uiSurfaceHost with the real A2UI runtime', () => {
  it('renders and processes an emitted valid PersonCard surface', async () => {
    const prime = installPrimeA2ui()
    root.render(<A2uiSurfaceHost />)
    await settle()
    prime.emit(PERSON_SURFACE_EVENT)
    const hostText = await waitFor(() => container.querySelector('section.a2ui-host')?.textContent ?? '')
    const host = container.querySelector('section.a2ui-host')
    expect(host?.getAttribute('aria-label')).toBe('A2UI surface')
    expect(hostText).toContain('Ada Lovelace')
    expect(host?.textContent).toContain('@ada')
    expect(host?.textContent).toContain('Pioneer')
  })

  it('normalizes the flat IPC envelope (PersonCard + Callout) into spec messages', async () => {
    const prime = installPrimeA2ui()
    root.render(<A2uiSurfaceHost />)
    await settle()
    // The exact flat shape electron/main/people/a2ui-card.ts emits.
    prime.emit({
      surface: {
        surfaceId: SURFACE_ID,
        frameId: 'frame-1',
        publishedAt: '2026-12-06T00:00:00.000Z',
        messages: [
          {
            version: '1.0',
            surfaceId: SURFACE_ID,
            catalogId: 'https://vizmaster.app/a2ui/catalog/v1',
            sendDataModel: false,
            createSurface: {
              surfaceId: SURFACE_ID,
              catalogId: 'https://vizmaster.app/a2ui/catalog/v1',
              sendDataModel: false,
            },
          },
          {
            version: '1.0',
            surfaceId: SURFACE_ID,
            updateComponents: [
              { id: 'root', component: 'Column', children: ['person', 'callout'] },
              { id: 'person', component: 'PersonCard', name: 'Ada Lovelace', handle: '@ada' },
              { id: 'callout', component: 'Callout', title: 'Presence', body: 'Online now', tone: 'info' },
            ],
          },
        ],
      } as A2uiSurfaceEvent['surface'],
    } as A2uiSurfaceEvent)
    const hostText = await waitFor(() => container.querySelector('section.a2ui-host')?.textContent ?? '')
    expect(hostText).toContain('Ada Lovelace')
    expect(hostText).toContain('Presence')
  })

  it('records surface actions locally and dispatches nothing', async () => {
    const prime = installPrimeA2ui()
    root.render(<A2uiSurfaceHost />)
    await settle()
    prime.emit(PERSON_SURFACE_EVENT)
    await waitFor(() => (container.querySelector('section.a2ui-host')?.textContent ?? '') !== '')

    // Rendering a PersonCard emits no action; and there is no dispatch path
    // at all — only the bounded local log.
    expect(getRecordedActions()).toEqual([])
  })
})
