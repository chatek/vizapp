import { describe, expect, it } from 'vitest'
import {
  createSchedulerApiHandler,
  type SchedulerBackend,
} from '../../electron/main/people/scheduler/routes'
import type {
  RuleRunResult,
  SchedulerRuleView,
  SchedulerSnapshot,
} from '../../electron/main/people/scheduler/contract'

// S5 route matrix: the `/api/scheduler` face is pure over the `SchedulerBackend`
// shape, so every case injects a fake. No listener is booted here — S0's auth
// and body caps sit in front of this handler and are covered by their own tests.

const publishedRun: RuleRunResult = {
  ruleId: 'weekly-notes',
  at: '2026-12-03T12:00:00.000Z',
  status: 'published',
  changed: 2,
  published: 2,
  digest: 'a'.repeat(64),
}

const liveRule: SchedulerRuleView = {
  id: 'weekly-notes',
  name: 'Weekly notes',
  globs: ['docs/**/*.md'],
  trigger: { kind: 'interval', ms: 300_000 },
  targetRoom: 'vcc-viz',
  visibility: 'room_members',
  enabled: true,
  dryRunCompleted: true,
  lastRun: publishedRun,
}

const failedRule: SchedulerRuleView = {
  ...liveRule,
  id: 'watch-docs',
  name: 'Watch docs',
  trigger: { kind: 'watch' },
  dryRunCompleted: false,
  lastRun: {
    ruleId: 'watch-docs',
    at: '2026-12-03T12:05:00.000Z',
    status: 'failed',
    changed: 1,
    published: 0,
    error: 'permission denied: state/kb/notes.md',
  },
}

const snapshot: SchedulerSnapshot = {
  state: 'live',
  paused: false,
  rules: [liveRule, failedRule],
  index: { documents: 42, lastIndexedAt: '2026-12-03T12:00:00.000Z' },
}

interface FakeCalls {
  snapshot: number
  run: Array<{ id: string; mode: 'dry-run' | 'publish' }>
  pause: number
  resume: number
}

function makeBackend(overrides: Partial<SchedulerBackend> = {}): {
  backend: SchedulerBackend
  calls: FakeCalls
} {
  const calls: FakeCalls = { snapshot: 0, run: [], pause: 0, resume: 0 }
  const backend: SchedulerBackend = {
    snapshot() {
      calls.snapshot += 1
      return snapshot
    },
    async run(id, mode) {
      calls.run.push({ id, mode })
      return { ...publishedRun, ruleId: id }
    },
    pause() {
      calls.pause += 1
      return { ...snapshot, paused: true }
    },
    resume() {
      calls.resume += 1
      return { ...snapshot, paused: false }
    },
    ...overrides,
  }
  return { backend, calls }
}

function handle(
  backend: SchedulerBackend,
  method: 'GET' | 'POST',
  pathname: string,
  body?: unknown
): Promise<{ status: number; json: unknown }> {
  return createSchedulerApiHandler(backend)({ method, pathname, body })
}

