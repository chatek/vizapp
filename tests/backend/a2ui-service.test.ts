import { describe, expect, it, vi } from 'vitest'

import type { A2uiSurfaceEvent } from '../../src/types/a2ui'
import { buildPersonCardBatch } from '../../electron/main/people/a2ui-card'
import { createA2uiService, type A2uiServiceOptions } from '../../electron/main/people/a2ui-service'
import { RoomsRefusalError, type RoomsService } from '../../electron/main/people/rooms-service'

const INPUT = {
  roomId: 'room-1',
  name: 'Alice',
  handle: 'personal/alice-h',
}

/** A RoomsService whose every unused verb is an inert spy; `send` is the seam under test. */
function fakeRooms(overrides: Partial<Pick<RoomsService, 'send' | 'stop'>> = {}): RoomsService {
  return {
    snapshot: vi.fn(),
    roster: vi.fn(),
    join: vi.fn(async () => undefined),
    leave: vi.fn(async () => undefined),
    send: overrides.send ?? vi.fn(async () => ({ frameId: 'frame-1' })),
    replay: vi.fn(() => { throw new Error('not used') }),
    start: vi.fn(async () => undefined),
    stop: overrides.stop ?? vi.fn(async () => undefined),
    auditLines: vi.fn(() => []),
  }
}

function serviceHarness(fake: RoomsService) {
  const startRooms = vi.fn(async () => fake)
  const options: A2uiServiceOptions = { startRooms }
  const service = createA2uiService(options)
  return { service, startRooms }
}

