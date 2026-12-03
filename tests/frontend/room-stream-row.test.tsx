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
