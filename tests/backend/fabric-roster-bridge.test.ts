import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startFabricRosterBridge, subscribeFabricPresence, subscribeFabricRoster } from '../../src/lib/events'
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

describe('G2 consent mapping', () => {
  it('drops an absent (no-principal) peer from both the roster and presence', async () => {
    const rostered: string[][] = []
    const unsubRoster = subscribeFabricRoster((entries) => rostered.push(entries.map((entry) => entry.nodeId)))
    const presenceSeen: string[] = []
    const unsubPresence = subscribeFabricPresence((entries) => presenceSeen.push(...entries.map((entry) => entry.nodeId)))
    const api = fakeApi(async () => snapshot({ peers: [] }))
    const teardown = startFabricRosterBridge(api)
    api.fireChanged(snapshot({
      observedAt: '2026-11-30T00:00:05Z',
      peers: [
        peer({ key: 'n-gone', nodeId: 'node-gone', consentVerdict: 'absent' }),
        peer({ key: 'n-kept', nodeId: 'node-kept', consentVerdict: 'allowed' }),
      ],
    }))
    expect(rostered).toEqual([['node-kept']])
    expect(presenceSeen).toEqual(['node-kept'])
    teardown()
    unsubRoster()
    unsubPresence()
    await vi.advanceTimersByTimeAsync(10_000)
  })

  it('maps mutual-required by direction: incoming→pending_incoming, outgoing or missing→pending_outgoing', async () => {
    const consents: Record<string, string> = {}
    const unsubRoster = subscribeFabricRoster((entries) => {
      for (const entry of entries) consents[entry.nodeId] = entry.consent
    })
    const api = fakeApi(async () => snapshot({ peers: [] }))
    const teardown = startFabricRosterBridge(api)
    api.fireChanged(snapshot({
      observedAt: '2026-11-30T00:00:06Z',
      peers: [
        peer({ key: 'n-in', nodeId: 'node-in', consentVerdict: 'mutual-required', consentDirection: 'incoming' }),
        peer({ key: 'n-out', nodeId: 'node-out', consentVerdict: 'mutual-required', consentDirection: 'outgoing' }),
        peer({ key: 'n-none', nodeId: 'node-none', consentVerdict: 'mutual-required' }),
        peer({ key: 'n-allowed', nodeId: 'node-allowed', consentVerdict: 'allowed' }),
      ],
    }))
    expect(consents).toEqual({
      'node-in': 'pending_incoming',
      'node-out': 'pending_outgoing',
      'node-none': 'pending_outgoing',
      'node-allowed': 'mutual',
    })
    teardown()
    unsubRoster()
    await vi.advanceTimersByTimeAsync(10_000)
  })
})
