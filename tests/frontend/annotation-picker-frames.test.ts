// @vitest-environment jsdom

import { describe, expect, it } from 'vitest'
import { documentFrameOffset, resolveElementAtPoint } from '../../src/lib/annotation-picker'

// jsdom has no layout and no Document.elementFromPoint, so the frame walk is exercised
// through its pure core with hand-built rect stubs instead of a laid-out fixture.
// Each fake carries only the fields the helpers actually read:
//   document: elementFromPoint
//   frame:    tagName, contentDocument, contentWindow, getBoundingClientRect, clientLeft, clientTop
//   element:  tagName, ownerDocument.defaultView.frameElement (for the offset walk)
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
  it('returns the top-document element hit at the point, unmodified', () => {
    const button = { tagName: 'BUTTON', nodeType: 1 } as unknown as Element
    const seen: Array<[number, number]> = []
    const doc = fakeDoc((x, y) => {
      seen.push([x, y])
      return button
    })

    expect(resolveElementAtPoint(31, 47, doc)).toBe(button)
    expect(seen).toEqual([[31, 47]])
  })

  it('descends into a same-origin iframe, translating the point by the frame rect and border', () => {
    const button = { tagName: 'BUTTON', nodeType: 1 } as unknown as Element
    const seen: Array<[number, number]> = []
    const innerDoc = fakeDoc((x, y) => {
      seen.push([x, y])
      return button
    })
    // Content origin of the frame: rect (240,120) plus border (3,5) -> (243,125).
    const frame = fakeFrame({ left: 240, top: 120, width: 600, height: 400 }, innerDoc, 3, 5)
    const doc = fakeDoc(() => frame)

    expect(resolveElementAtPoint(300, 200, doc)).toBe(button)
    // 300/200 in the top viewport -> 57/75 in the iframe's own coordinate space.
    expect(seen).toEqual([[57, 75]])
  })

  it('returns the iframe itself when its contentDocument is null (cross-origin/sandboxed)', () => {
    const frame = fakeFrame({ left: 0, top: 0, width: 100, height: 100 }, null)
    expect(resolveElementAtPoint(10, 10, fakeDoc(() => frame))).toBe(frame)
  })

  it('returns the iframe itself when the contentDocument accessor throws', () => {
    const frame = {
      tagName: 'IFRAME',
      get contentDocument(): Document | null {
        throw new Error('SecurityError')
      },
      contentWindow: null,
      getBoundingClientRect: () => fakeRect(0, 0),
      clientLeft: 0,
      clientTop: 0,
    } as unknown as Element

    expect(() => resolveElementAtPoint(5, 5, fakeDoc(() => frame))).not.toThrow()
    expect(resolveElementAtPoint(5, 5, fakeDoc(() => frame))).toBe(frame)
  })

  it('resolves to the innermost element across two nested same-origin frames', () => {
    const deep = { tagName: 'CANVAS', nodeType: 1 } as unknown as Element
    const deepSeen: Array<[number, number]> = []
    const deepDoc = fakeDoc((x, y) => {
      deepSeen.push([x, y])
      return deep
    })
    const middleSeen: Array<[number, number]> = []
    const middleFrame = fakeFrame({ left: 10, top: 20, width: 300, height: 200 }, deepDoc)
    const middleDoc = fakeDoc((x, y) => {
      middleSeen.push([x, y])
      return middleFrame
    })
    const outerFrame = fakeFrame({ left: 100, top: 40, width: 500, height: 400 }, middleDoc)
    const topDoc = fakeDoc(() => outerFrame)

    expect(resolveElementAtPoint(150, 100, topDoc)).toBe(deep)
    // 150/100 -> 50/60 in the middle frame -> 40/40 in the deepest frame.
    expect(middleSeen).toEqual([[50, 60]])
    expect(deepSeen).toEqual([[40, 40]])
  })

  it('returns null when nothing is hit or the document cannot hit-test', () => {
    expect(resolveElementAtPoint(0, 0, fakeDoc(() => null))).toBeNull()
    expect(resolveElementAtPoint(0, 0, {} as Document)).toBeNull()
    expect(resolveElementAtPoint(0, 0, null)).toBeNull()
    expect(resolveElementAtPoint(0, 0, undefined)).toBeNull()
  })

  it('gives up with null when frames nest past the depth cap', () => {
    let doc: Document | null = null
    for (let level = 0; level < 6; level += 1) {
      const frame = fakeFrame({ left: 0, top: 0, width: 100, height: 100 }, doc)
      doc = fakeDoc(() => frame)
    }
    expect(resolveElementAtPoint(1, 1, doc)).toBeNull()
  })
})

describe('documentFrameOffset', () => {
  it('is zero for top-document elements', () => {
    document.body.innerHTML = '<p id="top-doc-el">a</p>'
    expect(documentFrameOffset(document.querySelector('#top-doc-el') as Element)).toEqual({ x: 0, y: 0 })
  })

  it('accumulates the frame rect and border across one nested frame', () => {
    const frame = fakeFrame({ left: 100, top: 50, width: 400, height: 300 }, null, 2, 3)
    const element = { ownerDocument: { defaultView: { frameElement: frame } } } as unknown as Element

    // Frame content origin: 100+2 / 50+3.
    expect(documentFrameOffset(element)).toEqual({ x: 102, y: 53 })
  })

  it('accumulates frame rects and borders across two nested frames', () => {
    const outerFrame = fakeFrame({ left: 200, top: 80, width: 500, height: 400 }, null, 3, 4)
    const innerFrame = fakeFrame({ left: 30, top: 15, width: 300, height: 200 }, null, 1, 2, { frameElement: outerFrame })
    const deepElement = { ownerDocument: { defaultView: { frameElement: innerFrame } } } as unknown as Element

    // Inner origin 30+1 / 15+2 plus outer origin 200+3 / 80+4.
    expect(documentFrameOffset(deepElement)).toEqual({ x: 234, y: 101 })
  })

  it('stops safely at a throwing frameElement accessor instead of throwing', () => {
    const view = {
      get frameElement(): Element | null {
        throw new Error('SecurityError')
      },
    }
    const element = { ownerDocument: { defaultView: view } } as unknown as Element

    expect(() => documentFrameOffset(element)).not.toThrow()
    expect(documentFrameOffset(element)).toEqual({ x: 0, y: 0 })
  })
})
