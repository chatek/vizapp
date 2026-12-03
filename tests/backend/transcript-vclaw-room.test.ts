import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readTranscript } from '../../electron/main/sessions/transcript'

// S0 Spike A — the room-stream projection seam. An extension appends a
// `custom_message` with `customType: 'vclaw_room'`, `display: true` and
// `excludeFromContext: true`; VizApp renders it as a display-only row and it
// never joins the model context (the exclusion is omp's, asserted upstream by
// the entry flags; this parser demands both flags before rendering the row).

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function writeSession(entries: object[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'prime-work-room-'))
  dirs.push(dir)
  const file = join(dir, 'session.jsonl')
  writeFileSync(file, [
    JSON.stringify({ type: 'session', id: 'room-session', cwd: dir, timestamp: '2026-12-03T00:00:00.000Z' }),
    ...entries.map((entry) => JSON.stringify(entry)),
    '',
  ].join('\n'))
  return file
}

const roomEntry = (over: Record<string, unknown> = {}): object => ({
  type: 'custom_message',
  id: 'room-1',
  parentId: null,
  timestamp: '2026-12-03T09:02:00.000Z',
  customType: 'vclaw_room',
  display: true,
  excludeFromContext: true,
  content: 'ROOM-ROW alice (human) 09:02 #vcc-viz · unit circle',
  details: { room: 'vcc-viz', from: 'alice', kind: 'human', ts: '2026-12-03T09:02:00Z', seq: 44 },
  ...over,
})

describe('vclaw_room custom_message rows', () => {
  it('renders a display-only room row with its metadata', async () => {
    const transcript = await readTranscript(writeSession([roomEntry()]), false)
    const row = transcript.find((message) => message.kind === 'vclaw_room')
    expect(row).toBeDefined()
    expect(row?.role).toBe('system')
    expect(row?.room).toEqual({ roomId: 'vcc-viz', from: 'alice', kind: 'human', seq: 44 })
    expect(row?.parts).toEqual([{ type: 'text', text: 'ROOM-ROW alice (human) 09:02 #vcc-viz · unit circle' }])
  })

  it('does not render a vclaw_room row when excludeFromContext is missing (it would be context)', async () => {
    const transcript = await readTranscript(writeSession([roomEntry({ excludeFromContext: undefined })]), false)
    expect(transcript.some((message) => message.kind === 'vclaw_room')).toBe(false)
  })

  it('does not render when display is missing (hidden entry stays hidden)', async () => {
    const transcript = await readTranscript(writeSession([roomEntry({ display: undefined })]), false)
    expect(transcript.some((message) => message.kind === 'vclaw_room')).toBe(false)
  })

  it('carries verdicts and share metadata from the frame details', async () => {
    const transcript = await readTranscript(
      writeSession([
        roomEntry({
          details: {
            room: 'vcc-viz',
            from: 'alice',
            kind: 'human',
            seq: 44,
            frameVerified: true,
            annotationVerified: false,
            share: { hasPrompt: true, promptBytes: 12, registryId: '01M5KWV60WXJS93067E7MYVZ7P', outputRef: 'vizshow:01M5', hasSig2: false },
          },
        }),
      ]),
      false
    )
    const row = transcript.find((message) => message.kind === 'vclaw_room')
    expect(row?.room).toMatchObject({
      frameVerified: true,
      annotationVerified: false,
      share: { hasPrompt: true, promptBytes: 12, registryId: '01M5KWV60WXJS93067E7MYVZ7P', outputRef: 'vizshow:01M5', hasSig2: false },
    })
  })

  it('drops malformed share metadata without throwing', async () => {
    const transcript = await readTranscript(
      writeSession([
        roomEntry({ details: { room: 'vcc-viz', from: 'alice', kind: 'human', seq: 1, share: { hasPrompt: 'yes', promptBytes: 'NaN', registryId: 7 } } }),
      ]),
      false
    )
    const row = transcript.find((message) => message.kind === 'vclaw_room')
    expect(row?.room?.share).toEqual({ hasPrompt: false, promptBytes: 0, hasSig2: false })
  })

  it('degrades unknown kinds and absent details without throwing', async () => {
    const transcript = await readTranscript(
      writeSession([roomEntry({ details: { room: 'vcc-viz', from: 'bob', kind: 'robot', seq: Number.NaN } })]),
      false
    )
    const row = transcript.find((message) => message.kind === 'vclaw_room')
    expect(row?.room).toEqual({ roomId: 'vcc-viz', from: 'bob', kind: 'unknown', seq: undefined })
  })
})
