// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { A2uiSurfaceHost } from '../../src/a2ui/SurfaceHost'
import type { A2uiSurfaceEvent } from '../../src/types/a2ui'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

// The heavy runtime is mocked so "did the host load it" is directly observable
// through the factory flag: the factory only runs on an actual module import.
const runtimeState = vi.hoisted(() => ({ loaded: false }))
vi.mock('@/a2ui/runtime', () => ({
  A2uiSurfaceList: () => {
    runtimeState.loaded = true
    return <div data-testid="a2ui-runtime-stub" />
  },
}))

type SurfaceListener = (event: A2uiSurfaceEvent) => void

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

function renderHost(): void {
  act(() => {
    root.render(<A2uiSurfaceHost />)
  })
}

beforeEach(() => {
  runtimeState.loaded = false
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  container.remove()
  delete (window as unknown as { prime?: unknown }).prime
})

describe('A2uiSurfaceHost', () => {
  it('renders nothing without window.prime.a2ui', () => {
    renderHost()
    expect(container.querySelector('.a2ui-host')).toBeNull()
    expect(runtimeState.loaded).toBe(false)
  })

  it('renders nothing and keeps the heavy runtime unloaded before an event', () => {
    installPrimeA2ui()
    renderHost()
    expect(container.querySelector('.a2ui-host')).toBeNull()
    expect(runtimeState.loaded).toBe(false)
  })

  it('loads the runtime and renders the host section after the first surface event', async () => {
    const prime = installPrimeA2ui()
    renderHost()
    act(() => {
      prime.emit({
        surface: {
          surfaceId: 'surface-1',
          frameId: 'frame-1',
          publishedAt: '2026-12-06T00:00:00.000Z',
          messages: [],
        },
      })
    })
    // The dynamic import resolves in a microtask; flush it inside act.
    await act(async () => {
      await Promise.resolve()
    })
    const host = container.querySelector('section.a2ui-host')
    expect(host).not.toBeNull()
    expect(host?.getAttribute('aria-label')).toBe('A2UI surface')
    expect(runtimeState.loaded).toBe(true)
  })
})
