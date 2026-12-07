// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest'
import type {
  PeerConsentState,
  PeerView,
  RoomLineView,
  RoomSnapshot,
  RosterSnapshot,
} from '../../electron/main/people/rooms-contract'
import type { PeopleUiMeta } from '../../electron/main/people/people-ui-contract'
import type { VclawInboxSnapshot } from '../../src/types/api'
import type {
  RuleRunResult,
  SchedulerRuleView,
  SchedulerSnapshot,
} from '../../electron/main/people/scheduler/contract'
import type {
  DelegationAuditLine,
  DelegationSnapshot,
} from '../../electron/main/people/delegation/contract'
import { createPeopleUi, type PeopleUiDeps } from '../../people/src/ui/app'

type TestPeer = PeerView & { consent?: PeerConsentState; context?: string }

const NOW = Date.now()

function line(seq: number, roomId: string, from: string, text: string, ts: string): RoomLineView {
  return {
    seq,
    roomId,
    from,
    kind: from === 'omp-1' ? 'agent' : 'human',
    text,
    ts,
    frameVerified: true,
    annotationVerified: null,
  }
}

const PEERS: TestPeer[] = [
  { handle: 'ada', kind: 'human', live: true, lastSeenMs: NOW, claimedOnly: false, consent: 'mutual' },
  { handle: 'omp-1', kind: 'agent', live: true, lastSeenMs: NOW, claimedOnly: false, consent: 'none', context: 'omp 2.5.0' },
  { handle: 'bob', kind: 'human', live: false, lastSeenMs: NOW - 2 * 60 * 60 * 1000, claimedOnly: false, consent: 'pending_incoming' },
  { handle: 'dana', kind: 'human', live: false, lastSeenMs: NOW - 24 * 60 * 60 * 1000, claimedOnly: false, consent: 'pending_outgoing' },
  { handle: 'eve', kind: 'human', live: false, lastSeenMs: NOW - 6 * 60 * 60 * 1000, claimedOnly: false, consent: 'blocked' },
  { handle: 'fay', kind: 'human', live: false, lastSeenMs: NOW - 3 * 60 * 60 * 1000, claimedOnly: false, consent: 'pending_curated' },
  { handle: 'gus', kind: 'human', live: false, lastSeenMs: NOW - 48 * 60 * 60 * 1000, claimedOnly: false, consent: 'closed' },
  { handle: 'hal', kind: 'human', live: false, lastSeenMs: NOW - 5 * 60 * 60 * 1000, claimedOnly: false, consent: 'absent' },
  { handle: 'ivy', kind: 'human', live: false, lastSeenMs: NOW - 4 * 60 * 60 * 1000, claimedOnly: false, consent: 'unavailable' },
  { handle: 'claimed', kind: 'agent', live: false, lastSeenMs: null, claimedOnly: true, consent: 'mutual' },
]

function roomsSnapshot(overrides: Partial<RoomSnapshot> = {}): RoomSnapshot {
  return {
    observedAt: new Date(NOW).toISOString(),
    state: 'live',
    rooms: [
      { roomId: 'vcc-viz', joined: true, memberCount: 2, unread: 1, sync: 'live' },
      { roomId: 'salon-ai', joined: false, memberCount: 5, unread: 0, sync: 'syncing' },
    ],
    lines: {
      'vcc-viz': [
        line(41, 'vcc-viz', 'ada', 'runbook\nRolling restart order for the mesh.', '2026-12-03T09:00:00.000Z'),
        line(42, 'vcc-viz', 'omp-1', 'status\nAll room frames are ordered.', '2026-12-03T09:01:00.000Z'),
        line(43, 'vcc-viz', 'ada', 'ops\nDrain the follower first.', '2026-12-03T09:02:00.000Z'),
      ],
      'salon-ai': [line(1, 'salon-ai', 'dana', 'hello\nAnyone around?', '2026-12-03T08:59:00.000Z')],
    },
    ...overrides,
  }
}

function rosterSnapshot(overrides: Partial<RosterSnapshot> = {}): RosterSnapshot {
  return {
    observedAt: new Date(NOW).toISOString(),
    state: 'live',
    peers: PEERS,
    ...overrides,
  }
}

function inboxSnapshot(overrides: Partial<VclawInboxSnapshot> = {}): VclawInboxSnapshot {
  return {
    state: 'live',
    identitySource: 'member',
    spoolPath: '/tmp/test-spool.jsonl',
    messages: [
      { kind: 'a2a', seq: 41, from: 'ada', subject: 'runbook: rust-mesh-ops.md', body: 'Rolling restart order for the mesh.\nDrain the follower first.', read: true },
      { kind: 'a2a', seq: 42, from: 'omp-1', subject: 'status', body: 'All room frames are ordered.', read: true },
      { kind: 'a2a', seq: 43, from: 'ada', subject: 'ops', body: 'Drain the follower first.', read: false },
      { kind: 'a2a', seq: 44, from: 'dana', subject: 'hello', body: 'Anyone around?', read: true },
    ],
    lastSeq: 44,
    unread: 1,
    sessionOpen: true,
    observedAt: new Date(NOW).toISOString(),
    ...overrides,
  }
}

interface Fixture {
  rooms: RoomSnapshot
  roster: RosterSnapshot
  meta: PeopleUiMeta
  inbox: VclawInboxSnapshot
  /** Omitted ⇒ the `/api/scheduler` route 404s (flag-off parity). */
  scheduler?: SchedulerSnapshot
  /** Omitted ⇒ the `/api/delegation` route 404s (flag-off parity). */
  delegation?: DelegationSnapshot
}

function fixture(overrides: Partial<Fixture> = {}): Fixture {
  return {
    rooms: roomsSnapshot(),
    roster: rosterSnapshot(),
    meta: { version: '0.0.1', rooms: 'live', webDoorUrl: 'https://arc.vclawhub.com', sharing: { sig2: false, promptShares: false, roomOnly: true } },
    inbox: inboxSnapshot(),
    ...overrides,
  }
}

interface Mounted {
  root: HTMLElement
  ui: { refresh(): Promise<void>; destroy(): void }
  fetchJson: Mock
  openExternal: Mock
}

const roots: HTMLElement[] = []

