// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VclawPanel } from '../../src/components/inspector/VclawPanel'
import type { VclawChannelEntry, VclawChannelPayload } from '../../src/lib/vclaw-channel'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const entry = (id: string, payload: VclawChannelPayload): VclawChannelEntry => ({ ...payload, id, ts: 1_786_000_000_000 })

let container: HTMLDivElement
let root: Root

const $ = (selector: string): HTMLElement[] => [...container.querySelectorAll<HTMLElement>(selector)]

type PanelOptions = { busy?: boolean; disabledReason?: string }

const render = async (entries: VclawChannelEntry[], options: PanelOptions = {}, onRunCommand = vi.fn()) => {
  const { busy = false, disabledReason } = options
  await act(async () => {
    root.render(<VclawPanel entries={entries} busy={busy} disabledReason={disabledReason} onRunCommand={onRunCommand} />)
  })
  await act(async () => {})
  return onRunCommand
}

const textarea = (): HTMLTextAreaElement => {
  const element = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="VClaw command"]')
  if (!element) throw new Error('VClaw command textarea not found')
  return element
}

const sendButton = (): HTMLButtonElement => {
  const element = container.querySelector<HTMLButtonElement>('button[aria-label="Send VClaw command"]')
  if (!element) throw new Error('VClaw send button not found')
  return element
}

/** Drive the controlled textarea the way a user typing does: native setter + input event. */
const type = async (value: string) => {
  const element = textarea()
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  if (!setter) throw new Error('textarea value setter unavailable')
  await act(async () => {
    setter.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const pressKey = async (key: string, shiftKey = false) => {
  await act(async () => {
    textarea().dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }))
  })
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

    const expected = ['/vclaw status', '/vclaw who', '/vclaw doctor', '/vclaw signin --wait 600000']
    for (const [index, command] of expected.entries()) {
      await act(async () => {
        buttons[index].click()
      })
      expect(onRunCommand, `dispatch for button "${buttons[index].textContent}"`).toHaveBeenLastCalledWith(command)
    }
    expect(onRunCommand).toHaveBeenCalledTimes(4)
  })

  it('keeps the quick verbs available while the channel is busy', async () => {
    const onRunCommand = await render([], { busy: true })

    const buttons = $('.inspector-vclaw__action') as HTMLButtonElement[]
    expect(buttons.every((button) => !button.disabled)).toBe(true)

    await act(async () => {
      buttons[0].click()
    })
    expect(onRunCommand).toHaveBeenCalledWith('/vclaw status')
  })
})

describe('VclawPanel channel log', () => {
  it('renders command, notice and output entries in array order with their classes and chips', async () => {
    const entries = [
      entry('one', { kind: 'command', text: '/vclaw status' }),
      entry('two', { kind: 'notice', text: 'fabric unreachable', tone: 'error' }),
      entry('three', { kind: 'output', verb: 'status', ok: true, text: 'identity: ok\nsession: live' }),
      entry('four', { kind: 'output', verb: 'doctor', ok: false, text: 'doctor found 2 problems' }),
    ]
    await render(entries)

    const rows = $('.inspector-vclaw__row')
    expect(rows).toHaveLength(4)
    expect(rows.map((row) => row.className)).toEqual([
      'inspector-vclaw__row inspector-vclaw__row--command',
      'inspector-vclaw__row inspector-vclaw__row--notice',
      'inspector-vclaw__row inspector-vclaw__row--output',
      'inspector-vclaw__row inspector-vclaw__row--output',
    ])

    expect(rows[0].querySelector('.inspector-vclaw__command')?.textContent).toBe('> /vclaw status')

    const notice = rows[1].querySelector('.inspector-vclaw__notice')
    expect(notice?.textContent).toBe('fabric unreachable')
    expect(notice?.classList.contains('inspector-vclaw__notice--error')).toBe(true)

    expect(rows[2].querySelector('.inspector-vclaw__verb')?.textContent).toBe('/status')
    const okChip = rows[2].querySelector('.inspector-vclaw__chip')
    expect(okChip?.textContent).toBe('ok')
    expect(okChip?.classList.contains('inspector-vclaw__chip--ok')).toBe(true)
    const body = rows[2].querySelector('.inspector-vclaw__body')?.textContent ?? ''
    expect(body).toBe('identity: ok\nsession: live')
    expect(body).toContain('\n')

    expect(rows[3].querySelector('.inspector-vclaw__chip')?.textContent).toBe('failed')
    expect(rows[3].querySelector('.inspector-vclaw__chip--failed')).not.toBeNull()
    expect(rows[3].querySelector('.inspector-vclaw__body')?.textContent).toBe('doctor found 2 problems')

    expect($('.inspector-vclaw__empty')).toHaveLength(0)
  })

  it('tints info notices and leaves untinted notices plain', async () => {
    await render([
      entry('info', { kind: 'notice', text: 'sync complete', tone: 'info' }),
      entry('plain', { kind: 'notice', text: 'heads up' }),
    ])

    const notices = $('.inspector-vclaw__notice')
    expect(notices[0].classList.contains('inspector-vclaw__notice--info')).toBe(true)
    expect(notices[1].className).toBe('inspector-vclaw__notice')
  })

  it('shows the empty-state copy when the channel has no entries', async () => {
    await render([])

    expect($('.inspector-vclaw__row')).toHaveLength(0)
    expect(container.querySelector('.inspector-vclaw__empty')?.textContent).toBe('No /vclaw output in this channel yet. Type a command below.')
  })
})