describe('scheduler routes — happy paths', () => {
  it('GET /api/scheduler returns exactly the snapshot', async () => {
    const { backend, calls } = makeBackend()
    await expect(handle(backend, 'GET', '/api/scheduler')).resolves.toEqual({
      status: 200,
      json: snapshot,
    })
    expect(calls.snapshot).toBe(1)
  })

  it('ignores a query string and a request body on GET state', async () => {
    const { backend, calls } = makeBackend()
    await expect(handle(backend, 'GET', '/api/scheduler?since=7', { paused: true })).resolves.toEqual({
      status: 200,
      json: snapshot,
    })
    expect(calls.snapshot).toBe(1)
    expect(calls.pause).toBe(0)
  })

  it('GET /api/scheduler/rules returns exactly { rules }', async () => {
    const { backend, calls } = makeBackend()
    await expect(handle(backend, 'GET', '/api/scheduler/rules')).resolves.toEqual({
      status: 200,
      json: { rules: snapshot.rules },
    })
    expect(calls.snapshot).toBe(1)
  })

  it('POST run returns { result } and hands the decoded id + publish mode to the backend', async () => {
    const { backend, calls } = makeBackend()
    await expect(handle(backend, 'POST', '/api/scheduler/rules/weekly%2Dnotes/run', {})).resolves.toEqual({
      status: 200,
      json: { result: publishedRun },
    })
    expect(calls.run).toEqual([{ id: 'weekly-notes', mode: 'publish' }])
  })

  it('POST dry-run returns { result } with dry-run mode and needs no body', async () => {
    const { backend, calls } = makeBackend()
    await expect(handle(backend, 'POST', '/api/scheduler/rules/weekly-notes/dry-run')).resolves.toEqual({
      status: 200,
      json: { result: publishedRun },
    })
    expect(calls.run).toEqual([{ id: 'weekly-notes', mode: 'dry-run' }])
  })

  it('POST pause with no body defaults to pausing and returns the snapshot', async () => {
    const { backend, calls } = makeBackend()
    const result = await handle(backend, 'POST', '/api/scheduler/pause')
    expect(result.status).toBe(200)
    expect(result.json).toEqual({ ...snapshot, paused: true })
    expect(calls.pause).toBe(1)
    expect(calls.resume).toBe(0)
  })

  it('POST pause honours explicit paused:true', async () => {
    const { backend, calls } = makeBackend()
    const result = await handle(backend, 'POST', '/api/scheduler/pause', { paused: true })
    expect(result.json).toEqual({ ...snapshot, paused: true })
    expect(calls.pause).toBe(1)
    expect(calls.resume).toBe(0)
  })

  it('POST pause with paused:false resumes and returns the snapshot', async () => {
    const { backend, calls } = makeBackend()
    const result = await handle(backend, 'POST', '/api/scheduler/pause', { paused: false })
    expect(result.json).toEqual({ ...snapshot, paused: false })
    expect(calls.pause).toBe(0)
    expect(calls.resume).toBe(1)
  })

  it('POST pause accepts an empty object and null as "default true"', async () => {
    for (const body of [{}, null]) {
      const { backend, calls } = makeBackend()
      const result = await handle(backend, 'POST', '/api/scheduler/pause', body)
      expect(result.json, JSON.stringify(body)).toEqual({ ...snapshot, paused: true })
      expect(calls.pause).toBe(1)
    }
  })
})

describe('scheduler routes — routing matrix', () => {
  it('unknown paths answer 404', async () => {
    const { backend } = makeBackend()
    const paths = [
      '/',
      '/api',
      '/api/scheduler/',
      '/api/scheduler/state',
      '/api/scheduler/nope',
      '/api/scheduler/rules/',
      '/api/scheduler/rules/weekly-notes',
      '/api/scheduler/rules/weekly-notes/unknown',
      '/api/scheduler/rules/weekly-notes/run/extra',
      '/api/scheduler/pause/extra',
    ]
    for (const pathname of paths) {
      const result = await handle(backend, 'GET', pathname)
      expect(result, pathname).toEqual({ status: 404, json: { error: 'not found' } })
    }
  })

  it('wrong methods on known paths answer 405', async () => {
    const { backend } = makeBackend()
    const rows: Array<{ method: 'GET' | 'POST'; pathname: string }> = [
      { method: 'POST', pathname: '/api/scheduler' },
      { method: 'POST', pathname: '/api/scheduler/rules' },
      { method: 'GET', pathname: '/api/scheduler/pause' },
      { method: 'GET', pathname: '/api/scheduler/rules/weekly-notes/run' },
      { method: 'GET', pathname: '/api/scheduler/rules/weekly-notes/dry-run' },
    ]
    for (const row of rows) {
      const result = await handle(backend, row.method, row.pathname)
      expect(result, `${row.method} ${row.pathname}`).toEqual({
        status: 405,
        json: { error: 'method not allowed' },
      })
    }
  })

  it('rejects bad rule ids with 400 on both actions', async () => {
    const { backend, calls } = makeBackend()
    const ids = ['%2F', '%20', 'a'.repeat(65), '%E0%A4%A', '']
    for (const id of ids) {
      for (const action of ['run', 'dry-run']) {
        const result = await handle(backend, 'POST', `/api/scheduler/rules/${id}/${action}`)
        expect(result, `${action}:${id}`).toEqual({ status: 400, json: { error: 'invalid_rule_id' } })
      }
    }
    expect(calls.run).toEqual([])
  })
})