function mount(
  data: Fixture,
  focus?: () => Promise<unknown>,
  replay?: (path: string) => unknown
): Mounted {
  const fetchJson = vi.fn(async (path: string) => {
    if (path === '/api/rooms') return { snapshot: data.rooms }
    if (path === '/api/roster') return { roster: data.roster }
    if (path === '/api/people/meta') return data.meta
    if (path === '/api/inbox') return { snapshot: data.inbox }
    if (path === '/api/scheduler') {
      if (data.scheduler === undefined) throw Object.assign(new Error(`${path} → 404`), { status: 404 })
      return data.scheduler
    }
    if (path === '/api/delegation') {
      if (data.delegation === undefined) throw Object.assign(new Error(`${path} → 404`), { status: 404 })
      return data.delegation
    }
    if (path === '/api/focus') return focus !== undefined ? focus() : {}
    if (replay !== undefined && path.includes('/replay')) return replay(path)
    return {}
  })
  const openExternal = vi.fn()
  const root = document.createElement('main')
  root.id = 'root'
  document.body.appendChild(root)
  roots.push(root)
  const deps: PeopleUiDeps = { fetchJson, openExternal }
  const ui = createPeopleUi(root, deps)
  return { root, ui, fetchJson, openExternal }
}

async function render(
  data: Fixture,
  focus?: () => Promise<unknown>,
  replay?: (path: string) => unknown
): Promise<Mounted> {
  const mounted = mount(data, focus, replay)
  await mounted.ui.refresh()
  return mounted
}

function streamButton(root: HTMLElement, roomId: string): HTMLButtonElement | null {
  return root.querySelector<HTMLButtonElement>(`[data-act="stream"][data-room="${roomId}"]`)
}

function text(el: Element | null | undefined): string {
  return el?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
}

