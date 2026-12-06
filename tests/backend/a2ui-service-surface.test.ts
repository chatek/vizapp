import { describe, expect, it, vi } from 'vitest'

import type { A2uiSurfaceEvent, A2uiWireMessage } from '../../src/types/a2ui'
import { createA2uiService, type A2uiServiceOptions } from '../../electron/main/people/a2ui-service'
import { RoomsRefusalError, type RoomsService } from '../../electron/main/people/rooms-service'

// S2 generic path: `publishSurface` validates the batch with the pure A2UI
// validator, requires exactly one surface matching `surfaceId`, and publishes
// the same class:'a2ui' frame PersonCard does. An invalid batch drops whole.

const SURFACE_ID = 'composer.surface-1'

/** A valid two-message batch (createSurface + updateComponents) for one surface. */
function validMessages(surfaceId = SURFACE_ID): A2uiWireMessage[] {
  return [
    {
      version: '1.0',
      surfaceId,
      catalogId: 'https://vizmaster.app/a2ui/catalog/v1',
      sendDataModel: false,
      createSurface: { surfaceId, catalogId: 'https://vizmaster.app/a2ui/catalog/v1', sendDataModel: false },
    },
    {
      version: '1.0',
      surfaceId,
      updateComponents: [{ id: 'root', component: 'Text', text: 'hello' }],
    },
  ]
}

function fakeRooms(overrides: Partial<Pick<RoomsService, 'send'>> = {}): RoomsService {
  return {
    snapshot: vi.fn(),
    roster: vi.fn(),
    join: vi.fn(async () => undefined),
    leave: vi.fn(async () => undefined),
    send: overrides.send ?? vi.fn(async () => ({ frameId: 'frame-9' })),
    replay: vi.fn(() => { throw new Error('not used') }),
    start: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    auditLines: vi.fn(() => []),
  }
}

function harness(fake: RoomsService) {
  const startRooms = vi.fn(async () => fake)
  const service = createA2uiService({ startRooms } satisfies A2uiServiceOptions)
  return { service, startRooms }
}

describe('publishSurface (generic composer path)', () => {
  it('publishes one class:"a2ui" frame tagged with the surface id and announces it', async () => {
    const fake = fakeRooms()
    const { service, startRooms } = harness(fake)
    const events: A2uiSurfaceEvent[] = []
    const off = service.onSurfaces((event) => events.push(event))
    try {
      const messages = validMessages()
      const result = await service.publishSurface({ roomId: 'room-1', surfaceId: SURFACE_ID, messages })
      expect(result).toEqual({ ok: true, surfaceId: SURFACE_ID, frameId: 'frame-9' })
      expect(startRooms).toHaveBeenCalledTimes(1)
      const [roomId, frame] = (fake.send as ReturnType<typeof vi.fn>).mock.calls[0] as [string, { class?: string; text: string; tags?: Record<string, string> }]
      expect(roomId).toBe('room-1')
      expect(frame.class).toBe('a2ui')
      expect(JSON.parse(frame.text)).toEqual(messages)
      expect(frame.tags).toEqual({ '+arc.tikoly.com/a2ui': SURFACE_ID })
      expect(events).toHaveLength(1)
      expect(service.surfaces().map((surface) => surface.surfaceId)).toEqual([SURFACE_ID])
    } finally {
      off()
      await service.stop()
    }
  })

  it('drops an invalid surface whole: no frame, no stored surface, no event', async () => {
    const fake = fakeRooms()
    const { service } = harness(fake)
    const events: A2uiSurfaceEvent[] = []
    const off = service.onSurfaces((event) => events.push(event))
    try {
      // One bad message poisons the whole batch.
      const badMessages: A2uiWireMessage[] = [...validMessages(), { version: '2.0', surfaceId: SURFACE_ID, deleteSurface: {} } as unknown as A2uiWireMessage]
      const result = await service.publishSurface({ roomId: 'room-1', surfaceId: SURFACE_ID, messages: badMessages })
      expect(result.ok).toBe(false)
      expect(result).toMatchObject({ error: expect.stringContaining('invalid_surface') })
      // A mismatched surfaceId is refused even when every message is valid.
      const mismatch = await service.publishSurface({ roomId: 'room-1', surfaceId: 'other.surface', messages: validMessages() })
      expect(mismatch).toEqual({ ok: false, error: expect.stringContaining('invalid_surface') })
      expect(fake.send).not.toHaveBeenCalled()
      expect(events).toHaveLength(0)
      expect(service.surfaces()).toEqual([])
    } finally {
      off()
      await service.stop()
    }
  })

  it('validates shape bounds before touching the rooms seam', async () => {
    const fake = fakeRooms()
    const { service, startRooms } = harness(fake)
    try {
      expect(await service.publishSurface({ roomId: 'bad room', surfaceId: SURFACE_ID, messages: validMessages() }))
        .toEqual({ ok: false, error: 'invalid_room' })
      expect(await service.publishSurface({ roomId: 'room-1', surfaceId: 'has spaces', messages: validMessages() }))
        .toEqual({ ok: false, error: 'invalid_surface_id' })
      expect(await service.publishSurface({ roomId: 'room-1', surfaceId: SURFACE_ID, messages: [] }))
        .toEqual({ ok: false, error: 'invalid_messages' })
      expect(startRooms).not.toHaveBeenCalled()
      expect(fake.send).not.toHaveBeenCalled()
    } finally {
      await service.stop()
    }
  })

  it('maps rooms refusals onto the typed error', async () => {
    const refusalSend = (async () => { throw new RoomsRefusalError('rooms_off', 'rooms service offline') }) as unknown as RoomsService['send']
    const fake = fakeRooms({ send: refusalSend })
    const { service } = harness(fake)
    try {
      const result = await service.publishSurface({ roomId: 'room-1', surfaceId: SURFACE_ID, messages: validMessages() })
      expect(result).toEqual({ ok: false, error: 'rooms_off' })
    } finally {
      await service.stop()
    }
  })
})
