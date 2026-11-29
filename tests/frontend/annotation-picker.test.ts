// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest'
import {
  annotationMarkersScript,
  annotationPickerScript,
  annotationTakeScript,
  annotationTeardownScript,
  boundInnerText,
  buildSelectorPath,
  documentFrameOffset,
  resolveElementAtPoint,
} from '../../src/lib/annotation-picker'
import { sanitizeCapturedElement } from '../../src/lib/browser-annotations'

type AnnotatorWindow = Window & { __primeAnnotator?: { take(): string | null } }

// Runs an injected-picker script the same way webview.executeJavaScript would:
// as plain page-level code against the (jsdom) document.
function runScript(source: string): unknown {
  // biome-ignore lint/security/noGlobalEval: tests execute the injected picker script against jsdom exactly as the webview would
  return globalThis.eval(source)
}

afterEach(() => {
  runScript(annotationTeardownScript())
  document.body.innerHTML = ''
})

describe('buildSelectorPath', () => {
  it('prefers the nearest unique id and stops there', () => {
    document.body.innerHTML = '<div id="app"><ul><li>a</li><li><span>target</span></li></ul></div>'
    const span = document.querySelector('span') as Element
    const selector = buildSelectorPath(span)
    expect(selector).toBe('#app > ul > li:nth-of-type(2) > span')
    expect(document.querySelector(selector)).toBe(span)
  })

  it('falls back to a full nth-of-type path when ids are duplicated', () => {
    document.body.innerHTML = '<div id="dup"></div><div id="dup"><p>first</p><p>second</p></div>'
    const second = document.querySelectorAll('p')[1] as Element
    const selector = buildSelectorPath(second)
    expect(selector).toBe('html > body > div:nth-of-type(2) > p:nth-of-type(2)')
    expect(document.querySelector(selector)).toBe(second)
  })

  it('escapes ids that are not plain identifiers', () => {
    document.body.innerHTML = '<div id="my target"><b>x</b></div>'
    const bold = document.querySelector('b') as Element
    const selector = buildSelectorPath(bold)
    expect(document.querySelector(selector)).toBe(bold)
  })

  it('omits nth-of-type for only children of their tag', () => {
    document.body.innerHTML = '<main><section><button>go</button></section></main>'
    const button = document.querySelector('button') as Element
    expect(buildSelectorPath(button)).toBe('html > body > main > section > button')
  })
})

describe('boundInnerText', () => {
  it('collapses whitespace and truncates to the bound', () => {
    expect(boundInnerText('  Sign\n\n  up\tnow  ', 100)).toBe('Sign up now')
    expect(boundInnerText('x'.repeat(50), 10)).toHaveLength(10)
    expect(boundInnerText(null, 10)).toBe('')
  })
})

