// @vitest-environment jsdom
/// <reference types="vite/client" />

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RoomStreamRow } from '../../src/components/transcript/messages'
import type { TranscriptMessage } from '../../src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const message = (over: Partial<TranscriptMessage> = {}): TranscriptMessage => ({
  id: 'room-1',
  role: 'system',
  kind: 'vclaw_room',
  room: { roomId: 'vcc-viz', from: 'alice', kind: 'human', seq: 44 },
  parts: [{ type: 'text', text: 'unit circle — shared with you' }],
  ...over,
})

describe('received share card (S4)', () => {
  const shareMsg = (over: Partial<NonNullable<TranscriptMessage['room']>> = {}, shareOver: Partial<NonNullable<NonNullable<TranscriptMessage['room']>['share']>> = {}): TranscriptMessage => message({
    room: {
      roomId: 'vcc-viz', from: 'alice', kind: 'human', seq: 44,
      frameVerified: true, annotationVerified: false,
      share: { hasPrompt: true, promptBytes: 12, registryId: '01M5', outputRef: 'vizshow:01M5', hasSig2: false, ...shareOver },
      ...over,
    },
  })

  it('splits the verdicts and reads "prompt unsigned" for an unsigned annotation', () => {
    act(() => root.render(<RoomStreamRow message={shareMsg()} />))
    const card = container.querySelector('[data-share-card]')
    expect(card).not.toBeNull()
    expect(card?.textContent).toContain('sender verified')
    expect(card?.textContent).toContain('prompt unsigned')
    expect(card?.textContent).toContain('prompt · 12 B')
    expect(card?.textContent).toContain('01M5')
  })

  it('reads "prompt signed" only for a verified annotation and "show reference" without a prompt', () => {
    act(() => root.render(<RoomStreamRow message={shareMsg({ annotationVerified: true }, { hasPrompt: false, promptBytes: 0 })} />))
    const card = container.querySelector('[data-share-card]')
    expect(card?.textContent).toContain('sender verified')
    expect(card?.textContent).not.toContain('prompt unsigned')
    expect(card?.textContent).toContain('show reference')
  })

  it('requires an explicit click; nothing fires on mount', () => {
    const calls: string[] = []
    act(() => root.render(<RoomStreamRow message={shareMsg()} onAction={(a) => calls.push(a)} />))
    expect(calls).toEqual([])
    const compile = container.querySelector('[data-action="compile"]')
    const open = container.querySelector('[data-action="open"]')
    act(() => { (compile as HTMLButtonElement).click() })
    act(() => { (open as HTMLButtonElement).click() })
    expect(calls).toEqual(['compile', 'open'])
  })

  it('disables both actions without an output ref, with the ruled title', () => {
    act(() => root.render(<RoomStreamRow message={shareMsg({}, { outputRef: undefined })} />))
    for (const action of ['compile', 'open']) {
      const button = container.querySelector(`[data-action="${action}"]`) as HTMLButtonElement
      expect(button.disabled).toBe(true)
      expect(button.getAttribute('title')).toBe('open a show first')
    }
  })
})

describe('RoomStreamRow', () => {
  it('renders room, sender, kind and seq around the text', () => {
    act(() => root.render(<RoomStreamRow message={message()} />))
    const note = container.querySelector('.message--room-stream')
    expect(note).not.toBeNull()
    expect(note?.getAttribute('aria-label')).toBe('#vcc-viz @alice human')
    expect(note?.textContent).toContain('#vcc-viz')
    expect(note?.textContent).toContain('@alice')
    expect(note?.textContent).toContain('(human)')
    expect(note?.textContent).toContain('#44')
    expect(note?.textContent).toContain('unit circle — shared with you')
  })

  it('degrades an unknown sender and kind without fabricating identity', () => {
    act(() => root.render(<RoomStreamRow message={message({ room: {}, parts: [{ type: 'text', text: 'x' }] })} />))
    const note = container.querySelector('.message--room-stream')
    expect(note?.textContent).toContain('unknown sender')
    expect(note?.textContent).toContain('(peer)')
  })
})
