/**
 * Local registry state — the desktop's durable cache of VizShow links, the
 * submission outbox, pull cursors, and the pure index used to render the
 * library.
 *
 * Deliberately a filesystem module with no Electron imports: the main process
 * owns the calls, tests exercise it against a throwaway directory, and the UI
 * never sees `buildId` in its public projections. Layout under
 * `registryRoot(env)`:
 *
 *   links/<buildId>.json   one link record per build (schemaVersion 1)
 *   outbox/<opId>.json     pending upsert/poster/submit operations
 *   state.json             pull cursor + last successful pull time
 *
 * Every write is temp-file + rename so a crash never leaves a half-written
 * record behind.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export const REGISTRY_SCHEMA_VERSION = 1
export const REGISTRY_DIR_ENV = 'VIZMASTER_REGISTRY_DIR'

export type LinkStatus = 'draft' | 'submitted' | 'published'

/** Retained while a local link and a registry revision disagree. */
export interface LinkConflict {
  /** Revision the local copy was based on. */
  localRevision: number
  /** Revision currently reported by the registry. */
  remoteRevision: number
  detectedAt: string
  remoteUlid?: string
  etag?: string
}

export interface LinkRecord {
  schemaVersion: typeof REGISTRY_SCHEMA_VERSION
  buildId: string
  ulid: string
  revision: number
  status: LinkStatus
  etag?: string
  paramsHash: string
  updatedAt: string
  lastSyncedAt: string
  /**
   * Omitted when there is no conflict. `writeLink` retains an existing
   * conflict when this is `undefined`; pass `null` to clear it explicitly.
   */
  conflict?: LinkConflict | null
}

export type OutboxKind = 'upsert' | 'poster' | 'submit'

export interface OutboxOp<Payload = unknown> {
  id: string
  kind: OutboxKind
  buildId: string
  payload: Payload
  attempts: number
  /** Epoch milliseconds; the op is due when this is <= now. */
  nextAttemptAt: number
  lastError?: string
}

export interface RegistryState {
  schemaVersion: typeof REGISTRY_SCHEMA_VERSION
  lastPulledAt: string | null
  cursor: string | null
}

export interface BuildSource {
  type: string
  name: string
}

export interface RegistryBuild {
  buildId: string
  prompt: string
  createdAt: string
  source: BuildSource
}

/** A MiniApp package that registered intent for a build; supplies the row kind. */
export interface MiniAppIntent {
  buildId: string
  kind: string
}

export type SyncState = 'local' | 'draft' | 'submitted' | 'published' | 'conflict'

export interface IndexRow {
  /** Internal join key: strip it before any renderer/public projection. */
  buildId: string
  prompt: string
  createdAt: string
  /** The MiniApp kind, or 'unknown' when no package registered intent. */
  kind: string
  source: BuildSource
  sync: {
    state: SyncState
    ulid?: string
    status?: string
  }
}

