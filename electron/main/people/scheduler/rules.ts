/**
 * S5 rule store — the `state/schedules.json` document, validated before every
 * write and replaced atomically (temp + rename). No model, no deps.
 *
 * The document is `{ version: 1, rules: ScheduleRule[] }`. A missing file is an
 * empty store; a present-but-invalid file fails closed at open time rather than
 * silently discarding the human's rules.
 */

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isRecord } from '../../validation'
import { FOCUS_ROOM_ID_PATTERN } from '../focus-contract'
import {
  SCHEDULER_CAPS,
  SCHEDULER_STATE,
  type ScheduleRule,
  type SchedulerCaps,
  type Trigger,
  type Visibility,
} from './contract'

/** Rule ids share the seam's room-id alphabet; they are used in URLs. */
export const RULE_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/

const RULE_FILE_VERSION = 1
const VISIBILITIES: readonly Visibility[] = ['consent_only', 'room_members', 'public']

export type RuleValidation = { ok: true; rules: ScheduleRule[] } | { ok: false; error: string }

interface ParsedCron {
  minutes: Set<number>
  hours: Set<number>
  days: Set<number>
  months: Set<number>
  weekdays: Set<number>
  /** True when the field text is not a bare `*` (Vixie OR semantics). */
  dayRestricted: boolean
  weekdayRestricted: boolean
}

function parseCronField(field: string, min: number, max: number): Set<number> | null {
  const values = new Set<number>()
  for (const part of field.split(',')) {
    if (part.length === 0) return null
    const pieces = part.split('/')
    if (pieces.length > 2) return null
    const [base, stepText] = pieces
    let step = 1
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText)) return null
      step = Number(stepText)
      if (!Number.isSafeInteger(step) || step < 1 || step > max - min + 1) return null
    }

    let start: number
    let end: number
    if (base === '*') {
      start = min
      end = max
    } else if (/^\d+$/.test(base)) {
      start = Number(base)
      end = start
    } else {
      const range = /^(\d+)-(\d+)$/.exec(base)
      if (!range) return null
      start = Number(range[1])
      end = Number(range[2])
      if (start > end) return null
    }
    if (start < min || end > max) return null
    for (let value = start; value <= end; value += step) values.add(value)
  }
  return values
}

/**
 * A real 5-field cron parser (minute hour day-of-month month day-of-week).
 * `*`, lists, ranges and steps are accepted; names, seconds and macros are not.
 */
export function parseCronExpr(expr: string): ParsedCron | null {
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5 || fields.some((field) => field.length === 0)) return null
  const minutes = parseCronField(fields[0], 0, 59)
  const hours = parseCronField(fields[1], 0, 23)
  const days = parseCronField(fields[2], 1, 31)
  const months = parseCronField(fields[3], 1, 12)
  // 7 is Sunday in cron; the Date API only knows 0..6.
  const rawWeekdays = parseCronField(fields[4], 0, 7)
  if (!minutes || !hours || !days || !months || !rawWeekdays) return null
  const weekdays = new Set([...rawWeekdays].map((value) => (value === 7 ? 0 : value)))
  return {
    minutes,
    hours,
    days,
    months,
    weekdays,
    dayRestricted: fields[2] !== '*',
    weekdayRestricted: fields[4] !== '*',
  }
}

function nextUtcMonthStart(ms: number): number {
  const date = new Date(ms)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
}

function nextUtcDayStart(ms: number): number {
  const date = new Date(ms)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1)
}

/**
 * The first minute strictly after `fromMs` that matches the expression, in UTC
 * (seconds are truncated, matching cron's minute granularity). `null` when the
 * expression can never match within an 8-year horizon.
 */
export function nextCronMinute(expr: string, fromMs: number): number | null {
  const spec = parseCronExpr(expr)
  if (!spec) return null
  const minuteMs = 60_000
  const horizon = 8 * 366 * 24 * 60 * minuteMs
  let cursor = Math.floor(fromMs / minuteMs) * minuteMs + minuteMs
  const end = cursor + horizon

  while (cursor < end) {
    const date = new Date(cursor)
    if (!spec.months.has(date.getUTCMonth() + 1)) {
      cursor = nextUtcMonthStart(cursor)
      continue
    }

    const dayOfMonth = spec.days.has(date.getUTCDate())
    const dayOfWeek = spec.weekdays.has(date.getUTCDay())
    const dayMatches = spec.dayRestricted && spec.weekdayRestricted
      ? dayOfMonth || dayOfWeek
      : dayOfMonth && dayOfWeek
    if (!dayMatches) {
      cursor = nextUtcDayStart(cursor)
      continue
    }

    if (!spec.hours.has(date.getUTCHours())) {
      const hourMs = 60 * minuteMs
      cursor = Math.floor(cursor / hourMs) * hourMs + hourMs
      continue
    }
    if (!spec.minutes.has(date.getUTCMinutes())) {
      cursor += minuteMs
      continue
    }
    return cursor
  }
  return null
}

