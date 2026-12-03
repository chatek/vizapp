import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ScheduleRule } from '../../electron/main/people/scheduler/contract'
import {
  RuleStoreError,
  nextCronMinute,
  openRuleStore,
  ruleStorePath,
  validateRules,
} from '../../electron/main/people/scheduler/rules'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'people-scheduler-'))
  dirs.push(dir)
  return dir
}

function baseRule(overrides: Partial<ScheduleRule> = {}): ScheduleRule {
  return {
    id: 'rule-a',
    name: 'Rule A',
    globs: ['notes/**/*.md'],
    trigger: { kind: 'interval', ms: 60_000 },
    targetRoom: 'vcc-viz',
    visibility: 'room_members',
    enabled: true,
    dryRunCompleted: false,
    ...overrides,
  }
}

function rejectionCode(result: { ok: boolean; error?: string }): string | undefined {
  return result.ok ? undefined : result.error
}

function openError(home: string): unknown {
  try {
    openRuleStore({ homeDir: home })
  } catch (error) {
    return error
  }
  throw new Error('openRuleStore should have thrown')
}

describe('validateRules', () => {
  it('accepts interval, cron and watch rules and canonicalizes unknown keys away', () => {
    const cron = baseRule({ id: 'cron-rule', trigger: { kind: 'cron', expr: '*/5 9-17 * * 1-5' } })
    const watch = baseRule({ id: 'watch-rule', trigger: { kind: 'watch' } })
    const result = validateRules([{ ...cron, extra: 'dropped' }, watch])
    expect(result).toEqual({
      ok: true,
      rules: [cron, watch],
    })
  })

  it('accepts a whole versioned document', () => {
    const rule = baseRule()
    expect(validateRules({ version: 1, rules: [rule] })).toEqual({ ok: true, rules: [rule] })
    expect(rejectionCode(validateRules({ version: 2, rules: [rule] }))).toBe('rules_not_array')
    expect(rejectionCode(validateRules({ rules: [rule] }))).toBe('rules_not_array')
  })

  it('enforces the rule count floor and cap', () => {
    expect(rejectionCode(validateRules([]))).toBe('too_few_rules')
    expect(rejectionCode(validateRules('nope'))).toBe('rules_not_array')
    const two = [baseRule({ id: 'a' }), baseRule({ id: 'b' })]
    const caps = { maxRules: 1, maxFilesPerRun: 10, maxFileBytes: 10, minIntervalMs: 60_000 }
    expect(rejectionCode(validateRules(two, caps))).toBe('too_many_rules')
    expect(validateRules(two)).toEqual({ ok: true, rules: two })
  })

  it('requires unique ids in the seam alphabet', () => {
    expect(rejectionCode(validateRules([baseRule({ id: '' })]))).toBe('invalid_id')
    expect(rejectionCode(validateRules([baseRule({ id: 'has space' })]))).toBe('invalid_id')
    expect(rejectionCode(validateRules([baseRule({ id: 'a/b' })]))).toBe('invalid_id')
    expect(rejectionCode(validateRules([baseRule({ id: 'a'.repeat(65) })]))).toBe('invalid_id')
    expect(validateRules([baseRule({ id: 'A.b_c-9' })]).ok).toBe(true)
    expect(rejectionCode(validateRules([baseRule({ id: 'dup' }), baseRule({ id: 'dup' })]))).toBe('duplicate_id')
  })

  it('requires a non-empty name', () => {
    expect(rejectionCode(validateRules([baseRule({ name: '' })]))).toBe('invalid_name')
    expect(rejectionCode(validateRules([baseRule({ name: '   ' })]))).toBe('invalid_name')
    expect(rejectionCode(validateRules([baseRule({ name: 42 as never })]))).toBe('invalid_name')
  })

  it('rejects empty, non-string and traversal globs', () => {
    expect(rejectionCode(validateRules([baseRule({ globs: [] })]))).toBe('invalid_globs')
    expect(rejectionCode(validateRules([baseRule({ globs: [''] })]))).toBe('invalid_globs')
    expect(rejectionCode(validateRules([baseRule({ globs: ['   '] })]))).toBe('invalid_globs')
    expect(rejectionCode(validateRules([baseRule({ globs: [42 as never] })]))).toBe('invalid_globs')
    expect(rejectionCode(validateRules([baseRule({ globs: ['notes/../secrets/*.md'] })]))).toBe('unsafe_glob')
    expect(rejectionCode(validateRules([baseRule({ globs: ['..'] })]))).toBe('unsafe_glob')
    expect(rejectionCode(validateRules([baseRule({ globs: ['a\0b'] })]))).toBe('invalid_globs')
  })

  it('enforces the interval floor and finiteness', () => {
    expect(rejectionCode(validateRules([baseRule({ trigger: { kind: 'interval', ms: 59_999 } })]))).toBe('interval_too_short')
    expect(rejectionCode(validateRules([baseRule({ trigger: { kind: 'interval', ms: Number.NaN } })]))).toBe('invalid_interval')
    expect(rejectionCode(validateRules([baseRule({ trigger: { kind: 'interval', ms: Number.POSITIVE_INFINITY } })]))).toBe('invalid_interval')
    expect(rejectionCode(validateRules([baseRule({ trigger: { kind: 'interval', ms: '60000' as never } })]))).toBe('invalid_interval')
    expect(validateRules([baseRule({ trigger: { kind: 'interval', ms: 60_000 } })]).ok).toBe(true)
  })

  it('runs a real 5-field cron parser, not a string check', () => {
    for (const expr of ['* * * * *', '0 * * * *', '*/15 * * * *', '5,10,15-19/2 9-17 1 1-12 0-6', '0 0 * * 7']) {
      expect(validateRules([baseRule({ trigger: { kind: 'cron', expr } })]).ok).toBe(true)
    }
    for (const expr of [
      '* * * *',
      '* * * * * *',
      '60 * * * *',
      '* 24 * * *',
      '* * 0 * *',
      '* * * 13 *',
      '* * * * 8',
      '*/0 * * * *',
      '5-2 * * * *',
      '1,,2 * * * *',
      'abc * * * *',
      '@hourly',
    ]) {
      expect(rejectionCode(validateRules([baseRule({ trigger: { kind: 'cron', expr } })]))).toBe('invalid_cron')
    }
    expect(rejectionCode(validateRules([baseRule({ trigger: { kind: 'cron', expr: ' *  *  *  * ' } })]))).toBe('invalid_cron')
  })

  it('rejects unknown triggers and non-boolean flags', () => {
    expect(rejectionCode(validateRules([baseRule({ trigger: { kind: 'event' } as never })]))).toBe('invalid_trigger')
    expect(rejectionCode(validateRules([baseRule({ trigger: null as never })]))).toBe('invalid_trigger')
    expect(rejectionCode(validateRules([baseRule({ enabled: 'true' as never })]))).toBe('invalid_enabled')
    expect(rejectionCode(validateRules([baseRule({ dryRunCompleted: 1 as never })]))).toBe('invalid_dry_run')
  })

  it('requires the seam target-room pattern and a known visibility', () => {
    for (const targetRoom of ['bad room', '#rust-mesh', '', 'a'.repeat(65)]) {
      expect(rejectionCode(validateRules([baseRule({ targetRoom })]))).toBe('invalid_target_room')
    }
    expect(validateRules([baseRule({ targetRoom: 'room.vcc-1' })]).ok).toBe(true)
    expect(rejectionCode(validateRules([baseRule({ visibility: 'friends' as never })]))).toBe('invalid_visibility')
    for (const visibility of ['consent_only', 'room_members', 'public'] as const) {
      expect(validateRules([baseRule({ visibility })]).ok).toBe(true)
    }
  })
})

