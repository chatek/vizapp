// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserPanel } from '../../src/components/inspector/BrowserPanel'
import type { BrowserAnnotationsApi } from '../../src/hooks/useBrowserAnnotations'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

// Seam: BrowserPanel is mounted with the Electron <webview> surface mocked onto
// jsdom's HTMLUnknownElement prototype (the pattern the browser-panel
// annotations tests use). The mock records every executeJavaScript payload; the
// theme-ownership injection is the payload containing 'vm-theme-mode'. Captured
// scripts are executed against the jsdom document via globalThis.eval — the
// same plain page-level code webview.executeJavaScript runs in the guest
// (mirrors runScript in tests/frontend/annotation-picker.test.ts). No
// production helper export is needed: the dom-ready effect is reachable by
// mounting, so these tests pin the script the pane actually ships.

// D3/L2 single-owner ruling: while embedded, the pane owns theming and the
// site's own theme controls stay hidden. The D3 bug regressed the injection to
// only .topbar-theme, re-exposing the guest's own toggle — every selector is
// pinned so that regression cannot happen silently.
const THEME_CONTROL_SELECTORS = ['.topbar-theme', '.play-icon-btn', '.play-theme', '.btn-theme', '.nav-theme']

// Marker id of the pane's injected hide-stylesheet; replacing (not stacking)
// copies of this element is what keeps re-injection idempotent.
const PANE_THEME_STYLE_ID = 'vizapp-pane-theme'

const noop = () => undefined

const annotations: BrowserAnnotationsApi = {
  annotations: [],
  atCapacity: false,
  add: vi.fn(() => false),
  remove: vi.fn(),
  clear: vi.fn(),
  handleNavigation: vi.fn(),
  sendSignal: 0,
  requestSend: vi.fn(),
}

let container: HTMLDivElement
let root: Root
let executed: string[]
let webviewDomReady: boolean

// jsdom renders <webview> as HTMLUnknownElement; give the prototype the small
// Electron surface BrowserPanel relies on.
const webviewProto = window.HTMLUnknownElement.prototype as unknown as Record<string, unknown>
const webviewMethods = {
  loadURL: async () => undefined,
  getURL: () => 'https://example.com/',
  getTitle: () => 'Example Page',
  goBack: () => undefined,
  goForward: () => undefined,
  canGoBack: () => false,
  canGoForward: () => false,
  reload: () => undefined,
  stop: () => undefined,
  // Electron throws SYNCHRONOUSLY (not a rejected promise) until the guest
  // emits dom-ready; the mock mirrors that so mount-time calls crash tests
  // the same way they crash the real renderer.
  executeJavaScript: (code: string) => {
    if (!webviewDomReady) throw new Error('The WebView must be attached to the DOM and the dom-ready event emitted before this method can be called.')
    executed.push(code)
    return Promise.resolve(undefined)
  },
}

function Harness({ appThemeMode }: { appThemeMode: 'light' | 'dark' }) {
  return <BrowserPanel platform="linux" home="https://example.com/" onOpenExternal={noop} annotations={annotations} appThemeMode={appThemeMode} />
}

// Runs a captured pane script the same way webview.executeJavaScript would:
// as plain page-level code against the (jsdom) document.
function runPageScript(source: string): unknown {
  // biome-ignore lint/security/noGlobalEval: tests execute the pane's captured theme script against jsdom exactly as the guest page would
  return globalThis.eval(source)
}

// The theme-ownership injection is identified by the storage key it mirrors;
// the unrelated pane-auth read (vm-auth-profile) never matches.
const themeScripts = () => executed.filter((code) => code.includes('vm-theme-mode'))

const paneThemeStyles = () => document.querySelectorAll<HTMLStyleElement>(`#${PANE_THEME_STYLE_ID}`)

async function renderPanel(appThemeMode: 'light' | 'dark') {
  await act(async () => {
    root.render(<Harness appThemeMode={appThemeMode} />)
  })
}

// dom-ready is the earliest point at which the pane injects; it fires again
// for every subsequent guest document, so re-injection goes through it too.
async function makeDomReady() {
  webviewDomReady = true
  await act(async () => {
    ;(container.querySelector('webview') as HTMLElement).dispatchEvent(new Event('dom-ready'))
  })
}

beforeEach(() => {
  executed = []
  webviewDomReady = false
  Object.assign(webviewProto, webviewMethods)
  localStorage.clear()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  container.remove()
  for (const key of Object.keys(webviewMethods)) delete webviewProto[key]
  paneThemeStyles().forEach((style) => {
    style.remove()
  })
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('BrowserPanel pane theme ownership', () => {
  it('injects CSS hiding every site theme control, not only .topbar-theme', async () => {
    await renderPanel('dark')
    await makeDomReady()

    // Exactly one theme injection per guest document, alongside the
    // unrelated auth-mirror read.
    const scripts = themeScripts()
    expect(scripts).toHaveLength(1)
    const script = scripts[0]
    for (const selector of THEME_CONTROL_SELECTORS) {
      expect(script, `injection lost the theme-control selector ${selector}`).toContain(selector)
    }
    expect(script).toContain('display:none !important')
    expect(script).toContain(PANE_THEME_STYLE_ID)
  })

  it('applying the injection mirrors the mode in localStorage and appends one hide stylesheet', async () => {
    await renderPanel('dark')
    await makeDomReady()
    const script = themeScripts()[0]

    runPageScript(script)

    expect(localStorage.getItem('vm-theme-mode')).toBe('dark')
    const styles = paneThemeStyles()
    expect(styles).toHaveLength(1)
    expect(styles[0].parentElement).toBe(document.head)
    expect(styles[0].tagName).toBe('STYLE')
    for (const selector of THEME_CONTROL_SELECTORS) {
      expect(styles[0].textContent).toContain(selector)
    }
    expect(styles[0].textContent).toContain('display:none !important')

    // dom-ready fires again for the same document (in-page navigation): the
    // pane re-applies without stacking a second copy of the stylesheet.
    runPageScript(script)
    expect(paneThemeStyles()).toHaveLength(1)
    expect(localStorage.getItem('vm-theme-mode')).toBe('dark')
  })

  it('re-injecting with a different mode replaces the stylesheet instead of stacking duplicates', async () => {
    await renderPanel('dark')
    await makeDomReady()
    runPageScript(themeScripts()[0])
    const original = paneThemeStyles()[0]
    expect(original).toBeDefined()

    // The desktop theme flips: the effect re-registers and the next dom-ready
    // (a new guest document) re-injects with the newly resolved mode.
    await renderPanel('light')
    await makeDomReady()

    const scripts = themeScripts()
    expect(scripts).toHaveLength(2)
    runPageScript(scripts[1])

    // The previous stylesheet was removed and exactly one replacement took
    // its place — the injection's getElementById().remove() before append.
    expect(original.isConnected).toBe(false)
    const styles = paneThemeStyles()
    expect(styles).toHaveLength(1)
    expect(styles[0]).not.toBe(original)
    for (const selector of THEME_CONTROL_SELECTORS) {
      expect(styles[0].textContent).toContain(selector)
    }
    expect(localStorage.getItem('vm-theme-mode')).toBe('light')
  })
})