function validateTrigger(value: unknown, caps: SchedulerCaps): { trigger: Trigger } | { error: string } {
  if (!isRecord(value) || typeof value.kind !== 'string') return { error: 'invalid_trigger' }
  switch (value.kind) {
    case 'interval': {
      const ms = value.ms
      if (typeof ms !== 'number' || !Number.isFinite(ms)) return { error: 'invalid_interval' }
      if (ms < caps.minIntervalMs) return { error: 'interval_too_short' }
      return { trigger: { kind: 'interval', ms } }
    }
    case 'cron': {
      if (typeof value.expr !== 'string' || parseCronExpr(value.expr) === null) return { error: 'invalid_cron' }
      return { trigger: { kind: 'cron', expr: value.expr } }
    }
    case 'watch':
      return { trigger: { kind: 'watch' } }
    default:
      return { error: 'invalid_trigger' }
  }
}

function validateRule(value: unknown, caps: SchedulerCaps): { rule: ScheduleRule } | { error: string } {
  if (!isRecord(value)) return { error: 'invalid_rule' }

  const { id, name, globs, trigger, targetRoom, visibility, enabled, dryRunCompleted } = value
  if (typeof id !== 'string' || !RULE_ID_PATTERN.test(id)) return { error: 'invalid_id' }
  if (typeof name !== 'string' || name.trim().length === 0) return { error: 'invalid_name' }

  if (!Array.isArray(globs) || globs.length === 0) return { error: 'invalid_globs' }
  const cleanGlobs: string[] = []
  for (const glob of globs) {
    if (typeof glob !== 'string' || glob.trim().length === 0 || glob.includes('\0')) return { error: 'invalid_globs' }
    if (glob.includes('..')) return { error: 'unsafe_glob' }
    cleanGlobs.push(glob)
  }

  const parsedTrigger = validateTrigger(trigger, caps)
  if ('error' in parsedTrigger) return parsedTrigger

  if (typeof targetRoom !== 'string' || !FOCUS_ROOM_ID_PATTERN.test(targetRoom)) return { error: 'invalid_target_room' }
  if (typeof visibility !== 'string' || !VISIBILITIES.includes(visibility as Visibility)) return { error: 'invalid_visibility' }
  if (typeof enabled !== 'boolean') return { error: 'invalid_enabled' }
  if (typeof dryRunCompleted !== 'boolean') return { error: 'invalid_dry_run' }

  return {
    rule: {
      id,
      name,
      globs: cleanGlobs,
      trigger: parsedTrigger.trigger,
      targetRoom,
      visibility: visibility as Visibility,
      enabled,
      dryRunCompleted,
    },
  }
}

/**
 * Validates a rule list (or a whole `{ version: 1, rules }` document). Returns
 * canonically-shaped rules so unknown keys cannot leak into persistence.
 */
export function validateRules(input: unknown, caps: SchedulerCaps = SCHEDULER_CAPS): RuleValidation {
  const limits: SchedulerCaps = { ...SCHEDULER_CAPS, ...caps }
  let candidate: unknown[]
  if (Array.isArray(input)) {
    candidate = input
  } else if (isRecord(input) && input.version === RULE_FILE_VERSION && Array.isArray(input.rules)) {
    candidate = input.rules
  } else {
    return { ok: false, error: 'rules_not_array' }
  }

  if (candidate.length === 0) return { ok: false, error: 'too_few_rules' }
  if (candidate.length > limits.maxRules) return { ok: false, error: 'too_many_rules' }

  const rules: ScheduleRule[] = []
  const ids = new Set<string>()
  for (const value of candidate) {
    const parsed = validateRule(value, limits)
    if ('error' in parsed) return { ok: false, error: parsed.error }
    if (ids.has(parsed.rule.id)) return { ok: false, error: 'duplicate_id' }
    ids.add(parsed.rule.id)
    rules.push(parsed.rule)
  }
  return { ok: true, rules }
}