describe('nextCronMinute', () => {
  it('computes the next matching minute with lists, ranges and steps', () => {
    const from = Date.UTC(2026, 0, 1, 12, 0, 30)
    expect(nextCronMinute('* * * * *', from)).toBe(Date.UTC(2026, 0, 1, 12, 1))
    expect(nextCronMinute('0 * * * *', from)).toBe(Date.UTC(2026, 0, 1, 13, 0))
    expect(nextCronMinute('*/15 * * * *', Date.UTC(2026, 0, 1, 12, 7))).toBe(Date.UTC(2026, 0, 1, 12, 15))
    expect(nextCronMinute('5,10,15-19/2 * * * *', Date.UTC(2026, 0, 1, 12, 6))).toBe(Date.UTC(2026, 0, 1, 12, 10))
    expect(nextCronMinute('0 9 * * 1', Date.UTC(2026, 0, 1, 10, 0))).toBe(Date.UTC(2026, 0, 5, 9, 0))
    expect(nextCronMinute('30 14 1 * *', Date.UTC(2026, 0, 2, 0, 0))).toBe(Date.UTC(2026, 1, 1, 14, 30))
    expect(nextCronMinute('0 0 * * *', Date.UTC(2026, 0, 1, 12, 30))).toBe(Date.UTC(2026, 0, 2, 0, 0))
    expect(nextCronMinute('0 0 * * 1', Date.UTC(2026, 0, 4, 23, 30))).toBe(Date.UTC(2026, 0, 5, 0, 0))
  })

  it('returns null for impossible expressions and invalid text', () => {
    expect(nextCronMinute('0 0 30 2 *', Date.UTC(2026, 0, 1))).toBeNull()
    expect(nextCronMinute('not cron', Date.UTC(2026, 0, 1))).toBeNull()
  })
})

