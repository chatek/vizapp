import { describe, expect, it } from 'vitest'
import {
  appendMiniappRoutingBlock,
  detectMiniappIntent,
  MINIAPP_ROUTING_BEGIN,
  MINIAPP_ROUTING_END,
} from '../../src/lib/miniapp-intent'

describe('detectMiniappIntent', () => {
  it.each([
    'Make a vizshow',
    'Create a VizShow',
    'Generate vizshow',
    'Build me a VIZSHOW',
    'make a vizshow of the unit circle',
    '  \n Make me a vizshow.',
    'Build vizshow: fractions',
  ])('routes a VizShow opening phrase: %s', (prompt) => {
    expect(detectMiniappIntent(prompt)).toBe('viz-math')
  })

  it.each([
    'Make a slide deck',
    'Create slides',
    'Generate me a presentation',
    'Build a Presentation.',
    'make a slide deck for chapter 4',
    '  Create  slides: photosynthesis',
  ])('routes a slide-deck opening phrase: %s', (prompt) => {
    expect(detectMiniappIntent(prompt)).toBe('viz-slidev')
  })

  it('gives VizShow precedence when the phrase names both', () => {
    expect(detectMiniappIntent('Make a vizshow slide deck')).toBe('viz-math')
    expect(detectMiniappIntent('Create a vizshow presentation')).toBe('viz-math')
  })

  it.each([
    'Can you make a vizshow?',
    'We should create a presentation later.',
    'Please build me a slide deck',
    'makeover of a vizshow',
    'make vizshows',
    'make presentations',
    'make a slide',
    '',
  ])('does not route a phrase that is not at the start: %s', (prompt) => {
    expect(detectMiniappIntent(prompt)).toBeNull()
  })
})

describe('appendMiniappRoutingBlock', () => {
  const vizMathBlock = [
    MINIAPP_ROUTING_BEGIN,
    'App: viz-math',
    'The user explicitly requested an interactive math/visual VizShow. Use the `buildVizShow` tool from the active project `.omp/tools/build-vizshow.ts`; do not build a slide deck; do not ask which app.',
    MINIAPP_ROUTING_END,
  ].join('\n')

  const vizSlidevBlock = [
    MINIAPP_ROUTING_BEGIN,
    'App: viz-slidev',
    'The user explicitly requested a slide deck. Use `viz_slidev_build` when available; otherwise read `MiniApp/viz-slidev/AGENTS.md` from the VizMaster repo and author `slides.md`. If neither is available, say the viz-slidev extension must be installed; do not substitute a VizShow; do not ask which app.',
    MINIAPP_ROUTING_END,
  ].join('\n')

  it('appends the exact VizShow routing block after an untouched prompt', () => {
    expect(appendMiniappRoutingBlock('Make a vizshow of tides', 'viz-math')).toBe(
      `Make a vizshow of tides\n\n${vizMathBlock}`,
    )
  })

  it('appends the exact slide-deck routing block after an untouched prompt', () => {
    expect(appendMiniappRoutingBlock('Create slides', 'viz-slidev')).toBe(
      `Create slides\n\n${vizSlidevBlock}`,
    )
  })

  it('returns the prompt unchanged without an intent or match', () => {
    expect(appendMiniappRoutingBlock('Explain recursion', null)).toBe('Explain recursion')
    expect(appendMiniappRoutingBlock('Explain recursion', detectMiniappIntent('Explain recursion'))).toBe(
      'Explain recursion',
    )
  })

  it('does not append a second block when one is already present', () => {
    const once = appendMiniappRoutingBlock('Make a vizshow', 'viz-math')
    expect(appendMiniappRoutingBlock(once, 'viz-math')).toBe(once)
    expect(once.split(MINIAPP_ROUTING_BEGIN)).toHaveLength(2)
  })
})
