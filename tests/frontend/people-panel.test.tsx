// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PeoplePanel } from '../../src/components/inspector/PeoplePanel'
import {
  publishConsentIntent,
  publishFabricRoster,
  subscribeConsentIntents,
  subscribeShareShowIntents,
  type FabricConsentIntent,
  type FabricRosterEntry,
} from '../../src/lib/events'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const entry = (overrides: Partial<FabricRosterEntry> = {}): FabricRosterEntry => ({
  nodeId: 'node-alice-0001',
  handle: 'alice',
  displayName: 'Alice',
  kind: 'human',
  online: true,
  lastSeenMs: Date.now(),
  consent: 'none',
  ...overrides,
})

let container: HTMLDivElement
let root: Root

const $ = (selector: string): HTMLElement[] => [...container.querySelectorAll<HTMLElement>(selector)]

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  publishFabricRoster([])
  vi.restoreAllMocks()
})

const render = () => {
  act(() => root.render(<PeoplePanel showId="show-ref-42"/>))
}

describe('people panel (fail-closed, F1 ruling)', () => {
  it('renders the banner + empty copy with zero CTAs when no roster ever arrives', () => {
    render()
    expect(container.textContent).toContain('Roster unavailable — connect /vclaw')
    expect(container.textContent).toContain('Local-only mode — connect /vclaw to see online peers.')
    expect($('button')).toHaveLength(0)
    expect($('.people-row')).toHaveLength(0)
  })

  it('renders the ruled CTA for each consent state', () => {
    render()
    act(() =>
      publishFabricRoster([
        entry({ nodeId: 'n-mutual', handle: 'mutual', consent: 'mutual' }),
        entry({ nodeId: 'n-out', handle: 'out', consent: 'pending_outgoing' }),
        entry({ nodeId: 'n-in', handle: 'in', consent: 'pending_incoming' }),
        entry({ nodeId: 'n-none', handle: 'none', consent: 'none' }),
        entry({ nodeId: 'n-blocked', handle: 'blocked', consent: 'blocked' }),
        entry({ nodeId: 'n-closed', handle: 'closed', consent: 'closed' }),
        entry({ nodeId: 'n-curated', handle: 'curated', consent: 'pending_curated' }),
      ]),
    )
    const rowFor = (handle: string) =>
      $('.people-row').find((row) => row.textContent?.includes(`@${handle}`))!
    expect(rowFor('mutual').textContent).toContain('Share Show')
    const requested = rowFor('out').querySelector('button')!
    expect(requested.textContent).toBe('Requested')
    expect(requested.disabled).toBe(true)
    expect(rowFor('in').textContent).toContain('Accept')
    expect(rowFor('none').textContent).toContain('Connect')
    const blocked = rowFor('blocked')
    expect(blocked.textContent).toContain('Blocked by this peer')
    expect(blocked.querySelector('button')).toBeNull()
    const closed = rowFor('closed')
    expect(closed.textContent).toContain('This node is not accepting requests')
    expect(closed.querySelector('button')).toBeNull()
    const request = rowFor('curated').querySelector('button')!
    expect(request.textContent).toBe('Request')
    expect(request.disabled).toBe(true)
  })

  it('dispatches the consent intent node_id-keyed on Connect / Accept / Request', () => {
    const intents: FabricConsentIntent[] = []
    const unsubscribe = subscribeConsentIntents((intent) => intents.push(intent))
    try {
      render()
      act(() =>
        publishFabricRoster([
          entry({ nodeId: 'n-connect', handle: 'conn', consent: 'none' }),
          entry({ nodeId: 'n-accept', handle: 'acc', consent: 'pending_incoming' }),
        ]),
      )
      act(() => {
        $('.people-row')
          .find((row) => row.textContent?.includes('@conn'))!
          .querySelector('button')!
          .click()
        $('.people-row')
          .find((row) => row.textContent?.includes('@acc'))!
          .querySelector('button')!
          .click()
      })
      expect(intents).toEqual([
        { peerId: 'n-connect', action: 'connect' },
        { peerId: 'n-accept', action: 'accept' },
      ])
    } finally {
      unsubscribe()
    }
  })

  it('share preview shows recipient + show reference; Send dispatches the typed intent exactly once', () => {
    const shareIntents = vi.fn()
    const unsubscribe = subscribeShareShowIntents(shareIntents)
    try {
      render()
      act(() => publishFabricRoster([entry({ nodeId: 'n-share', handle: 'sharer', consent: 'mutual' })]))
      act(() => {
        $('.people-cta').find((button) => button.textContent?.includes('Share Show'))!.click()
      })
      const preview = container.querySelector('.people-share-preview')!
      expect(preview.textContent).toContain('@sharer')
      expect(preview.textContent).toContain('show-ref-42')
      act(() => {
        $('.people-cta--primary')[0].click()
      })
      expect(shareIntents).toHaveBeenCalledTimes(1)
      expect(shareIntents).toHaveBeenCalledWith({ peerId: 'n-share', showId: 'show-ref-42' })
      expect(container.querySelector('.people-share-preview')).toBeNull()
      // Cancel path: preview closes without dispatching again.
      act(() => {
        $('.people-cta').find((button) => button.textContent?.includes('Share Show'))!.click()
      })
      const cancel = $('.people-share-preview__actions button').find((b) => b.textContent === 'Cancel')!
      act(() => cancel.click())
      expect(shareIntents).toHaveBeenCalledTimes(1)
      expect(container.querySelector('.people-share-preview')).toBeNull()
    } finally {
      unsubscribe()
    }
  })

  it('disables Share Show without a showId: no preview, no dispatch', () => {
    const shareIntents = vi.fn()
    const unsubscribe = subscribeShareShowIntents(shareIntents)
    try {
      act(() => root.render(<PeoplePanel/>))
      act(() => publishFabricRoster([entry({ nodeId: 'n-noshow', handle: 'noshow', consent: 'mutual' })]))
      const share = $('.people-cta').find((button) => button.textContent?.includes('Share Show'))! as HTMLButtonElement
      expect(share.disabled).toBe(true)
      expect(share.title).toBe('open a show first')
      act(() => share.click())
      expect(container.querySelector('.people-share-preview')).toBeNull()
      expect(shareIntents).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
    }
  })

  it('stale presence rows carry advisory last-seen copy, never offline', () => {
    render()
    act(() =>
      publishFabricRoster([
        entry({ nodeId: 'n-stale', handle: 'stale', online: false, lastSeenMs: Date.now() - 3_600_000, consent: 'none' }),
      ]),
    )
    const row = $('.people-row')[0]
    expect(row.textContent).toContain('last seen')
    expect(row.textContent).toMatch(/1h ago/)
    expect(row.textContent?.toLowerCase()).not.toContain('offline')
    expect($('.people-dot:not(.is-live)')).toHaveLength(1)
  })
})
