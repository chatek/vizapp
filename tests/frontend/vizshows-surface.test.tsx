// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VizShowsIndex } from '../../src/components/VizShowsIndex'
import type { VizshowBuild } from '../../src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const build: VizshowBuild = {
  id: 'build-orbital-drift',
  status: 'done',
  entry: 'index.html',
  prompt: 'Orbital drift',
  createdAt: '2026-12-01T10:00:00Z',
  intent: { tutorialId: 'tutorial-orbits', kind: 'elucim', params: {} },
}

let container: HTMLDivElement
let root: Root

const $ = (selector: string): HTMLElement[] => [...container.querySelectorAll<HTMLElement>(selector)]

const buttonByText = (text: string): HTMLButtonElement => {
  const button = $('button').find((candidate) => candidate.textContent?.includes(text))
  if (!button) throw new Error(`No button containing "${text}"`)
  return button as HTMLButtonElement
}

const modeButton = (label: string): HTMLButtonElement => {
  const button = $('.vizshows-mode-btn').find((candidate) => candidate.textContent === label)
  if (!button) throw new Error(`No mode button "${label}"`)
  return button as HTMLButtonElement
}

const click = (element: HTMLElement): void => {
  act(() => { element.click() })
}

const baseProps = () => ({
  builds: [build],
  onOpen: vi.fn(),
  onSync: vi.fn(),
  onCreate: vi.fn(),
  onOpenWeb: vi.fn(),
  onOpenLocalApp: vi.fn(),
  onOpenHosted: vi.fn(),
})

const render = (overrides: { syncPending?: boolean } = {}) => {
  const props = { ...baseProps(), ...overrides }
  act(() => { root.render(<VizShowsIndex {...props} />) })
  return props
}

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  window.localStorage.clear()
  window.sessionStorage.clear()
})

describe('VizShows index surface', () => {
  it('defaults to Browse and renders the build card', () => {
    render()

    expect(container.querySelector('h1')?.textContent).toBe('VizShows')
    expect(modeButton('Browse').getAttribute('aria-current')).toBe('page')
    expect(container.querySelector('[data-viz-card="build-orbital-drift"]')).not.toBeNull()
    expect(container.querySelector('[data-viz-card="build-orbital-drift"]')?.textContent).toContain('Orbital drift')
  })

  it('Create mode offers session, local app, and web actions exactly once', () => {
    const props = render()
    click(modeButton('Create'))

    expect(buttonByText('New session')).toBeTruthy()
    expect(buttonByText('Open local app')).toBeTruthy()
    expect(buttonByText('Open web')).toBeTruthy()

    click(buttonByText('New session'))
    click(buttonByText('Open local app'))
    click(buttonByText('Open web'))

    expect(props.onCreate).toHaveBeenCalledTimes(1)
    expect(props.onOpenLocalApp).toHaveBeenCalledTimes(1)
    expect(props.onOpenWeb).toHaveBeenCalledTimes(1)
  })

  it('Manage mode wires every action and disables Sync while pending', () => {
    const props = render()
    click(modeButton('Manage'))

    expect(buttonByText('Sync registry')).toBeTruthy()
    expect(buttonByText('Open web')).toBeTruthy()
    expect(buttonByText('Open hosted gallery')).toBeTruthy()
    expect(buttonByText('Open local app')).toBeTruthy()

    click(buttonByText('Sync registry'))
    click(buttonByText('Open web'))
    click(buttonByText('Open hosted gallery'))
    click(buttonByText('Open local app'))

    expect(props.onSync).toHaveBeenCalledTimes(1)
    expect(props.onOpenWeb).toHaveBeenCalledTimes(1)
    expect(props.onOpenHosted).toHaveBeenCalledTimes(1)
    expect(props.onOpenLocalApp).toHaveBeenCalledTimes(1)

    render({ syncPending: true })
    expect(buttonByText('Sync registry').disabled).toBe(true)
  })

  it('keeps a single h1 and marks only the active mode with aria-current', () => {
    render()

    expect(container.querySelectorAll('h1')).toHaveLength(1)
    expect($('.vizshows-mode-btn[aria-current="page"]')).toHaveLength(1)
    expect(modeButton('Browse').getAttribute('aria-current')).toBe('page')

    click(modeButton('Create'))
    expect(container.querySelectorAll('h1')).toHaveLength(1)
    expect($('.vizshows-mode-btn[aria-current="page"]')).toHaveLength(1)
    expect(modeButton('Create').getAttribute('aria-current')).toBe('page')
    expect(modeButton('Browse').hasAttribute('aria-current')).toBe(false)
    expect(modeButton('Manage').hasAttribute('aria-current')).toBe(false)

    click(modeButton('Manage'))
    expect(container.querySelectorAll('h1')).toHaveLength(1)
    expect(modeButton('Manage').getAttribute('aria-current')).toBe('page')
    expect(modeButton('Browse').hasAttribute('aria-current')).toBe(false)
    expect(modeButton('Create').hasAttribute('aria-current')).toBe(false)
  })
})
