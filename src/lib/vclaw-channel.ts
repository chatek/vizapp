import { signinWaitFlag } from '@/types/vclaw-auth'

import { record, string } from './events/parse'

/**
 * The VClaw inspector tab owns its own OMP runtime, so `/vclaw` traffic must
 * never enter the main transcript. This module is the pure contract for that
 * second channel: normalizing a composer line into a `/vclaw` command, turning
 * a raw OMP event into a channel payload, and persisting the tab's rows.
 *
 * No React and no IPC here; `useVclawChannel` owns the runtime and lifecycle.
 */

type VclawChannelTone = 'info' | 'warning' | 'error'

export type VclawChannelPayload =
  | { kind: 'command'; text: string }
  | { kind: 'notice'; text: string; tone?: VclawChannelTone }
  | { kind: 'output'; verb: string; ok?: boolean; text: string }

export type VclawChannelEntry = VclawChannelPayload & { id: string; ts: number }

const MAX_TEXT = 32_000
const MAX_ENTRIES = 100
const STORAGE_PREFIX = 'vizmaster.vclaw-channel.v1:'

function boundText(text: string): string {
  return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text
}

function toneValue(value: unknown): VclawChannelTone | undefined {
  return value === 'info' || value === 'warning' || value === 'error' ? value : undefined
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const item of content) {
    const block = record(item)
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

/**
 * `/vclaw signin` without `--wait` prints an authorization URL but never starts
 * the SDK's loopback listener, so the IdP redirect to
 * `http://localhost:41720/callback` fails with "localhost refused to connect".
 * `signin --wait` is in MILLISECONDS (cap 600 000 = the SDK's 10-minute
 * window), so the appended value is the cap itself, never a seconds-shaped
 * `600`. The vendored extension also rewrites any signin wait to 600000 before
 * its background run; spelling the real unit here keeps that rewrite an
 * optimisation, not the only thing preventing a 0.6 s listener.
 * `--wait` / `--wait=N` invocations typed by the operator are left as typed.
 */
const SIGNIN_WAIT_FLAG = /(?:^|\s)--wait(?:=|\s|$)/
const SIGNIN_VERB = /^\/vclaw\s+signin(?:\s|$)/

function withSigninListener(message: string): string {
  if (!SIGNIN_VERB.test(message) || SIGNIN_WAIT_FLAG.test(message)) return message
  return `${message} ${signinWaitFlag()}`
}

/**
 * Trim a composer line. A leading slash is already an operator command (and
 * `/vclaw ...` must not become `/vclaw /vclaw ...`); bare text is promoted to
 * the `/vclaw` namespace.
 */
export function normalizeVclawCommand(input: string): string | null {
  const trimmed = input.trim()
  if (!trimmed) return null
  return withSigninListener(trimmed.startsWith('/') ? trimmed : `/vclaw ${trimmed}`)
}

function noticePayload(event: Record<string, unknown>): VclawChannelPayload | null {
  if (event.method !== 'notify') return null
  const message = string(event.message)
  if (!message || !message.trim()) return null
  const tone = toneValue(event.notifyType)
  return { kind: 'notice', text: boundText(message), ...(tone ? { tone } : {}) }
}

/** A display-only `vclaw_cmd` custom message, whether it arrives nested in
 * `message_end` or as a Prime `custom_message` frame. */
function outputPayload(message: Record<string, unknown>): VclawChannelPayload | null {
  if (message.customType !== 'vclaw_cmd') return null
  if (message.display !== true || message.excludeFromContext !== true) return null
  const details = record(message.details)
  const verb = string(details?.verb) || 'vclaw'
  const ok = typeof details?.ok === 'boolean' ? details.ok : undefined
  const text = contentText(message.content)
  if (!text.trim()) return null
  return { kind: 'output', verb, ...(ok !== undefined ? { ok } : {}), text: boundText(text) }
}

/**
 * Classify one raw OMP event for the VClaw channel. Returns null for anything
 * that is not channel traffic, so the main event hook can hand every event
 * through and merely ignore the runtime ids that are not its own.
 */
export function parseVclawChannelEvent(event: Record<string, unknown>): VclawChannelPayload | null {
  const type = string(event.type) ?? string(event.event)
  if (type === 'extension_ui_request') return noticePayload(event)
  if (type === 'custom_message') return outputPayload(event)
  if (type === 'message_end') {
    const message = record(event.message)
    return message ? outputPayload(message) : null
  }
  return null
}

function storage(): Storage | undefined {
  try {
    if (typeof window === 'undefined') return undefined
    return window.localStorage
  } catch {
    return undefined
  }
}

function payloadFromEntry(row: Record<string, unknown>): VclawChannelPayload | null {
  const text = string(row.text)
  if (!text || !text.trim() || text.length > MAX_TEXT) return null
  if (row.kind === 'command') return { kind: 'command', text }
  if (row.kind === 'notice') {
    const tone = toneValue(row.tone)
    return { kind: 'notice', text, ...(tone ? { tone } : {}) }
  }
  if (row.kind === 'output') {
    const verb = string(row.verb) || 'vclaw'
    const ok = typeof row.ok === 'boolean' ? row.ok : undefined
    return { kind: 'output', verb, ...(ok !== undefined ? { ok } : {}), text }
  }
  return null
}

function entryFromValue(value: unknown): VclawChannelEntry | null {
  const row = record(value)
  if (!row) return null
  const id = string(row.id)
  const ts = typeof row.ts === 'number' && Number.isFinite(row.ts) ? row.ts : undefined
  if (!id || ts === undefined) return null
  const payload = payloadFromEntry(row)
  return payload ? { ...payload, id, ts } : null
}

/** Restore the last 100 rows for one workspace, tolerating corrupt storage. */
export function loadVclawChannelEntries(cwd: string): VclawChannelEntry[] {
  const store = storage()
  if (!store) return []
  try {
    const raw = store.getItem(`${STORAGE_PREFIX}${cwd}`)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const entries = parsed.map(entryFromValue).filter((entry): entry is VclawChannelEntry => entry !== null)
    return entries.slice(-MAX_ENTRIES)
  } catch {
    return []
  }
}

/** Persist the last 100 rows for one workspace; storage failures are silent. */
export function saveVclawChannelEntries(cwd: string, entries: VclawChannelEntry[]): void {
  const store = storage()
  if (!store) return
  try {
    const bounded = entries.slice(-MAX_ENTRIES).map((entry) => ({ ...entry, text: boundText(entry.text) }))
    store.setItem(`${STORAGE_PREFIX}${cwd}`, JSON.stringify(bounded))
  } catch {
    // Quota exceeded or storage disabled: the channel keeps working in memory.
  }
}
