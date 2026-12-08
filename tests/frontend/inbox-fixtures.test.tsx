// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PeoplePanel } from '../../src/components/inspector/PeoplePanel'
import { INBOX_FIXTURES, isFixtureId } from '../../src/lib/inbox-fixtures'
import { retentionLossLine } from '../../src/lib/inbox-retention'
import { publishFabricRoster, type FabricRosterEntry } from '../../src/lib/events'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

/**
 * The fixture harness is a UI/UX prototyping tool, so its own contract is: every fixture
 * is a valid snapshot, the People composition renders each one through the SAME markup it
 * ships, and the loss line appears exactly when `expiredThrough` says so — never as an
 * inferred gap. The spool fixtures drive only the inbox section; the roster is independent.
 */
const peer = (overrides: Partial<FabricRosterEntry> = {}): FabricRosterEntry => ({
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
  consent: 'mutual',
  ...overrides,
})

describe('inbox prototype fixtures through the People composition', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    window.localStorage.clear()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    publishFabricRoster([])
    window.localStorage.clear()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const renderPeople = async () => {
    await act(async () => root.render(<PeoplePanel showId="show-ref-42"/>))
    await act(async () => {})
  }

  it('every fixture is internally consistent (counts, lastSeq, state vocabulary)', () => {
    for (const [id, snapshot] of Object.entries(INBOX_FIXTURES)) {
      expect(isFixtureId(id), id).toBe(true)
      expect(['live', 'cached', 'unavailable']).toContain(snapshot.state)
      expect(snapshot.lastSeq).toBe(snapshot.messages.reduce((max, item) => Math.max(max, item.seq), 0))
      expect(snapshot.unread).toBe(snapshot.messages.filter((item) => !item.read).length)
      expect(snapshot.messages.every((item) => item.kind === 'message')).toBe(true)
    }
  })

  it('a fixture with expiredThrough declares a loss, and one without does not', () => {
    expect(retentionLossLine(INBOX_FIXTURES['loss-line'].expiredThrough)).toMatch(/Gone for good up to seq 40/)
    expect(retentionLossLine(INBOX_FIXTURES['live-busy'].expiredThrough)).toBeUndefined()
  })

  it('renders the loss-line fixture below the roster with the loss line above the rows, never as an empty pane', async () => {
    window.localStorage.setItem('vclaw.inbox.fixture', 'loss-line')
    await renderPeople()
    expect(container.querySelector('.people-roster')).not.toBeNull()
    expect(container.querySelector('.people-split')).not.toBeNull()
    const loss = container.querySelector('.inbox-loss')
    expect(loss?.textContent).toContain('Gone for good up to seq 40')
    expect(container.querySelectorAll('.inbox-row').length).toBe(INBOX_FIXTURES['loss-line'].messages.length)
  })

  it('renders the threaded fixture with conversation ids present in the record', async () => {
    window.localStorage.setItem('vclaw.inbox.fixture', 'live-threaded')
    await renderPeople()
    expect(container.querySelector('.inbox-badge--live')?.textContent).toBe('LIVE')
    expect(container.querySelectorAll('.inbox-row').length).toBe(4)
    expect(INBOX_FIXTURES['live-threaded'].messages.filter((item) => item.conversationId === 'conv-m1').length).toBe(3)
  })

  it('consolidates the unavailable fixture with an unpublished roster into the signed-out block', async () => {
    window.localStorage.setItem('vclaw.inbox.fixture', 'unavailable')
    await renderPeople()
    expect(container.textContent).toContain("VClaw isn't set up on this host.")
    expect(container.querySelector('.inbox-badge')).toBeNull()
    expect(container.querySelectorAll('.people-row').length).toBe(0)
    expect(container.querySelectorAll('.people-panel button').length).toBe(0)
  })

  it('renders UNAVAILABLE as the spool section state (never an error) once a roster exists', async () => {
    window.localStorage.setItem('vclaw.inbox.fixture', 'unavailable')
    await renderPeople()
    act(() => publishFabricRoster([peer()]))
    expect(container.querySelector('.inbox-badge--unavailable')?.textContent).toBe('UNAVAILABLE')
    expect(container.querySelector('.inbox-panel')?.getAttribute('data-state')).toBe('unavailable')
    expect(document.body.textContent).toContain('no identity on this host')
    // The roster is healthy: no consolidated block, no roster banner.
    expect(container.querySelector('.people-panel--signed-out')).toBeNull()
    expect(container.querySelector('.people-banner')).toBeNull()
    expect(container.querySelectorAll('.people-row').length).toBe(1)
  })

  it('with no fixture selected it reads the real spool through preload (the prototype never touches prod data)', async () => {
    const read = vi.fn(() => Promise.resolve(INBOX_FIXTURES['cached-gaps']))
    const onChanged = vi.fn(() => () => undefined)
    vi.stubGlobal('prime', { inbox: { read, onChanged } })
    await renderPeople()
    expect(read).toHaveBeenCalledTimes(1)
    expect(container.querySelector('.inbox-badge--cached')?.textContent).toBe('CACHED')
    expect(container.querySelectorAll('.inbox-row').length).toBe(INBOX_FIXTURES['cached-gaps'].messages.length)
  })
})
