/**
 * S6 executor — the main-side gate for the four scoped tools.
 *
 * The extension registers the tools a mode mounts (the grant IS the tool set),
 * but registration is the outer wall, not the only one: the extension can be
 * stale, restarted mid-session, or bypassed by a raw socket line. This module is
 * the inner wall. Every `{op:'tool'}` line is re-judged here against the policy
 * store, approvals are prompted (Co-Pilot) or capped (Autonomous), and each run
 * leaves exactly one audit line.
 *
 * Everything is injected (`store`, `approve`, `toolImpl`, clock, flag) so the
 * matrix is testable without Electron, a mesh, or a dialog.
 */

import { isRecord } from '../../validation'
import {
  DEFAULT_CAPS,
  DELEGATION_FLAG,
  DELEGATION_LIMITS,
  DELEGATION_TOOLS,
  TOOLS_BY_MODE,
  type DelegationAuditLine,
  type DelegationCaps,
  type DelegationMode,
  type DelegationSnapshot,
  type DelegationSocketMessage,
  type DelegationSocketReply,
  type DelegationToolName,
} from './contract'
import { DELEGATION_ROOM_ID_PATTERN, type DelegationStore } from './policy'

/** One tool run, as the executor sees it. */
type DelegationToolMessage = Extract<DelegationSocketMessage, { op: 'tool' }>

export type DelegationToolKind = 'crawl' | 'search' | 'publish' | 'dom'

/** Arguments accepted per tool (already validated and defaulted). */
export interface DelegationToolArguments {
  crawl: { sinceSeq: number; limit: number }
  search: { query: string }
  publish: { text: string; tags?: Record<string, string> }
  dom: { summary: string }
}

export type DelegationToolImpl<K extends DelegationToolKind = DelegationToolKind> = (
  roomId: string,
  args: DelegationToolArguments[K],
) => unknown | Promise<unknown>

export type DelegationToolImplementations = {
  [K in DelegationToolKind]?: DelegationToolImpl<K>
}

export interface DelegationApprovalRequest {
  roomId: string
  tool: DelegationToolName
  /** Bounded, local-only preview (never sent anywhere). */
  summary: string
}

export type DelegationApprover = (request: DelegationApprovalRequest) => Promise<boolean>

export interface DelegationExecutorLimits {
  maxArgsBytes: number
  maxResultBytes: number
}

export interface CreateDelegationExecutorOptions {
  store: DelegationStore
  /** Clock seam for audit timestamps; defaults to the wall clock. */
  now?: () => Date
  /** Injected approval prompt (Co-Pilot publish/dom). Fail-closed on throw. */
  approve: DelegationApprover
  /** Per-tool implementations; a missing one answers `failed`. */
  toolImpl: DelegationToolImplementations
  limits?: Partial<DelegationExecutorLimits>
  /** Test seam; defaults to `process.env.VIZMASTER_DELEGATION`. Literal `1` is live. */
  flag?: string
  /** Called after every successful policy write (the bridge pushes `{op:'policy'}`). */
  onPolicyChange?: (rooms: Array<{ roomId: string; mode: DelegationMode }>) => void
}

export interface DelegationExecutor {
  execute(msg: DelegationSocketMessage & { op: 'tool' }): Promise<DelegationSocketReply>
  snapshot(): DelegationSnapshot
  setPolicy(
    roomId: string,
    mode: DelegationMode,
    caps?: Partial<DelegationCaps>,
  ): Promise<DelegationSnapshot>
}

const TOOL_KIND: Record<DelegationToolName, DelegationToolKind> = {
  [DELEGATION_TOOLS.crawl]: 'crawl',
  [DELEGATION_TOOLS.search]: 'search',
  [DELEGATION_TOOLS.publish]: 'publish',
  [DELEGATION_TOOLS.dom]: 'dom',
}

const TOOL_NAMES: Record<DelegationToolKind, DelegationToolName> = {
  crawl: DELEGATION_TOOLS.crawl,
  search: DELEGATION_TOOLS.search,
  publish: DELEGATION_TOOLS.publish,
  dom: DELEGATION_TOOLS.dom,
}

/** Cap buckets: crawl/search spend turns; publish/dom spend publishes. */
const USAGE_KIND: Record<DelegationToolKind, 'turn' | 'publish'> = {
  crawl: 'turn',
  search: 'turn',
  publish: 'publish',
  dom: 'publish',
}

/** The tools Co-Pilot blocks on the native dialog. */
const APPROVAL_KINDS: Partial<Record<DelegationToolKind, true>> = { publish: true, dom: true }

