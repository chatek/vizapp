/**
 * S6 policy store — the per-room delegation grant, its rolling-hour usage and
 * the session audit buffer.
 *
 * The document is `{ version: 1, policies: DelegationPolicy[], usage }` at
 * `<homeDir>/state/delegation.json`, validated before every write and replaced
 * atomically (temp + rename, 0600). Deny-by-default is the whole design: a room
 * with no policy resolves to `off`, and `off` exposes no tools.
 *
 * A missing file is the empty store. A present-but-invalid file fails CLOSED:
 * the store opens with no policies, every room resolves to `off`, and
 * `degraded()` reports why until a successful write replaces the document.
 */

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isRecord } from '../../validation'
import {
  DEFAULT_CAPS,
  DELEGATION_LIMITS,
  TOOLS_BY_MODE,
  type DelegationAuditLine,
  type DelegationCaps,
  type DelegationMode,
  type DelegationPolicy,
  type DelegationToolName,
} from './contract'

/** Delegation room ids share the seam's URL-safe alphabet. */
export const DELEGATION_ROOM_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/

/** Hard ceiling on stored grants. */
export const DELEGATION_MAX_ROOMS = 64

/** Cap bounds (a bounded autonomy grant, never zero and never unbounded). */
export const DELEGATION_CAPS_MIN = 1
export const DELEGATION_CAPS_MAX = 1000

/** A usage timestamp is live for exactly this rolling window. */
export const DELEGATION_USAGE_WINDOW_MS = 60 * 60 * 1000

/** State file, relative to the member profile home. */
export const DELEGATION_STATE = { policy: 'state/delegation.json' } as const

const FILE_VERSION = 1
const MODES: readonly DelegationMode[] = ['off', 'observer', 'copilot', 'autonomous']
/** Bound per-time arrays so a pathological caller cannot grow the file. */
const MAX_USAGE_TIMESTAMPS = 10_000

export type DelegationUsageKind = 'turn' | 'publish'

export interface DelegationUsage {
  turns: number
  publishes: number
}

export class DelegationStoreError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'DelegationStoreError'
  }
}

export interface DelegationStore {
  list(): DelegationPolicy[]
  set(roomId: string, mode: DelegationMode, caps?: DelegationCaps): Promise<DelegationPolicy[]>
  remove(roomId: string): Promise<DelegationPolicy[]>
  audit(line: DelegationAuditLine): void
  auditLines(): DelegationAuditLine[]
  usage(roomId: string): DelegationUsage
  recordUse(roomId: string, kind: DelegationUsageKind): void
  /** The effective mode for a room; `off` when no grant exists. */
  modeFor(roomId: string): DelegationMode
  /** Why the loaded document was rejected (fail-closed), if it was. */
  degraded(): string | undefined
}

export interface OpenDelegationStoreOptions {
  homeDir: string
  /** Injectable clock (ms epoch) for the rolling-hour window. Defaults to Date.now. */
  now?: () => number
}

export function delegationStorePath(homeDir: string): string {
  return join(homeDir, DELEGATION_STATE.policy)
}

/** The tools a mode mounts. Unknown modes fail closed to none. */
export function toolsFor(mode: DelegationMode): DelegationToolName[] {
  return [...(TOOLS_BY_MODE[mode] ?? [])]
}

/** Effective mode from a policy list; absent ⇒ `off` (deny by default). */
export function modeFromPolicies(policies: readonly DelegationPolicy[], roomId: string): DelegationMode {
  return policies.find((policy) => policy.roomId === roomId)?.mode ?? 'off'
}

function validateCaps(value: unknown): DelegationCaps {
  if (value === undefined) return { ...DEFAULT_CAPS }
  if (!isRecord(value)) throw new DelegationStoreError('invalid_caps')
  const { turnsPerHour, publishesPerHour } = value
  for (const cap of [turnsPerHour, publishesPerHour]) {
    if (
      typeof cap !== 'number' ||
      !Number.isInteger(cap) ||
      cap < DELEGATION_CAPS_MIN ||
      cap > DELEGATION_CAPS_MAX
    ) {
      throw new DelegationStoreError('invalid_caps')
    }
  }
  return { turnsPerHour: turnsPerHour as number, publishesPerHour: publishesPerHour as number }
}

/**
 * Validates one policy input and returns a canonical copy. Throws a typed
 * `DelegationStoreError` (`invalid_room`, `invalid_mode`, `invalid_caps`).
 */