export interface DeriveIndexInput {
  builds: readonly RegistryBuild[]
  miniapps?: readonly MiniAppIntent[]
  links?: readonly LinkRecord[]
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

function assertSafeId(value: string, label: string): void {
  if (!SAFE_ID.test(value)) throw new TypeError(`invalid ${label}: ${value}`)
}

/** `VIZMASTER_REGISTRY_DIR` override, else the member profile's registry dir. */
export function registryRoot(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const override = env[REGISTRY_DIR_ENV]
  return override !== undefined && override.trim() !== ''
    ? resolve(override)
    : join(homedir(), '.vizmaster', 'registry')
}

export function linksDirectory(root: string = registryRoot()): string {
  return join(root, 'links')
}

export function outboxDirectory(root: string = registryRoot()): string {
  return join(root, 'outbox')
}

export function statePath(root: string = registryRoot()): string {
  return join(root, 'state.json')
}

/** Deterministic op id: same kind/build/params always maps to the same file. */
export function opId(kind: OutboxKind, buildId: string, paramsHash: string): string {
  assertSafeId(buildId, 'buildId')
  return createHash('sha256').update(`${kind}\u0000${buildId}\u0000${paramsHash}`).digest('hex').slice(0, 32)
}

/** Write JSON via a unique temp file in the same directory, then rename. */
function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.${createHash('sha256').update(`${Date.now()}:${path}`).digest('hex').slice(0, 12)}.tmp`
  try {
    writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(temp, path)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Read one link; missing, malformed, or foreign records resolve to null. */
export function readLink(buildId: string, root: string = registryRoot()): LinkRecord | null {
  assertSafeId(buildId, 'buildId')
  const parsed = readJson(join(linksDirectory(root), `${buildId}.json`))
  if (!isRecord(parsed)) return null
  if (parsed.schemaVersion !== REGISTRY_SCHEMA_VERSION || parsed.buildId !== buildId) return null
  if (typeof parsed.ulid !== 'string' || typeof parsed.paramsHash !== 'string') return null
  if (typeof parsed.revision !== 'number') return null
  if (parsed.status !== 'draft' && parsed.status !== 'submitted' && parsed.status !== 'published') return null
  if (typeof parsed.updatedAt !== 'string' || typeof parsed.lastSyncedAt !== 'string') return null
  if (parsed.conflict !== undefined && parsed.conflict !== null) {
    const conflict = parsed.conflict
    if (!isRecord(conflict) || typeof conflict.localRevision !== 'number' || typeof conflict.remoteRevision !== 'number' || typeof conflict.detectedAt !== 'string') {
      return null
    }
  }
  return parsed as unknown as LinkRecord
}

/**
 * Write a link record atomically. An existing `conflict` survives an update
 * that leaves `conflict` undefined, so a pull cannot silently discard a
 * disagreement the user has not resolved; `conflict: null` clears it.
 */
export function writeLink(record: LinkRecord, root: string = registryRoot()): LinkRecord {
  assertSafeId(record.buildId, 'buildId')
  const existing = readLink(record.buildId, root)
  let conflict = record.conflict
  if (conflict === undefined && existing !== null && existing.conflict !== undefined && existing.conflict !== null) {
    conflict = existing.conflict
  }
  const next: LinkRecord = {
    schemaVersion: REGISTRY_SCHEMA_VERSION,
    buildId: record.buildId,
    ulid: record.ulid,
    revision: record.revision,
    status: record.status,
    paramsHash: record.paramsHash,
    updatedAt: record.updatedAt,
    lastSyncedAt: record.lastSyncedAt,
  }
  if (record.etag !== undefined) next.etag = record.etag
  if (conflict !== undefined && conflict !== null) next.conflict = conflict
  writeJsonAtomic(join(linksDirectory(root), `${record.buildId}.json`), next)
  return next
}

/** Persist one outbox operation under its deterministic id. */
export function enqueue(op: OutboxOp, root: string = registryRoot()): OutboxOp {
  assertSafeId(op.id, 'op id')
  assertSafeId(op.buildId, 'buildId')
  writeJsonAtomic(join(outboxDirectory(root), `${op.id}.json`), op)
  return op
}

function readOutboxOp(path: string): OutboxOp | null {
  const parsed = readJson(path)
  if (!isRecord(parsed)) return null
  if (typeof parsed.id !== 'string' || typeof parsed.buildId !== 'string') return null
  if (parsed.kind !== 'upsert' && parsed.kind !== 'poster' && parsed.kind !== 'submit') return null
  if (typeof parsed.attempts !== 'number' || typeof parsed.nextAttemptAt !== 'number') return null
  if (!('payload' in parsed)) return null
  return parsed as unknown as OutboxOp
}

function listOutbox(root: string): OutboxOp[] {
  const dir = outboxDirectory(root)
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  const ops: OutboxOp[] = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const op = readOutboxOp(join(dir, name))
    if (op !== null) ops.push(op)
  }
  return ops
}

/** Due operations, earliest retry first; id breaks ties deterministically. */
export function listDue(now: number = Date.now(), root: string = registryRoot()): OutboxOp[] {
  return listOutbox(root)
    .filter((op) => op.nextAttemptAt <= now)
    .sort((a, b) => {
      if (a.nextAttemptAt !== b.nextAttemptAt) return a.nextAttemptAt - b.nextAttemptAt
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
}

/** Remove a completed operation. Returns false when it was already gone. */
export function ack(id: string, root: string = registryRoot()): boolean {
  assertSafeId(id, 'op id')
  const path = join(outboxDirectory(root), `${id}.json`)
  if (!existsSync(path)) return false
  rmSync(path, { force: true })
  return true
}

/**
 * Record one failed attempt and push the retry time out. Returns the updated
 * op, or null when the operation no longer exists (e.g. acked concurrently).
 */
export function fail(id: string, error: unknown, nextAttemptAt: number, root: string = registryRoot()): OutboxOp | null {
  assertSafeId(id, 'op id')
  const path = join(outboxDirectory(root), `${id}.json`)
  const current = readOutboxOp(path)
  if (current === null) return null
  const next: OutboxOp = {
    ...current,
    attempts: current.attempts + 1,
    nextAttemptAt,
    lastError: error instanceof Error ? error.message : String(error),
  }
  writeJsonAtomic(path, next)
  return next
}

const EMPTY_STATE: RegistryState = {
  schemaVersion: REGISTRY_SCHEMA_VERSION,
  lastPulledAt: null,
  cursor: null,
}

/** The pull cursor; a missing or malformed state file reads as an empty state. */
export function readState(root: string = registryRoot()): RegistryState {
  const parsed = readJson(statePath(root))
  if (!isRecord(parsed) || parsed.schemaVersion !== REGISTRY_SCHEMA_VERSION) return { ...EMPTY_STATE }
  return {
    schemaVersion: REGISTRY_SCHEMA_VERSION,
    lastPulledAt: typeof parsed.lastPulledAt === 'string' ? parsed.lastPulledAt : null,
    cursor: typeof parsed.cursor === 'string' ? parsed.cursor : null,
  }
}

/** Merge and persist a pull-state update atomically. */
export function updateState(
  patch: Partial<Pick<RegistryState, 'lastPulledAt' | 'cursor'>>,
  root: string = registryRoot(),
): RegistryState {
  const next: RegistryState = { ...readState(root), ...patch, schemaVersion: REGISTRY_SCHEMA_VERSION }
  writeJsonAtomic(statePath(root), next)
  return next
}

function compareRows(left: IndexRow, right: IndexRow): number {
  if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? 1 : -1
  return left.buildId < right.buildId ? -1 : left.buildId > right.buildId ? 1 : 0
}

/**
 * Pure join of builds, registered MiniApp intent, and link records. Newest
 * build first (createdAt desc, buildId asc as the tie-break).
 *
 * - `kind` comes from the MiniApp that registered the build; unregistered
 *   builds are 'unknown'.
 * - deck/design builds are local authoring artifacts, so they always project
 *   as 'local' even if a stale link survives.
 * - otherwise a link's conflict wins over its status; no link is 'local'.
 */
export function deriveIndex({ builds, miniapps = [], links = [] }: DeriveIndexInput): IndexRow[] {
  const intents = new Map<string, MiniAppIntent>()
  for (const intent of miniapps) intents.set(intent.buildId, intent)

  const byBuild = new Map<string, LinkRecord>()
  for (const link of links) byBuild.set(link.buildId, link)

  const rows = builds.map((build): IndexRow => {
    const intent = intents.get(build.buildId)
    const link = byBuild.get(build.buildId)
    let sync: IndexRow['sync'] = { state: 'local' }
    const localOnly = build.source.type === 'deck' || build.source.type === 'design'
    if (link !== undefined && !localOnly) {
      const state: SyncState = link.conflict !== undefined && link.conflict !== null ? 'conflict' : link.status
      sync = { state, ulid: link.ulid, status: link.status }
    }
    return {
      buildId: build.buildId,
      prompt: build.prompt,
      createdAt: build.createdAt,
      kind: intent?.kind ?? 'unknown',
      source: build.source,
      sync,
    }
  })
  return rows.sort(compareRows)
}