const CRAWL_DEFAULT_LIMIT = 50
const CRAWL_MAX_LIMIT = 200
const APPROVAL_SUMMARY_BYTES = 240

const encoder = new TextEncoder()

function utf8Bytes(text: string): number {
  return encoder.encode(text).length
}

/** Truncate at a UTF-16 surrogate boundary-safe point, counted in UTF-8 bytes. */
function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  if (utf8Bytes(text) <= maxBytes) return text
  let bytes = 0
  let out = ''
  for (const char of text) {
    const size = utf8Bytes(char)
    if (bytes + size > maxBytes) break
    bytes += size
    out += char
  }
  return out
}

/**
 * Bound an arbitrary tool result. Over-limit values become a UTF-8 prefix plus
 * an honest marker; nothing is thrown and the result never exceeds the limit.
 */
export function boundDelegationResult(value: unknown, maxResultBytes: number): unknown {
  let text: string
  try {
    text = JSON.stringify(value) ?? 'null'
  } catch {
    return '…[truncated:unserializable]'
  }
  const bytes = utf8Bytes(text)
  if (bytes <= maxResultBytes) return value
  const marker = `\n…[truncated:${bytes} bytes, cap ${maxResultBytes}]`
  const markerBytes = utf8Bytes(marker)
  if (markerBytes >= maxResultBytes) return truncateUtf8(marker, maxResultBytes)
  const preview = truncateUtf8(text, maxResultBytes - markerBytes)
  return `${preview}${marker}`
}

function knownTool(value: unknown): DelegationToolName | undefined {
  if (typeof value !== 'string') return undefined
  return (Object.values(DELEGATION_TOOLS) as string[]).includes(value)
    ? (value as DelegationToolName)
    : undefined
}

function toolLabel(value: unknown): DelegationToolName {
  return knownTool(value) ?? ((typeof value === 'string' ? value : 'unknown') as DelegationToolName)
}

type ParsedToolArgs =
  | { kind: 'crawl'; args: DelegationToolArguments['crawl'] }
  | { kind: 'search'; args: DelegationToolArguments['search'] }
  | { kind: 'publish'; args: DelegationToolArguments['publish'] }
  | { kind: 'dom'; args: DelegationToolArguments['dom'] }

type ParseOutcome = { ok: true; parsed: ParsedToolArgs } | { ok: false; reason: string }

/** Strict per-tool validation; every failure is an `invalid_args` refusal. */
function parseToolArgs(kind: DelegationToolKind, raw: unknown): ParseOutcome {
  if (!isRecord(raw)) return { ok: false, reason: 'args_not_object' }

  if (kind === 'crawl') {
    const { sinceSeq, limit } = raw
    if (
      sinceSeq !== undefined &&
      (typeof sinceSeq !== 'number' || !Number.isInteger(sinceSeq) || sinceSeq < 0)
    ) {
      return { ok: false, reason: 'invalid_sinceSeq' }
    }
    if (limit !== undefined && (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1)) {
      return { ok: false, reason: 'invalid_limit' }
    }
    return {
      ok: true,
      parsed: {
        kind,
        args: {
          sinceSeq: (sinceSeq as number | undefined) ?? 0,
          limit: Math.min((limit as number | undefined) ?? CRAWL_DEFAULT_LIMIT, CRAWL_MAX_LIMIT),
        },
      },
    }
  }

  if (kind === 'search') {
    const query = raw.query
    if (typeof query !== 'string' || query.trim() === '') return { ok: false, reason: 'missing_query' }
    return { ok: true, parsed: { kind, args: { query } } }
  }

  if (kind === 'publish') {
    const { text, tags } = raw
    if (typeof text !== 'string' || text.trim() === '') return { ok: false, reason: 'missing_text' }
    if (tags !== undefined) {
      if (!isRecord(tags)) return { ok: false, reason: 'invalid_tags' }
      for (const value of Object.values(tags)) {
        if (typeof value !== 'string') return { ok: false, reason: 'invalid_tags' }
      }
    }
    return {
      ok: true,
      parsed: {
        kind,
        args: { text, ...(tags === undefined ? {} : { tags: tags as Record<string, string> }) },
      },
    }
  }

  const summary = raw.summary
  if (typeof summary !== 'string' || summary.trim() === '') {
    return { ok: false, reason: 'missing_summary' }
  }
  return { ok: true, parsed: { kind, args: { summary } } }
}