export function validateDelegationPolicy(
  roomId: string,
  mode: unknown,
  caps?: unknown,
): DelegationPolicy {
  if (typeof roomId !== 'string' || !DELEGATION_ROOM_ID_PATTERN.test(roomId)) {
    throw new DelegationStoreError('invalid_room')
  }
  if (typeof mode !== 'string' || !(MODES as readonly string[]).includes(mode)) {
    throw new DelegationStoreError('invalid_mode')
  }
  return { roomId, mode: mode as DelegationMode, caps: validateCaps(caps) }
}

interface UsageTimestamps {
  turns: number[]
  publishes: number[]
}

type UsageMap = Map<string, UsageTimestamps>

function clonePolicy(policy: DelegationPolicy): DelegationPolicy {
  return { roomId: policy.roomId, mode: policy.mode, caps: { ...policy.caps } }
}

function cloneList(policies: readonly DelegationPolicy[]): DelegationPolicy[] {
  return policies.map(clonePolicy)
}

function pruneUsage(usage: UsageTimestamps, cutoff: number): UsageTimestamps {
  const keep = (timestamps: number[]): number[] => timestamps.filter((at) => at >= cutoff)
  return { turns: keep(usage.turns), publishes: keep(usage.publishes) }
}

function parseUsage(raw: unknown): UsageMap {
  // An absent `usage` key is the empty map (forward/backward tolerant).
  if (raw === undefined) return new Map()
  if (!isRecord(raw)) throw new DelegationStoreError('delegation_file_invalid')
  const usage: UsageMap = new Map()
  for (const [roomId, value] of Object.entries(raw)) {
    if (!DELEGATION_ROOM_ID_PATTERN.test(roomId) || !isRecord(value)) {
      throw new DelegationStoreError('delegation_file_invalid')
    }
    const { turns, publishes } = value
    if (!Array.isArray(turns) || !Array.isArray(publishes)) {
      throw new DelegationStoreError('delegation_file_invalid')
    }
    for (const timestamps of [turns, publishes]) {
      if (timestamps.length > MAX_USAGE_TIMESTAMPS) throw new DelegationStoreError('delegation_file_invalid')
      if (timestamps.some((at) => typeof at !== 'number' || !Number.isFinite(at))) {
        throw new DelegationStoreError('delegation_file_invalid')
      }
    }
    usage.set(roomId, { turns: [...(turns as number[])], publishes: [...(publishes as number[])] })
  }
  return usage
}

function parseDocument(raw: string): { policies: DelegationPolicy[]; usage: UsageMap } {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new DelegationStoreError('delegation_file_invalid')
  }
  if (!isRecord(parsed) || parsed.version !== FILE_VERSION || !Array.isArray(parsed.policies)) {
    throw new DelegationStoreError('delegation_file_invalid')
  }
  if (parsed.policies.length > DELEGATION_MAX_ROOMS) {
    throw new DelegationStoreError('delegation_file_invalid')
  }
  const seen = new Set<string>()
  const policies: DelegationPolicy[] = []
  for (const entry of parsed.policies) {
    if (!isRecord(entry)) throw new DelegationStoreError('delegation_file_invalid')
    let policy: DelegationPolicy
    try {
      policy = validateDelegationPolicy(entry.roomId as string, entry.mode, entry.caps)
    } catch {
      throw new DelegationStoreError('delegation_file_invalid')
    }
    if (seen.has(policy.roomId)) throw new DelegationStoreError('delegation_file_invalid')
    seen.add(policy.roomId)
    policies.push(policy)
  }
  return { policies, usage: parseUsage(parsed.usage) }
}

function serializeUsage(usage: UsageMap): Record<string, UsageTimestamps> {
  const out: Record<string, UsageTimestamps> = {}
  for (const [roomId, timestamps] of usage) {
    if (timestamps.turns.length === 0 && timestamps.publishes.length === 0) continue
    out[roomId] = { turns: [...timestamps.turns], publishes: [...timestamps.publishes] }
  }
  return out
}

/**
 * Opens the store for `homeDir`. The document is read synchronously so
 * `list()`/`modeFor()` stay synchronous; writes are serialized and atomic.
 * Every load failure opens an empty, inert store and records the reason.
 */
