import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_CAPS,
  DELEGATION_TOOLS,
  TOOLS_BY_MODE,
  type DelegationAuditLine,
  type DelegationCaps,
  type DelegationMode,
  type DelegationPolicy,
  type DelegationSocketReply,
} from '../../electron/main/people/delegation/contract'
import type { DelegationStore, DelegationUsage } from '../../electron/main/people/delegation/policy'
import {
  createDelegationExecutor,
  type DelegationApprovalRequest,
  type DelegationExecutor,
  type DelegationExecutorLimits,
  type DelegationToolImplementations,
} from '../../electron/main/people/delegation/executor'

// S6 enforcement matrix, in memory: a fake policy store, a fake approver, fake
// tool implementations. Every run must leave exactly one audit line.

const ROOM = 'room-1'
const AT = '2026-12-03T12:00:00.000Z'

function makeStore(): DelegationStore & { lines: DelegationAuditLine[] } {
  const policies = new Map<string, DelegationPolicy>()
  const usage = new Map<string, DelegationUsage>()
  const lines: DelegationAuditLine[] = []
  const list = (): DelegationPolicy[] =>
    [...policies.values()].map((policy) => ({ ...policy, caps: { ...policy.caps } }))
  return {
    lines,
    list,
    async set(roomId, mode, caps) {
      policies.set(roomId, { roomId, mode, caps: { ...(caps ?? DEFAULT_CAPS) } })
      return list()
    },
    async remove(roomId) {
      policies.delete(roomId)
      return list()
    },
    audit(line) {
      lines.push({ ...line })
    },
    auditLines() {
      return lines.map((line) => ({ ...line }))
    },
    usage(roomId) {
      return { ...(usage.get(roomId) ?? { turns: 0, publishes: 0 }) }
    },
    recordUse(roomId, kind) {
      const current = usage.get(roomId) ?? { turns: 0, publishes: 0 }
      if (kind === 'turn') current.turns += 1
      else current.publishes += 1
      usage.set(roomId, current)
    },
    modeFor(roomId) {
      return policies.get(roomId)?.mode ?? 'off'
    },
    degraded() {
      return undefined
    },
  }
}

type ToolMessage = Parameters<DelegationExecutor['execute']>[0]

function message(overrides: Record<string, unknown> = {}): ToolMessage {
  return {
    op: 'tool',
    id: 'run-1',
    roomId: ROOM,
    name: DELEGATION_TOOLS.crawl,
    args: {},
    ts: AT,
    ...overrides,
  } as ToolMessage
}

interface HarnessOptions {
  mode?: DelegationMode
  caps?: Partial<DelegationCaps>
  approveResult?: boolean
  limits?: Partial<DelegationExecutorLimits>
  flag?: string
  impl?: Partial<DelegationToolImplementations>
}

async function harness(options: HarnessOptions = {}) {
  const store = makeStore()
  const approved: DelegationApprovalRequest[] = []
  const pushed: Array<Array<{ roomId: string; mode: DelegationMode }>> = []
  const crawl = vi.fn(async () => [{ seq: 1, text: 'hello' }])
  const search = vi.fn(async () => [{ ref: 'doc:1', score: 1 }])
  const publish = vi.fn(async () => ({ frameId: 'frame-1' }))
  const dom = vi.fn(async () => ({ captured: true }))

  const executor = createDelegationExecutor({
    store,
    now: () => new Date(AT),
    approve: async (request) => {
      approved.push(request)
      return options.approveResult ?? false
    },
    toolImpl: {
      crawl,
      search,
      publish,
      dom,
      ...options.impl,
    },
    limits: options.limits,
    flag: options.flag ?? '1',
    onPolicyChange: (rooms) => pushed.push(rooms),
  })

  await executor.setPolicy(ROOM, options.mode ?? 'observer', options.caps)
  pushed.length = 0
  return { executor, store, approved, pushed, crawl, search, publish, dom }
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length
}

