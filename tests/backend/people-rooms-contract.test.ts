import { describe, expect, it } from 'vitest'
import {
  ROOM_API,
  ROOM_LIMITS,
  checkBounds,
  utf8Bytes,
  verdictsFor,
  type RoomSendRequest,
} from '../../electron/main/people/rooms-contract'

// S1 contract tests — the shared shapes every unit consumes. Pure, no mesh.

describe('verdictsFor — the frame/annotation split', () => {
  it('no annotation ⇒ annotationVerified null (verdict not applicable)', () => {
    expect(verdictsFor({ verified: true })).toEqual({ frameVerified: true, annotationVerified: null })
    expect(verdictsFor({ verified: false })).toEqual({ frameVerified: false, annotationVerified: null })
  })

  it('annotation without sig2 ⇒ frame verified, prompt unsigned', () => {
    expect(verdictsFor({ verified: true, annotation: { kind: 'share' } })).toEqual({
      frameVerified: true,
      annotationVerified: false,
    })
  })

  it('annotation with sig2 verified ⇒ both verdicts true', () => {
    expect(verdictsFor({ verified: true, annotation: { kind: 'share' }, sig2Verified: true })).toEqual({
      frameVerified: true,
      annotationVerified: true,
    })
  })
})

describe('checkBounds — pre-publish limits', () => {
  const req = (over: Partial<RoomSendRequest> = {}): RoomSendRequest => ({ text: 'hello', ...over })

  it('accepts a plain bounded frame', () => {
    expect(checkBounds(req())).toBeNull()
  })

  it('refuses text over the frame ceiling', () => {
    expect(checkBounds(req({ text: 'x'.repeat(ROOM_LIMITS.textMaxBytes) }))).toBeNull()
    expect(checkBounds(req({ text: 'x'.repeat(ROOM_LIMITS.textMaxBytes + 1) }))).toBe('text_too_large')
  })

  it('refuses a prompt over 8192 bytes even under the annotation ceiling', () => {
    const annotation = { kind: 'share' as const, prompt: 'p'.repeat(ROOM_LIMITS.promptMaxBytes + 1) }
    expect(checkBounds(req({ annotation }))).toBe('annotation_too_large')
  })

  it('refuses a whole annotation over the 16384-byte ceiling', () => {
    // Prompt under its own ceiling, but the serialized annotation exceeds the cap.
    const over = { kind: 'share' as const, prompt: 'p'.repeat(8000), output: { ref: 'r'.repeat(9000) } }
    expect(checkBounds(req({ annotation: over }))).toBe('annotation_too_large')
  })

  it('counts UTF-8 bytes, not characters', () => {
    // 4096 multi-byte chars (é = 2 bytes) is 8192 bytes > 4096 ceiling.
    expect(utf8Bytes('é'.repeat(ROOM_LIMITS.textMaxBytes))).toBe(ROOM_LIMITS.textMaxBytes * 2)
    expect(checkBounds(req({ text: 'é'.repeat(ROOM_LIMITS.textMaxBytes) }))).toBe('text_too_large')
  })
})

describe('ROOM_API — route table', () => {
  it('is a stable, encoded contract for every S1 route', () => {
    expect(ROOM_API.rooms).toBe('/api/rooms')
    expect(ROOM_API.roster).toBe('/api/roster')
    expect(ROOM_API.roomJoin('vcc viz')).toBe('/api/room/vcc%20viz/join')
    expect(ROOM_API.roomSend('vcc-viz')).toBe('/api/room/vcc-viz/send')
    expect(ROOM_API.roomReplay('vcc-viz')).toBe('/api/room/vcc-viz/replay')
  })
})
