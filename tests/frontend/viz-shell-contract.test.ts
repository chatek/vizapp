import { describe, expect, it } from 'vitest'
import { cardsFromLocalShelf, parseLocalShelfState, serializeLocalShelfState } from '../../src/lib/viz-shell'

describe('local Viz shell contract', () => {
  it('defaults the local shelf state to local builds', () => {
    expect(parseLocalShelfState('').source).toBe('local')
    expect(parseLocalShelfState('?source=public').source).toBe('public')
    expect(serializeLocalShelfState(parseLocalShelfState(''))).toBe('')
  })

  it('maps local builds and registry links into the shared card shape', () => {
    const cards = cardsFromLocalShelf({
      builds: [
        { id: 'local-a', prompt: 'Local A', createdAt: '2026-01-01T00:00:00.000Z', intent: { kind: 'elucim' } },
        { id: 'published-b', prompt: 'Published B' },
      ],
      links: [{ buildId: 'published-b', ulid: 'ULID-B', status: 'published' }],
    })
    expect(cards).toEqual([
      {
        id: 'local-a',
        title: 'Local A',
        subtitle: 'local-a',
        kind: 'elucim',
        source: 'local',
        status: 'local',
        href: '/local-a/',
        updatedAt: '2026-01-01T00:00:00.000Z',
        searchText: 'local a local-a elucim local',
      },
      {
        id: 'published-b',
        title: 'Published B',
        subtitle: 'published-b',
        kind: 'unknown',
        source: 'published',
        status: 'published',
        href: '/published-b/',
        searchText: 'published b published-b ulid-b unknown published',
      },
    ])
  })
})