export class RuleStoreError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'RuleStoreError'
  }
}

export interface RuleStore {
  list(): ScheduleRule[]
  upsert(rule: ScheduleRule): Promise<ScheduleRule[]>
  remove(id: string): Promise<ScheduleRule[]>
  markDryRun(id: string): Promise<void>
}

export interface OpenRuleStoreOptions {
  homeDir: string
  caps?: SchedulerCaps
}

export function ruleStorePath(homeDir: string): string {
  return join(homeDir, SCHEDULER_STATE.rules)
}

function cloneRule(rule: ScheduleRule): ScheduleRule {
  return {
    ...rule,
    globs: [...rule.globs],
    trigger: { ...rule.trigger },
  }
}

function loadRules(homeDir: string, caps: SchedulerCaps): ScheduleRule[] {
  const file = ruleStorePath(homeDir)
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new RuleStoreError('rules_file_unreadable')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new RuleStoreError('rules_file_invalid')
  }
  if (!isRecord(parsed) || parsed.version !== RULE_FILE_VERSION || !Array.isArray(parsed.rules)) {
    throw new RuleStoreError('rules_file_invalid')
  }
  const validated = validateRules(parsed.rules, caps)
  if (!validated.ok) throw new RuleStoreError(validated.error)
  return validated.rules
}

/**
 * Opens the store for `homeDir`. The file is read synchronously so `list()` can
 * stay synchronous; writes are serialized and atomic. A corrupt document throws
 * a typed `RuleStoreError` here (fail-closed) instead of returning `[]`.
 */
export function openRuleStore({ homeDir, caps = SCHEDULER_CAPS }: OpenRuleStoreOptions): RuleStore {
  let rules = loadRules(homeDir, caps)
  let writeChain: Promise<unknown> = Promise.resolve()

  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const run = writeChain.then(work, work)
    writeChain = run.catch(() => undefined)
    return run
  }

  async function persist(next: ScheduleRule[]): Promise<void> {
    const file = ruleStorePath(homeDir)
    if (next.length === 0) {
      await rm(file, { force: true })
      return
    }
    const directory = dirname(file)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, `${JSON.stringify({ version: RULE_FILE_VERSION, rules: next }, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
      })
      await rename(temporary, file)
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined)
      if (error instanceof RuleStoreError) throw error
      throw new RuleStoreError('rules_file_write_failed')
    }
    // The mode at creation is already 0600; re-assert it in case the platform
    // ignored the create mode.
    await chmod(file, 0o600).catch(() => undefined)
  }

  return {
    list(): ScheduleRule[] {
      return rules.map(cloneRule)
    },

    async upsert(rule: ScheduleRule): Promise<ScheduleRule[]> {
      return serialize(async () => {
        const candidate = [...rules]
        const index = candidate.findIndex((existing) => existing.id === (rule as { id?: unknown } | null)?.id)
        if (index === -1) candidate.push(rule)
        else candidate[index] = rule
        const validated = validateRules(candidate, caps)
        if (!validated.ok) throw new RuleStoreError(validated.error)
        await persist(validated.rules)
        rules = validated.rules
        return rules.map(cloneRule)
      })
    },

    async remove(id: string): Promise<ScheduleRule[]> {
      if (!RULE_ID_PATTERN.test(id)) throw new RuleStoreError('invalid_id')
      return serialize(async () => {
        const next = rules.filter((existing) => existing.id !== id)
        if (next.length === rules.length) return rules.map(cloneRule)
        if (next.length > 0) {
          const validated = validateRules(next, caps)
          if (!validated.ok) throw new RuleStoreError(validated.error)
          await persist(validated.rules)
          rules = validated.rules
        } else {
          // An empty list is not a valid document; the absent file is the
          // empty store.
          await persist([])
          rules = []
        }
        return rules.map(cloneRule)
      })
    },

    async markDryRun(id: string): Promise<void> {
      if (!RULE_ID_PATTERN.test(id)) throw new RuleStoreError('invalid_id')
      await serialize(async () => {
        const index = rules.findIndex((existing) => existing.id === id)
        if (index === -1) throw new RuleStoreError('unknown_rule')
        if (rules[index].dryRunCompleted) return
        const next = rules.map((existing, at) => (at === index ? { ...existing, dryRunCompleted: true } : existing))
        const validated = validateRules(next, caps)
        if (!validated.ok) throw new RuleStoreError(validated.error)
        await persist(validated.rules)
        rules = validated.rules
      })
    },
  }
}
