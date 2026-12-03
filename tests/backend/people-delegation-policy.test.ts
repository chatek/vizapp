import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_CAPS,
  DELEGATION_LIMITS,
  DELEGATION_TOOLS,
  type DelegationAuditLine,
  type DelegationCaps,
  type DelegationMode,
} from '../../electron/main/people/delegation/contract'
import {
  DELEGATION_MAX_ROOMS,
  DELEGATION_USAGE_WINDOW_MS,
  DelegationStoreError,
  delegationStorePath,
  modeFromPolicies,
  openDelegationStore,
  toolsFor,
  validateDelegationPolicy,
} from '../../electron/main/people/delegation/policy'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })))
})

async function tempHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'people-delegation-'))
  dirs.push(dir)
  return dir
}

function caps(overrides: Partial<DelegationCaps> = {}): DelegationCaps {
  return { turnsPerHour: 12, publishesPerHour: 3, ...overrides }
}

function auditLine(detail: string): DelegationAuditLine {
  return {
    at: '2026-12-03T00:00:00.000Z',
    roomId: 'room-a',
    tool: DELEGATION_TOOLS.crawl,
    outcome: 'ok',
    detail,
  }
}

async function rejection(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise
  } catch (error) {
    return error instanceof DelegationStoreError ? error.code : String(error)
  }
  return undefined
}

describe('deny by default', () => {
  it('resolves an unknown room to off and mounts no tools', async () => {
    const home = await tempHome()
    const store = openDelegationStore({ homeDir: home })
    expect(store.list()).toEqual([])
    expect(store.degraded()).toBeUndefined()
    expect(store.modeFor('never-granted')).toBe('off')
    expect(modeFromPolicies([], 'never-granted')).toBe('off')
    expect(toolsFor(store.modeFor('never-granted'))).toEqual([])
    expect(store.usage('never-granted')).toEqual({ turns: 0, publishes: 0 })
  })

  it('treats an explicit off grant as off with no tools', async () => {
    const home = await tempHome()
    const store = openDelegationStore({ homeDir: home })
    await store.set('room-a', 'off')
    expect(store.modeFor('room-a')).toBe('off')
    expect(toolsFor(store.modeFor('room-a'))).toEqual([])
  })
})

describe('persistence', () => {
  it('round-trips set/list/remove across a reopen', async () => {
    const home = await tempHome()
    const store = openDelegationStore({ homeDir: home })

    const afterSet = await store.set('room-a', 'copilot', caps())
    expect(afterSet).toEqual([{ roomId: 'room-a', mode: 'copilot', caps: caps() }])
    await store.set('room-b', 'observer')
    expect(store.list()).toEqual([
      { roomId: 'room-a', mode: 'copilot', caps: caps() },
      { roomId: 'room-b', mode: 'observer', caps: { ...DEFAULT_CAPS } },
    ])

    const reopened = openDelegationStore({ homeDir: home })
    expect(reopened.list()).toEqual(store.list())
    expect(reopened.modeFor('room-a')).toBe('copilot')
    expect(reopened.modeFor('room-b')).toBe('observer')

    const afterRemove = await reopened.remove('room-a')
    expect(afterRemove).toEqual([{ roomId: 'room-b', mode: 'observer', caps: { ...DEFAULT_CAPS } }])
    expect(openDelegationStore({ homeDir: home }).list()).toEqual(afterRemove)

    await reopened.remove('room-b')
    expect(openDelegationStore({ homeDir: home }).list()).toEqual([])
  })

  it('writes the versioned document at mode 0600', async () => {
    const home = await tempHome()
    const store = openDelegationStore({ homeDir: home })
    await store.set('room-a', 'autonomous', caps({ turnsPerHour: 2, publishesPerHour: 1 }))

    const file = delegationStorePath(home)
    const document = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    expect(document.version).toBe(1)
    expect(document.policies).toEqual([
      { roomId: 'room-a', mode: 'autonomous', caps: { turnsPerHour: 2, publishesPerHour: 1 } },
    ])
    const mode = (await stat(file)).mode & 0o777
    expect(mode).toBe(0o600)
  })
})

