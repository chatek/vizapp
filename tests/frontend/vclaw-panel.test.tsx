// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VclawPanel } from '../../src/components/inspector/VclawPanel'
import type { TranscriptMessage } from '../../src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const cmd = (id: string, verb: string, ok: boolean, text: string): TranscriptMessage => ({
  id,
  role: 'system',
  kind: 'vclaw_cmd',
  command: { verb, ok },
  parts: [{ type: 'text', text }],
})

let container: HTMLDivElement
let root: Root

const $ = (selector: string): HTMLElement[] => [...container.querySelectorAll<HTMLElement>(selector)]

const render = async (messages: TranscriptMessage[], onRunCommand = vi.fn()) => {
  await act(async () => { root.render(<VclawPanel messages={messages} onRunCommand={onRunCommand}/>) })
  await act(async () => {})
  return onRunCommand
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

describe('VclawPanel quick commands', () => {
  it('renders the four verbs and dispatches each exact /vclaw command', async () => {
    const onRunCommand = await render([])

    const buttons = $('.inspector-vclaw__action') as HTMLButtonElement[]
    expect(buttons.map((button) => button.textContent)).toEqual(['Status', 'Who', 'Doctor', 'Sign in'])

    const expected = ['/vclaw status', '/vclaw who', '/vclaw doctor', '/vclaw signin']
    for (const [index, command] of expected.entries()) {
      await act(async () => { buttons[index].click() })
      expect(onRunCommand, `dispatch for button "${buttons[index].textContent}"`).toHaveBeenLastCalledWith(command)
    }
    expect(onRunCommand).toHaveBeenCalledTimes(4)
  })
})

describe('VclawPanel recent output', () => {
  it('lists vclaw_cmd rows newest first with ok/failed chips and preserved newlines', async () => {
    // Array order is oldest → newest, the same order the transcript reducer keeps.
    await render([
      cmd('older', 'status', true, 'identity: ok\nsession: live'),
      cmd('newer', 'doctor', false, 'doctor found 2 problems:\n- missing NATS token'),
    ])

    const rows = $('.inspector-vclaw__row')
    expect(rows).toHaveLength(2)

    const verbs = rows.map((row) => row.querySelector('.inspector-vclaw__verb')?.textContent)
    expect(verbs).toEqual(['/doctor', '/status'])

    const chips = rows.map((row) => row.querySelector('.inspector-vclaw__chip')?.textContent)
    expect(chips).toEqual(['failed', 'ok'])
    expect(rows[0].querySelector('.inspector-vclaw__chip--failed')).not.toBeNull()
    expect(rows[1].querySelector('.inspector-vclaw__chip--ok')).not.toBeNull()

    const body = rows[0].querySelector('.inspector-vclaw__body')?.textContent ?? ''
    expect(body).toBe('doctor found 2 problems:\n- missing NATS token')
    expect(body).toContain('\n')

    expect($('.inspector-vclaw__empty')).toHaveLength(0)
  })

  it('shows the empty-state copy when there is no /vclaw output', async () => {
    await render([])

    expect($('.inspector-vclaw__row')).toHaveLength(0)
    expect(container.querySelector('.inspector-vclaw__empty')?.textContent).toBe(
      'No /vclaw output in this session yet. Run a command above or type /vclaw in the composer.',
    )
  })
})