function peerRow(root: HTMLElement, handle: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-peer="${handle}"]`)
}

function key(k: string, init: KeyboardEventInit = {}): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...init }))
}

function click(el: Element | null): void {
  if (el === null) throw new Error('attempted to click a missing element')
  ;(el as HTMLElement).click()
}

beforeEach(() => {
  document.body.innerHTML = ''
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  vi.unstubAllGlobals()
  for (const root of roots.splice(0)) root.remove()
})

describe('People & Rooms parity', () => {
  it('renders People · N only when an online peer exists', async () => {
    const live = await render(fixture())
    expect(text(live.root.querySelector('.pane-header'))).toContain('People')
    expect(text(live.root.querySelector('.count-pill'))).toBe('· 2')
    expect(live.root.querySelector('.overflow')).not.toBeNull()

    const signedOut = await render(
      fixture({
        rooms: roomsSnapshot({ state: 'off', rooms: [], lines: {} }),
        roster: rosterSnapshot({ state: 'off', peers: [] }),
        meta: { version: '0.0.1', rooms: 'off', webDoorUrl: 'https://arc.vclawhub.com', sharing: { sig2: false, promptShares: false, roomOnly: true } },
      })
    )
    expect(signedOut.root.querySelector('.count-pill')).toBeNull()
  })

  it('renders groups with counts, claimed only when claimed rows exist, and collapsible chevrons', async () => {
    const { root } = await render(fixture())
    const headers = [...root.querySelectorAll('.group-header')].map((el) => text(el))
    expect(headers.some((header) => header.includes('Online · 2'))).toBe(true)
    expect(headers.some((header) => header.includes('Claimed from spool · 1'))).toBe(true)
    // hal is `absent` (no principal): G2 hides the row, so the count drops.
    expect(headers.some((header) => header.includes('Last seen · 6'))).toBe(true)
    expect(peerRow(root, 'hal')).toBeNull()

    const online = [...root.querySelectorAll<HTMLElement>('.group-header')].find((el) =>
      text(el).includes('Online')
    )
    expect(online?.getAttribute('aria-expanded')).toBe('true')
    click(online ?? null)
    const collapsed = [...root.querySelectorAll<HTMLElement>('.group-header')].find((el) =>
      text(el).includes('Online')
    )
    expect(collapsed?.getAttribute('aria-expanded')).toBe('false')
    expect(peerRow(root, 'ada')).toBeNull()

    const withoutClaimed = await render(
      fixture({ roster: rosterSnapshot({ peers: PEERS.filter((peer) => !peer.claimedOnly) }) })
    )
    expect(text(withoutClaimed.root)).not.toContain('Claimed from spool')
  })

  it('uses last seen copy, never "offline", and marks binary presence with an 8px dot', async () => {
    const { root } = await render(fixture())
    expect(text(peerRow(root, 'bob'))).toContain('last seen 2h')
    expect(text(root)).not.toMatch(/\boffline\b/i)
    const dots = root.querySelectorAll('.dot')
    expect(dots.length).toBeGreaterThan(0)
    expect(root.querySelector('.dot.live')).not.toBeNull()
  })

  it('renders the ruled nine-state CTA map with exact labels, disabled states and titles', async () => {
    const { root } = await render(fixture())
    const cases: Array<{ handle: string; label?: string; disabled?: boolean; title?: string; note?: string }> = [
      { handle: 'ada', label: 'Share Show', disabled: false },
      { handle: 'bob', label: 'Accept', disabled: false },
      { handle: 'dana', label: 'Requested', disabled: true },
      { handle: 'omp-1', label: 'Connect', disabled: false },
      { handle: 'eve', note: 'Blocked by this peer' },
      { handle: 'fay', label: 'Request', disabled: true, title: 'needs curator approval' },
      { handle: 'gus', note: 'This node is not accepting requests' },
      { handle: 'ivy', label: 'Unavailable', disabled: true, title: 'fail-closed' },
    ]
    for (const expected of cases) {
      const row = peerRow(root, expected.handle)
      expect(row).not.toBeNull()
      const cta = row?.querySelector<HTMLButtonElement>('.cta')
      if (expected.label === undefined) {
        expect(cta).toBeNull()
      } else {
        expect(text(cta)).toBe(expected.label)
        expect(cta?.disabled).toBe(expected.disabled)
        expect(cta?.getAttribute('title') ?? undefined).toBe(expected.title)
      }
      if (expected.note !== undefined) expect(text(row)).toContain(expected.note)
    }
    expect(peerRow(root, 'hal')).toBeNull()
  })

  it('gates claimedOnly rows behind a disabled CTA with the identity title', async () => {
    const { root } = await render(fixture())
    const claimed = peerRow(root, 'claimed')
    expect(claimed).not.toBeNull()
    const cta = claimed?.querySelector<HTMLButtonElement>('.cta')
    expect(cta?.textContent).toBe('Share Show')
    expect(cta?.disabled).toBe(true)
    expect(cta?.getAttribute('title')).toBe('waiting for identity resolution')
  })

  it('toggles kind filter chips with aria-pressed and filters rows', async () => {
    const { root } = await render(fixture())
    const all = root.querySelector<HTMLButtonElement>('[data-filter="all"]')
    const agents = root.querySelector<HTMLButtonElement>('[data-filter="agents"]')
    expect(all?.getAttribute('aria-pressed')).toBe('true')
    expect(agents?.getAttribute('aria-pressed')).toBe('false')
    click(agents ?? null)
    expect(root.querySelector('[data-filter="agents"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(root.querySelector('[data-filter="all"]')?.getAttribute('aria-pressed')).toBe('false')
    expect(peerRow(root, 'ada')).toBeNull()
    expect(peerRow(root, 'omp-1')).not.toBeNull()
  })

  it('scopes the spool to the selected sender and clears with Esc', async () => {
    const { root } = await render(fixture())
    click(peerRow(root, 'ada'))
    expect(text(root.querySelector('.scope-chip'))).toContain('from @ada')
    expect(root.querySelectorAll('.card')).toHaveLength(2)
    expect(text(root.querySelector('.scope-count'))).toBe('2 of 4 shown')

    key('Escape')
    expect(root.querySelector('.scope-chip')).toBeNull()
    expect(root.querySelectorAll('.card')).toHaveLength(4)
  })

  it('boots into ?room= by selecting that room and its stream', async () => {
    window.history.replaceState(null, '', '/?room=salon-ai')
    const { root } = await render(fixture())
    const row = root.querySelector<HTMLElement>('.room-row.selected')
    expect(row?.dataset.room).toBe('salon-ai')
    expect(root.querySelector('.room-stream')?.getAttribute('aria-label')).toContain('#salon-ai')
    expect(text(root.querySelector('.room-stream'))).toContain('@dana')
    expect(text(root.querySelector('.room-stream'))).toContain('Anyone around?')
  })

  it('boots into ?peer= by selecting that peer and scoping the spool', async () => {
    window.history.replaceState(null, '', '/?peer=ada')
    const { root } = await render(fixture())
    expect(peerRow(root, 'ada')?.classList.contains('selected')).toBe(true)
    expect(text(root.querySelector('.scope-chip'))).toContain('from @ada')
    expect(text(root.querySelector('.scope-count'))).toBe('2 of 4 shown')
    expect(root.querySelectorAll('.card')).toHaveLength(2)
  })

  it('focuses a room stream without re-scoping the spool', async () => {
    const { root } = await render(fixture())
    click(root.querySelector('[data-act="room"][data-room="salon-ai"]'))
    expect(root.querySelector('.scope-chip')).toBeNull()
    expect(text(root.querySelector('.room-stream'))).toContain('@dana')
    expect(text(root.querySelector('.room-stream'))).toContain('Anyone around?')
    expect(root.querySelectorAll('.card')).toHaveLength(4)
  })

  it('loads older lines from replay, prepends them and surfaces truncation', async () => {
    const lines = Array.from({ length: 8 }, (_, i) =>
      line(41 + i, 'vcc-viz', 'ada', `line ${41 + i}`, '2026-12-03T09:00:00.000Z')
    )
    const replayPaths: string[] = []
    const older = [
      line(39, 'vcc-viz', 'ada', 'older 39', '2026-12-03T08:58:00.000Z'),
      line(40, 'vcc-viz', 'ada', 'older 40', '2026-12-03T08:59:00.000Z'),
    ]
    const { root } = await render(
      fixture({ rooms: roomsSnapshot({ lines: { 'vcc-viz': lines, 'salon-ai': [] } }) }),
      undefined,
      (path) => {
        replayPaths.push(path)
        return { result: { roomId: 'vcc-viz', sinceSeq: 43, lines: older, truncated: true } }
      }
    )

    // Default view stays the latest five lines and advertises more.
    click(root.querySelector('[data-act="room"][data-room="vcc-viz"]'))
    expect(text(root.querySelector('.room-stream'))).not.toContain('line 43')
    const olderButton = () => root.querySelector<HTMLButtonElement>('[data-act="older"]')
    expect(olderButton()).not.toBeNull()

    click(olderButton())
    await vi.waitFor(() => expect(replayPaths).toHaveLength(1))
    expect(replayPaths[0]).toBe('/api/room/vcc-viz/replay?sinceSeq=43')
    await vi.waitFor(() => expect(text(root.querySelector('.room-stream'))).toContain('older 40'))

    const stream = text(root.querySelector('.room-stream'))
    expect(stream).toContain('older 39')
    expect(stream).toContain('line 48')
    expect(text(root.querySelector('.room-truncated'))).toContain('truncated')
    expect(root.querySelectorAll('.room-line')).toHaveLength(7)
  })

  it('addresses cards by seq with asserted senders, 2-line bodies, unread pill, left border and the new rule', async () => {
    const { root } = await render(fixture())
    const card = root.querySelector<HTMLElement>('[data-inbox-seq="43"]')
    expect(card).not.toBeNull()
    expect(card?.classList.contains('unread')).toBe(true)
    expect(text(card)).toContain('@ada')
    expect(text(card)).toContain('(asserted)')
    expect(text(card)).toContain('#43')
    expect(text(card?.querySelector('.unread-pill'))).toBe('unread')
    expect(text(card?.querySelector('.card-subject'))).toBe('ops')
    expect(card?.querySelector('.card-body')?.classList.contains('card-body')).toBe(true)
    expect(root.querySelector('.new-rule')).not.toBeNull()
    expect(root.querySelector('.cards')?.getAttribute('aria-live')).toBe('polite')
  })

  it('shows the inbox header state, counts and refresh control', async () => {
    const { root } = await render(fixture())
    expect(text(root.querySelector('.inbox-title'))).toBe('VClaw Inbox')
    expect(text(root.querySelector('.spool-state'))).toBe('LIVE')
    expect(text(root.querySelector('.inbox-counts'))).toBe('4 messages · 1 unread · last seq 44')
    expect(root.querySelector('.refresh')).not.toBeNull()
  })

  it('signed out: one calm banner, zero rows and zero buttons', async () => {
    const { root } = await render(
      fixture({
        rooms: roomsSnapshot({ state: 'off', rooms: [], lines: {} }),
        roster: rosterSnapshot({ state: 'off', peers: [] }),
        meta: { version: '0.0.1', rooms: 'off', webDoorUrl: 'https://arc.vclawhub.com', sharing: { sig2: false, promptShares: false, roomOnly: true } },
      })
    )
    expect(text(root.querySelector('.banner'))).toBe('Roster and inbox are unavailable until you sign in.')
    expect(root.querySelectorAll('button')).toHaveLength(0)
    expect(root.querySelectorAll('.peer-row')).toHaveLength(0)
    expect(root.querySelectorAll('.room-row')).toHaveLength(0)
  })

  it('degraded: roster banner, zero rows, cached spool and the retention line', async () => {
    const { root } = await render(
      fixture({
        roster: rosterSnapshot({ state: 'degraded', degraded: 'roster key missing' }),
        meta: { version: '0.0.1', rooms: 'degraded', degraded: 'roster key missing', webDoorUrl: 'https://arc.vclawhub.com', sharing: { sig2: false, promptShares: false, roomOnly: true } },
        inbox: inboxSnapshot({ state: 'cached' }),
      })
    )
    expect(text(root.querySelector('.banner'))).toBe('Roster unavailable — connect /vclaw')
    expect(root.querySelectorAll('.peer-row')).toHaveLength(0)
    expect(text(root.querySelector('.spool-state'))).toBe('CACHED')
    expect(text(root.querySelector('.retention'))).toBe('older entries may be gone after rotation')
    expect(root.querySelectorAll('.card').length).toBeGreaterThan(0)
  })

  it('offline: cached room tree and a CACHED spool with retention', async () => {
    const { root } = await render(
      fixture({
        rooms: roomsSnapshot({ state: 'degraded', degraded: 'transport down' }),
        inbox: inboxSnapshot({ state: 'cached' }),
      })
    )
    expect(text(root)).toContain('cached tree')
    expect(text(root.querySelector('.spool-state'))).toBe('CACHED')
    expect(text(root.querySelector('.retention'))).toBe('older entries may be gone after rotation')
    expect(root.querySelectorAll('.peer-row')).toHaveLength(0)
  })

  it('no room: renders the /join hint and only the claimed rows carry the section', async () => {
    const { root } = await render(fixture({ rooms: roomsSnapshot({ rooms: [], lines: {} }) }))
    expect(text(root)).toContain('/join #room to open your first stream')
    expect(text(root.querySelector('.people'))).toContain('Claimed from spool · 1')
    expect(peerRow(root, 'claimed')).not.toBeNull()
    expect(peerRow(root, 'ada')).toBeNull()
  })

  it('footer shows roster status, refreshed age, and opens the web door via openExternal', async () => {
    const { root, openExternal } = await render(fixture())
    expect(text(root.querySelector('.roster-status'))).toMatch(/^roster · 2 online · refreshed \d+s ago$/)
    const link = root.querySelector<HTMLAnchorElement>('.web-door')
    expect(text(link)).toBe('Open full client ↗')
    expect(link?.getAttribute('href')).toBe('https://arc.vclawhub.com')
    expect(link?.getAttribute('target')).toBe('_blank')
    expect(link?.getAttribute('rel')).toContain('noopener')
    expect(text(root.querySelector('.web-door-note'))).toBe('web client at arc.vclawhub.com · not embedded')
    click(link)
    expect(openExternal).toHaveBeenCalledTimes(1)
    expect(openExternal).toHaveBeenCalledWith('https://arc.vclawhub.com')
  })

  it('S4: without sig2 the preview is show-reference only — no prompt input, annotation carries no prompt', async () => {
    window.history.replaceState(null, '', '/?show=01M5KWV60WXJS93067E7MYVZ7P')
    try {
      const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ frameId: 'f1' }) }))
      vi.stubGlobal('fetch', fetchMock)
      const { root } = await render(fixture())

      click(peerRow(root, 'ada')?.querySelector('.cta') ?? null)
      const preview = root.querySelector('.preview')
      expect(preview).not.toBeNull()
      expect(text(preview)).toContain('Prompt sharing requires sig2 — not available yet. This share sends a show reference only.')
      expect(text(preview)).toContain('readable by members · replayable · not revocable')
      expect(text(preview)).toContain('#vcc-viz')
      expect(preview?.querySelector('textarea')).toBeNull()
      expect(fetchMock).not.toHaveBeenCalled()

      click(root.querySelector('.preview .send'))
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
      const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
      expect(path).toBe('/api/room/vcc-viz/send')
      expect(init.method).toBe('POST')
      const body = JSON.parse(String(init.body)) as { class: string; text: string; annotation: { kind: string; prompt?: string; output?: { ref: string } } }
      expect(body.class).toBe('notice')
      expect(body.annotation.kind).toBe('share')
      expect(body.annotation.prompt).toBeUndefined()
      expect(body.annotation.output?.ref).toBe('vizshow:01M5KWV60WXJS93067E7MYVZ7P')
      expect(body.text).toContain('show reference')
      await vi.waitFor(() => expect(root.querySelector('.preview')).toBeNull())
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })

  it('S4: Send is disabled with "open a show first" when no show id is known', async () => {
    const { root } = await render(fixture())
    click(peerRow(root, 'ada')?.querySelector('.cta') ?? null)
    const send = root.querySelector('.preview .send') as HTMLButtonElement
    expect(send.disabled).toBe(true)
    expect(send.getAttribute('title')).toBe('open a show first')
  })

  it('S4: with promptShares allowed the preview shows the prompt verbatim and posts it', async () => {
    window.history.replaceState(null, '', '/?show=01M5KWV60WXJS93067E7MYVZ7P')
    try {
      const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ frameId: 'f1' }) }))
      vi.stubGlobal('fetch', fetchMock)
      const { root } = await render(fixture({
        meta: { version: '0.0.1', rooms: 'live', webDoorUrl: 'https://arc.vclawhub.com', sharing: { sig2: true, promptShares: true, roomOnly: true } },
      }))
      click(peerRow(root, 'ada')?.querySelector('.cta') ?? null)
      const preview = root.querySelector('.preview')
      expect(preview?.querySelector('textarea')).not.toBeNull()
      expect(text(preview)).toContain('readable by members · replayable · not revocable')
      click(root.querySelector('.preview .send'))
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
      const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
      const body = JSON.parse(String(init.body)) as { annotation: { prompt?: string } }
      expect(body.annotation.prompt).toContain('@ada')
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })

  it('S4: a failed meta fetch fails closed to show-reference mode', async () => {
    window.history.replaceState(null, '', '/?show=01M5KWV60WXJS93067E7MYVZ7P')
    try {
      const failing = vi.fn(async (path: string) => {
        if (path === '/api/people/meta') throw new Error('meta down')
        if (path === '/api/rooms') return { snapshot: fixture().rooms }
        if (path === '/api/roster') return { roster: fixture().roster }
        if (path === '/api/inbox') return { snapshot: fixture().inbox }
        return {}
      })
      const root = document.createElement('main')
      root.id = 'root'
      document.body.appendChild(root)
      roots.push(root)
      const ui = createPeopleUi(root, { fetchJson: failing, openExternal: vi.fn() })
      await ui.refresh()
      click(peerRow(root, 'ada')?.querySelector('.cta') ?? null)
      const preview = root.querySelector('.preview')
      expect(text(preview)).toContain('Prompt sharing requires sig2 — not available yet.')
      expect(preview?.querySelector('textarea')).toBeNull()
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })

  it('J/K move row selection, Enter opens the preview, U toggles read, Esc clears', async () => {
    const { root } = await render(fixture())
    const first = peerRow(root, 'ada')
    expect(first?.getAttribute('tabindex')).toBe('0')
    expect(peerRow(root, 'omp-1')?.getAttribute('tabindex')).toBe('-1')

    key('j')
    expect(peerRow(root, 'ada')?.getAttribute('aria-current')).toBe('true')
    key('j')
    expect(peerRow(root, 'omp-1')?.getAttribute('aria-current')).toBe('true')
    expect(peerRow(root, 'omp-1')?.getAttribute('tabindex')).toBe('0')
    key('k')
    expect(peerRow(root, 'ada')?.getAttribute('aria-current')).toBe('true')

    key('Enter')
    expect(root.querySelector('.preview')).not.toBeNull()

    key('Escape')
    expect(root.querySelector('.preview')).toBeNull()
    key('Escape')
    expect(root.querySelector('.scope-chip')).toBeNull()

    expect(text(root.querySelector('.inbox-counts'))).toContain('1 unread')
    key('u')
    expect(text(root.querySelector('.inbox-counts'))).toContain('0 unread')
    expect(root.querySelector('.new-rule')).toBeNull()
  })

  it('⌘K and Ctrl+K focus the peer filter', async () => {
    const { root } = await render(fixture())
    key('k', { metaKey: true })
    expect(document.activeElement).toBe(root.querySelector('[data-filter-input]'))
    ;(document.activeElement as HTMLElement | null)?.blur()
    key('k', { ctrlKey: true })
    expect(document.activeElement).toBe(root.querySelector('[data-filter-input]'))
  })

  it('keeps tokens, nkeys and secrets out of the DOM', async () => {
    const { root } = await render(fixture())
    const html = root.innerHTML.toLowerCase()
    expect(html).not.toContain('token')
    expect(html).not.toContain('nkey')
    expect(html).not.toContain('secret')
    expect(html).not.toContain('#token=')
  })
})

describe('focus a room (S3)', () => {
  function focusFetch(): Mock {
    return vi.fn(async (_path: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { roomId: string | null }
      return { ok: true, status: 200, json: async () => ({ roomId: body.roomId, applied: true }) }
    })
  }

  it('▶ posts exactly one /api/focus with {roomId}, then the row streams and the notice leads its lines', async () => {
    const fetchMock = focusFetch()
    vi.stubGlobal('fetch', fetchMock)
    const { root } = await render(fixture())

    click(streamButton(root, 'vcc-viz'))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))

    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(path).toBe('/api/focus')
    expect(init.method).toBe('POST')
    expect(init.credentials).toBe('same-origin')
    expect((init.headers as Record<string, string>)['content-type']).toBe('application/json')
    expect(JSON.parse(String(init.body))).toEqual({ roomId: 'vcc-viz' })

    await vi.waitFor(() => expect(streamButton(root, 'vcc-viz')?.getAttribute('aria-pressed')).toBe('true'))
    const button = streamButton(root, 'vcc-viz')
    expect(button?.tagName).toBe('BUTTON')
    expect(text(button)).toBe('streaming')
    expect(root.querySelector('.room-row[data-room="vcc-viz"]')?.classList.contains('streaming')).toBe(true)
    expect(streamButton(root, 'salon-ai')?.getAttribute('aria-pressed')).toBe('false')
    expect(text(root.querySelector('.room-focus-notice'))).toBe(
      'now streaming #vcc-viz · frames are shown above, never sent to the model'
    )
    expect(root.querySelector('.room-stream')?.firstElementChild?.classList.contains('room-focus-notice')).toBe(true)
    expect(text(root.querySelector('.focus-status'))).toBe('streaming #vcc-viz')
  })

  it('clicking another room moves the focus and clears the first', async () => {
    const fetchMock = focusFetch()
    vi.stubGlobal('fetch', fetchMock)
    const { root } = await render(fixture())

    click(streamButton(root, 'vcc-viz'))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(streamButton(root, 'vcc-viz')?.getAttribute('aria-pressed')).toBe('true'))
    click(streamButton(root, 'salon-ai'))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))

    const last = fetchMock.mock.calls[1] as unknown as [string, RequestInit]
    expect(JSON.parse(String(last[1].body))).toEqual({ roomId: 'salon-ai' })
    await vi.waitFor(() => expect(streamButton(root, 'salon-ai')?.getAttribute('aria-pressed')).toBe('true'))
    expect(streamButton(root, 'vcc-viz')?.getAttribute('aria-pressed')).toBe('false')
    expect(root.querySelector('.room-row[data-room="vcc-viz"]')?.classList.contains('streaming')).toBe(false)
    expect(root.querySelectorAll('.room-row.streaming')).toHaveLength(1)
    expect(text(root.querySelector('.room-focus-notice'))).toContain('now streaming #salon-ai')
  })

  it('clicking the streaming room again unfocuses with {roomId:null} and clears the notice', async () => {
    const fetchMock = focusFetch()
    vi.stubGlobal('fetch', fetchMock)
    const { root } = await render(fixture())

    click(streamButton(root, 'vcc-viz'))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(streamButton(root, 'vcc-viz')?.getAttribute('aria-pressed')).toBe('true'))
    click(streamButton(root, 'vcc-viz'))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))

    const last = fetchMock.mock.calls[1] as unknown as [string, RequestInit]
    expect(JSON.parse(String(last[1].body))).toEqual({ roomId: null })
    await vi.waitFor(() => expect(streamButton(root, 'vcc-viz')?.getAttribute('aria-pressed')).toBe('false'))
    expect(root.querySelectorAll('.room-row.streaming')).toHaveLength(0)
    expect(root.querySelector('.room-focus-notice')).toBeNull()
    expect(root.querySelector('.focus-status')).toBeNull()
  })

  it('boot GET /api/focus renders the returned room as streaming', async () => {
    const { root, fetchJson } = await render(
      fixture(),
      async () => ({ roomId: 'salon-ai', applied: true })
    )
    expect(fetchJson.mock.calls.filter((call) => call[0] === '/api/focus')).toHaveLength(1)
    expect(streamButton(root, 'salon-ai')?.getAttribute('aria-pressed')).toBe('true')
    expect(streamButton(root, 'vcc-viz')?.getAttribute('aria-pressed')).toBe('false')
    expect(root.querySelectorAll('.room-row.streaming')).toHaveLength(1)
    expect(text(root.querySelector('.focus-status'))).toBe('streaming #salon-ai')
  })

  it('a failed boot GET renders no streaming room and the footer degraded note', async () => {
    const { root } = await render(fixture(), async () => {
      throw new Error('focus route down')
    })
    expect(root.querySelectorAll('.room-row.streaming')).toHaveLength(0)
    expect(streamButton(root, 'vcc-viz')?.getAttribute('aria-pressed')).toBe('false')
    expect(text(root.querySelector('.focus-status'))).toBe('stream unavailable')
  })

  it('never posts an invalid room id', async () => {
    const fetchMock = focusFetch()
    vi.stubGlobal('fetch', fetchMock)
    const rooms = roomsSnapshot({
      rooms: [
        { roomId: 'vcc-viz', joined: true, memberCount: 2, unread: 1, sync: 'live' },
        { roomId: 'bad room!', joined: true, memberCount: 0, unread: 0, sync: 'live' },
      ],
      lines: {},
    })
    const { root } = await render(fixture({ rooms }))

    click(streamButton(root, 'bad room!'))
    await Promise.resolve()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(root.querySelectorAll('.room-row.streaming')).toHaveLength(0)
    expect(root.querySelector('.focus-status')).toBeNull()
  })

  it('a failed POST keeps the previous focus and reports stream unavailable', async () => {
    let fail = false
    const fetchMock = vi.fn(async (_path: string, init: RequestInit) => {
      if (fail) return { ok: false, status: 500, json: async () => ({}) }
      const body = JSON.parse(String(init.body)) as { roomId: string | null }
      return { ok: true, status: 200, json: async () => ({ roomId: body.roomId, applied: true }) }
    })
    vi.stubGlobal('fetch', fetchMock)
    const { root } = await render(fixture())

    click(streamButton(root, 'vcc-viz'))
    await vi.waitFor(() => expect(streamButton(root, 'vcc-viz')?.getAttribute('aria-pressed')).toBe('true'))

    fail = true
    click(streamButton(root, 'salon-ai'))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))

    await vi.waitFor(() => expect(text(root.querySelector('.focus-status'))).toBe('stream unavailable'))
    expect(streamButton(root, 'vcc-viz')?.getAttribute('aria-pressed')).toBe('true')
    expect(streamButton(root, 'salon-ai')?.getAttribute('aria-pressed')).toBe('false')
    expect(root.querySelectorAll('.room-row.streaming')).toHaveLength(1)
  })
})

describe('boot token exchange', () => {
  it('exchanges the fragment token once, strips it, then loads live rooms/roster/inbox', async () => {
    const exchange = vi.fn(async () => ({ ok: true, status: 204 }))
    vi.stubGlobal('fetch', exchange)
    window.location.hash = '#token=abc'

    const { root, fetchJson } = await render(fixture())

    expect(window.location.hash).toBe('')
    expect(exchange).toHaveBeenCalledTimes(1)
    const [url, init] = exchange.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/auth/exchange')
    expect(init.method).toBe('POST')
    expect(init.credentials).toBe('same-origin')
    expect((init.headers as Record<string, string>)['content-type']).toBe('application/json')
    expect(JSON.parse(String(init.body))).toEqual({ token: 'abc' })

    const routes = fetchJson.mock.calls.map((call) => call[0])
    expect(routes).toContain('/api/rooms')
    expect(routes).toContain('/api/roster')
    expect(routes).toContain('/api/inbox')
    expect(text(root.querySelector('.spool-state'))).toBe('LIVE')
    expect(root.querySelectorAll('.card')).toHaveLength(4)
    expect(document.body.innerHTML).not.toContain('abc')
  })

  it('a rejected exchange renders the calm signed-out state, still strips the fragment', async () => {
    const exchange = vi.fn(async () => ({ ok: false, status: 403 }))
    vi.stubGlobal('fetch', exchange)
    window.location.hash = '#token=abc'

    const { root, fetchJson } = await render(fixture())

    expect(window.location.hash).toBe('')
    expect(exchange).toHaveBeenCalledTimes(1)
    expect(fetchJson).not.toHaveBeenCalled()
    expect(text(root.querySelector('.banner'))).toBe('Roster and inbox are unavailable until you sign in.')
    expect(root.querySelectorAll('.card')).toHaveLength(0)
    expect(root.querySelectorAll('.peer-row')).toHaveLength(0)
    expect(root.querySelectorAll('button')).toHaveLength(0)
    expect(document.body.innerHTML).not.toContain('abc')
  })
})

describe('scheduler (S5)', () => {
  const published: RuleRunResult = {
    ruleId: 'weekly-notes',
    at: '2026-12-03T12:00:00.000Z',
    status: 'published',
    changed: 2,
    published: 2,
  }

  const failed: RuleRunResult = {
    ruleId: 'watch-docs',
    at: '2026-12-03T12:05:00.000Z',
    status: 'failed',
    changed: 1,
    published: 0,
    error: 'permission denied: state/kb/notes.md',
  }

  function rules(): SchedulerRuleView[] {
    return [
      {
        id: 'weekly-notes',
        name: 'Weekly notes',
        globs: ['docs/**/*.md'],
        trigger: { kind: 'interval', ms: 300_000 },
        targetRoom: 'vcc-viz',
        visibility: 'room_members',
        enabled: true,
        dryRunCompleted: true,
        lastRun: published,
      },
      {
        id: 'morning-cron',
        name: 'Morning digest',
        globs: ['kb/*.md'],
        trigger: { kind: 'cron', expr: '0 9 * * *' },
        targetRoom: 'salon-ai',
        visibility: 'consent_only',
        enabled: true,
        dryRunCompleted: true,
      },
      {
        id: 'watch-docs',
        name: 'Watch docs',
        globs: ['docs/*.md'],
        trigger: { kind: 'watch' },
        targetRoom: 'vcc-viz',
        visibility: 'room_members',
        enabled: true,
        dryRunCompleted: false,
        lastRun: failed,
      },
    ]
  }

  function snap(overrides: Partial<SchedulerSnapshot> = {}): SchedulerSnapshot {
    return {
      state: 'live',
      paused: false,
      rules: rules(),
      index: { documents: 42, lastIndexedAt: new Date(NOW - 120_000).toISOString() },
      ...overrides,
    }
  }

  function row(root: HTMLElement, id: string): HTMLElement | null {
    return root.querySelector<HTMLElement>(`[data-rule-row="${id}"]`)
  }

  it('renders the caption, rule rows, all trigger labels, the failed pill + error and the index line', async () => {
    const { root } = await render(fixture({ scheduler: snap() }))
    const section = root.querySelector('.scheduler')
    expect(section).not.toBeNull()
    expect(text(section?.querySelector('.section-title'))).toBe('Scheduler · 3 rules')
    expect(root.querySelectorAll('.sched-row')).toHaveLength(3)

    expect(text(row(root, 'weekly-notes')?.querySelector('.sched-name'))).toBe('Weekly notes')
    expect(text(row(root, 'weekly-notes')?.querySelector('.sched-trigger'))).toBe('every 5m')
    expect(text(row(root, 'morning-cron')?.querySelector('.sched-trigger'))).toBe('cron 0 9 * * *')
    expect(text(row(root, 'watch-docs')?.querySelector('.sched-trigger'))).toBe('watch')
    expect(text(row(root, 'weekly-notes')?.querySelector('.sched-room'))).toBe('#vcc-viz')
    expect(text(row(root, 'weekly-notes')?.querySelector('.sched-pill'))).toBe('enabled')

    const failedPill = row(root, 'watch-docs')?.querySelector('.sched-run')
    expect(failedPill?.classList.contains('failed')).toBe(true)
    expect(failedPill?.classList.contains('danger')).toBe(true)
    expect(text(failedPill)).toBe('failed')
    expect(text(row(root, 'watch-docs')?.querySelector('.sched-error'))).toBe(
      'permission denied: state/kb/notes.md'
    )
    expect(text(root.querySelector('.sched-index'))).toMatch(/^index · 42 documents · last \d+[smhd] ago$/)
  })

  it('disables run with "dry-run required" until a dry run has completed', async () => {
    const { root } = await render(fixture({ scheduler: snap() }))
    const pending = row(root, 'watch-docs')?.querySelector<HTMLButtonElement>('[data-act="sched-run"]')
    expect(pending?.disabled).toBe(true)
    expect(pending?.getAttribute('title')).toBe('dry-run required')
    const ready = row(root, 'weekly-notes')?.querySelector<HTMLButtonElement>('[data-act="sched-run"]')
    expect(ready?.disabled).toBe(false)
    expect(ready?.getAttribute('title')).toBeNull()
  })

  it('dry-run POSTs the rule dry-run route and refreshes the scheduler read', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ result: failed }) }))
    vi.stubGlobal('fetch', fetchMock)
    const { root, fetchJson } = await render(fixture({ scheduler: snap() }))
    const reads = fetchJson.mock.calls.filter((call) => call[0] === '/api/scheduler').length

    click(root.querySelector('[data-act="sched-dry"][data-rule="watch-docs"]'))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(path).toBe('/api/scheduler/rules/watch-docs/dry-run')
    expect(init.method).toBe('POST')
    await vi.waitFor(() =>
      expect(fetchJson.mock.calls.filter((call) => call[0] === '/api/scheduler').length).toBe(reads + 1)
    )
  })

  it('run POSTs only for a rule whose dry run completed', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ result: published }) }))
    vi.stubGlobal('fetch', fetchMock)
    const { root } = await render(fixture({ scheduler: snap() }))

    click(root.querySelector('[data-act="sched-run"][data-rule="watch-docs"]'))
    await Promise.resolve()
    expect(fetchMock).not.toHaveBeenCalled()

    click(root.querySelector('[data-act="sched-run"][data-rule="weekly-notes"]'))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(path).toBe('/api/scheduler/rules/weekly-notes/run')
    expect(init.method).toBe('POST')
  })

  it('pause all posts the toggle and flips to resume all', async () => {
    const fetchMock = vi.fn(async (_path: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { paused: boolean }
      return { ok: true, status: 200, json: async () => snap({ paused: body.paused }) }
    })
    vi.stubGlobal('fetch', fetchMock)
    const { root } = await render(fixture({ scheduler: snap() }))

    const toggle = root.querySelector('.sched-pause')
    expect(text(toggle)).toBe('pause all')
    expect(toggle?.getAttribute('aria-pressed')).toBe('false')

    click(toggle)
    await vi.waitFor(() => expect(text(root.querySelector('.sched-pause'))).toBe('resume all'))
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(path).toBe('/api/scheduler/pause')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ paused: true })
    expect(root.querySelector('.sched-pause')?.getAttribute('aria-pressed')).toBe('true')

    click(root.querySelector('.sched-pause'))
    await vi.waitFor(() => expect(text(root.querySelector('.sched-pause'))).toBe('pause all'))
    const second = fetchMock.mock.calls[1] as unknown as [string, RequestInit]
    expect(JSON.parse(String(second[1].body))).toEqual({ paused: false })
  })

  it('a 404 from /api/scheduler renders no scheduler section (flag-off parity)', async () => {
    const { root } = await render(fixture())
    expect(root.querySelector('.scheduler')).toBeNull()
    expect(root.querySelectorAll('.sched-row')).toHaveLength(0)
    expect(root.querySelector('.scheduler-note')).toBeNull()
    expect(text(root)).not.toContain('Scheduler ·')
  })

  it('a failed scheduler fetch shows the footer note and zero scheduler rows', async () => {
    const data = fixture()
    const failing = vi.fn(async (path: string) => {
      if (path === '/api/scheduler') throw new Error('scheduler down')
      if (path === '/api/rooms') return { snapshot: data.rooms }
      if (path === '/api/roster') return { roster: data.roster }
      if (path === '/api/people/meta') return data.meta
      if (path === '/api/inbox') return { snapshot: data.inbox }
      if (path === '/api/focus') return {}
      return {}
    })
    const root = document.createElement('main')
    root.id = 'root'
    document.body.appendChild(root)
    roots.push(root)
    const ui = createPeopleUi(root, { fetchJson: failing, openExternal: vi.fn() })
    await ui.refresh()

    expect(text(root.querySelector('.scheduler-note'))).toBe('scheduler unavailable')
    expect(root.querySelector('.scheduler')).toBeNull()
    expect(root.querySelectorAll('.sched-row')).toHaveLength(0)
  })
})

describe('delegation (S6)', () => {
  function auditLine(
    at: string,
    roomId: string,
    tool: DelegationAuditLine['tool'],
    outcome: DelegationAuditLine['outcome'],
    detail?: string
  ): DelegationAuditLine {
    return { at, roomId, tool, outcome, ...(detail === undefined ? {} : { detail }) }
  }

  const AUDIT: DelegationAuditLine[] = [
    auditLine('2026-12-03T12:05:00.000Z', 'vcc-viz', 'vclaw_room_publish', 'denied', 'approval declined'),
    auditLine('2026-12-03T12:00:00.000Z', 'vcc-viz', 'vclaw_room_crawl', 'ok', '12 frames'),
    auditLine('2026-12-03T12:10:00.000Z', 'docs-room', 'vclaw_kb_search', 'capped'),
    auditLine('2026-12-03T11:55:00.000Z', 'vcc-viz', 'vclaw_room_publish', 'refused'),
  ]

  function snap(overrides: Partial<DelegationSnapshot> = {}): DelegationSnapshot {
    return {
      state: 'live',
      policies: [
        { roomId: 'salon-ai', mode: 'off', caps: { turnsPerHour: 30, publishesPerHour: 5 } },
        { roomId: 'vcc-viz', mode: 'copilot', caps: { turnsPerHour: 30, publishesPerHour: 5 } },
        { roomId: 'docs-room', mode: 'autonomous', caps: { turnsPerHour: 12, publishesPerHour: 2 } },
      ],
      audit: AUDIT,
      usage: [{ roomId: 'vcc-viz', turns: 2, publishes: 1 }],
      ...overrides,
    }
  }

  function delegRow(root: HTMLElement, roomId: string): HTMLElement | null {
    return root.querySelector<HTMLElement>(`[data-deleg-row="${roomId}"]`)
  }

  function delegSelect(root: HTMLElement, roomId: string): HTMLSelectElement | null {
    return root.querySelector<HTMLSelectElement>(`[data-act="deleg-mode"][data-room="${roomId}"]`)
  }

  it('renders per-room policy selects, the mode tools vocabulary and newest-first audit', async () => {
    const { root } = await render(fixture({ delegation: snap() }))
    const section = root.querySelector('.delegation')
    expect(section).not.toBeNull()
    expect(text(section?.querySelector('.section-title'))).toBe('Delegation · 3 rooms')
    expect(text(root.querySelector('.deleg-state'))).toBe('live')
    expect(root.querySelectorAll('.deleg-row')).toHaveLength(3)

    expect(delegSelect(root, 'vcc-viz')?.value).toBe('copilot')
    expect(text(delegRow(root, 'vcc-viz')?.querySelector('.deleg-tools'))).toBe(
      'crawl · search · + publish · dom'
    )
    expect(delegSelect(root, 'docs-room')?.value).toBe('autonomous')

    const auditRows = [...root.querySelectorAll('.deleg-audit-row')].map((el) => text(el))
    expect(auditRows).toHaveLength(4)
    expect(auditRows[0]).toContain('search')
    expect(auditRows[0]).toContain('#docs-room')
    expect(auditRows[0]).toContain('capped')
    expect(auditRows[1]).toContain('publish')
    expect(auditRows[1]).toContain('denied')
    expect(auditRows[1]).toContain('approval declined')
    expect(auditRows[2]).toContain('crawl')
    expect(auditRows[2]).toContain('12 frames')
    expect(auditRows[3]).toContain('refused')
    expect(root.querySelectorAll('.deleg-time')).toHaveLength(4)
    for (const time of root.querySelectorAll('.deleg-time')) {
      expect(text(time)).toMatch(/^\d{2}:\d{2}$/)
    }
  })

  it('Off mounts no tools and Autonomous carries the caps note', async () => {
    const { root } = await render(fixture({ delegation: snap() }))
    expect(text(delegRow(root, 'salon-ai')?.querySelector('.deleg-tools'))).toBe('no tools')
    expect(delegRow(root, 'salon-ai')?.querySelector('.deleg-caps')).toBeNull()

    expect(text(delegRow(root, 'docs-room')?.querySelector('.deleg-caps'))).toBe(
      '≤ 12/h turns · ≤ 2/h publishes'
    )
    expect(delegRow(root, 'vcc-viz')?.querySelector('.deleg-caps')).toBeNull()
  })

  it('select POSTs the chosen mode once and reflects the returned snapshot', async () => {
    const updated = snap({
      policies: [
        { roomId: 'salon-ai', mode: 'off', caps: { turnsPerHour: 30, publishesPerHour: 5 } },
        { roomId: 'vcc-viz', mode: 'observer', caps: { turnsPerHour: 30, publishesPerHour: 5 } },
        { roomId: 'docs-room', mode: 'autonomous', caps: { turnsPerHour: 12, publishesPerHour: 2 } },
      ],
    })
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => updated,
    }))
    vi.stubGlobal('fetch', fetchMock)
    const { root, fetchJson } = await render(fixture({ delegation: snap() }))
    const reads = fetchJson.mock.calls.filter((call) => call[0] === '/api/delegation').length

    const select = delegSelect(root, 'vcc-viz')
    expect(select).not.toBeNull()
    if (select !== null) {
      select.value = 'observer'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(path).toBe('/api/delegation/rooms/vcc-viz/policy')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ mode: 'observer' })

    await vi.waitFor(() =>
      expect(text(delegRow(root, 'vcc-viz')?.querySelector('.deleg-tools'))).toBe('crawl · search')
    )
    expect(delegSelect(root, 'vcc-viz')?.value).toBe('observer')
    expect(fetchJson.mock.calls.filter((call) => call[0] === '/api/delegation').length).toBe(reads)
  })

  it('maps audit outcomes to the failed/denied/capped pill classes', async () => {
    const outcomes: DelegationAuditLine[] = [
      auditLine('2026-12-03T12:00:00.000Z', 'vcc-viz', 'vclaw_room_crawl', 'ok'),
      auditLine('2026-12-03T12:01:00.000Z', 'vcc-viz', 'vclaw_room_publish', 'approved'),
      auditLine('2026-12-03T12:02:00.000Z', 'vcc-viz', 'vclaw_room_publish', 'denied'),
      auditLine('2026-12-03T12:03:00.000Z', 'vcc-viz', 'vclaw_room_publish', 'capped'),
      auditLine('2026-12-03T12:04:00.000Z', 'vcc-viz', 'vclaw_room_publish', 'refused'),
    ]
    const { root } = await render(fixture({ delegation: snap({ audit: outcomes }) }))

    const pill = (outcome: string): Element | null =>
      [...root.querySelectorAll('.deleg-pill')].find((el) => text(el) === outcome) ?? null
    expect(pill('ok')?.classList.contains('ok')).toBe(true)
    expect(pill('approved')?.classList.contains('approved')).toBe(true)
    expect(pill('denied')?.classList.contains('denied')).toBe(true)
    expect(pill('capped')?.classList.contains('capped')).toBe(true)
    expect(pill('refused')?.classList.contains('failed')).toBe(true)
  })

  it('a 404 from /api/delegation renders no delegation section (flag-off parity)', async () => {
    const { root } = await render(fixture())
    expect(root.querySelector('.delegation')).toBeNull()
    expect(root.querySelectorAll('.deleg-row')).toHaveLength(0)
    expect(root.querySelector('.delegation-note')).toBeNull()
    expect(text(root)).not.toContain('Delegation ·')
  })

  it('a failed delegation fetch shows the footer note and zero rows', async () => {
    const data = fixture({ delegation: snap() })
    const failing = vi.fn(async (path: string) => {
      if (path === '/api/delegation') throw new Error('delegation down')
      if (path === '/api/rooms') return { snapshot: data.rooms }
      if (path === '/api/roster') return { roster: data.roster }
      if (path === '/api/people/meta') return data.meta
      if (path === '/api/inbox') return { snapshot: data.inbox }
      if (path === '/api/scheduler') throw Object.assign(new Error(`${path} → 404`), { status: 404 })
      if (path === '/api/focus') return {}
      return {}
    })
    const root = document.createElement('main')
    root.id = 'root'
    document.body.appendChild(root)
    roots.push(root)
    const ui = createPeopleUi(root, { fetchJson: failing, openExternal: vi.fn() })
    await ui.refresh()

    expect(text(root.querySelector('.delegation-note'))).toBe('delegation unavailable')
    expect(root.querySelector('.delegation')).toBeNull()
    expect(root.querySelectorAll('.deleg-row')).toHaveLength(0)
    expect(root.querySelectorAll('.deleg-audit-row')).toHaveLength(0)
  })
})