describe('validation matrix', () => {
  it('rejects bad room ids', async () => {
    const store = openDelegationStore({ homeDir: await tempHome() })
    for (const roomId of ['', 'a/b', 'a b', 'with:colon', 'a'.repeat(65)]) {
      expect(await rejection(store.set(roomId, 'observer'))).toBe('invalid_room')
      expect(await rejection(store.remove(roomId))).toBe('invalid_room')
    }
    expect((await store.set('a'.repeat(64), 'observer')).length).toBe(1)
  })

  it('rejects unknown modes', async () => {
    const store = openDelegationStore({ homeDir: await tempHome() })
    for (const mode of ['admin', 'Off', '', 3]) {
      expect(await rejection(store.set('room-a', mode as unknown as DelegationMode))).toBe('invalid_mode')
    }
  })

  it('rejects caps outside finite integers 1..1000', async () => {
    const store = openDelegationStore({ homeDir: await tempHome() })
    const invalid: Array<Record<string, unknown>> = [
      { turnsPerHour: 0 },
      { turnsPerHour: 1001 },
      { publishesPerHour: 0 },
      { publishesPerHour: 1001 },
      { turnsPerHour: 1.5 },
      { publishesPerHour: Number.NaN },
      { turnsPerHour: Number.POSITIVE_INFINITY },
      { publishesPerHour: '5' },
    ]
    for (const value of invalid) {
      expect(await rejection(store.set('room-a', 'autonomous', value as unknown as DelegationCaps))).toBe('invalid_caps')
    }
    expect(await rejection(store.set('room-a', 'autonomous', null as unknown as DelegationCaps))).toBe('invalid_caps')
    const accepted = await store.set('room-a', 'autonomous', { turnsPerHour: 1, publishesPerHour: 1000 })
    expect(accepted[0].caps).toEqual({ turnsPerHour: 1, publishesPerHour: 1000 })
  })

  it('caps the store at 64 rooms but still updates an existing grant at the cap', async () => {
    const store = openDelegationStore({ homeDir: await tempHome() })
    for (let index = 0; index < DELEGATION_MAX_ROOMS; index += 1) {
      await store.set(`room-${index}`, 'observer')
    }
    expect(store.list()).toHaveLength(DELEGATION_MAX_ROOMS)
    expect(await rejection(store.set('one-too-many', 'observer'))).toBe('too_many_rooms')
    const updated = await store.set('room-0', 'copilot')
    expect(updated).toHaveLength(DELEGATION_MAX_ROOMS)
    expect(store.modeFor('room-0')).toBe('copilot')
  })

  it('exposes the policy validator as a typed helper', () => {
    expect(validateDelegationPolicy('room-a', 'observer')).toEqual({
      roomId: 'room-a',
      mode: 'observer',
      caps: { ...DEFAULT_CAPS },
    })
    expect(() => validateDelegationPolicy('../x', 'observer')).toThrow(DelegationStoreError)
  })
})

describe('rolling-hour usage', () => {
  it('appends timestamps and prunes them once they are older than an hour', async () => {
    let now = 1_700_000_000_000
    const home = await tempHome()
    const store = openDelegationStore({ homeDir: home, now: () => now })

    store.recordUse('room-a', 'turn')
    store.recordUse('room-a', 'turn')
    store.recordUse('room-a', 'publish')
    expect(store.usage('room-a')).toEqual({ turns: 2, publishes: 1 })

    // One millisecond inside the window: both turns and the publish are live.
    now += DELEGATION_USAGE_WINDOW_MS - 1
    expect(store.usage('room-a')).toEqual({ turns: 2, publishes: 1 })

    // Past the window: all three expire.
    now += 2
    expect(store.usage('room-a')).toEqual({ turns: 0, publishes: 0 })

    // New use after expiry is counted fresh.
    store.recordUse('room-a', 'turn')
    expect(store.usage('room-a')).toEqual({ turns: 1, publishes: 0 })
  })

  it('keeps the remaining timestamps when only the oldest expires', async () => {
    let now = 1_700_000_000_000
    const store = openDelegationStore({ homeDir: await tempHome(), now: () => now })
    store.recordUse('room-a', 'turn')
    now += 30 * 60 * 1000
    store.recordUse('room-a', 'turn')
    now += 31 * 60 * 1000
    expect(store.usage('room-a')).toEqual({ turns: 1, publishes: 0 })
  })
})

