import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  KB_TAGS,
  SCHEDULER_CAPS,
  type ScheduleRule,
  type SchedulerSnapshot,
} from '../../electron/main/people/scheduler/contract'
import type { SchedulerBackend } from '../../electron/main/people/scheduler/routes'
import { startPeopleScheduler, type SchedulerSend } from '../../electron/main/people/scheduler/service'
import type { PeopleApiRequest, PeopleApiResponse } from '../../electron/main/people/loopback-server'
import { startPeopleUiServer } from '../../electron/main/people/ui-server'

// S5 composition: a real temp profile, a recording fake room sender, fake
// timers so the kill switch can be measured. No model is imported anywhere in
// this path, and every publish run goes through the same pipeline the engine
// uses in production.

const dirs: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function rule(overrides: Partial<ScheduleRule> = {}): ScheduleRule {
  return {
    id: 'notes',
    name: 'Notes',
    globs: ['docs/**/*.md'],
    trigger: { kind: 'interval', ms: 60_000 },
    targetRoom: 'room-1',
    visibility: 'room_members',
    enabled: true,
    dryRunCompleted: false,
    ...overrides,
  }
}

async function seedRule(home: string, value: ScheduleRule): Promise<void> {
  await mkdir(join(home, 'state'), { recursive: true })
  await writeFile(
    join(home, 'state', 'schedules.json'),
    `${JSON.stringify({ version: 1, rules: [value] }, null, 2)}\n`,
    { encoding: 'utf8', mode: 0o600 },
  )
}

type FrameInput = { class: 'notice'; text: string; tags?: Record<string, string> }

interface Recorder {
  frames: Array<{ roomId: string; input: FrameInput }>
  send: SchedulerSend
}

function recorder(): Recorder {
  const frames: Recorder['frames'] = []
  return {
    frames,
    send: async (roomId, input) => {
      frames.push({ roomId, input })
      return { frameId: `frame-${frames.length}` }
    },
  }
}

const CLOCK = Date.parse('2026-12-03T12:00:00.000Z')

