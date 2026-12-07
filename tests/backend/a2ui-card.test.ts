import { describe, expect, it } from 'vitest'

import {
  A2UI_CATALOG_ID,
  validateA2uiBatch,
  validateA2uiMessage,
} from '../../electron/main/a2ui'
import {
  A2UI_SURFACE_TAG,
  A2uiCardError,
  buildPersonCardBatch,
  personCardSurfaceId,
} from '../../electron/main/people/a2ui-card'

const INPUT = {
  roomId: 'room-1',
  name: 'Alice',
  handle: 'personal/alice-h',
  role: 'Reviewer',
  topics: 'a2ui, rooms',
}

describe('buildPersonCardBatch', () => {
  it('emits exactly two messages, createSurface first', () => {
    const batch = buildPersonCardBatch(INPUT)
    expect(batch.messages).toHaveLength(2)
    expect('createSurface' in batch.messages[0]).toBe(true)
    expect('updateComponents' in batch.messages[1]).toBe(true)
    expect(batch.messages[0].version).toBe('1.0')
    expect(batch.messages[1].version).toBe('1.0')
  })

  it('passes the existing pure validator as exactly one surface with no rejections', () => {
    const batch = buildPersonCardBatch(INPUT)
    for (const message of batch.messages) {
      expect(validateA2uiMessage(message)).toEqual({ ok: true })
    }
    const result = validateA2uiBatch(batch.messages)
    expect(result.rejected).toEqual([])
    expect(result.surfaces).toEqual([{ surfaceId: batch.surfaceId, messages: batch.messages }])
    expect(batch.surfaceId).toBe(result.surfaces[0]?.surfaceId)
  })

  it('carries the pinned catalog id, a non-empty surface id and sendDataModel:false', () => {
    const batch = buildPersonCardBatch(INPUT)
    const create = batch.messages[0]
    expect(create.catalogId).toBe(A2UI_CATALOG_ID)
    expect((create.createSurface as Record<string, unknown>).catalogId).toBe(A2UI_CATALOG_ID)
    expect(create.sendDataModel).toBe(false)
    expect((create.createSurface as Record<string, unknown>).sendDataModel).toBe(false)
    expect(typeof create.surfaceId).toBe('string')
    expect((create.surfaceId as string).length).toBeGreaterThan(0)
    expect(create.surfaceId).toBe(batch.surfaceId)
    expect(create.surfaceId).toBe(batch.messages[1].surfaceId)
  })

  it('builds a read-only component tree with a PersonCard and a Callout', () => {
    const batch = buildPersonCardBatch(INPUT)
    const components = batch.messages[1].updateComponents as Array<Record<string, unknown>>
    expect(Array.isArray(components)).toBe(true)
    expect(components.length).toBeGreaterThan(0)

    const root = components.find((node) => node.id === 'root')
    expect(root).toBeDefined()
    expect(root?.component).toBe('Column')
    expect(root?.children).toEqual(['heading', 'person', 'callout'])
    const childIds = root?.children
    if (!Array.isArray(childIds)) throw new Error('root children missing')
    for (const childId of childIds as string[]) {
      expect(components.some((node) => node.id === childId)).toBe(true)
    }

    const heading = components.find((node) => node.id === 'heading')
    expect(heading).toBeDefined()
    expect(heading?.component).toBe('Heading')
    expect(heading?.text).toBe(`@${INPUT.handle}`)

    const person = components.find((node) => node.id === 'person')
    expect(person).toBeDefined()
    expect(person?.component).toBe('PersonCard')
    expect(person?.name).toBe(INPUT.name)
    expect(person?.handle).toBe(INPUT.handle)
    expect(person?.role).toBe(INPUT.role)
    expect(person?.topics).toBe(INPUT.topics)

    const callout = components.find((node) => node.id === 'callout')
    expect(callout).toBeDefined()
    expect(callout?.component).toBe('Callout')
    const body = callout?.body
    expect(typeof body).toBe('string')
    expect((body as string).length).toBeGreaterThan(0)

    // Read-only: no consent action, no button action, anywhere in the tree.
    for (const node of components) {
      expect('action' in node).toBe(false)
      expect(node.component).not.toBe('Button')
      expect(node.component).not.toBe('FollowUp')
    }
    expect(JSON.stringify(batch.messages)).not.toContain('"action"')
  })

  it('omits optional fields when absent', () => {
    const batch = buildPersonCardBatch({ roomId: 'r2', name: 'Bob', handle: 'personal/bob-h' })
    const components = batch.messages[1].updateComponents as Array<Record<string, unknown>>
    const person = components.find((node) => node.id === 'person')
    expect(person).toBeDefined()
    expect(Object.hasOwn(person ?? {}, 'role')).toBe(false)
    expect(Object.hasOwn(person ?? {}, 'topics')).toBe(false)
    // Without provenance input the card keeps one honest callout and no provenance line.
    expect(components.some((node) => node.id === 'provenance')).toBe(false)
    const root = components.find((node) => node.id === 'root')
    expect(root?.children).toEqual(['heading', 'person', 'callout'])
  })

  it('carries presence freshness and consent summary in one provenance callout', () => {
    const batch = buildPersonCardBatch({
      ...INPUT,
      presence: 'last seen 2h',
      consent: 'allowed · edge verified',
    })
    const components = batch.messages[1].updateComponents as Array<Record<string, unknown>>
    const root = components.find((node) => node.id === 'root')
    expect(root?.children).toEqual(['heading', 'person', 'provenance', 'callout'])

    const provenance = components.find((node) => node.id === 'provenance')
    expect(provenance).toBeDefined()
    expect(provenance?.component).toBe('Callout')
    const body = String(provenance?.body ?? '')
    expect(body).toContain('presence: last seen 2h')
    expect(body).toContain('consent: allowed · edge verified')
    expect(body).toContain('freshness, not availability')

    // Still one validated surface, pinned catalog, no data model, no actions.
    const result = validateA2uiBatch(batch.messages)
    expect(result.rejected).toEqual([])
    expect(result.surfaces).toHaveLength(1)
    expect(batch.messages[0].catalogId).toBe(A2UI_CATALOG_ID)
    expect(batch.messages[0].sendDataModel).toBe(false)
    for (const node of components) expect('action' in node).toBe(false)
    expect(JSON.stringify(batch.messages)).not.toContain('"action"')
  })

  it('derives a deterministic, safe surface id from roomId and handle', () => {
    expect(personCardSurfaceId(INPUT.roomId, INPUT.handle)).toBe(personCardSurfaceId(INPUT.roomId, INPUT.handle))
    expect(buildPersonCardBatch(INPUT).surfaceId).toBe(buildPersonCardBatch(INPUT).surfaceId)
    expect(JSON.stringify(buildPersonCardBatch(INPUT))).toBe(JSON.stringify(buildPersonCardBatch(INPUT)))

    // Different pairs never share a surface id.
    expect(personCardSurfaceId(INPUT.roomId, INPUT.handle))
      .not.toBe(personCardSurfaceId(INPUT.roomId, 'personal/bob-h'))
    expect(personCardSurfaceId(INPUT.roomId, INPUT.handle))
      .not.toBe(personCardSurfaceId('room-2', INPUT.handle))

    // Safe charset, even for hostile room ids and handles.
    const hostile = personCardSurfaceId('../../etc/passwd', 'owner/héllo — 💥')
    expect(hostile).toMatch(/^[A-Za-z0-9._-]+$/)
    expect(hostile.startsWith('a2ui.')).toBe(true)
    // Deterministic there too.
    expect(hostile).toBe(personCardSurfaceId('../../etc/passwd', 'owner/héllo — 💥'))
  })

  it('exposes the surface publication tag for the ARC frame', () => {
    // The service stamps this on every send; the builder owns the name so both
    // sides cannot drift.
    expect(A2UI_SURFACE_TAG).toMatch(/^\+arc\.tikoly\.com\//)
  })

  it('surfaces a typed A2uiCardError when a batch cannot form', () => {
    // The error type is the builder/validator failure contract: a reason code a
    // caller maps onto a typed failure, never a partial send.
    const error = new A2uiCardError('some_reason', 'message')
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('A2uiCardError')
    expect(error.reason).toBe('some_reason')
  })
})