describe('injected picker script', () => {
  it('is idempotent and captures a bounded element payload on click', () => {
    document.body.innerHTML = '<div id="app"><a id="cta" class="btn primary" href="https://example.com/signup">Join   now</a></div>'
    runScript(annotationPickerScript('start'))
    runScript(annotationPickerScript('start'))
    // A second injection must not duplicate overlays or listeners.
    expect(document.querySelectorAll('div[style*="2147483646"]')).toHaveLength(1)

    const anchor = document.querySelector('#cta') as HTMLElement
    anchor.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }))
    const hover = document.querySelector('div[style*="2147483646"]') as HTMLElement
    expect(hover.style.display).toBe('block')

    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    anchor.dispatchEvent(click)
    // The picker swallows the click so the page does not navigate.
    expect(click.defaultPrevented).toBe(true)

    const payload = runScript(annotationTakeScript()) as string
    const parsed = JSON.parse(payload) as unknown[]
    expect(parsed).toHaveLength(1)
    const clean = sanitizeCapturedElement(parsed[0])
    expect(clean).not.toBeNull()
    expect(clean!.selector).toBe('#cta')
    expect(clean!.tagName).toBe('a')
    expect(clean!.classes).toEqual(['btn', 'primary'])
    expect(clean!.text).toBe('Join now')
    expect(clean!.href).toBe('https://example.com/signup')
    // Drained: a second take returns null.
    expect(runScript(annotationTakeScript())).toBeNull()
  })

  it('stop removes the hover overlay and its listeners but keeps markers', () => {
    document.body.innerHTML = '<p id="note">hello</p>'
    runScript(annotationPickerScript('start'))
    runScript(annotationMarkersScript([{ selector: '#note', index: 3 }]))
    runScript(annotationPickerScript('stop'))

    expect(document.querySelector('div[style*="2147483646"]')).toBeNull()
    const marker = document.querySelector('div[style*="2147483645"]')
    expect(marker).not.toBeNull()
    expect(marker?.textContent).toBe('3')

    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    ;(document.querySelector('#note') as HTMLElement).dispatchEvent(click)
    expect(click.defaultPrevented).toBe(false)
    expect(runScript(annotationTakeScript())).toBeNull()
  })

  it('re-renders markers on update, skips unresolvable selectors, and clears on empty', () => {
    document.body.innerHTML = '<p id="a">a</p><p id="b">b</p>'
    runScript(annotationMarkersScript([
      { selector: '#a', index: 1 },
      { selector: '#missing', index: 2 },
      { selector: ']]] invalid', index: 3 },
      { selector: '#b', index: 4 },
    ]))
    const badges = [...document.querySelectorAll('div[style*="2147483645"] div > div')].map((badge) => badge.textContent)
    expect(badges).toEqual(['1', '4'])

    runScript(annotationMarkersScript([{ selector: '#b', index: 1 }]))
    expect(document.querySelectorAll('div[style*="2147483645"]')).toHaveLength(1)
    expect(document.querySelector('div[style*="2147483645"]')?.textContent).toBe('1')

    runScript(annotationMarkersScript([]))
    expect(document.querySelector('div[style*="2147483645"]')).toBeNull()
  })

  it('tears down every overlay and the namespace itself', () => {
    document.body.innerHTML = '<p id="a">a</p>'
    runScript(annotationPickerScript('start'))
    runScript(annotationMarkersScript([{ selector: '#a', index: 1 }]))
    expect(runScript(annotationTeardownScript())).toBe(true)

    expect((window as AnnotatorWindow).__primeAnnotator).toBeUndefined()
    expect(document.querySelector('div[style*="2147483646"]')).toBeNull()
    expect(document.querySelector('div[style*="2147483645"]')).toBeNull()
    // Teardown when nothing was injected reports false and stays quiet.
    expect(runScript(annotationTeardownScript())).toBe(false)
  })

  it('embeds marker selectors safely even with hostile content', () => {
    document.body.innerHTML = '<p id="a">a</p>'
    const hostile = '</script><img src=x onerror=alert(1)>  '
    // Must not throw while evaluating: the payload is JSON-embedded, not concatenated markup.
    runScript(annotationMarkersScript([{ selector: hostile, index: 1 }]))
    expect(document.querySelector('div[style*="2147483645"]')).toBeNull()
  })

  it('captures clicks inside a same-origin frame as the inner element, not the iframe', () => {
    document.body.innerHTML = '<div id="chrome"><iframe id="scene"></iframe></div>'
    const frame = document.querySelector('#scene') as HTMLIFrameElement
    const inner = frame.contentDocument
    expect(inner).not.toBeNull()
    inner!.body.innerHTML = '<button id="play" class="ctl">Play scene</button>'
    runScript(annotationPickerScript('start'))

    const button = inner!.querySelector('#play') as HTMLElement
    button.dispatchEvent(new inner!.defaultView!.MouseEvent('click', { bubbles: true, cancelable: true }))
    const payload = runScript(annotationTakeScript()) as string
    const parsed = JSON.parse(payload) as unknown[]
    expect(parsed).toHaveLength(1)
    const clean = sanitizeCapturedElement(parsed[0])
    expect(clean!.selector).toBe('#play')
    expect(clean!.tagName).toBe('button')
    expect(clean!.classes).toEqual(['ctl'])
    expect(clean!.text).toBe('Play scene')
  })

  it('stops listening inside frames after stop', () => {
    document.body.innerHTML = '<iframe id="scene"></iframe>'
    const inner = (document.querySelector('#scene') as HTMLIFrameElement).contentDocument!
    inner.body.innerHTML = '<p id="note">hi</p>'
    runScript(annotationPickerScript('start'))
    runScript(annotationPickerScript('stop'))

    const click = new inner.defaultView!.MouseEvent('click', { bubbles: true, cancelable: true })
    ;(inner.querySelector('#note') as HTMLElement).dispatchEvent(click)
    expect(click.defaultPrevented).toBe(false)
    expect(runScript(annotationTakeScript())).toBeNull()
  })
})

// jsdom has no layout and no Document.elementFromPoint, so the hit-test math is exercised
// through its pure core with hand-built rect stubs instead of a laid-out fixture.
type RectStub = { left: number; top: number; width: number; height: number }

function fakeRect(left: number, top: number, width = 100, height = 40) {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect
}

function fakeDoc(elementFromPoint: (x: number, y: number) => Element | null): Document {
  return { elementFromPoint } as unknown as Document
}

function fakeFrame(rect: RectStub, inner: Document | null, borderLeft = 0, borderTop = 0, hostView: { frameElement: Element | null } | null = null): Element {
  return {
    tagName: 'IFRAME',
    contentDocument: inner,
    contentWindow: null,
    clientLeft: borderLeft,
    clientTop: borderTop,
    ownerDocument: hostView ? { defaultView: hostView } : null,
    getBoundingClientRect: () => fakeRect(rect.left, rect.top, rect.width, rect.height),
  } as unknown as Element
}

