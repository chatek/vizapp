import { describe, expect, it } from 'vitest'
import { PINNED_SHARE_POLICY, parseShareRef, planShare } from '../../electron/main/people/share-frame'
import { ROOM_LIMITS } from '../../electron/main/people/rooms-contract'

// S4 gate: prompt-bearing frames require sig2 (absent in the pinned SDK), so a
// prompt share is refused with a typed code; a show-reference share ships as a
// plain frame carrying the pointer tag. Never silently strip a prompt.

const SIG2 = { sig2: true } as const
const bytes = (n: number): string => 'p'.repeat(n)

describe('planShare — the sig2 gate', () => {
  it('refuses any prompt without sig2, even one byte', () => {
    expect(planShare({ prompt: 'x' }, PINNED_SHARE_POLICY, 'alice')).toEqual({ ok: false, refusal: 'prompt_requires_sig2' })
    expect(planShare({ prompt: bytes(8192) }, PINNED_SHARE_POLICY, 'alice')).toEqual({ ok: false, refusal: 'prompt_requires_sig2' })
  })

  it('accepts a prompt at exactly 8192 bytes when sig2 exists and preserves it verbatim', () => {
    const prompt = bytes(ROOM_LIMITS.promptMaxBytes)
    const result = planShare({ prompt }, SIG2, 'alice')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.plan.hasPrompt).toBe(true)
    expect(result.plan.promptBytes).toBe(8192)
    expect(result.plan.annotation?.prompt).toBe(prompt)
    expect(result.plan.annotation?.provenance).toEqual({ agent: 'vizmaster', owner: 'alice', verified: false })
  })

  it('refuses a prompt over 8192 bytes when sig2 exists', () => {
    expect(planShare({ prompt: bytes(8193) }, SIG2, 'alice')).toEqual({ ok: false, refusal: 'prompt_too_large' })
  })

  it('refuses a serialized annotation over 16384 bytes', () => {
    const result = planShare(
      { prompt: bytes(8192), outputRef: `vizshow:${'z'.repeat(8100)}` },
      SIG2,
      'alice',
    )
    expect(result).toEqual({ ok: false, refusal: 'annotation_too_large' })
  })
})

describe('planShare — show-reference shares (no sig2)', () => {
  it('ships a plain frame plan with no annotation and the pointer tag', () => {
    const result = planShare({ registryId: '01M5KWV60WXJS93067E7MYVZ7P' }, PINNED_SHARE_POLICY, 'alice')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.plan.annotation).toBeUndefined()
    expect(result.plan.hasPrompt).toBe(false)
    expect(result.plan.tags).toEqual({
      '+arc.tikoly.com/tip': 'share',
      '+arc.tikoly.com/ref': '01M5KWV60WXJS93067E7MYVZ7P',
    })
  })

  it('keeps the default tip tag when no registry id is present', () => {
    const result = planShare({}, PINNED_SHARE_POLICY, 'alice')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.plan.tags).toEqual({ '+arc.tikoly.com/tip': 'share' })
  })

  it('validates the registry id shape', () => {
    expect(planShare({ registryId: 'bad id!' }, PINNED_SHARE_POLICY, 'alice')).toEqual({ ok: false, refusal: 'registry_id_invalid' })
    expect(planShare({ registryId: 'a'.repeat(161) }, PINNED_SHARE_POLICY, 'alice')).toEqual({ ok: false, refusal: 'registry_id_invalid' })
  })
})

describe('parseShareRef', () => {
  it('parses scheme-prefixed refs and defaults bare refs to vizshow', () => {
    expect(parseShareRef('build:abc')).toEqual({ scheme: 'build', id: 'abc' })
    expect(parseShareRef('01M5KWV60WXJS93067E7MYVZ7P')).toEqual({ scheme: 'vizshow', id: '01M5KWV60WXJS93067E7MYVZ7P' })
  })
})
