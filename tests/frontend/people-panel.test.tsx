// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Inspector, type InspectorProps } from '../../src/components/Inspector'
import { PeoplePanel } from '../../src/components/inspector/PeoplePanel'
import {
  publishFabricRoster,
  subscribeConsentIntents,
  subscribeShareShowIntents,
  type FabricConsentIntent,
  type FabricRosterEntry,
} from '../../src/lib/events'
import type { InspectorTab, VclawInboxSnapshot } from '../../src/types/api'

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

const spool = (): VclawInboxSnapshot => ({
  state: 'live',
  identitySource: 'vclaw-legacy',
  spoolPath: '/home/you/.vclaw/inbox/tenant__abcd1234.jsonl',
  messages: [
    { kind: 'message', seq: 41, fromName: 'kev-agent', subject: 'Nightly digest', body: 'Three doors.', read: true },
    { kind: 'message', seq: 42, fromName: 'worker2', subject: 'Seam types landed', body: 'Both halves import it.' },
  ],
  lastSeq: 42,
  unread: 1,
  sessionOpen: true,
  observedAt: '2026-11-30T09:05:00Z',
})

let container: HTMLDivElement
let root: Root

const $ = (selector: string): HTMLElement[] => [...container.querySelectorAll<HTMLElement>(selector)]

function stubInbox(read: () => Promise<VclawInboxSnapshot>) {
  const onChanged = vi.fn(() => () => undefined)
  vi.stubGlobal('prime', { inbox: { read, onChanged } })
}