function approvalSummary(parsed: ParsedToolArgs): string {
  const text =
    parsed.kind === 'publish'
      ? parsed.args.text
      : parsed.kind === 'dom'
        ? parsed.args.summary
        : parsed.kind === 'search'
          ? parsed.args.query
          : ''
  return truncateUtf8(text, APPROVAL_SUMMARY_BYTES)
}

function errorDetail(error: unknown): string {
  if (!(error instanceof Error)) return 'failed'
  if (isRecord(error) && 'code' in error && typeof error.code === 'string' && error.code !== '') {
    return error.code
  }
  return error.message.slice(0, 120) || 'failed'
}

export function createDelegationExecutor(
  options: CreateDelegationExecutorOptions,
): DelegationExecutor {
  const { store, approve, toolImpl } = options
  const now = options.now ?? (() => new Date())
  const flag = options.flag ?? process.env[DELEGATION_FLAG]
  const limits: DelegationExecutorLimits = {
    maxArgsBytes: options.limits?.maxArgsBytes ?? DELEGATION_LIMITS.maxArgsBytes,
    maxResultBytes: options.limits?.maxResultBytes ?? DELEGATION_LIMITS.maxResultBytes,
  }

  function live(): boolean {
    return flag === '1'
  }

  function snapshot(): DelegationSnapshot {
    const policies = store.list()
    const degraded = store.degraded()
    const state: DelegationSnapshot['state'] = !live() ? 'off' : degraded === undefined ? 'live' : 'degraded'
    return {
      state,
      policies,
      audit: store.auditLines(),
      usage: policies.map((policy) => ({
        roomId: policy.roomId,
        ...store.usage(policy.roomId),
      })),
      ...(degraded === undefined ? {} : { degraded }),
    }
  }

  async function setPolicy(
    roomId: string,
    mode: DelegationMode,
    caps?: Partial<DelegationCaps>,
  ): Promise<DelegationSnapshot> {
    const existing = store.list().find((policy) => policy.roomId === roomId)
    const merged: DelegationCaps = { ...(existing?.caps ?? DEFAULT_CAPS), ...(caps ?? {}) }
    await store.set(roomId, mode, merged)
    options.onPolicyChange?.(store.list().map((policy) => ({ roomId: policy.roomId, mode: policy.mode })))
    return snapshot()
  }

  function refuse(
    msg: DelegationToolMessage,
    tool: DelegationToolName,
    at: string,
    outcome: DelegationAuditLine['outcome'],
    error: 'policy_off' | 'not_allowed' | 'capped' | 'invalid_args' | 'failed',
    detail: string,
  ): DelegationSocketReply {
    const roomId = typeof msg.roomId === 'string' ? msg.roomId : ''
    store.audit({ at, roomId, tool, outcome, detail })
    return { op: 'tool-result', id: replyId(msg), ok: false, error, detail }
  }

  function replyId(msg: DelegationToolMessage): string {
    return typeof msg.id === 'string' ? msg.id : ''
  }

  /** Execute one already-authorized run; the caller owns the audit line. */
  async function run(
    parsed: ParsedToolArgs,
    roomId: string,
  ): Promise<{ ok: true; data: unknown } | { ok: false; detail: string }> {
    const impl = toolImpl[parsed.kind] as
      | ((roomId: string, args: ParsedToolArgs['args']) => unknown | Promise<unknown>)
      | undefined
    if (impl === undefined) return { ok: false, detail: `tool_unavailable:${TOOL_NAMES[parsed.kind]}` }
    try {
      const data = await impl(roomId, parsed.args)
      return { ok: true, data: boundDelegationResult(data, limits.maxResultBytes) }
    } catch (error) {
      return { ok: false, detail: errorDetail(error) }
    }
  }

  async function execute(message: DelegationSocketMessage & { op: 'tool' }): Promise<DelegationSocketReply> {
    const at = now().toISOString()
    const raw: unknown = message
    if (!isRecord(raw)) {
      const reply: DelegationSocketReply = {
        op: 'tool-result',
        id: '',
        ok: false,
        error: 'invalid_args',
        detail: 'message_not_object',
      }
      store.audit({ at, roomId: '', tool: 'unknown' as DelegationToolName, outcome: 'refused', detail: 'invalid_args:message_not_object' })
      return reply
    }

    const msg = message as DelegationToolMessage
    const tool = toolLabel(msg.name)
    const kind = knownTool(msg.name) === undefined ? undefined : TOOL_KIND[tool]
    const roomId = typeof msg.roomId === 'string' ? msg.roomId : ''
    const invalid = (reason: string): DelegationSocketReply =>
      refuse(msg, tool, at, 'refused', 'invalid_args', `invalid_args:${reason}`)

    if (typeof msg.id !== 'string' || msg.id === '') return invalid('missing_id')
    if (!DELEGATION_ROOM_ID_PATTERN.test(roomId)) return invalid('invalid_room')
    if (kind === undefined) return invalid('unknown_tool')
    if (typeof msg.ts !== 'string') return invalid('missing_ts')

    let argsBytes: number
    try {
      argsBytes = utf8Bytes(JSON.stringify(msg.args) ?? '')
    } catch {
      return invalid('args_not_serializable')
    }
    if (argsBytes > limits.maxArgsBytes) return invalid('args_too_large')

    const parsed = parseToolArgs(kind, msg.args)
    if (!parsed.ok) return invalid(parsed.reason)

    // Fail-closed: an inert seam refuses before any policy/prompt is consulted.
    if (!live()) return refuse(msg, tool, at, 'refused', 'policy_off', 'policy_off')

    const mode = store.modeFor(roomId)
    if (mode === 'off') return refuse(msg, tool, at, 'refused', 'policy_off', 'policy_off')
    if (!TOOLS_BY_MODE[mode].includes(tool)) {
      return refuse(msg, tool, at, 'refused', 'not_allowed', 'not_allowed')
    }

    // Co-Pilot: side-effect tools block on the native prompt first.
    if (mode === 'copilot' && APPROVAL_KINDS[parsed.parsed.kind] === true) {
      let approved = false
      try {
        approved = await approve({ roomId, tool, summary: approvalSummary(parsed.parsed) })
      } catch {
        approved = false
      }
      if (!approved) return refuse(msg, tool, at, 'denied', 'not_allowed', 'approval_denied')
      // One line per run: the approved line is this run's audit line, even when
      // the tool itself then fails (the reply still reports the failure).
      store.audit({ at, roomId, tool, outcome: 'approved', detail: 'approval_granted' })
      const result = await run(parsed.parsed, roomId)
      return result.ok
        ? { op: 'tool-result', id: replyId(msg), ok: true, data: result.data }
        : { op: 'tool-result', id: replyId(msg), ok: false, error: 'failed', detail: `failed:${result.detail}` }
    }

    // Autonomous: bounded by the room's rolling-hour caps.
    if (mode === 'autonomous') {
      const policy = store.list().find((entry) => entry.roomId === roomId)
      const caps = policy?.caps ?? DEFAULT_CAPS
      const usageKind = USAGE_KIND[parsed.parsed.kind]
      const usage = store.usage(roomId)
      const used = usageKind === 'turn' ? usage.turns : usage.publishes
      const cap = usageKind === 'turn' ? caps.turnsPerHour : caps.publishesPerHour
      if (used + 1 > cap) {
        return refuse(
          msg,
          tool,
          at,
          'capped',
          'capped',
          `${usageKind}_per_hour:${used}/${cap}`,
        )
      }
      const result = await run(parsed.parsed, roomId)
      if (!result.ok) return refuse(msg, tool, at, 'refused', 'failed', `failed:${result.detail}`)
      store.recordUse(roomId, usageKind)
      store.audit({ at, roomId, tool, outcome: 'ok', detail: `${usageKind}s:${used + 1}/${cap}` })
      return { op: 'tool-result', id: replyId(msg), ok: true, data: result.data }
    }

    // Observer (and any future read-only mode): execute and audit.
    const result = await run(parsed.parsed, roomId)
    if (!result.ok) return refuse(msg, tool, at, 'refused', 'failed', `failed:${result.detail}`)
    store.audit({ at, roomId, tool, outcome: 'ok' })
    return { op: 'tool-result', id: replyId(msg), ok: true, data: result.data }
  }

  return { execute, snapshot, setPolicy }
}

/**
 * The real Co-Pilot prompt: a native Approve/Deny box, Deny preselected.
 * Outside Electron (vitest, headless boot) it denies without touching a UI.
 */
export function createDialogApprover(): DelegationApprover {
  return async (request) => {
    // Electron adds this key at runtime; Node's ProcessVersions type omits it.
    const versions: Record<string, string | undefined> = process.versions
    if (versions.electron === undefined) return false
    try {
      // Lazy because this module is imported by vitest, where `electron` is absent.
      const { dialog } = await import('electron')
      const result = await dialog.showMessageBox({
        type: 'question',
        buttons: ['Deny', 'Approve'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: 'VizMaster delegation',
        message: `Approve ${request.tool} in room ${request.roomId}?`,
        detail: request.summary,
      })
      return result.response === 1
    } catch {
      return false
    }
  }
}
