/**
 * S5 scheduler engine — deterministic timers over the rule store.
 *
 * Three trigger families share one execution path: interval timers, a single
 * one-minute cron tick, and debounced directory watchers. Every run goes
 * through the same dry-run gate, one-run-per-rule lock and failure capture, so
 * a timer can never throw or publish a rule that has not been dry-run once.
 *
 * `stop()` is the kill switch: it clears every timer, every debounce and every
 * watcher handle. `pauseAll()` arms nothing but keeps the rules in the store;
 * explicit `runNow()` still works while paused.
 */

import { SCHEDULER_CAPS, type RuleRunResult, type ScheduleRule } from './contract'
import { nextCronMinute } from './rules'
import type { RuleStore } from './rules'

export const CRON_TICK_MS = 60_000
export const WATCH_DEBOUNCE_MS = 150

export type SchedulerRunMode = 'dry-run' | 'publish'

/** The engine only reads rules and records dry runs; no writes otherwise. */
export type SchedulerEngineStore = Pick<RuleStore, 'list' | 'markDryRun'>

export interface StartSchedulerEngineOptions {
  store: SchedulerEngineStore
  runRule: (rule: ScheduleRule, mode: SchedulerRunMode) => Promise<RuleRunResult>
  now?: () => number
  watchFactory?: (dir: string, onChange: () => void) => () => void
}

export interface SchedulerEngine {
  start(): void
  stop(): void
  pauseAll(): void
  resumeAll(): void
  isPaused(): boolean
  runNow(id: string, mode: SchedulerRunMode): Promise<RuleRunResult>
}

/** The directory a glob watches: everything before the first magic segment. */
export function globWatchDir(glob: string): string {
  const magic = glob.search(/[*?[\]]/)
  const prefix = magic === -1 ? glob : glob.slice(0, magic)
  const slash = prefix.lastIndexOf('/')
  if (slash === -1) return '.'
  if (slash === 0) return '/'
  return prefix.slice(0, slash)
}

function skipped(ruleId: string, at: string, error: string): RuleRunResult {
  return { ruleId, at, status: 'skipped', changed: 0, published: 0, error }
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message
  return 'run failed'
}

export function startSchedulerEngine({
  store,
  runRule,
  now = Date.now,
  watchFactory,
}: StartSchedulerEngineOptions): SchedulerEngine {
  let started = false
  let paused = false

  const intervalTimers = new Map<string, NodeJS.Timeout>()
  const watchDebounces = new Map<string, NodeJS.Timeout>()
  const unwatchers: Array<() => void> = []
  const cronExprs = new Map<string, string>()
  const nextCronDue = new Map<string, number | null>()
  const running = new Set<string>()
  let cronTimer: NodeJS.Timeout | null = null

  function disarm(): void {
    for (const timer of intervalTimers.values()) clearInterval(timer)
    intervalTimers.clear()
    if (cronTimer !== null) {
      clearInterval(cronTimer)
      cronTimer = null
    }
    for (const timer of watchDebounces.values()) clearTimeout(timer)
    watchDebounces.clear()
    for (const unwatch of unwatchers.splice(0)) {
      try {
        unwatch()
      } catch {
        // A watcher refusing to close must not keep the switch from returning.
      }
    }
    cronExprs.clear()
    nextCronDue.clear()
  }

  function runNow(id: string, mode: SchedulerRunMode): Promise<RuleRunResult> {
    const at = new Date(now()).toISOString()
    const rule = store.list().find((candidate) => candidate.id === id)
    if (!rule) return Promise.resolve(skipped(id, at, 'unknown rule'))
    // The guard must be taken synchronously so two calls in the same tick can
    // never both start a run.
    if (running.has(id)) return Promise.resolve(skipped(id, at, 'already running'))
    if (mode === 'publish' && !rule.dryRunCompleted) return Promise.resolve(skipped(id, at, 'dry-run required'))
    running.add(id)

    return (async () => {
      try {
        const result = await runRule(rule, mode)
        if (mode === 'dry-run' && result.status !== 'failed' && result.status !== 'skipped') {
          try {
            await store.markDryRun(id)
          } catch (error) {
            return {
              ruleId: id,
              at,
              status: 'failed',
              changed: 0,
              published: 0,
              error: `dry-run not recorded: ${errorText(error)}`,
            } satisfies RuleRunResult
          }
        }
        return result
      } catch (error) {
        return { ruleId: id, at, status: 'failed', changed: 0, published: 0, error: errorText(error) }
      } finally {
        running.delete(id)
      }
    })()
  }

  async function timerRun(id: string): Promise<void> {
    if (!started || paused) return
    // A rule disabled after arm time must not run from a timer; explicit
    // `runNow` is the user override.
    const rule = store.list().find((candidate) => candidate.id === id)
    if (!rule || !rule.enabled) return
    try {
      await runNow(id, 'publish')
    } catch {
      // runNow captures runRule failures; this catch only protects the timer.
    }
  }

  function queueWatchRun(id: string): void {
    if (!started || paused) return
    const existing = watchDebounces.get(id)
    if (existing !== undefined) clearTimeout(existing)
    const timer = setTimeout(() => {
      watchDebounces.delete(id)
      void timerRun(id)
    }, WATCH_DEBOUNCE_MS)
    watchDebounces.set(id, timer)
  }

  function cronTick(): void {
    if (!started || paused) return
    const current = now()
    for (const [id, due] of nextCronDue) {
      if (due === null || current < due) continue
      const expr = cronExprs.get(id)
      nextCronDue.set(id, expr === undefined ? null : nextCronMinute(expr, current))
      void timerRun(id)
    }
  }

  function arm(): void {
    let cronArmed = false
    for (const rule of store.list()) {
      if (!rule.enabled) continue
      const trigger = rule.trigger
      if (trigger.kind === 'interval') {
        const period = Math.max(trigger.ms, SCHEDULER_CAPS.minIntervalMs)
        intervalTimers.set(rule.id, setInterval(() => void timerRun(rule.id), period))
        continue
      }
      if (trigger.kind === 'cron') {
        cronExprs.set(rule.id, trigger.expr)
        nextCronDue.set(rule.id, nextCronMinute(trigger.expr, now()))
        cronArmed = true
        continue
      }

      const dirs = new Set(rule.globs.map(globWatchDir))
      for (const dir of dirs) {
        if (!watchFactory) break
        try {
          const unwatch = watchFactory(dir, () => queueWatchRun(rule.id))
          if (typeof unwatch === 'function') unwatchers.push(unwatch)
        } catch {
          // A missing watch root means this rule cannot arm; the rest still do.
        }
      }
    }
    if (cronArmed) cronTimer = setInterval(cronTick, CRON_TICK_MS)
  }

  return {
    start(): void {
      disarm()
      started = true
      if (!paused) arm()
    },

    stop(): void {
      started = false
      disarm()
    },

    pauseAll(): void {
      paused = true
      disarm()
    },

    resumeAll(): void {
      paused = false
      if (started) {
        disarm()
        arm()
      }
    },

    isPaused(): boolean {
      return paused
    },

    runNow(id: string, mode: SchedulerRunMode): Promise<RuleRunResult> {
      return runNow(id, mode)
    },
  }
}
