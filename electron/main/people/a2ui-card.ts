/**
 * S2 — the pure PersonCard batch builder.
 *
 * Emits exactly two A2UI v1.0 wire messages for ONE read-only card surface:
 * a `createSurface` (pinned VizMaster catalog, no data model, no components
 * inline) and an `updateComponents` (a Column holding a PersonCard and a
 * Callout). Neither message carries an `action`: the card is display-only, so
 * there is no consent path and no button to dispatch one.
 *
 * The envelope follows the flat vocabulary the main-process validator
 * (`electron/main/a2ui.ts`) pins: `version`, a top-level `surfaceId`, exactly
 * one kind key, and — for `createSurface` — top-level `catalogId` +
 * `sendDataModel`. The kind payload additionally mirrors the same fields so a
 * spec-shaped reader finds them where the A2UI v1.0 schema expects them.
 *
 * Pure module: no Electron, IPC, mesh, or dependency imports.
 */

import { A2UI_CATALOG_ID, validateA2uiBatch } from '../a2ui'
import type { A2uiPersonCardInput, A2uiWireMessage } from '../../../src/types/a2ui'

/** The tag that marks an ARC frame as an A2UI surface publication. */
export const A2UI_SURFACE_TAG = '+arc.tikoly.com/a2ui'

/** One built, validated batch: exactly two messages, createSurface first. */
export interface A2uiCardBatch {
  surfaceId: string
  messages: A2uiWireMessage[]
}

/** Typed builder failure: a rejected batch never becomes a partial send. */
export class A2uiCardError extends Error {
  readonly reason: string

  constructor(reason: string, message: string) {
    super(message)
    this.name = 'A2uiCardError'
    this.reason = reason
  }
}

/** Surface ids must stay in the ARC-safe charset the room plane already uses. */
const SURFACE_ID_PATTERN = /^[A-Za-z0-9._-]+$/

/** FNV-1a 32-bit, hex-encoded: deterministic, dependency-free, avalanche-y enough for id space. */
function fnv1a32Hex(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** One readable, ARC-safe segment; everything else collapses to `_`. */
function sanitizeSegment(input: string, max: number): string {
  const cleaned = input.replace(/[^A-Za-z0-9._-]/g, '_')
  return cleaned.length > max ? cleaned.slice(0, max) : cleaned
}

/**
 * Deterministic, safe surface id for one person in one room: same
 * `roomId`+`handle` always yields the same id, different pairs never collide
 * on the hash, and the result matches SURFACE_ID_PATTERN (handles may carry
 * `/`, spaces or unicode — they only ever enter the hash, never the literal).
 */
export function personCardSurfaceId(roomId: string, handle: string): string {
  const surfaceId = `a2ui.${sanitizeSegment(roomId, 24)}.${fnv1a32Hex(`${roomId}|${handle}`)}`
  if (!SURFACE_ID_PATTERN.test(surfaceId)) {
    throw new A2uiCardError('surface_id_unsafe', 'derived surface id left the safe charset')
  }
  return surfaceId
}

/**
 * Build and validate the PersonCard batch. Throws `A2uiCardError` when the
 * validator refuses any message or the batch does not form exactly one
 * surface — a failure here is typed, and the caller has nothing partial to send.
 */
export function buildPersonCardBatch(input: A2uiPersonCardInput): A2uiCardBatch {
  const surfaceId = personCardSurfaceId(input.roomId, input.handle)

  const createSurface: A2uiWireMessage = {
    version: '1.0',
    surfaceId,
    catalogId: A2UI_CATALOG_ID,
    sendDataModel: false,
    createSurface: {
      surfaceId,
      catalogId: A2UI_CATALOG_ID,
      sendDataModel: false,
    },
  }

  // Provenance is display-only text; the service bounds it (256 chars), and the
  // builder keeps it on one line so a hostile body cannot reshape the card.
  const oneLine = (value: string): string => value.replace(/\s+/g, ' ').trim()
  const provenance: string[] = []
  if (input.presence !== undefined && oneLine(input.presence) !== '') {
    provenance.push(`presence: ${oneLine(input.presence)}`)
  }
  if (input.consent !== undefined && oneLine(input.consent) !== '') {
    provenance.push(`consent: ${oneLine(input.consent)}`)
  }

  const heading: Record<string, unknown> = {
    id: 'heading',
    component: 'Heading',
    text: `@${oneLine(input.handle).replace(/^@/, '')}`,
  }
  const person: Record<string, unknown> = {
    id: 'person',
    component: 'PersonCard',
    name: input.name,
    handle: input.handle,
    ...(input.role !== undefined ? { role: input.role } : {}),
    ...(input.topics !== undefined ? { topics: input.topics } : {}),
  }
  const callout: Record<string, unknown> = {
    id: 'callout',
    component: 'Callout',
    title: 'Read-only card',
    body: `${input.name} shared this card. It carries no actions — nothing here can mutate state.`,
    tone: 'info',
  }
  const provenanceNode: Record<string, unknown> | null = provenance.length === 0
    ? null
    : {
        id: 'provenance',
        component: 'Callout',
        title: 'Presence provenance',
        body: `${provenance.join(' · ')} — freshness, not availability.`,
        tone: 'info',
      }
  const children = ['heading', 'person', ...(provenanceNode === null ? [] : ['provenance']), 'callout']
  const updateComponents: A2uiWireMessage = {
    version: '1.0',
    surfaceId,
    updateComponents: [
      { id: 'root', component: 'Column', children },
      heading,
      person,
      ...(provenanceNode === null ? [] : [provenanceNode]),
      callout,
    ],
  }

  const result = validateA2uiBatch([createSurface, updateComponents])
  if (result.rejected.length > 0 || result.surfaces.length !== 1) {
    const reason = result.rejected[0]?.reason ?? 'batch did not form exactly one surface'
    throw new A2uiCardError(reason, `PersonCard batch rejected by the A2UI validator: ${reason}`)
  }
  return { surfaceId, messages: [createSurface, updateComponents] }
}
