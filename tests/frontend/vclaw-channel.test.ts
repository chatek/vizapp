// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from 'vitest'
import {
  loadVclawChannelEntries,
  normalizeVclawCommand,
  parseVclawChannelEvent,
  saveVclawChannelEntries,
  type VclawChannelEntry,
} from '../../src/lib/vclaw-channel'

const CWD = '/workspace/project'
const STORAGE_KEY = `vizmaster.vclaw-channel.v1:${CWD}`

const entry = (id: string, text: string): VclawChannelEntry => ({ kind: 'command', id, ts: 1_786_000_000_000, text })

describe('normalizeVclawCommand', () => {
  it('promotes a bare verb into the /vclaw namespace', () => {
    expect(normalizeVclawCommand('status')).toBe('/vclaw status')
    expect(normalizeVclawCommand('doctor --json')).toBe('/vclaw doctor --json')
  })

  it('keeps an already-slashed command exactly as typed', () => {
    expect(normalizeVclawCommand('/vclaw who')).toBe('/vclaw who')
    expect(normalizeVclawCommand('/help')).toBe('/help')
    expect(normalizeVclawCommand('/other')).toBe('/other')
  })

  it('trims surrounding whitespace and rejects blank input', () => {
    expect(normalizeVclawCommand('  status  ')).toBe('/vclaw status')
    expect(normalizeVclawCommand('')).toBeNull()
    expect(normalizeVclawCommand('   ')).toBeNull()
    expect(normalizeVclawCommand('\n\t')).toBeNull()
  })
})

describe('normalizeVclawCommand sign-in listener', () => {
  it('adds the SDK millisecond cap, not a seconds-shaped 600 ms window', () => {
    // `signin --wait` is MILLISECONDS (SDK cap 600000). The extension rewrites
    // any signin wait to 600000; spelling it here keeps the listener alive even
    // if a future SDK drops that rewrite.
    const command = normalizeVclawCommand('signin')
    expect(command).toBe('/vclaw signin --wait 600000')
    expect(Number(command?.split('--wait ')[1])).toBeGreaterThanOrEqual(600_000)
    expect(normalizeVclawCommand('/vclaw signin')).toBe('/vclaw signin --wait 600000')
    expect(normalizeVclawCommand('/vclaw signin --json')).toBe('/vclaw signin --json --wait 600000')
  })

  it('leaves an explicit wait window and unrelated verbs untouched', () => {
    expect(normalizeVclawCommand('/vclaw signin --wait 30')).toBe('/vclaw signin --wait 30')
    expect(normalizeVclawCommand('/vclaw signin --wait=30')).toBe('/vclaw signin --wait=30')
    expect(normalizeVclawCommand('/vclaw signout')).toBe('/vclaw signout')
    expect(normalizeVclawCommand('/vclaw status')).toBe('/vclaw status')
  })
})

describe('parseVclawChannelEvent notices', () => {
  it('parses an info notify from extension_ui_request', () => {
    expect(parseVclawChannelEvent({ type: 'extension_ui_request', method: 'notify', message: 'vclaw status: online', notifyType: 'info' }))
      .toEqual({ kind: 'notice', text: 'vclaw status: online', tone: 'info' })
  })

  it('parses an error notify and omits an unknown tone', () => {
    expect(parseVclawChannelEvent({ type: 'extension_ui_request', method: 'notify', message: 'fabric unreachable', notifyType: 'error' }))
      .toEqual({ kind: 'notice', text: 'fabric unreachable', tone: 'error' })
    expect(parseVclawChannelEvent({ type: 'extension_ui_request', method: 'notify', message: 'plain' }))
      .toEqual({ kind: 'notice', text: 'plain' })
  })

  it('ignores non-notify requests and empty messages', () => {
    expect(parseVclawChannelEvent({ type: 'extension_ui_request', method: 'select', title: 'Pick', options: ['a'] })).toBeNull()
    expect(parseVclawChannelEvent({ type: 'extension_ui_request', method: 'notify', message: '   ' })).toBeNull()
    expect(parseVclawChannelEvent({ type: 'extension_ui_request', method: 'notify' })).toBeNull()
  })
})

