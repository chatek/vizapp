import { describe, expect, expectTypeOf, it } from 'vitest'

import type { PrimeWorkApi } from '../../src/types/api'
import type {
  A2uiApi,
  A2uiPersonCardInput,
  A2uiSendPersonCardResult,
  A2uiSurface,
  A2uiSurfaceEvent,
  A2uiWireMessage,
} from '../../src/types/a2ui'

/**
 * The exact public type contract the main slice and the renderer build against.
 * These assertions are compile-time: a drift on either side fails typecheck
 * here, in this suite, not at first runtime IPC.
 */
describe('a2ui type contract', () => {
  it('exposes window.prime.a2ui as A2uiApi through the PrimeWorkApi augmentation', () => {
    expectTypeOf<PrimeWorkApi['a2ui']>().toEqualTypeOf<A2uiApi>()
  })

  it('pins the sendPersonCard signature and typed result', () => {
    expectTypeOf<A2uiApi['sendPersonCard']>()
      .toEqualTypeOf<(input: A2uiPersonCardInput) => Promise<A2uiSendPersonCardResult>>()
    expectTypeOf<A2uiSendPersonCardResult>().toEqualTypeOf<
      { ok: true; surfaceId: string; frameId: string } | { ok: false; error: string }
    >()
  })

  it('pins the onSurfaces subscription with an unsubscribe', () => {
    expectTypeOf<A2uiApi['onSurfaces']>()
      .toEqualTypeOf<(callback: (event: A2uiSurfaceEvent) => void) => () => void>()
    expectTypeOf<A2uiSurfaceEvent['surface']>().toEqualTypeOf<A2uiSurface>()
    expectTypeOf<A2uiSurface['messages']>().toEqualTypeOf<A2uiWireMessage[]>()
  })

  it('keeps the wire message open but version-pinned', () => {
    const createSurface: A2uiWireMessage = {
      version: '1.0',
      surfaceId: 'a2ui.room-1.0a1b2c3d',
      catalogId: 'https://vizmaster.app/a2ui/catalog/v1',
      sendDataModel: false,
      createSurface: { surfaceId: 'a2ui.room-1.0a1b2c3d', sendDataModel: false },
    }
    expect(createSurface.version).toBe('1.0')
    // A wrong literal is a type error, not a runtime surprise.
    expectTypeOf<'1.0'>().toEqualTypeOf<A2uiWireMessage['version']>()
  })

  it('accepts a well-formed surface event end to end', () => {
    const input: A2uiPersonCardInput = { roomId: 'room-1', name: 'Alice', handle: 'personal/alice-h' }
    const surface: A2uiSurface = {
      surfaceId: 'a2ui.room-1.0a1b2c3d',
      messages: [],
      frameId: 'frame-1',
      publishedAt: '2026-12-06T00:00:00.000Z',
    }
    const event: A2uiSurfaceEvent = { surface }
    const api: A2uiApi = {
      async sendPersonCard() {
        void input
        return { ok: true, surfaceId: surface.surfaceId, frameId: surface.frameId }
      },
      onSurfaces(callback) {
        callback(event)
        return () => undefined
      },
    }
    expect(api).toBeDefined()
    expect(event.surface.frameId).toBe('frame-1')
  })
})
