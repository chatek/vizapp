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
  A2uiWireMessage,
} from '../../../src/types/a2ui'
import { A2UI_SURFACE_TAG, A2uiCardError, buildPersonCardBatch, type A2uiCardBatch } from './a2ui-card'
import { validateA2uiBatch } from '../a2ui'
import { RoomsRefusalError, startRoomsService, type RoomsService } from './rooms-service'

/** Successfully published surfaces retained in memory (latest last). */
const SURFACES_MAX = 50

/** Input bounds; `roomId` shares the room plane's own charset. */
const ROOM_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/
const HANDLE_MAX_CHARS = 128
const NAME_MAX_CHARS = 128
const FIELD_MAX_CHARS = 256

/** Surface ids stay in the ARC-safe charset the room plane already uses. */
const SURFACE_ID_PATTERN = /^[A-Za-z0-9._-]+$/

/** Generic surface publication input (the composer's `vclaw_a2ui_emit` path). */
export interface A2uiPublishSurfaceInput {
  roomId: string
  surfaceId: string
  messages: A2uiWireMessage[]
}

export interface A2uiService {
  publishPersonCard(input: A2uiPersonCardInput): Promise<A2uiSendPersonCardResult>
  /** Validates and publishes one whole surface; a rejection never sends bytes. */
  publishSurface(input: A2uiPublishSurfaceInput): Promise<A2uiSendPersonCardResult>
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
  if (input.presence !== undefined && (typeof input.presence !== 'string' || input.presence.length > FIELD_MAX_CHARS)) return 'invalid_presence'
  if (input.consent !== undefined && (typeof input.consent !== 'string' || input.consent.length > FIELD_MAX_CHARS)) return 'invalid_consent'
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

  /**
   * Gate 1 for the generic path: room, surface id and message-shape bounds
   * before any validation or mesh work. Returns a typed error code or null.
   */
  function validateSurfaceInput(input: A2uiPublishSurfaceInput): string | null {
    if (typeof input?.roomId !== 'string' || !ROOM_ID_PATTERN.test(input.roomId)) return 'invalid_room'
    if (typeof input?.surfaceId !== 'string' || !SURFACE_ID_PATTERN.test(input.surfaceId)) return 'invalid_surface_id'
    if (!Array.isArray(input?.messages) || input.messages.length === 0) return 'invalid_messages'
    if (!input.messages.every((message) => typeof message === 'object' && message !== null && !Array.isArray(message))) {
      return 'invalid_messages'
    }
    return null
  }

  /** Shared send path: one frame, one stored surface, one event. */
  async function publish(roomId: string, surfaceId: string, messages: A2uiWireMessage[]): Promise<A2uiSendPersonCardResult> {
    // Lazily create/reuse the rooms seam.
    let roomsService: RoomsService
    try {
      roomsService = await rooms()
    } catch (error) {
      return { ok: false, error: boundedMessage(error) }
    }
    // Send — one ARC frame, no annotation; the bounded tag marks the surface.
    try {
      const { frameId } = await roomsService.send(roomId, {
        class: 'a2ui',
        text: JSON.stringify(messages),
        tags: { [A2UI_SURFACE_TAG]: surfaceId },
      })
      // Success IS the signature boundary: the frame left `ArcClient.send`,
      // which signed it when the identity carried an NKey seed.
      const surface: A2uiSurface = {
        surfaceId,
        messages,
        frameId,
        publishedAt: new Date().toISOString(),
      }
      surfaces.push(surface)
      if (surfaces.length > SURFACES_MAX) surfaces.splice(0, surfaces.length - SURFACES_MAX)
      const event: A2uiSurfaceEvent = { surface }
      for (const listener of [...listeners]) listener(event)
      return { ok: true, surfaceId, frameId }
    } catch (error) {
      if (error instanceof RoomsRefusalError) return { ok: false, error: error.code }
      return { ok: false, error: boundedMessage(error) }
    }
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
      return publish(input.roomId, batch.surfaceId, batch.messages)
    },

    async publishSurface(input: A2uiPublishSurfaceInput): Promise<A2uiSendPersonCardResult> {
      if (stopped) return { ok: false, error: 'stopped' }
      // Gate 1 — shape bounds, before any lazy construction or mesh work.
      const invalid = validateSurfaceInput(input)
      if (invalid !== null) return { ok: false, error: invalid }
      // Gate 2 — the pure validator re-pins every message and requires the
      // batch to form exactly ONE surface whose id matches `surfaceId`; a
      // failure drops the surface whole and nothing is sent.
      const result = validateA2uiBatch(input.messages as unknown[])
      const matches =
        result.rejected.length === 0
        && result.surfaces.length === 1
        && result.surfaces[0].surfaceId === input.surfaceId
        && result.surfaces[0].messages.length === input.messages.length
      if (!matches) {
        const reason = result.rejected[0]?.reason ?? 'batch did not form exactly one matching surface'
        return { ok: false, error: `invalid_surface: ${reason}` }
      }
      return publish(input.roomId, input.surfaceId, input.messages)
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