describe('delegation executor enforcement', () => {
  it('refuses every tool while the room is off, with one audit line', async () => {
    const h = await harness({ mode: 'off' })

    const reply = await h.executor.execute(message({ name: DELEGATION_TOOLS.publish, args: { text: 'hi' } }))

    expect(reply).toEqual({
      op: 'tool-result',
      id: 'run-1',
      ok: false,
      error: 'policy_off',
      detail: 'policy_off',
    })
    expect(h.store.lines).toHaveLength(1)
    expect(h.store.lines[0]).toMatchObject({ roomId: ROOM, tool: DELEGATION_TOOLS.publish, outcome: 'refused' })
    expect(h.publish).not.toHaveBeenCalled()
  })

  it('Observer cannot publish but crawl and search run', async () => {
    const h = await harness({ mode: 'observer' })

    const denied = await h.executor.execute(
      message({ name: DELEGATION_TOOLS.publish, args: { text: 'nope' } }),
    )
    expect(denied).toMatchObject({ ok: false, error: 'not_allowed' })
    expect(h.publish).not.toHaveBeenCalled()

    const crawled = await h.executor.execute(message({ name: DELEGATION_TOOLS.crawl, args: {} }))
    expect(crawled).toMatchObject({ ok: true, data: [{ seq: 1, text: 'hello' }] })
    expect(h.crawl).toHaveBeenCalledWith(ROOM, { sinceSeq: 0, limit: 50 })

    const searched = await h.executor.execute(
      message({ name: DELEGATION_TOOLS.search, args: { query: 'viz master' } }),
    )
    expect(searched).toMatchObject({ ok: true })

    expect(h.store.lines.map((line) => line.outcome)).toEqual(['refused', 'ok', 'ok'])
  })

  it('Co-Pilot publish is denied before the tool runs when the approver says no', async () => {
    const h = await harness({ mode: 'copilot', approveResult: false })

    const reply = await h.executor.execute(
      message({ name: DELEGATION_TOOLS.publish, args: { text: 'ship it' } }),
    )

    expect(reply).toMatchObject({ ok: false, error: 'not_allowed' })
    expect(h.approved).toHaveLength(1)
    expect(h.approved[0]).toMatchObject({ roomId: ROOM, tool: DELEGATION_TOOLS.publish })
    expect(h.publish).not.toHaveBeenCalled()
    expect(h.store.lines).toHaveLength(1)
    expect(h.store.lines[0]).toMatchObject({ outcome: 'denied', tool: DELEGATION_TOOLS.publish })
  })

  it('Co-Pilot publish runs only after approval, with an approved audit line', async () => {
    const h = await harness({ mode: 'copilot', approveResult: true })

    const reply = await h.executor.execute(
      message({ name: DELEGATION_TOOLS.publish, args: { text: 'ship it' } }),
    )

    expect(reply).toEqual({
      op: 'tool-result',
      id: 'run-1',
      ok: true,
      data: { frameId: 'frame-1' },
    })
    expect(h.publish).toHaveBeenCalledTimes(1)
    expect(h.publish).toHaveBeenCalledWith(ROOM, { text: 'ship it' })
    expect(h.store.lines).toHaveLength(1)
    expect(h.store.lines[0]).toMatchObject({ outcome: 'approved' })
  })

  it('Autonomous enforces publishesPerHour and audits the second run as capped', async () => {
    const h = await harness({
      mode: 'autonomous',
      caps: { turnsPerHour: 10, publishesPerHour: 1 },
    })

    const first = await h.executor.execute(
      message({ name: DELEGATION_TOOLS.publish, args: { text: 'one' } }),
    )
    const second = await h.executor.execute(
      message({ name: DELEGATION_TOOLS.publish, args: { text: 'two' } }),
    )

    expect(first).toMatchObject({ ok: true })
    expect(second).toEqual({
      op: 'tool-result',
      id: 'run-1',
      ok: false,
      error: 'capped',
      detail: 'publish_per_hour:1/1',
    })
    expect(h.publish).toHaveBeenCalledTimes(1)
    expect(h.store.lines.map((line) => line.outcome)).toEqual(['ok', 'capped'])
    expect(h.store.lines[1]).toMatchObject({ outcome: 'capped', tool: DELEGATION_TOOLS.publish })
  })

  it('Autonomous turns cap covers crawl and search', async () => {
    const h = await harness({
      mode: 'autonomous',
      caps: { turnsPerHour: 1, publishesPerHour: 5 },
    })

    const first = await h.executor.execute(message({ name: DELEGATION_TOOLS.crawl, args: {} }))
    const second = await h.executor.execute(
      message({ name: DELEGATION_TOOLS.search, args: { query: 'omp' } }),
    )

    expect(first).toMatchObject({ ok: true })
    expect(second).toMatchObject({ ok: false, error: 'capped' })
    expect(h.crawl).toHaveBeenCalledTimes(1)
    expect(h.search).not.toHaveBeenCalled()
  })

  it('binds bad args to invalid_args and audits each refused run once', async () => {
    const h = await harness({
      mode: 'copilot',
      approveResult: true,
      limits: { maxArgsBytes: 32, maxResultBytes: 1024 },
    })

    const cases = [
      message({ args: null }),
      message({ roomId: '' }),
      message({ name: undefined }),
      message({ name: DELEGATION_TOOLS.publish, args: { text: 'x'.repeat(200) } }),
      message({ name: DELEGATION_TOOLS.publish, args: {} }),
      message({ name: DELEGATION_TOOLS.publish, args: { text: 'ok', tags: { bad: 1 } } }),
    ]

    for (const [index, input] of cases.entries()) {
      const reply = await h.executor.execute(input)
      expect(reply, `case ${index}`).toMatchObject({ ok: false, error: 'invalid_args' })
    }

    expect(h.store.lines).toHaveLength(cases.length)
    expect(h.store.lines.every((line) => line.outcome === 'refused')).toBe(true)
    expect(h.store.lines.every((line) => line.detail?.startsWith('invalid_args:'))).toBe(true)
    expect(h.approved).toHaveLength(0)
    expect(h.publish).not.toHaveBeenCalled()
  })

  it('truncates oversized results with an honest marker instead of throwing', async () => {
    const h = await harness({
      mode: 'observer',
      limits: { maxArgsBytes: 1024, maxResultBytes: 64 },
      impl: { crawl: vi.fn(async () => 'x'.repeat(500)) },
    })

    const reply = await h.executor.execute(message({ name: DELEGATION_TOOLS.crawl, args: {} }))

    expect(reply).toMatchObject({ op: 'tool-result', ok: true })
    if (reply.op !== 'tool-result' || !reply.ok) return
    expect(typeof reply.data).toBe('string')
    const data = reply.data as string
    expect(data).toContain('truncated')
    expect(utf8Bytes(data)).toBeLessThanOrEqual(64)
    expect(h.store.lines).toHaveLength(1)
    expect(h.store.lines[0].outcome).toBe('ok')
  })

  it('snapshot usage reflects recordUse for Autonomous runs', async () => {
    const h = await harness({
      mode: 'autonomous',
      caps: { turnsPerHour: 10, publishesPerHour: 5 },
    })

    await h.executor.execute(message({ name: DELEGATION_TOOLS.crawl, args: {} }))
    await h.executor.execute(message({ name: DELEGATION_TOOLS.search, args: { query: 'omp' } }))

    const snapshot = h.executor.snapshot()
    expect(snapshot.state).toBe('live')
    expect(snapshot.usage).toEqual([{ roomId: ROOM, turns: 2, publishes: 0 }])
    expect(snapshot.audit).toHaveLength(2)
  })

  it('setPolicy notifies the bridge and {mode:off} empties the tool set', async () => {
    const h = await harness({ mode: 'observer' })

    const snapshot = await h.executor.setPolicy(ROOM, 'off')

    expect(h.pushed).toEqual([[{ roomId: ROOM, mode: 'off' }]])
    expect(snapshot.policies).toEqual([{ roomId: ROOM, mode: 'off', caps: DEFAULT_CAPS }])
    expect(TOOLS_BY_MODE.off).toEqual([])

    const reply = await h.executor.execute(
      message({ name: DELEGATION_TOOLS.publish, args: { text: 'after revoke' } }),
    )
    expect(reply).toMatchObject({ ok: false, error: 'policy_off' })
    expect(h.publish).not.toHaveBeenCalled()
  })

  it('reports off while the flag is not the literal 1', async () => {
    const h = await harness({ mode: 'observer', flag: '0' })

    const snapshot = h.executor.snapshot()
    expect(snapshot.state).toBe('off')

    const reply = await h.executor.execute(message({ name: DELEGATION_TOOLS.crawl, args: {} }))
    expect(reply).toMatchObject({ ok: false, error: 'policy_off' })
    expect(h.crawl).not.toHaveBeenCalled()
  })
})