describe('scheduler routes — pause body validation', () => {
  it('rejects any non-boolean or unknown-key body with 400 and never touches the backend', async () => {
    const bodies: unknown[] = [
      [],
      'true',
      42,
      true,
      { paused: 'yes' },
      { paused: 1 },
      { paused: null },
      { other: true },
      { paused: true, extra: 1 },
    ]
    for (const body of bodies) {
      const { backend, calls } = makeBackend()
      const result = await handle(backend, 'POST', '/api/scheduler/pause', body)
      expect(result, JSON.stringify(body)).toEqual({ status: 400, json: { error: 'invalid_body' } })
      expect(calls.pause).toBe(0)
      expect(calls.resume).toBe(0)
    }
  })
})

describe('scheduler routes — backend failures', () => {
  const secret = 'NKey SUAF/state/secrets.json: permission denied'

  const cases: Array<{
    label: string
    method: 'GET' | 'POST'
    pathname: string
    body?: unknown
    overrides: Partial<SchedulerBackend>
  }> = [
    {
      label: 'state snapshot',
      method: 'GET',
      pathname: '/api/scheduler',
      overrides: {
        snapshot() {
          throw new Error(secret)
        },
      },
    },
    {
      label: 'rules snapshot',
      method: 'GET',
      pathname: '/api/scheduler/rules',
      overrides: {
        snapshot() {
          throw new Error(secret)
        },
      },
    },
    {
      label: 'pause',
      method: 'POST',
      pathname: '/api/scheduler/pause',
      overrides: {
        pause() {
          throw new Error(secret)
        },
      },
    },
    {
      label: 'resume',
      method: 'POST',
      pathname: '/api/scheduler/pause',
      body: { paused: false },
      overrides: {
        resume() {
          throw new Error(secret)
        },
      },
    },
    {
      label: 'run',
      method: 'POST',
      pathname: '/api/scheduler/rules/weekly-notes/run',
      overrides: {
        async run() {
          throw new Error(secret)
        },
      },
    },
    {
      label: 'dry-run',
      method: 'POST',
      pathname: '/api/scheduler/rules/weekly-notes/dry-run',
      overrides: {
        async run() {
          throw new Error(secret)
        },
      },
    },
  ]

  it('answers 500 { error: "internal" } with no detail for every entry point', async () => {
    for (const item of cases) {
      const { backend } = makeBackend(item.overrides)
      const result = await handle(backend, item.method, item.pathname, item.body)
      expect(result, item.label).toEqual({ status: 500, json: { error: 'internal' } })
      const body = JSON.stringify(result.json)
      expect(body).not.toContain(secret)
      expect(body).not.toContain('SUAF')
      expect(body).not.toContain('permission denied')
      expect(body).not.toContain('stack')
    }
  })

  it('never serialises secrets in any response body', async () => {
    const bodies: unknown[] = []
    for (const item of cases) {
      const { backend } = makeBackend(item.overrides)
      bodies.push((await handle(backend, item.method, item.pathname, item.body)).json)
    }
    const serialised = JSON.stringify(bodies)
    expect(serialised).not.toContain(secret)
    expect(serialised).not.toContain('SUAF')
  })
})