describe('openRuleStore', () => {
  it('starts empty and persists atomically with mode 0600', async () => {
    const home = await tempDir()
    const store = openRuleStore({ homeDir: home })
    expect(store.list()).toEqual([])

    const rule = baseRule()
    expect(await store.upsert(rule)).toEqual([rule])

    const file = ruleStorePath(home)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ version: 1, rules: [rule] })
    expect(await readdir(join(home, 'state'))).toEqual(['schedules.json'])
    if (process.platform !== 'win32') {
      expect((await stat(file)).mode & 0o777).toBe(0o600)
    }

    const reloaded = openRuleStore({ homeDir: home })
    expect(reloaded.list()).toEqual([rule])
  })

  it('replaces an existing rule in place and rewrites the file', async () => {
    const home = await tempDir()
    const store = openRuleStore({ homeDir: home })
    const first = baseRule({ id: 'a' })
    const second = baseRule({ id: 'b' })
    await store.upsert(first)
    await store.upsert(second)
    const replaced = { ...first, name: 'Renamed', enabled: false }
    expect(await store.upsert(replaced)).toEqual([replaced, second])
    expect(openRuleStore({ homeDir: home }).list()).toEqual([replaced, second])
    expect(await readdir(join(home, 'state'))).toEqual(['schedules.json'])
  })

  it('refuses an invalid write and leaves the persisted document untouched', async () => {
    const home = await tempDir()
    const store = openRuleStore({ homeDir: home })
    const rule = baseRule()
    await store.upsert(rule)
    const before = await readFile(ruleStorePath(home), 'utf8')

    await expect(store.upsert({ ...rule, trigger: { kind: 'interval', ms: 1 } })).rejects.toMatchObject({ code: 'interval_too_short' })
    await expect(store.upsert({ ...rule, id: 'bad id' })).rejects.toBeInstanceOf(RuleStoreError)
    expect(await readFile(ruleStorePath(home), 'utf8')).toBe(before)
    expect(store.list()).toEqual([rule])
  })

  it('enforces maxRules on upsert', async () => {
    const home = await tempDir()
    const store = openRuleStore({
      homeDir: home,
      caps: { maxRules: 1, maxFilesPerRun: 10, maxFileBytes: 10, minIntervalMs: 60_000 },
    })
    await store.upsert(baseRule({ id: 'a' }))
    await expect(store.upsert(baseRule({ id: 'b' }))).rejects.toMatchObject({ code: 'too_many_rules' })
  })

  it('removes rules and deletes the file when the store becomes empty', async () => {
    const home = await tempDir()
    const store = openRuleStore({ homeDir: home })
    await store.upsert(baseRule({ id: 'a' }))
    await store.upsert(baseRule({ id: 'b' }))

    expect(await store.remove('missing')).toHaveLength(2)
    expect(await store.remove('a')).toEqual([baseRule({ id: 'b' })])
    expect(await store.remove('b')).toEqual([])
    expect(openRuleStore({ homeDir: home }).list()).toEqual([])
    await expect(readFile(ruleStorePath(home), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(store.remove('bad id')).rejects.toMatchObject({ code: 'invalid_id' })
  })

  it('marks a rule dry-run once and persists it', async () => {
    const home = await tempDir()
    const store = openRuleStore({ homeDir: home })
    await store.upsert(baseRule({ id: 'a' }))
    await store.upsert(baseRule({ id: 'b' }))

    await store.markDryRun('a')
    expect(store.list().map((rule) => rule.dryRunCompleted)).toEqual([true, false])
    expect(openRuleStore({ homeDir: home }).list().map((rule) => rule.dryRunCompleted)).toEqual([true, false])

    await store.markDryRun('a')
    await expect(store.markDryRun('missing')).rejects.toMatchObject({ code: 'unknown_rule' })
    await expect(store.markDryRun('bad id')).rejects.toMatchObject({ code: 'invalid_id' })
  })

  it('fails closed on a corrupt or invalid document', async () => {
    const home = await tempDir()
    const file = ruleStorePath(home)
    await mkdir(join(home, 'state'), { recursive: true })

    await writeFile(file, '{not json', 'utf8')
    expect(openError(home)).toMatchObject({ code: 'rules_file_invalid' })

    await writeFile(file, JSON.stringify({ version: 2, rules: [] }), 'utf8')
    expect(openError(home)).toMatchObject({ code: 'rules_file_invalid' })

    await writeFile(file, JSON.stringify({ version: 1, rules: [baseRule({ id: 'bad id' })] }), 'utf8')
    expect(openError(home)).toMatchObject({ code: 'invalid_id' })

    await writeFile(file, JSON.stringify({ version: 1, rules: [] }), 'utf8')
    expect(openError(home)).toMatchObject({ code: 'too_few_rules' })
  })
})