describe('people scheduler service', () => {
  it('gates publish behind dry-run, publishes changed files, and indexes the announcement', async () => {
    vi.useFakeTimers()
    const home = await tempDir('vm-s5-service-')
    await mkdir(join(home, 'docs'), { recursive: true })
    await writeFile(join(home, 'docs', 'a.md'), '# a')
    await writeFile(join(home, 'docs', 'b.md'), '# b')
    await seedRule(home, rule())
    const sender = recorder()

    const service = await startPeopleScheduler({
      homeDir: home,
      flag: '1',
      send: sender.send,
      now: () => CLOCK,
    })
    try {
      // The interval rule armed exactly one timer.
      expect(vi.getTimerCount()).toBeGreaterThan(0)

      const refused = await service.run('notes', 'publish')
      expect(refused).toMatchObject({ status: 'skipped', error: 'dry-run required' })
      expect(sender.frames).toHaveLength(0)

      const dry = await service.run('notes', 'dry-run')
      expect(dry).toMatchObject({ status: 'dry-run', changed: 2, published: 0 })
      expect(sender.frames).toHaveLength(0)
      expect(existsSync(join(home, 'state', 'publish-manifest.json'))).toBe(false)

      const first = await service.run('notes', 'publish')
      expect(first).toMatchObject({ status: 'published', changed: 2, published: 2 })
      expect(sender.frames).toHaveLength(1)
      expect(sender.frames[0]?.roomId).toBe('room-1')
      expect(sender.frames[0]?.input.tags).toMatchObject({
        [KB_TAGS.sha256]: first.digest,
        [KB_TAGS.ref]: 'kb:notes',
        [KB_TAGS.files]: '2',
      })
      expect(existsSync(join(home, 'state', 'publish-manifest.json'))).toBe(true)

      await writeFile(join(home, 'docs', 'b.md'), '# b changed')
      const second = await service.run('notes', 'publish')
      expect(second).toMatchObject({ status: 'published', changed: 1, published: 1 })
      expect(sender.frames).toHaveLength(2)

      const announced = sender.frames[1]
      expect(announced).toBeDefined()
      const indexed = await service.onRoomLine({
        roomId: 'room-1',
        text: announced!.input.text,
        tags: announced!.input.tags,
      })
      expect(indexed).toBe('indexed')
      expect(await service.index()?.documents()).toBe(1)
      expect(service.snapshot()).toMatchObject({
        state: 'live',
        index: { documents: 1 },
      })
    } finally {
      await service.stop()
    }

    expect(vi.getTimerCount()).toBe(0)
  })

  it('surfaces a failed run error verbatim in the rule lastRun', async () => {
    vi.useFakeTimers()
    const home = await tempDir('vm-s5-service-fail-')
    await mkdir(join(home, 'docs'), { recursive: true })
    await writeFile(join(home, 'docs', 'a.md'), '# a')
    await writeFile(join(home, 'docs', 'b.md'), '# b')
    await seedRule(home, rule())
    const sender = recorder()

    const service = await startPeopleScheduler({
      homeDir: home,
      flag: '1',
      send: sender.send,
      now: () => CLOCK,
      caps: { ...SCHEDULER_CAPS, maxFilesPerRun: 1 },
    })
    try {
      const result = await service.run('notes', 'dry-run')
      expect(result.status).toBe('failed')
      expect(result.error).toContain('above the 1-file cap')
      expect(service.snapshot().rules[0]?.lastRun).toMatchObject({
        status: 'failed',
        error: result.error,
      })
      expect(sender.frames).toHaveLength(0)
    } finally {
      await service.stop()
    }
  })

  it('is off with zero timers when the flag is not the literal 1 or no sender is injected', async () => {
    vi.useFakeTimers()
    const home = await tempDir('vm-s5-service-off-')
    await seedRule(home, rule())
    const sender = recorder()

    const flagOff = await startPeopleScheduler({ homeDir: home, flag: '0', send: sender.send })
    expect(flagOff.snapshot()).toMatchObject({ state: 'off', degraded: 'scheduler flag is off' })
    expect(vi.getTimerCount()).toBe(0)

    const noSender = await startPeopleScheduler({ homeDir: home, flag: '1' })
    expect(noSender.snapshot()).toMatchObject({
      state: 'off',
      degraded: 'no room sender for scheduled publishes',
    })
    expect(vi.getTimerCount()).toBe(0)

    const refused = await noSender.run('notes', 'publish')
    expect(refused).toMatchObject({
      status: 'skipped',
      error: 'no room sender for scheduled publishes',
    })

    await flagOff.stop()
    await noSender.stop()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('people ui server scheduler composition', () => {
  const snapshot: SchedulerSnapshot = {
    state: 'live',
    paused: false,
    rules: [],
    index: { documents: 0 },
  }

  function fakeBackend(): SchedulerBackend {
    return {
      snapshot: () => snapshot,
      async run(id, mode) {
        return {
          ruleId: id,
          at: '2026-12-03T12:00:00.000Z',
          status: mode === 'dry-run' ? 'dry-run' : 'published',
          changed: 0,
          published: 0,
        }
      },
      pause: () => ({ ...snapshot, paused: true }),
      resume: () => ({ ...snapshot, paused: false }),
    }
  }

  async function bootHandler(scheduler?: SchedulerBackend): Promise<{
    close: () => Promise<void>
    call: (request: PeopleApiRequest) => Promise<PeopleApiResponse>
  }> {
    const assetDir = await tempDir('vm-s5-ui-')
    await Promise.all([
      writeFile(join(assetDir, 'index.html'), '<!doctype html><title>People</title>'),
      writeFile(join(assetDir, 'app.js'), 'window.__people = true'),
      writeFile(join(assetDir, 'app.css'), ':root {}'),
    ])
    let handler: ((request: PeopleApiRequest) => PeopleApiResponse | Promise<PeopleApiResponse>) | undefined
    const server = await startPeopleUiServer({
      assetDir,
      ...(scheduler === undefined ? {} : { scheduler }),
      serverFactory: async (options) => {
        handler = options.onApiRequest as typeof handler
        return {
          port: 1,
          bootUrl: 'http://127.0.0.1:1/bootstrap#token=test',
          close: async () => {},
        }
      },
    })
    return {
      close: () => server.close(),
      async call(request) {
        return (await handler?.(request)) ?? { status: 500, json: { error: 'no handler' } }
      },
    }
  }

  it('answers /api/scheduler* with the backend and 404s when absent', async () => {
    const wired = await bootHandler(fakeBackend())
    try {
      const state = await wired.call({ method: 'GET', pathname: '/api/scheduler', body: undefined })
      expect(state).toEqual({ status: 200, json: snapshot })

      const run = await wired.call({
        method: 'POST',
        pathname: '/api/scheduler/rules/notes/run',
        body: {},
      })
      expect(run.status).toBe(200)
      expect(run.json).toEqual({
        result: expect.objectContaining({ ruleId: 'notes', status: 'published' }),
      })
    } finally {
      await wired.close()
    }

    const absent = await bootHandler()
    try {
      const response = await absent.call({ method: 'GET', pathname: '/api/scheduler', body: undefined })
      expect(response.status).toBe(404)
    } finally {
      await absent.close()
    }
  })
})