describe('createA2uiService', () => {
  it('validates input before lazily creating the rooms seam', async () => {
    const fake = fakeRooms()
    const { service, startRooms } = serviceHarness(fake)
    try {
      await expect(service.publishPersonCard({ ...INPUT, roomId: 'bad room with spaces' })).resolves.toEqual({ ok: false, error: 'invalid_room' })
      await expect(service.publishPersonCard({ ...INPUT, name: '' })).resolves.toEqual({ ok: false, error: 'invalid_name' })
      await expect(service.publishPersonCard({ ...INPUT, handle: '' })).resolves.toEqual({ ok: false, error: 'invalid_handle' })
      await expect(service.publishPersonCard({ ...INPUT, role: 42 as unknown as string })).resolves.toEqual({ ok: false, error: 'invalid_role' })
      await expect(service.publishPersonCard({ ...INPUT, topics: 'x'.repeat(257) })).resolves.toEqual({ ok: false, error: 'invalid_topics' })
      expect(startRooms).not.toHaveBeenCalled()
      expect(fake.send).not.toHaveBeenCalled()
    } finally {
      await service.stop()
    }
  })

  it('sends exactly one class:"a2ui" frame whose text parses back to the built batch', async () => {
    const fake = fakeRooms()
    const { service, startRooms } = serviceHarness(fake)
    try {
      const result = await service.publishPersonCard(INPUT)
      expect(result).toEqual({ ok: true, surfaceId: buildPersonCardBatch(INPUT).surfaceId, frameId: 'frame-1' })
      expect(startRooms).toHaveBeenCalledTimes(1)
      expect(fake.send).toHaveBeenCalledTimes(1)
      const [roomId, frame] = (fake.send as ReturnType<typeof vi.fn>).mock.calls[0] as [string, { class?: string; text: string; annotation?: unknown; tags?: Record<string, string> }]
      expect(roomId).toBe(INPUT.roomId)
      expect(frame.class).toBe('a2ui')
      expect(frame.annotation).toBeUndefined()
      const batch = buildPersonCardBatch(INPUT)
      expect(JSON.parse(frame.text)).toEqual(batch.messages)
      expect(frame.tags).toEqual({ '+arc.tikoly.com/a2ui': batch.surfaceId })
    } finally {
      await service.stop()
    }
  })

  it('emits exactly one surface event per successful send', async () => {
    const fake = fakeRooms()
    const { service } = serviceHarness(fake)
    const events: A2uiSurfaceEvent[] = []
    const off = service.onSurfaces((event) => events.push(event))
    try {
      await service.publishPersonCard(INPUT)
      off()
      await service.publishPersonCard(INPUT)
      expect(events).toHaveLength(1)
      expect(events[0].surface.surfaceId).toBe(buildPersonCardBatch(INPUT).surfaceId)
      expect(events[0].surface.frameId).toBe('frame-1')
      expect(events[0].surface.messages).toEqual(buildPersonCardBatch(INPUT).messages)
      expect(typeof events[0].surface.publishedAt).toBe('string')
      expect(Number.isNaN(Date.parse(events[0].surface.publishedAt))).toBe(false)
    } finally {
      await service.stop()
    }
  })

  it('reuses the lazily created rooms seam across publishes', async () => {
    const fake = fakeRooms()
    const { service, startRooms } = serviceHarness(fake)
    try {
      await service.publishPersonCard(INPUT)
      await service.publishPersonCard(INPUT)
      expect(startRooms).toHaveBeenCalledTimes(1)
      expect(fake.send).toHaveBeenCalledTimes(2)
    } finally {
      await service.stop()
    }
    expect(startRooms).toHaveBeenCalledTimes(1)
  })

  it('maps rooms refusals to their typed refusal code', async () => {
    const refusing = fakeRooms({
      send: vi.fn(async () => { throw new RoomsRefusalError('room_not_joined', 'room room-1 is not joined') }),
    })
    const { service } = serviceHarness(refusing)
    try {
      await expect(service.publishPersonCard(INPUT)).resolves.toEqual({ ok: false, error: 'room_not_joined' })
    } finally {
      await service.stop()
    }

    const off = fakeRooms({
      send: vi.fn(async () => { throw new RoomsRefusalError('rooms_off', 'rooms flag is off') }),
    })
    const offService = createA2uiService({ startRooms: async () => off })
    try {
      await expect(offService.publishPersonCard(INPUT)).resolves.toEqual({ ok: false, error: 'rooms_off' })
    } finally {
      await offService.stop()
    }
  })

  it('maps unexpected send failures to a bounded error message', async () => {
    const long = 'x'.repeat(300)
    const failing = fakeRooms({
      send: vi.fn(async () => { throw new Error(long) }),
    })
    const { service } = serviceHarness(failing)
    try {
      const result = await service.publishPersonCard(INPUT)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error).toContain('x')
        expect(result.error.length).toBeLessThanOrEqual(200)
      }
    } finally {
      await service.stop()
    }
  })

  it('maps a rejected rooms start to a typed failure and retries the factory later', async () => {
    const fake = fakeRooms()
    let fail = true
    const startRooms = vi.fn(async () => {
      if (fail) throw new Error('no identity')
      return fake
    })
    const service = createA2uiService({ startRooms })
    try {
      const first = await service.publishPersonCard(INPUT)
      expect(first.ok).toBe(false)
      if (!first.ok) expect(first.error).toBe('no identity')
      expect(fake.send).not.toHaveBeenCalled()
      fail = false
      await expect(service.publishPersonCard(INPUT)).resolves.toMatchObject({ ok: true, frameId: 'frame-1' })
      expect(startRooms).toHaveBeenCalledTimes(2)
    } finally {
      await service.stop()
    }
  })

  it('keeps a bounded in-memory surface list, latest last', async () => {
    let next = 0
    const fake = fakeRooms({
      send: vi.fn(async () => {
        next += 1
        return { frameId: `frame-${next}` }
      }),
    })
    const { service } = serviceHarness(fake)
    try {
      for (let i = 0; i < 55; i += 1) {
        const result = await service.publishPersonCard({ ...INPUT, handle: `personal/peer-${i}-h` })
        expect(result.ok).toBe(true)
      }
      const surfaces = service.surfaces()
      expect(surfaces).toHaveLength(50)
      expect(surfaces.at(-1)?.frameId).toBe('frame-55')
      expect(surfaces[0]?.frameId).toBe('frame-6')
      // Latest last: strictly increasing frame ids.
      for (let i = 1; i < surfaces.length; i += 1) {
        expect(Number(surfaces[i].frameId.slice(6))).toBeGreaterThan(Number(surfaces[i - 1].frameId.slice(6)))
      }
    } finally {
      await service.stop()
    }
  })

  it('stop halts the service, stops the started seam and drops listeners', async () => {
    const fake = fakeRooms()
    const { service, startRooms } = serviceHarness(fake)
    const events: A2uiSurfaceEvent[] = []
    service.onSurfaces((event) => events.push(event))
    await service.publishPersonCard(INPUT)
    await service.stop()
    expect(startRooms).toHaveBeenCalledTimes(1)
    expect(fake.stop).toHaveBeenCalledTimes(1)
    expect(events).toHaveLength(1)
    await expect(service.publishPersonCard(INPUT)).resolves.toEqual({ ok: false, error: 'stopped' })
    expect(fake.send).toHaveBeenCalledTimes(1)
  })
})
