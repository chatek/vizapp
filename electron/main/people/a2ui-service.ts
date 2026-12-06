/**
 * S2 — the fail-closed A2UI publication service.
 *
 * Publishes A2UI surface batches onto the ARC room seam as `class:'a2ui'`
 * frames. The rooms service is created LAZILY through the existing
 * `startRoomsService()` factory — only on the first publish attempt — and is
 * reused for every later publish. With the flag off (or no usable identity)
 * the factory still resolves, to an inert service whose every verb raises a
 * typed `RoomsRefusalError`; this service maps those onto
 * `{ ok:false, error:<code> }`. Nothing here signs: a successful send IS the
 * signature boundary, because `ArcClient.send` signs the canonical frame
 * fields when the identity carries an NKey seed.
 *
 * Successfully published surfaces are kept in a bounded in-memory list
 * (latest last) and announced as one `A2uiSurfaceEvent` per send. Nothing is
 * persisted; a refusal never produces a surface.
 */

import type {
  A2uiPersonCardInput,
  A2uiSendPersonCardResult,
  A2uiSurface,
  A2uiSurfaceEvent,
} from '../../../src/types/a2ui'
import { A2UI_SURFACE_TAG, A2uiCardError, buildPersonCardBatch, type A2uiCardBatch } from './a2ui-card'
import { RoomsRefusalError, startRoomsService, type RoomsService } from './rooms-service'

/** Successfully published surfaces retained in memory (latest last). */
const SURFACES_MAX = 50

/** Input bounds; `roomId` shares the room plane's own charset. */
const ROOM_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/
const HANDLE_MAX_CHARS = 128
const NAME_MAX_CHARS = 128
const FIELD_MAX_CHARS = 256

export interface A2uiService {
  publishPersonCard(input: A2uiPersonCardInput): Promise<A2uiSendPersonCardResult>
  onSurfaces(callback: (event: A2uiSurfaceEvent) => void): () => void
  /** Bounded snapshot of successfully published surfaces, latest last. */
  surfaces(): A2uiSurface[]
  /** Stops the rooms seam this service started and drops every listener. */
  stop(): Promise<void>
}

export interface A2uiServiceOptions {
  /** Test seam; defaults to the real `startRoomsService()`. */
  startRooms?: () => Promise<RoomsService>
}

/** Strict input admission; returns a typed error code or null. */
function validateInput(input: A2uiPersonCardInput): string | null {
  if (typeof input?.roomId !== 'string' || !ROOM_ID_PATTERN.test(input.roomId)) return 'invalid_room'
  if (typeof input.name !== 'string' || input.name.length === 0 || input.name.length > NAME_MAX_CHARS) return 'invalid_name'
  if (typeof input.handle !== 'string' || input.handle.length === 0 || input.handle.length > HANDLE_MAX_CHARS) return 'invalid_handle'
  if (input.role !== undefined && (typeof input.role !== 'string' || input.role.length > FIELD_MAX_CHARS)) return 'invalid_role'
  if (input.topics !== undefined && (typeof input.topics !== 'string' || input.topics.length > FIELD_MAX_CHARS)) return 'invalid_topics'
  return null
}

function boundedMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.length > 200 ? `${message.slice(0, 197)}…` : message
}

export function createA2uiService(options: A2uiServiceOptions = {}): A2uiService {
  const listeners = new Set<(event: A2uiSurfaceEvent) => void>()
  const surfaces: A2uiSurface[] = []
  let roomsPromise: Promise<RoomsService> | null = null
  let stopped = false

  const rooms = (): Promise<RoomsService> => {
    if (roomsPromise === null) {
      const start = options.startRooms ?? startRoomsService
      roomsPromise = start().catch((error: unknown) => {
        // A failed start must not poison later attempts: forget it so the next
        // publish tries the factory again.
        roomsPromise = null
        throw error
      })
    }
    return roomsPromise
  }

  return {
    async publishPersonCard(input: A2uiPersonCardInput): Promise<A2uiSendPersonCardResult> {
      if (stopped) return { ok: false, error: 'stopped' }
      // Gate 1 — input, before any lazy construction or mesh work.
      const invalid = validateInput(input)
      if (invalid !== null) return { ok: false, error: invalid }
      // Gate 2 — build + validate the batch; a failure is typed and nothing is sent.
      let batch: A2uiCardBatch
      try {
        batch = buildPersonCardBatch(input)
      } catch (error) {
        if (error instanceof A2uiCardError) return { ok: false, error: error.reason }
        return { ok: false, error: boundedMessage(error) }
      }
      // Gate 3 — lazily create/reuse the rooms seam.
      let roomsService: RoomsService
      try {
        roomsService = await rooms()
      } catch (error) {
        return { ok: false, error: boundedMessage(error) }
      }
      // Send — one ARC frame, no annotation; optional bounded tags mark the surface.
      try {
        const { frameId } = await roomsService.send(input.roomId, {
          class: 'a2ui',
          text: JSON.stringify(batch.messages),
          tags: { [A2UI_SURFACE_TAG]: batch.surfaceId },
        })
        // Success IS the signature boundary: the frame left `ArcClient.send`,
        // which signed it when the identity carried an NKey seed.
        const surface: A2uiSurface = {
          surfaceId: batch.surfaceId,
          messages: batch.messages,
          frameId,
          publishedAt: new Date().toISOString(),
        }
        surfaces.push(surface)
        if (surfaces.length > SURFACES_MAX) surfaces.splice(0, surfaces.length - SURFACES_MAX)
        const event: A2uiSurfaceEvent = { surface }
        for (const listener of [...listeners]) listener(event)
        return { ok: true, surfaceId: surface.surfaceId, frameId }
      } catch (error) {
        if (error instanceof RoomsRefusalError) return { ok: false, error: error.code }
        return { ok: false, error: boundedMessage(error) }
      }
    },

    onSurfaces(callback: (event: A2uiSurfaceEvent) => void): () => void {
      if (typeof callback !== 'function') return () => undefined
      listeners.add(callback)
      return () => { listeners.delete(callback) }
    },

    surfaces(): A2uiSurface[] {
      return surfaces.map((surface) => ({ ...surface, messages: [...surface.messages] }))
    },

    async stop(): Promise<void> {
      stopped = true
      listeners.clear()
      const started = roomsPromise
      roomsPromise = null
      if (started !== null) {
        try {
          const roomsService = await started
          await roomsService.stop()
        } catch {
          // Stop is best-effort: the seam is inert whether or not the drain fails.
        }
      }
    },
  }
}
