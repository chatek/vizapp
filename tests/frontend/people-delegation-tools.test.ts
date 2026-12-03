import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CRAWL_TURN_BLOCKED_TOOLS,
  DELEGATION_TOOLS,
  DELEGATION_TOOL_TIMEOUT_MS,
  TOOLS_BY_MODE,
  registerDelegationTools,
  type DelegationMode,
  type DelegationSocketMessage,
  type DelegationToolDefinition,
  type DelegationToolResult,
  type DelegationToolsApi,
} from '../../people/src/tools'

const ALL_TOOLS = Object.values(DELEGATION_TOOLS)

interface FakePi {
  tools: Map<string, DelegationToolDefinition>
  active: string[]
  setActiveCalls: string[][]
  turnEndHandlers: Array<() => void>
  registerTool(tool: DelegationToolDefinition): void
  getActiveTools(): string[]
  setActiveTools(toolNames: string[]): void
  on(event: 'turn_end', handler: () => void): void
  turnEnd(): void
}

function createPi(initial: string[]): FakePi {
  const pi: FakePi = {
    tools: new Map(),
    active: [...initial],
    setActiveCalls: [],
    turnEndHandlers: [],
    registerTool(tool) {
      pi.tools.set(tool.name, tool)
    },
    getActiveTools() {
      return [...pi.active]
    },
    setActiveTools(toolNames) {
      pi.active = [...toolNames]
      pi.setActiveCalls.push([...toolNames])
    },
    on(event, handler) {
      if (event === 'turn_end') pi.turnEndHandlers.push(handler)
    },
    turnEnd() {
      for (const handler of pi.turnEndHandlers) handler()
    },
  }
  return pi
}

interface Harness {
  pi: FakePi
  sent: DelegationSocketMessage[]
  modes: Map<string, DelegationMode>
  api: DelegationToolsApi
}

function setup(initial: string[] = [...ALL_TOOLS, 'bash', 'write']): Harness {
  const pi = createPi(initial)
  const sent: DelegationSocketMessage[] = []
  const modes = new Map<string, DelegationMode>()
  const api = registerDelegationTools(
    pi,
    (message) => {
      sent.push(message)
    },
    () => modes,
  )
  return { pi, sent, modes, api }
}

function callTool(
  pi: FakePi,
  name: string,
  args: Record<string, unknown>,
): Promise<DelegationToolResult> {
  const tool = pi.tools.get(name)
  if (!tool) throw new Error(`tool ${name} was not registered`)
  return tool.execute('call-1', args)
}

type ToolMessage = Extract<DelegationSocketMessage, { op: 'tool' }>

function lastToolMessage(sent: DelegationSocketMessage[]): ToolMessage {
  const message = sent.at(-1)
  if (!message || message.op !== 'tool') throw new Error('expected a tool message')
  return message
}

function delegationActive(pi: FakePi): string[] {
  return pi.getActiveTools().filter((name) =>
    (ALL_TOOLS as readonly string[]).includes(name),
  )
}

afterEach(() => {
  vi.useRealTimers()
})

describe('delegation tools registration', () => {
  it('registers exactly the four contract tools', () => {
    const { pi } = setup()
    expect([...pi.tools.keys()].sort()).toEqual([...ALL_TOOLS].sort())
    for (const tool of pi.tools.values()) {
      expect(tool.description.length).toBeGreaterThan(0)
      expect(tool.parameters).toMatchObject({ type: 'object' })
    }
  })

  it.each(ALL_TOOLS)('%s forwards one tool op and resolves its reply', async (name) => {
    const { pi, sent, api } = setup()
    const args = { roomId: 'vcc-viz', query: 'alpha' }

    const pending = callTool(pi, name, args)
    expect(sent).toHaveLength(1)
    const message = lastToolMessage(sent)
    expect(message.op).toBe('tool')
    expect(message.name).toBe(name)
    expect(message.roomId).toBe('vcc-viz')
    expect(message.args).toEqual(args)
    expect(typeof message.id).toBe('string')

    expect(
      api.handleReply({ op: 'tool-result', id: message.id, ok: true, data: { hit: 1 } }),
    ).toBe(true)
    await expect(pending).resolves.toEqual({ ok: true, data: { hit: 1 } })
  })

  it('resolves an unrecognised error code as failed', async () => {
    const { pi, sent, api } = setup()
    const pending = callTool(pi, DELEGATION_TOOLS.search, { roomId: 'r', query: 'q' })
    const message = lastToolMessage(sent)

    api.handleReply({ op: 'tool-result', id: message.id, ok: false, error: 'unexpected' })
    await expect(pending).resolves.toEqual({ ok: false, error: 'failed', detail: undefined })
  })

  it('ignores replies that match no pending id', () => {
    const { api } = setup()
    expect(api.handleReply({ op: 'tool-result', id: 'missing', ok: true, data: {} })).toBe(false)
  })

  it('resolves as failed when the reply never arrives', async () => {
    vi.useFakeTimers()
    const { pi, sent, api } = setup()
    const pending = callTool(pi, DELEGATION_TOOLS.search, { roomId: 'r', query: 'q' })
    const message = lastToolMessage(sent)

    await vi.advanceTimersByTimeAsync(DELEGATION_TOOL_TIMEOUT_MS)
    await expect(pending).resolves.toEqual({ ok: false, error: 'failed', detail: 'timeout' })
    expect(api.handleReply({ op: 'tool-result', id: message.id, ok: true, data: {} })).toBe(false)
  })

  it('correlates approval results to the pending approval', async () => {
    const { sent, api } = setup()
    const pending = api.requestApproval('vcc-viz', DELEGATION_TOOLS.publish, 'publish digest')
    const message = sent.at(-1)
    expect(message?.op).toBe('approval')
    if (!message || message.op !== 'approval') throw new Error('expected an approval message')
    expect(message.tool).toBe(DELEGATION_TOOLS.publish)

    expect(api.handleReply({ op: 'approval-result', id: message.id, approved: true })).toBe(true)
    await expect(pending).resolves.toBe(true)
  })
})

