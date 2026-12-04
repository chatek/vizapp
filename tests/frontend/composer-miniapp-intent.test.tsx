// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer } from '../../src/components/Composer'
import { MINIAPP_ROUTING_BEGIN } from '../../src/lib/miniapp-intent'
import type { PromptDeliveryIntent, PromptImage } from '@/types/api'

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('composer mini-app routing', () => {
  let root: Root
  let container: HTMLDivElement
  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  async function submit(text: string) {
    const onSend = vi.fn<(prompt: string, images: PromptImage[], intent: PromptDeliveryIntent) => Promise<void>>(async () => undefined)
    act(() => root.render(<Composer
      busy={false}
      submitting={false}
      loading={false}
      disabled={false}
      model="auto"
      effort="medium"
      modelsByProvider={new Map()}
      providers={[]}
      reasoningLevels={['medium']}
      fast={false}
      fastSupported={false}
      fastAvailable={false}
      imageInputSupported
      messageEnterAction="queue"
      skills={[]}
      onModelChange={() => undefined}
      onEffortChange={() => undefined}
      onFastChange={() => undefined}
      onSend={onSend}
      onStop={() => undefined}
    />))
    await act(async () => {
      const textarea = container.querySelector('textarea') as HTMLTextAreaElement
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      setter?.call(textarea, text)
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      ;(container.querySelector('button[aria-label="Send message"]') as HTMLButtonElement).click()
      await Promise.resolve()
    })
    return onSend
  }

  it('appends the viz-math routing block to a VizShow prompt', async () => {
    const onSend = await submit('Make a VizShow about fractions for grade 4')
    expect(onSend).toHaveBeenCalledTimes(1)
    const prompt = onSend.mock.calls[0]?.[0]
    expect(prompt).toContain('Make a VizShow about fractions for grade 4')
    expect(prompt).toContain(MINIAPP_ROUTING_BEGIN)
    expect(prompt).toContain('buildVizShow')
  })

  it('leaves an unrelated prompt unchanged', async () => {
    const onSend = await submit('Explain recursion')
    expect(onSend).toHaveBeenCalledWith('Explain recursion', [], 'queue')
  })
})
