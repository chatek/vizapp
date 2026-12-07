import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readTranscript } from '../../electron/main/sessions/transcript'

// S2 — `/vclaw` output becomes a durable transcript row. The extension appends
// a `custom_message` with `customType: 'vclaw_cmd'`, `display: true` and
// `excludeFromContext: true`; both flags are required because this row is a
// projection line, never model context.

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function writeSession(entries: object[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'prime-work-vclaw-cmd-'))
  dirs.push(dir)
  const file = join(dir, 'session.jsonl')
  writeFileSync(file, [
    JSON.stringify({ type: 'session', id: 'cmd-session', cwd: dir, timestamp: '2026-12-07T10:00:00.000Z' }),
    ...entries.map((entry) => JSON.stringify(entry)),
    '',
  ].join('\n'))
  return file
}

const commandEntry = (over: Record<string, unknown> = {}): object => ({
  type: 'custom_message',
  id: 'cmd-1',
  parentId: null,
  timestamp: '2026-12-07T10:01:00.000Z',
  customType: 'vclaw_cmd',
  display: true,
  excludeFromContext: true,
  content: [{ type: 'text', text: 'vclaw status — online as chance\nfabric: ok' }],
  details: { verb: 'status', ok: true },
  ...over,
})

describe('vclaw_cmd custom_message rows', () => {
  it('renders a display-only command row with verb and text', async () => {
    const transcript = await readTranscript(writeSession([commandEntry()]), false)
    const row = transcript.find((message) => message.kind === 'vclaw_cmd')
    expect(row).toBeDefined()
    expect(row?.role).toBe('system')
    expect(row?.command).toEqual({ verb: 'status', ok: true })
    expect(row?.parts).toEqual([{ type: 'text', text: 'vclaw status — online as chance\nfabric: ok' }])
  })

  it('accepts string content and omits an absent exit verdict', async () => {
    const transcript = await readTranscript(
      writeSession([commandEntry({ content: 'NEXT picks', details: { verb: 'next' } })]),
      false
    )
    const row = transcript.find((message) => message.kind === 'vclaw_cmd')
    expect(row?.command).toEqual({ verb: 'next' })
    expect(row?.parts).toEqual([{ type: 'text', text: 'NEXT picks' }])
  })

  it('does not project a command row without excludeFromContext (it would be context)', async () => {
    const transcript = await readTranscript(writeSession([commandEntry({ excludeFromContext: undefined })]), false)
    expect(transcript.some((message) => message.kind === 'vclaw_cmd')).toBe(false)
  })

  it('does not project when display is missing (hidden entry stays hidden)', async () => {
    const transcript = await readTranscript(writeSession([commandEntry({ display: undefined })]), false)
    expect(transcript.some((message) => message.kind === 'vclaw_cmd')).toBe(false)
  })
})