export function openDelegationStore({ homeDir, now = Date.now }: OpenDelegationStoreOptions): DelegationStore {
  let policies: DelegationPolicy[] = []
  let usage: UsageMap = new Map()
  let degradedReason: string | undefined
  let writeChain: Promise<unknown> = Promise.resolve()

  try {
    let raw: string
    try {
      raw = readFileSync(delegationStorePath(homeDir), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new DelegationStoreError('delegation_file_unreadable')
      }
      raw = ''
    }
    if (raw !== '') {
      const parsed = parseDocument(raw)
      const cutoff = now() - DELEGATION_USAGE_WINDOW_MS
      for (const [roomId, timestamps] of parsed.usage) usage.set(roomId, pruneUsage(timestamps, cutoff))
      policies = parsed.policies
    }
  } catch (error) {
    policies = []
    usage = new Map()
    degradedReason = error instanceof DelegationStoreError ? error.code : 'delegation_file_invalid'
  }

  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const run = writeChain.then(work, work)
    writeChain = run.catch(() => undefined)
    return run
  }

  async function persist(nextPolicies: DelegationPolicy[], nextUsage: UsageMap): Promise<void> {
    const file = delegationStorePath(homeDir)
    const directory = dirname(file)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
    const document = {
      version: FILE_VERSION,
      policies: nextPolicies.map(clonePolicy),
      usage: serializeUsage(nextUsage),
    }
    try {
      await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
      })
      await rename(temporary, file)
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined)
      throw error instanceof DelegationStoreError ? error : new DelegationStoreError('delegation_file_write_failed')
    }
    // Re-assert the mode in case the platform ignored the create mode.
    await chmod(file, 0o600).catch(() => undefined)
  }

  const auditLog: DelegationAuditLine[] = []

  return {
    list(): DelegationPolicy[] {
      return cloneList(policies)
    },

    async set(roomId: string, mode: DelegationMode, caps?: DelegationCaps): Promise<DelegationPolicy[]> {
      const policy = validateDelegationPolicy(roomId, mode, caps)
      return serialize(async () => {
        const index = policies.findIndex((existing) => existing.roomId === roomId)
        if (index === -1 && policies.length >= DELEGATION_MAX_ROOMS) {
          throw new DelegationStoreError('too_many_rooms')
        }
        const next = index === -1 ? [...policies, policy] : policies.map((existing, at) => (at === index ? policy : existing))
        await persist(next, usage)
        policies = next
        degradedReason = undefined
        return cloneList(policies)
      })
    },

    async remove(roomId: string): Promise<DelegationPolicy[]> {
      if (!DELEGATION_ROOM_ID_PATTERN.test(roomId)) throw new DelegationStoreError('invalid_room')
      return serialize(async () => {
        const next = policies.filter((existing) => existing.roomId !== roomId)
        if (next.length === policies.length) return cloneList(policies)
        await persist(next, usage)
        policies = next
        return cloneList(policies)
      })
    },

    audit(line: DelegationAuditLine): void {
      auditLog.push({ ...line })
      const overflow = auditLog.length - DELEGATION_LIMITS.auditLines
      if (overflow > 0) auditLog.splice(0, overflow)
    },

    auditLines(): DelegationAuditLine[] {
      return auditLog.map((line) => ({ ...line }))
    },

    usage(roomId: string): DelegationUsage {
      if (!DELEGATION_ROOM_ID_PATTERN.test(roomId)) throw new DelegationStoreError('invalid_room')
      const cutoff = now() - DELEGATION_USAGE_WINDOW_MS
      const timestamps = usage.get(roomId)
      if (!timestamps) return { turns: 0, publishes: 0 }
      const pruned = pruneUsage(timestamps, cutoff)
      usage.set(roomId, pruned)
      return { turns: pruned.turns.length, publishes: pruned.publishes.length }
    },

    recordUse(roomId: string, kind: DelegationUsageKind): void {
      if (!DELEGATION_ROOM_ID_PATTERN.test(roomId)) throw new DelegationStoreError('invalid_room')
      if (kind !== 'turn' && kind !== 'publish') throw new DelegationStoreError('invalid_usage_kind')
      const cutoff = now() - DELEGATION_USAGE_WINDOW_MS
      const timestamps = pruneUsage(usage.get(roomId) ?? { turns: [], publishes: [] }, cutoff)
      const list = kind === 'turn' ? timestamps.turns : timestamps.publishes
      list.push(now())
      if (list.length > MAX_USAGE_TIMESTAMPS) list.splice(0, list.length - MAX_USAGE_TIMESTAMPS)
      usage.set(roomId, timestamps)
      void serialize(() => persist(policies, usage)).catch(() => undefined)
    },

    modeFor(roomId: string): DelegationMode {
      return modeFromPolicies(policies, roomId)
    },

    degraded(): string | undefined {
      return degradedReason
    },
  }
}