describe('parseVclawChannelEvent output rows', () => {
  it('parses a display-only vclaw_cmd nested in message_end and joins text blocks', () => {
    const event = {
      type: 'message_end',
      messageId: 'msg-1',
      message: {
        role: 'custom',
        customType: 'vclaw_cmd',
        content: [{ type: 'text', text: 'identity: ok' }, { type: 'text', text: 'session: live' }],
        display: true,
        excludeFromContext: true,
        details: { verb: 'status', ok: true },
      },
    }

    expect(parseVclawChannelEvent(event)).toEqual({ kind: 'output', verb: 'status', ok: true, text: 'identity: ok\nsession: live' })
  })

  it('requires both display and excludeFromContext flags', () => {
    const base = {
      type: 'message_end',
      message: {
        customType: 'vclaw_cmd',
        content: 'vclaw who — 3 peers',
        display: true,
        excludeFromContext: true,
        details: { verb: 'who', ok: true },
      },
    }

    expect(parseVclawChannelEvent(base)).not.toBeNull()
    expect(parseVclawChannelEvent({ type: 'message_end', message: { ...base.message, excludeFromContext: false } })).toBeNull()
    expect(parseVclawChannelEvent({ type: 'message_end', message: { ...base.message, display: false } })).toBeNull()
    expect(parseVclawChannelEvent({ type: 'message_end', message: { ...base.message, display: undefined } })).toBeNull()
    expect(parseVclawChannelEvent({ type: 'message_end', message: { ...base.message, excludeFromContext: undefined } })).toBeNull()
  })

  it('omits ok when details carries no boolean verdict and defaults the verb', () => {
    expect(parseVclawChannelEvent({
      type: 'message_end',
      message: { customType: 'vclaw_cmd', content: 'peers: 3', display: true, excludeFromContext: true, details: {} },
    })).toEqual({ kind: 'output', verb: 'vclaw', text: 'peers: 3' })
  })

  it('parses a flat Prime-style custom_message frame', () => {
    expect(parseVclawChannelEvent({
      type: 'custom_message',
      customType: 'vclaw_cmd',
      content: 'peers: 3',
      display: true,
      excludeFromContext: true,
      details: { verb: 'peers', ok: false },
    })).toEqual({ kind: 'output', verb: 'peers', ok: false, text: 'peers: 3' })
  })

  it('ignores a vclaw_cmd row with no usable text', () => {
    expect(parseVclawChannelEvent({
      type: 'custom_message',
      customType: 'vclaw_cmd',
      content: [],
      display: true,
      excludeFromContext: true,
      details: { verb: 'doctor', ok: true },
    })).toBeNull()
    expect(parseVclawChannelEvent({
      type: 'message_end',
      message: { customType: 'vclaw_cmd', content: '  ', display: true, excludeFromContext: true },
    })).toBeNull()
  })
})

describe('parseVclawChannelEvent unrelated events', () => {
  it('returns null for anything that is not channel traffic', () => {
    expect(parseVclawChannelEvent({ type: 'message_end', message: { role: 'assistant', content: 'hello' } })).toBeNull()
    expect(parseVclawChannelEvent({ type: 'message_end', message: { customType: 'agent_message', display: true } })).toBeNull()
    expect(parseVclawChannelEvent({ type: 'custom_message', customType: 'session_note', content: 'internal', display: true })).toBeNull()
    expect(parseVclawChannelEvent({ type: 'tool_end', toolName: 'bash' })).toBeNull()
    expect(parseVclawChannelEvent({ type: 'message_end' })).toBeNull()
    expect(parseVclawChannelEvent({})).toBeNull()
  })

  it('reads the event name from the legacy event field', () => {
    expect(parseVclawChannelEvent({
      event: 'custom_message',
      customType: 'vclaw_cmd',
      content: 'ok',
      display: true,
      excludeFromContext: true,
      details: { verb: 'status', ok: true },
    })).toEqual({ kind: 'output', verb: 'status', ok: true, text: 'ok' })
  })
})

describe('vclaw channel storage', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('round-trips entries per workspace', () => {
    const entries: VclawChannelEntry[] = [
      { kind: 'command', id: 'a', ts: 10, text: '/vclaw status' },
      { kind: 'notice', id: 'b', ts: 11, text: 'fabric unreachable', tone: 'error' },
      { kind: 'output', id: 'c', ts: 12, verb: 'status', ok: true, text: 'identity: ok' },
    ]
    saveVclawChannelEntries(CWD, entries)

    expect(loadVclawChannelEntries(CWD)).toEqual(entries)
    expect(loadVclawChannelEntries('/workspace/other')).toEqual([])
  })

  it('tolerates invalid JSON and non-array payloads', () => {
    window.localStorage.setItem(STORAGE_KEY, '{not valid json')
    expect(loadVclawChannelEntries(CWD)).toEqual([])

    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ entries: [] }))
    expect(loadVclawChannelEntries(CWD)).toEqual([])

    window.localStorage.setItem(STORAGE_KEY, JSON.stringify('nope'))
    expect(loadVclawChannelEntries(CWD)).toEqual([])
  })

  it('drops legacy rows that do not match the entry shape', () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify([
      { id: 'missing-text', ts: 1, kind: 'command' },
      { id: 'no-kind', ts: 2, text: 'old row' },
      { id: 'bad-ts', ts: 'soon', kind: 'command', text: 'bad' },
      { id: 'ok', ts: 3, kind: 'command', text: 'kept' },
    ]))

    expect(loadVclawChannelEntries(CWD)).toEqual([{ kind: 'command', id: 'ok', ts: 3, text: 'kept' }])
  })

  it('bounds storage and load to the newest 100 entries', () => {
    const entries = Array.from({ length: 120 }, (_, index) => entry(`id-${index}`, `row ${index}`))
    saveVclawChannelEntries(CWD, entries)

    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]') as VclawChannelEntry[]
    expect(stored).toHaveLength(100)
    expect(stored[0].id).toBe('id-20')
    expect(stored.at(-1)?.id).toBe('id-119')

    const loaded = loadVclawChannelEntries(CWD)
    expect(loaded).toHaveLength(100)
    expect(loaded[0].id).toBe('id-20')
    expect(loaded.at(-1)?.id).toBe('id-119')
  })
})