describe('audit buffer', () => {
  it('bounds the in-memory buffer and keeps the newest lines last', async () => {
    const store = openDelegationStore({ homeDir: await tempHome() })
    const total = DELEGATION_LIMITS.auditLines + 5
    for (let index = 0; index < total; index += 1) store.audit(auditLine(`line-${index}`))

    const lines = store.auditLines()
    expect(lines).toHaveLength(DELEGATION_LIMITS.auditLines)
    expect(lines[0].detail).toBe('line-5')
    expect(lines[lines.length - 1].detail).toBe(`line-${total - 1}`)
  })
})

describe('toolsFor', () => {
  it('is the grant for all four modes', () => {
    expect(toolsFor('off')).toEqual([])

    const observer = toolsFor('observer')
    expect(observer).toEqual([DELEGATION_TOOLS.crawl, DELEGATION_TOOLS.search])
    expect(observer).not.toContain(DELEGATION_TOOLS.publish)
    expect(observer).not.toContain(DELEGATION_TOOLS.dom)

    const all = [DELEGATION_TOOLS.crawl, DELEGATION_TOOLS.search, DELEGATION_TOOLS.publish, DELEGATION_TOOLS.dom]
    expect(toolsFor('copilot')).toEqual(all)
    expect(toolsFor('autonomous')).toEqual(all)

    // Callers cannot mutate the contract's table through the returned array.
    toolsFor('observer').push(DELEGATION_TOOLS.publish)
    expect(toolsFor('observer')).toEqual([DELEGATION_TOOLS.crawl, DELEGATION_TOOLS.search])
  })
})

describe('fail-closed load', () => {
  it('opens empty and records a reason for an unparseable document', async () => {
    const home = await tempHome()
    await mkdir(join(home, 'state'), { recursive: true })
    await writeFile(delegationStorePath(home), '{not json', 'utf8')

    const store = openDelegationStore({ homeDir: home })
    expect(store.list()).toEqual([])
    expect(store.modeFor('room-a')).toBe('off')
    expect(toolsFor(store.modeFor('room-a'))).toEqual([])
    expect(store.degraded()).toBeTruthy()

    // A valid write replaces the corrupt document and clears the reason.
    await store.set('room-a', 'observer')
    expect(store.degraded()).toBeUndefined()
    expect(openDelegationStore({ homeDir: home }).modeFor('room-a')).toBe('observer')
  })

  it('fails closed on a structurally invalid or over-cap document', async () => {
    const invalidDocuments = [
      { version: 2, policies: [] },
      { version: 1, policies: {} },
      { version: 1, policies: [{ roomId: 'bad room', mode: 'observer' }] },
      { version: 1, policies: [{ roomId: 'room-a', mode: 'admin' }] },
      { version: 1, policies: [{ roomId: 'room-a', mode: 'observer', caps: { turnsPerHour: 0, publishesPerHour: 1 } }] },
      { version: 1, policies: [{ roomId: 'room-a', mode: 'observer' }, { roomId: 'room-a', mode: 'copilot' }] },
      {
        version: 1,
        policies: Array.from({ length: DELEGATION_MAX_ROOMS + 1 }, (_, index) => ({
          roomId: `room-${index}`,
          mode: 'observer',
        })),
      },
      { version: 1, policies: [], usage: { 'room-a': { turns: ['later'], publishes: [] } } },
    ]
    for (const document of invalidDocuments) {
      const home = await tempHome()
      await mkdir(join(home, 'state'), { recursive: true })
      await writeFile(delegationStorePath(home), JSON.stringify(document), 'utf8')
      const store = openDelegationStore({ homeDir: home })
      expect(store.list()).toEqual([])
      expect(store.degraded()).toBeTruthy()
    }
  })
})