describe('resolveElementAtPoint', () => {
  it('returns the top-document element under the point', () => {
    const button = { tagName: 'BUTTON', nodeType: 1 } as unknown as Element
    const doc = fakeDoc(() => button)
    expect(resolveElementAtPoint(12, 34, doc)).toBe(button)
  })

  it('returns null when nothing is at the point or the document cannot hit-test', () => {
    expect(resolveElementAtPoint(0, 0, fakeDoc(() => null))).toBeNull()
    expect(resolveElementAtPoint(0, 0, {} as Document)).toBeNull()
    expect(resolveElementAtPoint(0, 0, null)).toBeNull()
  })

  it('descends into a same-origin frame, translating the point by the frame rect and border', () => {
    const button = { tagName: 'BUTTON', nodeType: 1 } as unknown as Element
    const seen: Array<[number, number]> = []
    const innerDoc = fakeDoc((x, y) => {
      seen.push([x, y])
      return button
    })
    const frame = fakeFrame({ left: 100, top: 50, width: 400, height: 300 }, innerDoc, 2, 3)
    const doc = fakeDoc(() => frame)

    expect(resolveElementAtPoint(130, 90, doc)).toBe(button)
    // 130/90 in the top viewport -> 28/37 inside a frame whose content origin is at 102/53.
    expect(seen).toEqual([[28, 37]])
  })

  it('falls back to the iframe when its contentDocument is unreadable (cross-origin/sandboxed)', () => {
    const frame = fakeFrame({ left: 0, top: 0, width: 100, height: 100 }, null)
    expect(resolveElementAtPoint(10, 10, fakeDoc(() => frame))).toBe(frame)
  })

  it('falls back to the iframe when the frame accessors throw', () => {
    const frame = {
      tagName: 'IFRAME',
      get contentDocument(): Document | null {
        throw new Error('SecurityError')
      },
      getBoundingClientRect: () => fakeRect(0, 0),
      clientLeft: 0,
      clientTop: 0,
    } as unknown as Element
    expect(resolveElementAtPoint(5, 5, fakeDoc(() => frame))).toBe(frame)
  })

  it('walks two nested same-origin frames', () => {
    const deep = { tagName: 'CANVAS', nodeType: 1 } as unknown as Element
    const deepSeen: Array<[number, number]> = []
    const deepDoc = fakeDoc((x, y) => {
      deepSeen.push([x, y])
      return deep
    })
    const middleFrame = fakeFrame({ left: 10, top: 20, width: 300, height: 200 }, deepDoc)
    const middleDoc = fakeDoc(() => middleFrame)
    const outerFrame = fakeFrame({ left: 100, top: 40, width: 500, height: 400 }, middleDoc)
    const topDoc = fakeDoc(() => outerFrame)

    expect(resolveElementAtPoint(150, 100, topDoc)).toBe(deep)
    // 150/100 -> 50/60 in the middle frame -> 40/40 in the deepest frame.
    expect(deepSeen).toEqual([[40, 40]])
  })

  it('gives up with null when frames nest past the depth cap', () => {
    const frames: Element[] = []
    let doc: Document | null = null
    for (let level = 0; level < 6; level += 1) {
      const current = fakeFrame({ left: 0, top: 0, width: 100, height: 100 }, doc)
      frames.push(current)
      doc = fakeDoc(() => current)
    }
    expect(resolveElementAtPoint(1, 1, doc)).toBeNull()
  })
})

describe('documentFrameOffset', () => {
  it('is zero for top-document elements', () => {
    document.body.innerHTML = '<p id="a">a</p>'
    expect(documentFrameOffset(document.querySelector('#a') as Element)).toEqual({ x: 0, y: 0 })
  })

  it('accumulates nested frame rects and borders', () => {
    const outerFrame = fakeFrame({ left: 100, top: 40, width: 500, height: 400 }, null, 2, 2)
    const innerFrame = fakeFrame({ left: 10, top: 20, width: 300, height: 200 }, null, 1, 1, { frameElement: outerFrame })

    const deepElement = { ownerDocument: { defaultView: { frameElement: innerFrame } } } as unknown as Element
    // inner frame origin 10+1/20+1 plus outer origin 100+2/40+2.
    expect(documentFrameOffset(deepElement)).toEqual({ x: 113, y: 63 })
  })

  it('stops safely at an unreadable frame instead of throwing', () => {
    const frame = {
      get contentWindow(): never {
        throw new Error('SecurityError')
      },
      getBoundingClientRect: () => fakeRect(0, 0),
      clientLeft: 0,
      clientTop: 0,
    }
    const element = { ownerDocument: { defaultView: { frameElement: frame } } } as unknown as Element
    expect(() => documentFrameOffset(element)).not.toThrow()
    expect(documentFrameOffset(element)).toEqual({ x: 0, y: 0 })
  })
})
