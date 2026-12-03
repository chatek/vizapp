import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuleRunResult, RunStatus, ScheduleRule } from '../../electron/main/people/scheduler/contract'
import { startSchedulerEngine, type SchedulerEngine, type SchedulerEngineStore, type SchedulerRunMode } from '../../electron/main/people/scheduler/engine'
import { openRuleStore, type RuleStore } from '../../electron/main/people/scheduler/rules'

const dirs: string[] = []
const engines: SchedulerEngine[] = []

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
})

afterEach(async () => {
  for (const engine of engines.splice(0)) engine.stop()
  vi.useRealTimers()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function makeStore(rules: ScheduleRule[] = []): Promise<RuleStore> {
  const home = await mkdtemp(join(tmpdir(), 'people-engine-'))
  dirs.push(home)
  const store = openRuleStore({ homeDir: home })
  for (const rule of rules) await store.upsert(rule)
  return store
}

function rule(overrides: Partial<ScheduleRule> = {}): ScheduleRule {
  return {
    id: 'rule-a',
    name: 'Rule A',
    globs: ['notes/**/*.md'],
    trigger: { kind: 'interval', ms: 60_000 },
    targetRoom: 'vcc-viz',
    visibility: 'room_members',
    enabled: true,
    dryRunCompleted: true,
    ...overrides,
  }
}

function runResult(ruleId: string, status: RunStatus = 'published'): RuleRunResult {
  return { ruleId, at: new Date().toISOString(), status, changed: 1, published: 1 }
}

function track(engine: SchedulerEngine): SchedulerEngine {
  engines.push(engine)
  return engine
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

describe('interval scheduling', () => {
  it('fires on the fake clock and repeats', async () => {
    const store = await makeStore([rule({ trigger: { kind: 'interval', ms: 60_000 } })])
    const calls: Array<{ id: string; mode: SchedulerRunMode }> = []
    const engine = track(startSchedulerEngine({
      store,
      runRule: async (candidate, mode) => {
        calls.push({ id: candidate.id, mode })
        return runResult(candidate.id)
      },
    }))

    engine.start()
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(59_999)
    expect(calls).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toEqual([{ id: 'rule-a', mode: 'publish' }])
    await vi.advanceTimersByTimeAsync(120_000)
    expect(calls).toHaveLength(3)
  })

  it('never schedules below the engine interval floor', async () => {
    const calls: string[] = []
    const store: SchedulerEngineStore = {
      list: () => [rule({ trigger: { kind: 'interval', ms: 1_000 } })],
      markDryRun: async () => undefined,
    }
    const engine = track(startSchedulerEngine({
      store,
      runRule: async (candidate) => {
        calls.push(candidate.id)
        return runResult(candidate.id)
      },
    }))

    engine.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls).toEqual([])
    await vi.advanceTimersByTimeAsync(59_000)
    expect(calls).toEqual(['rule-a'])
  })

  it('does not fire a rule disabled in the store after arm time', async () => {
    const store = await makeStore([rule()])
    const calls: string[] = []
    const engine = track(startSchedulerEngine({
      store,
      runRule: async (candidate) => {
        calls.push(candidate.id)
        return runResult(candidate.id)
      },
    }))

    engine.start()
    await store.upsert(rule({ enabled: false }))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(calls).toEqual([])
  })
})

describe('cron scheduling', () => {
  it('fires on the next due minute through the one-minute tick', async () => {
    vi.setSystemTime(Date.UTC(2026, 0, 1, 12, 0, 30))
    const store = await makeStore([rule({ trigger: { kind: 'cron', expr: '1 * * * *' } })])
    const calls: SchedulerRunMode[] = []
    const engine = track(startSchedulerEngine({
      store,
      runRule: async (candidate, mode) => {
        calls.push(mode)
        return runResult(candidate.id)
      },
    }))

    engine.start()
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(59_999)
    expect(calls).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toEqual(['publish'])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toEqual(['publish'])
  })
})

describe('watch scheduling', () => {
  it('collapses a burst of events into one debounced run on the static prefix dir', async () => {
    const store = await makeStore([rule({
      trigger: { kind: 'watch' },
      globs: ['/watched/notes/**/*.md', '/watched/notes/*.txt'],
    })])
    const watched: string[] = []
    const calls: SchedulerRunMode[] = []
    const changes: Array<() => void> = []
    const engine = track(startSchedulerEngine({
      store,
      watchFactory: (dir, onChange) => {
        watched.push(dir)
        changes.push(onChange)
        return () => undefined
      },
      runRule: async (candidate, mode) => {
        calls.push(mode)
        return runResult(candidate.id)
      },
    }))

    engine.start()
    expect(watched).toEqual(['/watched/notes'])
    if (changes.length === 0) throw new Error('watch callback not captured')

    changes[0]()
    await vi.advanceTimersByTimeAsync(100)
    changes[0]()
    await vi.advanceTimersByTimeAsync(100)
    changes[0]()
    await vi.advanceTimersByTimeAsync(149)
    expect(calls).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toEqual(['publish'])
  })
})

describe('pauseAll and stop', () => {
  it('pauseAll clears timers without dropping rules and explicit runNow still works', async () => {
    const store = await makeStore([rule()])
    const calls: SchedulerRunMode[] = []
    const engine = track(startSchedulerEngine({
      store,
      runRule: async (candidate, mode) => {
        calls.push(mode)
        return runResult(candidate.id)
      },
    }))

    engine.start()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toEqual(['publish'])

    engine.pauseAll()
    expect(engine.isPaused()).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(300_000)
    expect(calls).toEqual(['publish'])
    expect(store.list()).toHaveLength(1)

    const explicit = await engine.runNow('rule-a', 'publish')
    expect(explicit.status).toBe('published')
    expect(calls).toEqual(['publish', 'publish'])

    engine.resumeAll()
    expect(engine.isPaused()).toBe(false)
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toHaveLength(3)
  })

  it('stop leaves zero timers and zero watchers across all trigger families', async () => {
    const store = await makeStore([
      rule({ id: 'interval-rule', trigger: { kind: 'interval', ms: 60_000 } }),
      rule({ id: 'cron-rule', trigger: { kind: 'cron', expr: '* * * * *' } }),
      rule({ id: 'watch-rule', trigger: { kind: 'watch' } }),
    ])
    const calls: string[] = []
    const unwatch = vi.fn()
    const changes: Array<() => void> = []
    const engine = track(startSchedulerEngine({
      store,
      watchFactory: (_dir, onChange) => {
        changes.push(onChange)
        return unwatch
      },
      runRule: async (candidate) => {
        calls.push(candidate.id)
        return runResult(candidate.id)
      },
    }))

    engine.start()
    // interval + cron tick + watch debounce
    expect(vi.getTimerCount()).toBe(2)
    if (changes.length === 0) throw new Error('watch callback not captured')
    changes[0]()
    expect(vi.getTimerCount()).toBe(3)

    engine.stop()
    expect(vi.getTimerCount()).toBe(0)
    expect(unwatch).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10_000_000)
    expect(calls).toEqual([])
  })
})

describe('dry-run gate and run discipline', () => {
  it('refuses publish until a dry run has been recorded', async () => {
    const store = await makeStore([rule({ dryRunCompleted: false })])
    const calls: SchedulerRunMode[] = []
    const engine = track(startSchedulerEngine({
      store,
      runRule: async (candidate, mode) => {
        calls.push(mode)
        return runResult(candidate.id, mode === 'dry-run' ? 'dry-run' : 'published')
      },
    }))

    const refused = await engine.runNow('rule-a', 'publish')
    expect(refused).toMatchObject({ status: 'skipped', error: 'dry-run required' })
    expect(calls).toEqual([])

    const dry = await engine.runNow('rule-a', 'dry-run')
    expect(dry.status).toBe('dry-run')
    expect(calls).toEqual(['dry-run'])
    expect(store.list()[0].dryRunCompleted).toBe(true)

    const published = await engine.runNow('rule-a', 'publish')
    expect(published.status).toBe('published')
    expect(calls).toEqual(['dry-run', 'publish'])
  })

  it('timer publish is gated by dry-run too', async () => {
    const store = await makeStore([rule({ dryRunCompleted: false })])
    const calls: SchedulerRunMode[] = []
    const engine = track(startSchedulerEngine({
      store,
      runRule: async (candidate, mode) => {
        calls.push(mode)
        return runResult(candidate.id)
      },
    }))

    engine.start()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(calls).toEqual([])
  })

  it('skips a rule that is already running', async () => {
    const store = await makeStore([rule()])
    const { promise: gate, resolve: release } = deferred<RuleRunResult>()
    let calls = 0
    const engine = track(startSchedulerEngine({
      store,
      runRule: async (candidate) => {
        calls += 1
        return gate
      },
    }))

    const first = engine.runNow('rule-a', 'dry-run')
    const second = await engine.runNow('rule-a', 'dry-run')
    expect(second).toMatchObject({ status: 'skipped', error: 'already running' })
    // The run lock wins over the dry-run gate while the first run is in flight.
    const third = await engine.runNow('rule-a', 'publish')
    expect(third).toMatchObject({ status: 'skipped', error: 'already running' })

    release(runResult('rule-a', 'dry-run'))
    expect((await first).status).toBe('dry-run')
    expect(calls).toBe(1)
  })

  it('surfaces failures as results, never as timer throws', async () => {
    const store = await makeStore([rule()])
    const engine = track(startSchedulerEngine({
      store,
      runRule: async () => {
        throw new Error('glob root missing')
      },
    }))

    const direct = await engine.runNow('rule-a', 'dry-run')
    expect(direct).toMatchObject({ status: 'failed', error: 'glob root missing' })

    engine.start()
    await vi.advanceTimersByTimeAsync(60_000)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('returns skipped for an unknown rule id', async () => {
    const store = await makeStore([rule()])
    const engine = track(startSchedulerEngine({ store, runRule: async (candidate) => runResult(candidate.id) }))
    await expect(engine.runNow('missing', 'publish')).resolves.toMatchObject({
      status: 'skipped',
      error: 'unknown rule',
    })
  })
})
