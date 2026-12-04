// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VizshowChip } from '../../src/components/VizshowChip'
import { openVizshow, parseVizshowHref, setVizshowNavigator } from '../../src/lib/vizshow-open'
import { MarkdownText } from '../../src/components/MarkdownText'
import type { PrimeWorkApi, VizshowSnapshot } from '../../src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const stubWindow = window as unknown as { prime?: Partial<PrimeWorkApi> }
const snapshot = (overrides: Partial<VizshowSnapshot> = {}): VizshowSnapshot => ({
  latest: { id: '2026-11-07T12-04-31-quadratic-functions-9f2c', status: 'done', entry: 'index.html', prompt: 'solve it' },
  builds: [],
  port: 47_361,
  baseUrl: 'http://127.0.0.1:47361',
  ...overrides,
})

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  delete stubWindow.prime
  setVizshowNavigator(null)
  vi.restoreAllMocks()
})

describe('vizshow links', () => {
  it('accepts only a build id in the vizshow scheme', () => {
    expect(parseVizshowHref('vizshow://2026-11-07T12-04-31-x-9f2c')).toBe('2026-11-07T12-04-31-x-9f2c')
    expect(parseVizshowHref('vizshow://build-1/')).toBe('build-1')
    for (const href of ['vizshow://', 'vizshow://../etc', 'vizshow://a/b', 'https://x/vizshow://a', 'build-1']) {
      expect(parseVizshowHref(href), href).toBeNull()
    }
  })

  it('resolves a build through the bridge and hands the URL to the navigator', async () => {
    const url = vi.fn(async () => ({ ok: true as const, url: 'http://127.0.0.1:1/b/', build: snapshot().latest! }))
    stubWindow.prime = { vizshow: { url } as unknown as PrimeWorkApi['vizshow'] }
    const navigate = vi.fn()
    setVizshowNavigator(navigate)

    await expect(openVizshow('vizshow://b')).resolves.toBe(true)
    expect(url).toHaveBeenCalledWith('b')
    expect(navigate).toHaveBeenCalledWith('http://127.0.0.1:1/b/')
  })

  it('does nothing when main has no such build or no navigator is installed', async () => {
    type UrlResult = { ok: true; url: string; build: NonNullable<VizshowSnapshot['latest']> } | { ok: false; error: string }
    const url = vi.fn(async (): Promise<UrlResult> => ({ ok: false, error: 'unknown_build' }))
    stubWindow.prime = { vizshow: { url } as unknown as PrimeWorkApi['vizshow'] }
    setVizshowNavigator(vi.fn())
    await expect(openVizshow('missing')).resolves.toBe(false)

    const navigate = vi.fn()
    setVizshowNavigator(null)
    url.mockResolvedValue({ ok: true as const, url: 'http://127.0.0.1:1/b/', build: snapshot().latest! })
    await expect(openVizshow('b')).resolves.toBe(false)
    expect(navigate).not.toHaveBeenCalled()
  })

  it('renders a vizshow link as a real anchor and opens it on click', async () => {
    const url = vi.fn(async () => ({ ok: true as const, url: 'http://127.0.0.1:1/b/', build: snapshot().latest! }))
    stubWindow.prime = { vizshow: { url } as unknown as PrimeWorkApi['vizshow'] }
    const navigate = vi.fn()
    setVizshowNavigator(navigate)

    await act(async () => root.render(<MarkdownText text="See [the show](vizshow://b) for details." />))

    const anchor = container.querySelector('a') as HTMLAnchorElement | null
    expect(anchor, 'a vizshow link must not be swallowed as an unsupported link').not.toBeNull()
    expect(anchor?.getAttribute('href')).toBe('vizshow://b')

    await act(async () => {
      anchor?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      await Promise.resolve()
    })
    expect(url).toHaveBeenCalledWith('b')
    expect(navigate).toHaveBeenCalledWith('http://127.0.0.1:1/b/')
  })
})

describe('vizshow chip', () => {
  const render = (props: Partial<Parameters<typeof VizshowChip>[0]> = {}) => act(() => root.render(
    <VizshowChip onOpenVizShow={vi.fn()} onOpenPeople={vi.fn()} {...props} />,
  ))

  it('always shows the VizShow and People buttons with compact labels', () => {
    render()
    const buttons = container.querySelectorAll('.vizshow-chip')
    expect(buttons).toHaveLength(2)
    const vizshow = container.querySelector('.vizshow-chip--build') as HTMLButtonElement
    const people = container.querySelector('.vizshow-chip--preview') as HTMLButtonElement
    expect(vizshow.textContent).toBe('VizShow')
    expect(vizshow.getAttribute('aria-label')).toBe('Open the local VizShow hub')
    expect(people.textContent).toBe('People')
    expect(people.getAttribute('aria-label')).toBe('Open the People panel')
  })

  it('opens the local hub and the People tab without spawning a preview', () => {
    const navigate = vi.fn()
    setVizshowNavigator(navigate)
    const onOpenVizShow = vi.fn()
    const onOpenPeople = vi.fn()
    render({ onOpenVizShow, onOpenPeople })

    const vizshow = container.querySelector('.vizshow-chip--build') as HTMLButtonElement
    const people = container.querySelector('.vizshow-chip--preview') as HTMLButtonElement
    vizshow.click()
    people.click()

    expect(onOpenVizShow).toHaveBeenCalledTimes(1)
    expect(onOpenPeople).toHaveBeenCalledTimes(1)
    expect(navigate).not.toHaveBeenCalled()
  })
})
