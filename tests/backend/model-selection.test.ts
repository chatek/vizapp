import { describe, expect, it } from 'vitest'
import { rankedModelMatches, resolveModel, resolveReasoning } from '../../electron/main/model-selection'
import type { PrimeModelDescriptor, PrimeThinkingLevel } from '../../src/types/api'

function model(overrides: Partial<PrimeModelDescriptor> & Pick<PrimeModelDescriptor, 'key' | 'provider' | 'id' | 'name'>): PrimeModelDescriptor {
  return {
    reasoning: true,
    input: ['text'],
    contextWindow: 128_000,
    maxTokens: 8_192,
    availableThinkingLevels: ['off', 'low', 'high'],
    fastModeSupported: false,
    available: true,
    ...overrides,
  }
}

const CATALOG: PrimeModelDescriptor[] = [
  model({ key: 'glm-4.5', provider: 'zai', id: 'glm-4.5', name: 'GLM 4.5' }),
  model({ key: 'glm-4.6', provider: 'zai', id: 'glm-4.6', name: 'GLM 4.6' }),
  model({ key: 'glm-4.5-air', provider: 'zai', id: 'glm-4.5-air', name: 'GLM 4.5 Air' }),
  model({ key: 'claude-sonnet-4-5', provider: 'anthropic', id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' }),
]

const resolve = (query: string, models = CATALOG) => resolveModel(query, models)

describe('spoken-number normalization', () => {
  it('maps "four point five" to 4.5 via token substitution', () => {
    expect(resolve('glm four point five').key).toBe('glm-4.5')
  })

  it('maps "four five" to 4 5 within the field', () => {
    expect(resolve('glm four five air').key).toBe('glm-4.5-air')
  })

  it('resolves "four" alone to the exact field match', () => {
    // 'glm 4' contains '4'; the containing-field match favors the shortest-distance entry.
    const matches = rankedModelMatches('glm four', CATALOG)
    expect(matches[0]!.key).toMatch(/^glm-4/)
    expect(matches.map((m) => m.key)).toContain('glm-4.5')
  })

  it('normalizes only whole digit words, not substrings', () => {
    // "fourier" is not a number word; nothing in the catalog matches it.
    expect(rankedModelMatches('fourier', CATALOG)).toEqual([])
  })
})

describe('fuzzy scoring', () => {
  it('exact id wins over partial matches', () => {
    expect(resolve('glm-4.6').key).toBe('glm-4.6')
  })

  it('partial "glm" ranks a best-match glm entry first and never a non-glm one', () => {
    const matches = rankedModelMatches('glm', CATALOG)
    expect(matches.length).toBeGreaterThan(0)
    expect(matches.every((m) => m.provider === 'zai')).toBe(true)
    // exact-field-match scores beat token-overlap scores
    expect(matches[0]!.name.startsWith('GLM')).toBe(true)
  })

  it('prefers full token overlap over a single token', () => {
    const matches = rankedModelMatches('glm air', CATALOG)
    expect(matches[0]!.key).toBe('glm-4.5-air')
  })
})

describe('deterministic tie-break', () => {
  const tied: PrimeModelDescriptor[] = [
    model({ key: 'beta-1', provider: 'p', id: 'beta-1', name: 'Zeta' }),
    model({ key: 'alpha-1', provider: 'p', id: 'alpha-1', name: 'Zeta' }),
    model({ key: 'gamma-1', provider: 'p', id: 'gamma-1', name: 'Zeta' }),
  ]

  it('orders equal-scored entries stably by name then key', () => {
    for (let i = 0; i < 5; i++) {
      expect(rankedModelMatches('zeta', tied).map((m) => m.key)).toEqual(['alpha-1', 'beta-1', 'gamma-1'])
    }
    expect(resolve('zeta', tied).key).toBe('alpha-1')
  })
})

describe('non-match contract', () => {
  it('rankedModelMatches returns [] when nothing scores', () => {
    expect(rankedModelMatches('gpt-99', CATALOG)).toEqual([])
  })

  it('resolveModel throws a quoted-query error when nothing matches', () => {
    expect(() => resolve('gpt-99')).toThrowError('No available model from a visible provider matched “gpt-99”')
  })
})

describe('case/whitespace/punctuation insensitivity', () => {
  it('matches across case, extra whitespace and punctuation', () => {
    expect(resolve('  GLM  four point FIVE  ').key).toBe('glm-4.5')
    expect(resolve('Claude: Sonnet — 4.5').key).toBe('claude-sonnet-4-5')
  })
})

describe('resolveReasoning', () => {
  const ALL = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

  it('exact level passes through', () => {
    expect(resolveReasoning('high', ALL)).toBe('high')
  })

  it('synonyms map to nearest level', () => {
    expect(resolveReasoning('maximum', ALL)).toBe('max')
    expect(resolveReasoning('balanced', ALL)).toBe('medium')
    expect(resolveReasoning('light', ALL)).toBe('low')
    expect(resolveReasoning('no reasoning', ALL)).toBe('off')
  })

  it('unknown words default to medium', () => {
    expect(resolveReasoning('whatever', ALL)).toBe('medium')
  })

  it('ties resolve toward higher levels when the request is high-or-above', () => {
    expect(resolveReasoning('max', ['off', 'high'] as PrimeThinkingLevel[])).toBe('high')
  })

  it('ties resolve toward lower levels when the request is below medium', () => {
    expect(resolveReasoning('low', ['high', 'medium'] as PrimeThinkingLevel[])).toBe('medium')
  })

  it('throws when no levels are available', () => {
    expect(() => resolveReasoning('high', [])).toThrowError('The selected model does not expose any reasoning levels')
  })
})