beforeEach(() => {
  window.localStorage.clear()
  stubInbox(() => Promise.resolve(spool()))
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  publishFabricRoster([])
  window.localStorage.clear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const renderPeople = async (props: { showId?: string | null } = { showId: 'show-ref-42' }) => {
  await act(async () => { root.render(<PeoplePanel {...props}/>) })
  await act(async () => {})
}

const inspectorProps = (activeTab: InspectorTab): InspectorProps => ({
  activeTab,
  onTabChange: vi.fn(),
  onClose: vi.fn(),
  messages: [],
  git: { files: [] } as unknown as InspectorProps['git'],
  automations: [],
  heartbeats: [],
  onOpenAutomation: vi.fn(),
  browserHome: 'https://example.com',
  browserAnnotations: {} as InspectorProps['browserAnnotations'],
  agentBrowserTabs: [],
  activeAgentTabId: null,
  agentPreviewSelected: false,
  onSelectAgentTab: vi.fn(),
  onCloseAgentTab: vi.fn(),
  onShowBrowserPreview: vi.fn(),
  onAgentSlotRect: vi.fn(),
  onPreviewContext: vi.fn(),
  previewPointerEvent: null,
  onNavigateAgentTab: vi.fn(),
  onRefreshGit: vi.fn(),
  onOpenExternal: vi.fn(),
  onRevealPath: vi.fn(),
  onGrantProject: vi.fn(),
  shareShowId: 'show-ref-42',
})

describe('People is the single social surface (tab strip)', () => {
  it('drops the Inbox tab and renders People for a stored legacy inbox tab', async () => {
    await act(async () => { root.render(<Inspector {...inspectorProps('inbox')}/>) })
    await act(async () => {})
    const labels = $('.inspector__tabs [role="tab"]').map((button) => button.textContent ?? '')
    expect(labels.some((label) => /inbox/i.test(label))).toBe(false)
    expect(labels).toEqual(['People', 'VizShows', 'Browser', 'Files', 'Summary'])
    const peopleTab = container.querySelector<HTMLElement>('#inspector-tab-people')!
    expect(peopleTab.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('#inspector-panel-people')).not.toBeNull()
    expect(container.querySelector('#inspector-panel-inbox')).toBeNull()
    expect(container.querySelector('.people-panel')).not.toBeNull()
  })
})

describe('people panel (fail-closed roster + composed spool)', () => {
  it('renders the fail-closed banner + copy with zero roster CTAs while the spool stays readable', async () => {
    await renderPeople()
    expect(container.textContent).toContain('Roster unavailable — connect /vclaw')
    expect(container.textContent).toContain('Local-only mode — connect /vclaw to see online peers.')
    expect(container.textContent).toContain("Who's online · 0 online")
    expect($('.people-row')).toHaveLength(0)
    expect($('.people-cta')).toHaveLength(0)
    expect($('.inbox-row')).toHaveLength(2)
    expect(container.querySelector('.inbox-badge--live')?.textContent).toBe('LIVE')
  })

  it('renders live-empty roster copy without the fail-closed banner', async () => {
    await renderPeople()
    act(() => publishFabricRoster([]))
    expect(container.textContent).toContain('No one else on this fabric yet.')
    expect(container.querySelector('.people-banner')).toBeNull()
    expect(container.querySelector('.people-caption')?.textContent).toContain("Who's online · 0 online")
  })

  it('fails the whole roster closed when every published entry is unavailable', async () => {
    await renderPeople()
    act(() =>
      publishFabricRoster([
        entry({ nodeId: 'n-u1', handle: 'u1', consent: 'unavailable' }),
        entry({ nodeId: 'n-u2', handle: 'u2', consent: 'unavailable' }),
      ]),
    )
    expect(container.textContent).toContain('Roster unavailable — connect /vclaw')
    expect(container.textContent).toContain('Local-only mode — connect /vclaw to see online peers.')
    expect($('.people-row')).toHaveLength(0)
  })

  it('renders the spool error state, never a throw, when the preload bridge is absent', async () => {
    vi.unstubAllGlobals()
    await renderPeople()
    const inboxSection = container.querySelector('.inbox-panel[data-state="error"]')!
    expect(inboxSection.textContent).toContain('Inbox unavailable')
    expect(container.textContent).toContain('Roster unavailable — connect /vclaw')
  })

  it('consolidates signed-out into one block with zero buttons and no spool chrome', async () => {
    window.localStorage.setItem('vclaw.inbox.fixture', 'unavailable')
    await renderPeople()
    expect(container.textContent).toContain("VClaw isn't set up on this host.")
    expect(container.textContent).toContain('No local identity, so there is no inbox to read and no roster to show.')
    expect(container.textContent).toContain('Run /vclaw in the composer to connect.')
    expect($('.people-banner')).toHaveLength(1)
    expect($('.people-row')).toHaveLength(0)
    expect($('.inbox-badge')).toHaveLength(0)
    expect($('.people-panel button')).toHaveLength(0)
  })

  it('keeps live roster rows while the spool reports its own unavailable error', async () => {
    stubInbox(() => Promise.reject(new Error('bridge exploded')))
    await renderPeople()
    act(() => publishFabricRoster([entry({ nodeId: 'n-live', handle: 'livepeer', consent: 'mutual' })]))
    expect($('.people-row')).toHaveLength(1)
    expect(container.querySelector('.people-banner')).toBeNull()
    const inboxSection = container.querySelector('.inbox-panel[data-state="error"]')!
    expect(inboxSection.textContent).toContain('Inbox unavailable')
    expect(container.querySelector('.people-panel .inbox-panel')).not.toBeNull()
  })

  it('groups Online / Last seen, counts them, and collapses from the caption chevron', async () => {
    await renderPeople()
    act(() =>
      publishFabricRoster([
        entry({ nodeId: 'n-on', handle: 'on', online: true, consent: 'mutual' }),
        entry({ nodeId: 'n-off', handle: 'off', online: false, lastSeenMs: Date.now() - 2 * 3_600_000, consent: 'none' }),
      ]),
    )
    expect(container.querySelector('.people-caption')?.textContent).toContain("Who's online · 1 online")
    expect($('.people-group').map((group) => group.textContent)).toEqual(['Online · 1', 'Last seen · 1'])
    expect($('.people-row')).toHaveLength(2)
    const toggle = container.querySelector<HTMLButtonElement>('.people-caption__toggle')!
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    act(() => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect($('.people-row')).toHaveLength(0)
    expect(container.querySelector('.people-caption')?.textContent).toContain("Who's online · 1 online")
  })
})

describe('roster CTA parity and identity gate (ruling answer 3)', () => {
  it('renders the ruled CTA for each consent state', async () => {
    await renderPeople()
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
    expect(request.title).toBe('needs curator approval')
  })

  it('disables actionable CTAs for an unresolved owner/name key with the identity title', async () => {
    await renderPeople()
    act(() =>
      publishFabricRoster([
        entry({ nodeId: 'n-resolved-mutual', handle: 'resolved-mutual', consent: 'mutual' }),
        entry({ nodeId: 'alice/viz', handle: 'claimed-mutual', consent: 'mutual' }),
        entry({ nodeId: 'n-resolved-none', handle: 'resolved-none', consent: 'none' }),
        entry({ nodeId: 'bob/viz', handle: 'claimed-none', consent: 'none' }),
      ]),
    )
    const rowFor = (handle: string) =>
      $('.people-row').find((row) => row.textContent?.includes(`@${handle}`))!
    const resolvedShare = rowFor('resolved-mutual').querySelector<HTMLButtonElement>('button')!
    expect(resolvedShare.disabled).toBe(false)
    const claimShare = rowFor('claimed-mutual').querySelector<HTMLButtonElement>('button')!
    expect(claimShare.disabled).toBe(true)
    expect(claimShare.title).toBe('waiting for identity resolution')
    const resolvedConnect = rowFor('resolved-none').querySelector<HTMLButtonElement>('button')!
    expect(resolvedConnect.disabled).toBe(false)
    const claimConnect = rowFor('claimed-none').querySelector<HTMLButtonElement>('button')!
    expect(claimConnect.disabled).toBe(true)
    expect(claimConnect.title).toBe('waiting for identity resolution')
  })

  it('dispatches the consent intent node_id-keyed on Connect / Accept', async () => {
    const intents: FabricConsentIntent[] = []
    const unsubscribe = subscribeConsentIntents((intent) => intents.push(intent))
    try {
      await renderPeople()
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

  it('share preview shows recipient + show reference; Send dispatches the typed intent exactly once', async () => {
    const shareIntents = vi.fn()
    const unsubscribe = subscribeShareShowIntents(shareIntents)
    try {
      await renderPeople()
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

  it('disables Share Show without a showId: no preview, no dispatch', async () => {
    const shareIntents = vi.fn()
    const unsubscribe = subscribeShareShowIntents(shareIntents)
    try {
      await renderPeople({})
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
})

describe('presence decay (F10)', () => {
  it('ages a last-seen label on the 60 s tick without new data', async () => {
    window.localStorage.setItem('vclaw.inbox.fixture', 'empty')
    const base = Date.UTC(2026, 10, 30, 12, 0, 0)
    vi.useFakeTimers()
    vi.setSystemTime(base)
    try {
      await act(async () => { root.render(<PeoplePanel showId={null}/>) })
      act(() =>
        publishFabricRoster([
          entry({ nodeId: 'n-stale', handle: 'stale', online: false, lastSeenMs: base - 59 * 60_000, consent: 'none' }),
        ]),
      )
      const row = () => $('.people-row')[0]
      expect(row().textContent).toContain('last seen 59m ago')
      expect(row().textContent?.toLowerCase()).not.toContain('offline')
      act(() => { vi.advanceTimersByTime(60_000) })
      expect(row().textContent).toContain('last seen 1h ago')
      expect($('.people-dot:not(.is-live)')).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
