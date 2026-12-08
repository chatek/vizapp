// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PeoplePanel } from '../../src/components/inspector/PeoplePanel'
import {
  buildPeerDetailBatch,
  isPeerDetailBatchValid,
  PEOPLE_DETAIL_CATALOG_ID,
  peerDetailSurfaceId,
} from '../../src/components/inspector/people-a2ui-card'
import { publishFabricRoster, type FabricRosterEntry } from '../../src/lib/events'
import type { VclawInboxSnapshot } from '../../src/types/api'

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
  messages: [],
  lastSeq: 0,
  unread: 0,
  sessionOpen: true,
  observedAt: '2026-11-30T09:05:00Z',
})

let container: HTMLDivElement
let root: Root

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
  vi.restoreAllMocks()
})

const renderPeople = async (rosterEntries: FabricRosterEntry[]) => {
  await act(async () => { root.render(<PeoplePanel showId="show-ref-42"/>) })
  await act(async () => {})
  act(() => publishFabricRoster(rosterEntries))
  await act(async () => {})
}

const clickRow = (handle: string) => {
  const row = [...container.querySelectorAll<HTMLElement>('.people-row')]
    .find((candidate) => candidate.querySelector('.people-row__name')?.textContent?.includes(`@${handle}`))
  act(() => row!.querySelector<HTMLElement>('.people-row__main')!.click())
}

/** Let the dynamic `import('@/a2ui/runtime')` resolve: it needs real
 * event-loop time in act cycles — microtask-only flushes never settle the
 * lazy A2UI chunk (this test intentionally exercises the module-loading
 * boundary, so an executor-form sleep is the honest primitive here). */
const settle = async () => {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => { setTimeout(resolve, 200) })
    })
    if (container.querySelector('.people-a2ui-detail') !== null) return
  }
}

describe('peer detail batch builder (pure)', () => {
  it('builds exactly two messages: createSurface then updateComponents, no action keys', () => {
    const surfaceId = peerDetailSurfaceId('alice')
    const batch = buildPeerDetailBatch(
      { handle: 'alice', kind: 'human', presenceLabel: 'online', consentLabel: 'consent: not connected' },
      surfaceId,
      PEOPLE_DETAIL_CATALOG_ID,
    )
    expect(batch).toHaveLength(2)
    expect(batch[0]).toMatchObject({ version: '1.0', surfaceId, catalogId: PEOPLE_DETAIL_CATALOG_ID, sendDataModel: false })
    expect(JSON.stringify(batch)).not.toMatch(/"action"/)
    expect(isPeerDetailBatchValid(batch, PEOPLE_DETAIL_CATALOG_ID)).toBe(true)
  })

  it('rejects a batch carrying an action key anywhere', () => {
    const batch = buildPeerDetailBatch(
      { handle: 'x', kind: 'agent', presenceLabel: 'online', consentLabel: 'consent: connected' },
      peerDetailSurfaceId('x'),
      PEOPLE_DETAIL_CATALOG_ID,
    )
    const poisoned = JSON.parse(JSON.stringify(batch)) as Record<string, unknown>[]
    const components = poisoned[1].updateComponents as Record<string, unknown>[]
    components[1].action = { intent: 'connect' }
    expect(isPeerDetailBatchValid(poisoned, PEOPLE_DETAIL_CATALOG_ID)).toBe(false)
  })
})

describe('people tab A2UI detail card (selection)', () => {
  it('renders the detail with the handle when a row body is clicked', async () => {
    await renderPeople([entry()])
    clickRow('alice')
    await settle()
    const section = container.querySelector('.people-a2ui-detail')
    expect(section).not.toBeNull()
    expect(section!.getAttribute('aria-label')).toBe('A2UI DETAIL · alice')
    expect(section!.textContent).toContain('alice')
    const pressed = container.querySelector<HTMLElement>('.people-row__main')
    expect(pressed!.getAttribute('aria-pressed')).toBe('true')
  }, 20_000)

  it('an offline peer detail is freshness, never availability', async () => {
    await renderPeople([entry({ online: false, lastSeenMs: Date.now() - 2 * 60 * 60 * 1000 })])
    clickRow('alice')
    await settle()
    const section = container.querySelector('.people-a2ui-detail')
    expect(section).not.toBeNull()
    expect(section!.textContent).toContain('last seen')
    expect(section!.textContent?.toLowerCase()).not.toContain('offline')
  }, 20_000)

  it('deselect clears the detail', async () => {
    await renderPeople([entry()])
    clickRow('alice')
    await settle()
    expect(container.querySelector('.people-a2ui-detail')).not.toBeNull()
    act(() => container.querySelector<HTMLElement>('.people-row__main')!.click())
    await act(async () => {})
    expect(container.querySelector('.people-a2ui-detail')).toBeNull()
    expect(container.querySelector<HTMLElement>('.people-row__main')!.getAttribute('aria-pressed')).toBe('false')
  }, 20_000)

  it('rendered card data carries no action keys', async () => {
    await renderPeople([entry()])
    clickRow('alice')
    await settle()
    const section = container.querySelector('.people-a2ui-detail')!
    expect(section.textContent).toContain('Read-only detail')
    expect(JSON.stringify(section.outerHTML)).not.toMatch(/"action"/)
  }, 20_000)

  it('switching peers rebuilds the detail with the new handle, one card at a time', async () => {
    await renderPeople([entry(), entry({ nodeId: 'node-bob-0002', handle: 'bob' })])
    clickRow('alice')
    await settle()
    expect(container.querySelectorAll('.people-a2ui-detail')).toHaveLength(1)
    expect(container.querySelector('.people-a2ui-detail')!.getAttribute('aria-label')).toBe('A2UI DETAIL · alice')
    clickRow('bob')
    await act(async () => {})
    const section = container.querySelector('.people-a2ui-detail')!
    expect(container.querySelectorAll('.people-a2ui-detail')).toHaveLength(1)
    expect(section.getAttribute('aria-label')).toBe('A2UI DETAIL · bob')
    expect(section.textContent).toContain('bob')
  }, 20_000)

  it('null peer renders nothing and a collapsed roster hides the detail', async () => {
    await renderPeople([entry()])
    expect(container.querySelector('.people-a2ui-detail')).toBeNull()
    // Collapse the roster via its toggle.
    act(() => container.querySelector<HTMLElement>('.people-caption__toggle')!.click())
    await act(async () => {})
    expect(document.getElementById('people-roster-content')).toBeNull()
    expect(container.querySelector('.people-a2ui-detail')).toBeNull()
  })
})
