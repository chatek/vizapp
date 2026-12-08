import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startFabricRosterBridge, subscribeFabricPresence, subscribeFabricRoster, type FabricRosterEntry } from '../../src/lib/events'
import type { VclawRosterApi, VclawRosterPeer, VclawRosterSnapshot } from '../../src/types/roster'

const peer = (over: Partial<VclawRosterPeer> = {}): VclawRosterPeer => ({
  key: 'n-1',
  handle: 'ada',
  displayName: 'Ada',
  kind: 'agent',
  presence: 'active',
  lastSeenMs: 1000,
  claimedOnly: false,
  source: 'room-roster-kv',
  nodeId: 'node-1',
  ...over,
})

const snapshot = (over: Partial<VclawRosterSnapshot> = {}): VclawRosterSnapshot => ({
  source: 'room-roster-kv',
  observedAt: '2026-11-30T00:00:00Z',
  peers: [peer()],
  ...over,
})

const fakeApi = (readImpl: () => Promise<VclawRosterSnapshot>): VclawRosterApi & { fireChanged: (s: VclawRosterSnapshot) => void } => {
  let changed: ((s: VclawRosterSnapshot) => void) | undefined
  return {
    read: readImpl,
    refresh: readImpl,
    onChanged(cb: (s: VclawRosterSnapshot) => void) {
      changed = cb
      return () => { changed = undefined }
    },
    fireChanged(s: VclawRosterSnapshot) { changed?.(s) },
  }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('startFabricRosterBridge catch-up retry', () => {
  it('retries past the IPC authorize race and applies the second read once', async () => {
    let calls = 0
    const rostered: string[][] = []
    const api = fakeApi(async () => {
      calls += 1
      if (calls === 1) throw new Error('IPC sender is not authorized')
      return snapshot({ observedAt: '2026-11-30T00:00:01Z', peers: [peer({ key: 'n-2', nodeId: 'node-2' })] })
    })
    const unsubRoster = subscribeFabricRoster((entries) => rostered.push(entries.map((e) => e.nodeId)))
    const seenPresence: string[] = []
    const unsubPresence = subscribeFabricPresence((entries) => seenPresence.push(...entries.map((e) => e.nodeId)))

    const teardown = startFabricRosterBridge(api)
    await vi.advanceTimersByTimeAsync(1000)

    expect(calls).toBe(2)
    expect(rostered).toEqual([['node-2']])
    expect(seenPresence).toEqual(['node-2'])

    teardown()
    unsubRoster()
    unsubPresence()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toBe(2)
  })

  it('gives up after five attempts so the poll owns recovery', async () => {
    let calls = 0
    const rostered: unknown[] = []
    const api = fakeApi(async () => {
      calls += 1
      throw new Error('IPC sender is not authorized')
    })
    const unsubRoster = subscribeFabricRoster((entries) => rostered.push(entries))
    const teardown = startFabricRosterBridge(api)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(calls).toBe(5)
    expect(rostered).toEqual([])
    expect(vi.getTimerCount()).toBe(0)

    // The poll path still repaints after the catch-up gave up.
    api.fireChanged(snapshot({ observedAt: '2026-11-30T00:00:02Z', peers: [peer({ key: 'n-3', nodeId: 'node-3' })] }))
    expect(rostered).toHaveLength(1)

    teardown()
    unsubRoster()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toBe(5)
  })

  it('does not retry when the first read succeeds', async () => {
    let calls = 0
    const rostered: string[][] = []
    const api = fakeApi(async () => {
      calls += 1
      return snapshot({ peers: [peer({ key: 'n-4', nodeId: 'node-4' })] })
    })
    const unsubRoster = subscribeFabricRoster((entries) => rostered.push(entries.map((e) => e.nodeId)))
    const teardown = startFabricRosterBridge(api)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(calls).toBe(1)
    expect(rostered).toEqual([['node-4']])
    expect(vi.getTimerCount()).toBe(0)

    teardown()
    unsubRoster()
  })

})

describe('startFabricRosterBridge forwarded events', () => {
  it('claims spool rows without nodeId and drops presence for them', async () => {
    const rostered: string[][] = []
    const unsubRoster = subscribeFabricRoster((entries) => rostered.push(entries.map((e) => e.nodeId)))
    const presenceSeen: string[] = []
    const unsubPresence = subscribeFabricPresence((entries) => presenceSeen.push(...entries.map((e) => e.nodeId)))
    const api = fakeApi(async () => snapshot({ peers: [] }))
    const teardown = startFabricRosterBridge(api)
    api.fireChanged(snapshot({
      observedAt: '2026-11-30T00:00:03Z',
      peers: [
        peer({ key: 'claim-x', nodeId: undefined, claimedOnly: true, presence: 'stale' }),
        peer({ key: 'room/alice', nodeId: undefined, claimedOnly: true, presence: 'recent' }),
        peer({ key: 'n-5', nodeId: 'node-5', presence: 'recent' }),
      ],
    }))
    expect(rostered).toEqual([['claim-x/claimed', 'room/alice', 'node-5']])
    expect(presenceSeen).toEqual(['node-5'])
    teardown()
    unsubRoster()
    unsubPresence()
    await vi.advanceTimersByTimeAsync(10_000)
  })

  it('ignores a degraded snapshot with no peers and stale observations', async () => {
    const rostered: unknown[] = []
    const unsubRoster = subscribeFabricRoster((entries) => rostered.push(entries))
    const api = fakeApi(async () => snapshot({ peers: [peer({ key: 'n-6', nodeId: 'node-6' })] }))
    const teardown = startFabricRosterBridge(api)
    await vi.advanceTimersByTimeAsync(1000)
    const appliedBefore = JSON.parse(JSON.stringify(rostered)) as unknown[]
    api.fireChanged(snapshot({ observedAt: '2026-11-30T00:00:09Z', degraded: 'roster kv down', peers: [] }))
    expect(rostered).toEqual(appliedBefore) // unchanged by degraded empty
    api.fireChanged(snapshot({ observedAt: '2026-11-29T00:00:00Z', peers: [peer({ key: 'n-7', nodeId: 'node-7' })] }))
    expect(rostered).toHaveLength(1) // older observedAt than the applied read
    teardown()
    unsubRoster()
  })
})

// --- Canonical roster adapter (@vizmaster/schema) ---

describe('startFabricRosterBridge canonical adapter', () => {
  /** Publish one wire peer through the real bridge and return its renderer entry. */
  const adapt = (over: Partial<VclawRosterPeer> = {}): FabricRosterEntry => {
    let captured: FabricRosterEntry | undefined
    const unsub = subscribeFabricRoster((entries) => { captured = entries[0] })
    const teardown = startFabricRosterBridge({
      read: () => new Promise<VclawRosterSnapshot>(() => {}),
      onChanged: (callback) => {
        callback(snapshot({ peers: [peer(over)] }))
        return () => undefined
      },
    })
    teardown()
    unsub()
    return captured as FabricRosterEntry
  }

  it('maps a null verdict to unavailable and an absent verdict to none', () => {
    expect(adapt({ consentVerdict: null }).consent).toBe('unavailable')
    expect(adapt({ consentVerdict: undefined }).consent).toBe('none')
  })

  it('maps the allowed verdict to mutual', () => {
    expect(adapt({ consentVerdict: 'allowed' }).consent).toBe('mutual')
  })

  it('derives online from active/recent presence and keeps stale offline', () => {
    expect(adapt({ presence: 'recent' }).online).toBe(true)
    expect(adapt({ presence: 'stale' }).online).toBe(false)
  })

  it('keeps an unresolved owner/name key and marks a bare key as claimed', () => {
    expect(adapt({ key: 'owner/name', nodeId: undefined }).nodeId).toBe('owner/name')
    expect(adapt({ key: 'bare-key', nodeId: undefined }).nodeId).toBe('bare-key/claimed')
  })

  it('carries the canonical peer fields through to the renderer entry', () => {
    const entryOut = adapt({ key: 'claim-1', nodeId: undefined, claimedOnly: true, source: 'spool-claim' })
    expect(entryOut.key).toBe('claim-1')
    expect(entryOut.handle).toBe('ada')
    expect(entryOut.displayName).toBe('Ada')
    expect(entryOut.kind).toBe('agent')
    expect(entryOut.presence).toBe('active')
    expect(entryOut.lastSeenMs).toBe(1000)
    expect(entryOut.claimedOnly).toBe(true)
    expect(entryOut.source).toBe('spool-claim')
  })
})
