// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Inspector, type InspectorProps } from '../../src/components/Inspector'
import { PeoplePanel } from '../../src/components/inspector/PeoplePanel'
import {
  publishFabricRoster,
  startFabricRosterBridge,
  subscribeConsentIntents,
  subscribeShareShowIntents,
  type FabricConsentIntent,
  type FabricRosterEntry,
} from '../../src/lib/events'
import type { VclawRosterPeer, VclawRosterSnapshot } from '../../src/types/roster'
import type { InspectorTab, VclawInboxSnapshot } from '../../src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const entry = (overrides: Partial<FabricRosterEntry> = {}): FabricRosterEntry => ({
  nodeId: 'node-alice-0001',
  key: 'node-alice-0001',
  handle: 'alice',
  displayName: 'Alice',
  kind: 'human',
  presence: 'active',
  online: true,
  lastSeenMs: Date.now(),
  claimedOnly: false,
  source: 'room-roster-kv',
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
  vclawChannel: { entries: [], busy: false, run: vi.fn() },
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
    expect(labels).toEqual(['People', 'VizShows', 'VClaw', 'Files', 'Summary'])
    expect(container.querySelector('#inspector-tab-browser')).toBeNull()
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
        entry({ nodeId: 'n-out', handle: 'out', consent: 'pending-outgoing' }),
        entry({ nodeId: 'n-in', handle: 'in', consent: 'pending-incoming' }),
        entry({ nodeId: 'n-none', handle: 'none', consent: 'none' }),
        entry({ nodeId: 'n-blocked', handle: 'blocked', consent: 'blocked' }),
        entry({ nodeId: 'n-closed', handle: 'closed', consent: 'closed' }),
        entry({ nodeId: 'n-curated', handle: 'curated', consent: 'pending-curated' }),
      ]),
    )
    const rowFor = (handle: string) =>
      $('.people-row').find((row) => row.textContent?.includes(`@${handle}`))!
    expect(rowFor('mutual').textContent).toContain('Share Show')
    const requested = rowFor('out').querySelector<HTMLButtonElement>('.people-cta')!
    expect(requested.textContent).toBe('Requested')
    expect(requested.disabled).toBe(true)
    expect(rowFor('in').textContent).toContain('Accept')
    expect(rowFor('none').textContent).toContain('Connect')
    const blocked = rowFor('blocked')
    expect(blocked.textContent).toContain('Blocked by this peer')
    expect(blocked.querySelector<HTMLButtonElement>('.people-cta')).toBeNull()
    const closed = rowFor('closed')
    expect(closed.textContent).toContain('This node is not accepting requests')
    expect(closed.querySelector<HTMLButtonElement>('.people-cta')).toBeNull()
    const request = rowFor('curated').querySelector<HTMLButtonElement>('.people-cta')!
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
    const resolvedShare = rowFor('resolved-mutual').querySelector<HTMLButtonElement>('.people-cta')!
    expect(resolvedShare.disabled).toBe(false)
    const claimShare = rowFor('claimed-mutual').querySelector<HTMLButtonElement>('.people-cta')!
    expect(claimShare.disabled).toBe(true)
    expect(claimShare.title).toBe('waiting for identity resolution')
    const resolvedConnect = rowFor('resolved-none').querySelector<HTMLButtonElement>('.people-cta')!
    expect(resolvedConnect.disabled).toBe(false)
    const claimConnect = rowFor('claimed-none').querySelector<HTMLButtonElement>('.people-cta')!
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
          entry({ nodeId: 'n-accept', handle: 'acc', consent: 'pending-incoming' }),
        ]),
      )
      act(() => {
        $('.people-row')
          .find((row) => row.textContent?.includes('@conn'))!
          .querySelector<HTMLButtonElement>('.people-cta')!
          .click()
        $('.people-row')
          .find((row) => row.textContent?.includes('@acc'))!
          .querySelector<HTMLButtonElement>('.people-cta')!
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

// --- Consent-READ bridge ruling (D-1: verdicts rule the CTA states) ---

describe('consent verdict → CTA mapping (D-1)', () => {
  const rowFor = (handle: string) =>
    $('.people-row').find((row) => row.textContent?.includes(`@${handle}`))!

  const peer = (
    nodeId: string,
    handle: string,
    consentVerdict: VclawRosterPeer['consentVerdict'],
    consentDirection?: VclawRosterPeer['consentDirection'],
  ): VclawRosterPeer => ({
    key: `${handle}/${handle}-1`,
    handle,
    displayName: handle,
    kind: 'agent',
    presence: 'active',
    lastSeenMs: Date.now(),
    claimedOnly: false,
    source: 'room-roster-kv',
    nodeId,
    consentVerdict,
    consentDirection,
  })

  /**
   * Drives the REAL main→renderer bridge: a snapshot with verdict-carrying
   * rows. The bridge's catch-up read publishes on a microtask after the
   * unsubscribe, so one macrotask lands it inside the caller's act().
   */
  const publishSnapshot = async (peers: VclawRosterSnapshot['peers']): Promise<void> => {
    const snapshot = {
      source: 'room-roster-kv' as const,
      observedAt: new Date().toISOString(),
      peers,
    }
    const stopBridge = startFabricRosterBridge({
      read: async () => snapshot,
      onChanged: () => () => undefined,
    })
    stopBridge()
    await new Promise((resolveTick) => setTimeout(resolveTick, 0))
  }

  it('a consentVerdict: allowed row renders the mutual Share Show CTA enabled (resolved key)', async () => {
    await renderPeople()
    await act(async () => {
      await publishSnapshot([peer('node:allowed', 'allowed-peer', 'allowed')])
    })
    const share = rowFor('allowed-peer').querySelector<HTMLButtonElement>('button.people-cta')!
    expect(share.textContent).toContain('Share Show')
    expect(share.disabled).toBe(false)
  })

  it('a consentVerdict: blocked row renders the no-button blocked copy', async () => {
    await renderPeople()
    await act(async () => {
      await publishSnapshot([peer('node:blocked', 'blocked-peer', 'blocked')])
    })
    const row = rowFor('blocked-peer')
    expect(row.textContent).toContain('Blocked by this peer')
    expect(row.querySelector('button.people-cta')).toBeNull()
  })

  it('mutual-required maps by direction: incoming renders Accept, outgoing renders Requested', async () => {
    await renderPeople()
    await act(async () => {
      await publishSnapshot([
        peer('node:in', 'incoming-peer', 'mutual-required', 'incoming'),
        peer('node:out', 'outgoing-peer', 'mutual-required', 'outgoing'),
      ])
    })
    const accept = rowFor('incoming-peer').querySelector<HTMLButtonElement>('button.people-cta')!
    expect(accept.textContent).toContain('Accept')
    expect(accept.disabled).toBe(false)
    const requested = rowFor('outgoing-peer').querySelector<HTMLButtonElement>('button.people-cta')!
    expect(requested.textContent).toContain('Requested')
    expect(requested.disabled).toBe(true)
  })

  it('a failed-read row (null) renders unavailable disabled CTAs; a healthy row still renders', async () => {
    await renderPeople()
    await act(async () => {
      await publishSnapshot([
        peer('node:healthy', 'healthy-peer', 'allowed'),
        // null = the read was attempted and failed — must not masquerade as a
        // healthy 'none'. One verdict-carrying row keeps the roster out of the
        // all-unavailable fail-close so this row stays visible.
        peer('node:failed', 'failed-peer', null),
      ])
    })
    expect($('.people-row')).toHaveLength(2)
    const connect = rowFor('failed-peer').querySelector<HTMLButtonElement>('button.people-cta')!
    expect(connect).not.toBeNull()
    expect(connect.disabled).toBe(true)
    expect(rowFor('healthy-peer').textContent).toContain('Share Show')
  })

  it('an absent (no-principal) verdict renders no row at all', async () => {
    await renderPeople()
    await act(async () => {
      await publishSnapshot([peer('node:absent', 'absent-peer', 'absent')])
    })
    expect($('.people-row')).toHaveLength(0)
    expect(container.textContent).not.toContain('@absent-peer')
  })
})