describe('delegation policy activation', () => {
  it('keeps the union granted by observer/copilot rooms and drops Off', () => {
    const { pi, api } = setup()
    api.refreshPolicy(
      new Map<string, DelegationMode>([
        ['a', 'off'],
        ['b', 'observer'],
        ['c', 'copilot'],
      ]),
    )

    const active = delegationActive(pi)
    // Union of observer + copilot = every tool; the Off room (a) adds nothing.
    expect(new Set(active)).toEqual(new Set(TOOLS_BY_MODE.copilot))
    expect(active).toEqual(expect.arrayContaining(TOOLS_BY_MODE.observer))
    // Non-delegation tools the user had active are preserved.
    expect(pi.getActiveTools()).toEqual(expect.arrayContaining(['bash', 'write']))
  })

  it('does not activate publish/dom for an Observer-only policy', () => {
    const { pi, api } = setup()
    api.refreshPolicy(new Map<string, DelegationMode>([['b', 'observer']]))

    const active = delegationActive(pi)
    expect(active).toEqual(expect.arrayContaining(TOOLS_BY_MODE.observer))
    expect(active).not.toContain(DELEGATION_TOOLS.publish)
    expect(active).not.toContain(DELEGATION_TOOLS.dom)
  })

  it('leaves no delegation tool active when every room is Off', () => {
    const { pi, api } = setup()
    api.refreshPolicy(new Map<string, DelegationMode>([['a', 'off']]))
    expect(delegationActive(pi)).toEqual([])

    // A room with no policy entry contributes nothing either.
    api.refreshPolicy(new Map())
    expect(delegationActive(pi)).toEqual([])
  })

  it('records the last applied set', () => {
    const { pi, api } = setup()
    api.refreshPolicy(new Map<string, DelegationMode>([['b', 'observer']]))
    expect(api.activeTools()).toEqual(pi.getActiveTools())
  })
})

describe('delegation turn guard', () => {
  it('drops bash/write after a successful crawl and restores on turn_end', async () => {
    const { pi, sent, api } = setup()
    api.refreshPolicy(new Map<string, DelegationMode>([['b', 'autonomous']]))
    const before = pi.getActiveTools()
    expect(before).toEqual(expect.arrayContaining(['bash', 'write', ...TOOLS_BY_MODE.autonomous]))

    const pending = callTool(pi, DELEGATION_TOOLS.crawl, { roomId: 'b' })
    const message = lastToolMessage(sent)
    api.handleReply({ op: 'tool-result', id: message.id, ok: true, data: { frames: [] } })
    await pending

    const during = pi.getActiveTools()
    for (const blocked of CRAWL_TURN_BLOCKED_TOOLS) {
      expect(during).not.toContain(blocked)
    }
    expect(during).toContain(DELEGATION_TOOLS.search)

    pi.turnEnd()
    expect(pi.getActiveTools()).toEqual(expect.arrayContaining(['bash', 'write', ...TOOLS_BY_MODE.autonomous]))
    expect(api.activeTools()).toEqual(pi.getActiveTools())
  })

  it('keeps bash/write when the crawl fails', async () => {
    const { pi, sent, api } = setup()
    api.refreshPolicy(new Map<string, DelegationMode>([['b', 'observer']]))

    const pending = callTool(pi, DELEGATION_TOOLS.crawl, { roomId: 'b' })
    const message = lastToolMessage(sent)
    api.handleReply({ op: 'tool-result', id: message.id, ok: false, error: 'capped' })
    await expect(pending).resolves.toEqual({ ok: false, error: 'capped', detail: undefined })

    expect(pi.getActiveTools()).toEqual(expect.arrayContaining(['bash', 'write']))
  })
})
