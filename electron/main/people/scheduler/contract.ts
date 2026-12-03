/**
 * S5 contract — deterministic publish/index plane. Shared by the rule store,
 * the engine, the pipeline, the subscriber, the API routes and the pane.
 *
 * No model in the path. No new deps: the local index is a JSONL document log
 * (SAG2 stays TARGET behind `VIZMASTER_SAG`), and the artifact store is a local
 * cache directory (ARC_KB_STORE stays TARGET; the announcement carries the
 * sha256 + a local pointer).
 */

/** Opt-in flag, literal `1` only. */
export const SCHEDULER_FLAG = 'VIZMASTER_SCHEDULER'
/** SAG2 adapter flag — TARGET; when off, the built-in index is used. */
export const SAG2_FLAG = 'VIZMASTER_SAG'

/** Storage roots under the member profile (paths only; never contents). */
export const SCHEDULER_STATE = {
  rules: 'state/schedules.json',
  manifest: 'state/publish-manifest.json',
  index: 'state/kb-index.jsonl',
  artifacts: 'kb',
} as const

/** Announcement tags (board + sprint plan vocabulary). */
export const KB_TAGS = {
  sha256: '+vclaw/kb-sha256',
  ref: '+vclaw/kb-ref',
  files: '+vclaw/kb-files',
} as const

export type Trigger =
  | { kind: 'interval'; ms: number }
  | { kind: 'cron'; expr: string }
  | { kind: 'watch' }

export type Visibility = 'consent_only' | 'room_members' | 'public'

export interface ScheduleRule {
  id: string
  name: string
  /** Source globs, relative to the profile root or absolute; `**` and `*` only. */
  globs: string[]
  trigger: Trigger
  targetRoom: string
  visibility: Visibility
  enabled: boolean
  /**
   * A new rule must be dry-run once before it may publish (the ruling's
   * "dry-run required"): the engine refuses to publish until this is true.
   */
  dryRunCompleted: boolean
}

export interface PublishManifest {
  version: 1
  files: Record<string, { sha256: string; size: number; mtimeMs: number }>
}

export type RunStatus = 'dry-run' | 'published' | 'no-changes' | 'failed' | 'skipped'

export interface RuleRunResult {
  ruleId: string
  at: string
  status: RunStatus
  /** Files whose content hash changed (or are new). */
  changed: number
  /** Files announced in this run. */
  published: number
  /** Honest error text for `failed` (no secrets, paths only). */
  error?: string
  /** Manifest digest announced this run (hex), when published. */
  digest?: string
}

export interface SchedulerCaps {
  maxRules: number
  maxFilesPerRun: number
  maxFileBytes: number
  /** Cron/interval floor: timers never run faster than this. */
  minIntervalMs: number
}

export const SCHEDULER_CAPS: SchedulerCaps = {
  maxRules: 32,
  maxFilesPerRun: 500,
  maxFileBytes: 1024 * 1024,
  minIntervalMs: 60_000,
}

/** API surface (the pane talks only to these). */
export const SCHEDULER_ROUTES = {
  state: '/api/scheduler',
  rules: '/api/scheduler/rules',
  run: (id: string): string => `/api/scheduler/rules/${encodeURIComponent(id)}/run`,
  dryRun: (id: string): string => `/api/scheduler/rules/${encodeURIComponent(id)}/dry-run`,
  pause: '/api/scheduler/pause',
} as const

export interface SchedulerRuleView extends ScheduleRule {
  lastRun?: RuleRunResult
}

export interface SchedulerSnapshot {
  /** `off` when the flag is unset or no human store exists (fail-closed). */
  state: 'live' | 'degraded' | 'off'
  paused: boolean
  rules: SchedulerRuleView[]
  index: { documents: number; lastIndexedAt?: string }
  degraded?: string
}

/** One subscriber index entry (JSONL). */
export interface KbIndexEntry {
  at: string
  roomId: string
  ref: string
  sha256: string
  bytes: number
  /** Extracted lowercase terms (bounded) — the built-in lexical index. */
  terms: string[]
}

/** Bounds for the local index. */
export const KB_INDEX_CAPS = { maxTermsPerDoc: 400, maxDocuments: 5_000 } as const