describe('VclawPanel composer', () => {
  it('sends a bare verb as /vclaw <verb> via the button and clears the draft', async () => {
    const onRunCommand = await render([])

    expect(sendButton().disabled).toBe(true)
    await type('status')
    expect(sendButton().disabled).toBe(false)

    await act(async () => {
      sendButton().click()
    })

    expect(onRunCommand).toHaveBeenCalledTimes(1)
    expect(onRunCommand).toHaveBeenCalledWith('/vclaw status')
    expect(textarea().value).toBe('')
    expect(sendButton().disabled).toBe(true)
  })

  it('dispatches on Enter and clears the draft', async () => {
    const onRunCommand = await render([])

    await type('who')
    await pressKey('Enter')

    expect(onRunCommand).toHaveBeenCalledTimes(1)
    expect(onRunCommand).toHaveBeenCalledWith('/vclaw who')
    expect(textarea().value).toBe('')
  })

  it('preserves draft text with a newline on Shift+Enter without dispatching', async () => {
    const onRunCommand = await render([])

    await type('doctor')
    await pressKey('Enter', true)

    expect(onRunCommand).not.toHaveBeenCalled()
    expect(textarea().value).toBe('doctor\n')
    expect(textarea().value).not.toBe('')
  })

  it('dispatches a typed signin with the loopback listener window', async () => {
    const onRunCommand = await render([])

    await type('signin')
    await pressKey('Enter')

    expect(onRunCommand).toHaveBeenCalledTimes(1)
    expect(onRunCommand).toHaveBeenCalledWith('/vclaw signin --wait 600000')
  })

  it('dispatches an already-slashed non-vclaw command unchanged on Enter', async () => {
    const onRunCommand = await render([])

    await type('/help')
    await pressKey('Enter')

    expect(onRunCommand).toHaveBeenCalledTimes(1)
    expect(onRunCommand).toHaveBeenCalledWith('/help')
    expect(textarea().value).toBe('')
  })

  it('ignores empty and whitespace-only drafts on Enter and click', async () => {
    const onRunCommand = await render([])

    await pressKey('Enter')
    await type('   ')
    await pressKey('Enter')
    await act(async () => {
      sendButton().click()
    })

    expect(onRunCommand).not.toHaveBeenCalled()
    expect(textarea().value).toBe('   ')
  })

  it('disables the textarea and send button and shows the disabled reason', async () => {
    const onRunCommand = await render([], { disabledReason: 'OMP runtime unavailable in this workspace.' })

    expect(textarea().disabled).toBe(true)
    expect(sendButton().disabled).toBe(true)
    expect(container.querySelector('.inspector-vclaw__hint')?.textContent).toBe('OMP runtime unavailable in this workspace.')

    await pressKey('Enter')
    await act(async () => {
      sendButton().click()
    })
    expect(onRunCommand).not.toHaveBeenCalled()
  })

  it('disables send while busy but keeps the textarea editable and the draft intact', async () => {
    const onRunCommand = await render([], { busy: true })

    expect(textarea().disabled).toBe(false)
    expect(sendButton().disabled).toBe(true)
    expect(sendButton().getAttribute('aria-busy')).toBe('true')

    await type('status')
    expect(textarea().disabled).toBe(false)
    expect(textarea().value).toBe('status')
    expect(sendButton().disabled).toBe(true)
    await pressKey('Enter')
    expect(onRunCommand).not.toHaveBeenCalled()
    expect(textarea().value).toBe('status')
  })
})
