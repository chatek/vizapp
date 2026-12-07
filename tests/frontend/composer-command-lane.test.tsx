// @vitest-environment jsdom

import { act, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer } from '../../src/components/Composer'
import { createWorkspaceActions, type WorkspaceActionsDeps } from '../../src/hooks/useWorkspaceActions'
import { availableCommandsFromEvent, availableCommandsFromResponse } from '../../src/lib/available-commands'
import type { AvailableCommand, PrimeWorkApi, RuntimeInfo, SessionRecord, TranscriptMessage } from '../../src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const vclaw: AvailableCommand = {
  name: 'vclaw',
  source: 'extension',
  description: 'VClaw agent verbs',
  subcommands: [{ name: 'status', description: 'Show the vclaw status' }],
}

const otherCommand: AvailableCommand = { name: 'teach', source: 'custom', description: 'Start a teaching turn' }

describe('composer command menu', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  const textareaOf = (): HTMLTextAreaElement => container.querySelector('textarea') as HTMLTextAreaElement

  async function type(value: string): Promise<void> {
    const textarea = textareaOf()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      setter?.call(textarea, value)
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  function render(commands?: readonly AvailableCommand[] | null): void {
    act(() => root.render(<Composer
      busy={false}
      model="auto"
      effort="medium"
      modelsByProvider={new Map()}
      providers={[]}
      reasoningLevels={['medium']}
      fast={false}
      fastSupported={false}
      fastAvailable={false}
      imageInputSupported
      skills={[]}
      availableCommands={commands}
      onModelChange={vi.fn()}
      onEffortChange={vi.fn()}
      onFastChange={vi.fn()}
      onSend={vi.fn()}
      onStop={vi.fn()}
    />))
  }

  it('replaces the static menu with the live catalog', async () => {
    render([vclaw, otherCommand])
    await type('/vcl')

    const menu = container.querySelector('.composer-menu')
    expect(menu?.textContent).toContain('/vclaw')
    expect(menu?.textContent).toContain('Show the vclaw status')
    expect(menu?.textContent).toContain('/vclaw status')
    expect(menu?.textContent).not.toContain('/compact')
  })

  it('keeps the static menu when no catalog is available', async () => {
    render(null)
    await type('/co')

    expect(container.querySelector('.composer-menu')?.textContent).toContain('/compact')
  })

  it('replaces the list when a valid update arrives and keeps it when the update is malformed', async () => {
    const initial = { success: true, data: { commands: [vclaw] } }
    let push: ((update: unknown) => void) | null = null

    function Host() {
      const [commands, setCommands] = useState<AvailableCommand[] | null>(() => availableCommandsFromResponse(initial))
      useEffect(() => {
        push = (update) => {
          const next = availableCommandsFromEvent(update)
          if (next) setCommands(next)
        }
      }, [])
      return <Composer
        busy={false}
        model="auto"
        effort="medium"
        modelsByProvider={new Map()}
        providers={[]}
        reasoningLevels={['medium']}
        fast={false}
        fastSupported={false}
        fastAvailable={false}
        imageInputSupported
        skills={[]}
        availableCommands={commands}
        onModelChange={vi.fn()}
        onEffortChange={vi.fn()}
        onFastChange={vi.fn()}
        onSend={vi.fn()}
        onStop={vi.fn()}
      />
    }

    act(() => root.render(<Host />))
    await type('/')

    expect(container.querySelector('.composer-menu')?.textContent).toContain('/vclaw')

    await act(async () => { push?.({ type: 'available_commands_update', commands: [otherCommand] }) })
    expect(container.querySelector('.composer-menu')?.textContent).toContain('/teach')
    expect(container.querySelector('.composer-menu')?.textContent).not.toContain('/vclaw')

    await act(async () => { push?.({ type: 'available_commands_update', commands: [{ name: 'broken' }] }) })
    expect(container.querySelector('.composer-menu')?.textContent).toContain('/teach')
  })

  it('ignores a malformed catalog fetch and leaves the static menu', async () => {
    let commands: AvailableCommand[] | null = null
    function Host() {
      const [state] = useState<AvailableCommand[] | null>(() => {
        commands = availableCommandsFromResponse({ success: true, data: { commands: [{ name: 'broken' }] } })
        return commands
      })
      return <Composer
        busy={false}
        model="auto"
        effort="medium"
        modelsByProvider={new Map()}
        providers={[]}
        reasoningLevels={['medium']}
        fast={false}
        fastSupported={false}
        fastAvailable={false}
        imageInputSupported
        skills={[]}
        availableCommands={state}
        onModelChange={vi.fn()}
        onEffortChange={vi.fn()}
        onFastChange={vi.fn()}
        onSend={vi.fn()}
        onStop={vi.fn()}
      />
    }
    act(() => root.render(<Host />))
    expect(commands).toBeNull()
    await type('/co')
    expect(container.querySelector('.composer-menu')?.textContent).toContain('/compact')
  })
})

describe('command-aware admission', () => {
  const project = {
    id: 'lane-project',
    harness: 'prime' as const,
    name: 'Lane project',
    path: '/lane-project',
    folders: ['/lane-project'],
    primaryFolder: '/lane-project',
    pinned: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastOpenedAt: '2026-01-01T00:00:00.000Z',
    sessionCount: 1,
  }

  const session: SessionRecord = {
    id: 'lane-session',
    harness: 'prime',
    filePath: '/lane-project/session.jsonl',
    projectPath: '/lane-project',
    title: 'Lane session',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    status: 'idle',
    depth: 0,
  }

  const runtime = (runtimeId = 'lane-runtime', isStreaming = false): RuntimeInfo => ({
    runtimeId,
    harness: 'prime',
    cwd: project.primaryFolder,
    sessionFile: session.filePath,
    isStreaming,
  })

  interface FixtureOptions {
    runtime?: RuntimeInfo | null
    ownsStreaming?: boolean
    availableCommands?: AvailableCommand[] | null
    catalog?: AvailableCommand[]
    commandResponse?: unknown
  }

  function fixture({ runtime: configuredRuntime = runtime(), ownsStreaming = false, availableCommands = null, commandResponse = undefined }: FixtureOptions = {}) {
    let currentRuntime = configuredRuntime
    let messages: TranscriptMessage[] = []
    const workspaceRef = {
      current: { generation: 1, project, session, cwd: project.primaryFolder, sessionFile: session.filePath },
    }
    const runtimeIdRef = { current: ownsStreaming && configuredRuntime ? configuredRuntime.runtimeId : null as string | null }
    const runtimeOwnerRef = {
      current: ownsStreaming && configuredRuntime
        ? { runtimeId: configuredRuntime.runtimeId, generation: 1 }
        : null as { runtimeId: string; generation: number } | null,
    }
    const command = vi.fn(async () => commandResponse ?? {})
    const queuePrompt = vi.fn()
    const setToast = vi.fn()
    const reportError = vi.fn()
    const workspace = {
      runtime: currentRuntime,
      workspaceRef,
      runtimeIdRef,
      runtimeOwnerRef,
      prepareForPrompt: () => true,
      attachRuntime: (next: RuntimeInfo | undefined) => { currentRuntime = next ?? null },
      setRuntime: (next: RuntimeInfo | ((current: RuntimeInfo | null) => RuntimeInfo | null)) => {
        currentRuntime = typeof next === 'function' ? next(currentRuntime) : next
      },
      setMessages: (next: TranscriptMessage[] | ((current: TranscriptMessage[]) => TranscriptMessage[])) => {
        messages = typeof next === 'function' ? next(messages) : next
      },
      queuePrompt,
      removeQueuedPrompt: vi.fn(),
      markQueuedPromptFlushFailed: vi.fn(),
    }
    const bridge = {
      agent: {
        list: vi.fn(async () => currentRuntime ? [currentRuntime] : []),
        command,
        start: vi.fn(async () => runtime('started-runtime')),
        stop: vi.fn(async () => false),
      },
      sessions: { followUp: vi.fn(async () => true) },
    } as unknown as PrimeWorkApi
    const actions = createWorkspaceActions(() => ({
      bridge,
      availableCommands,
      projects: [project],
      sessions: [session],
      activeProject: project,
      workspace,
      settingsState: { settings: { activeHarness: 'prime' } },
      provider: { model: 'auto', effort: 'medium', fast: false },
      submissionAdmissionRef: { current: { active: false, run: async (task: () => Promise<void>) => { await task(); return true } } },
      initialized: true,
      layout: {},
      pluginSkills: {},
      gitRequestRef: { current: 0 },
      demoTimerRef: { current: [] },
      setProjects: vi.fn(),
      setSessions: vi.fn(),
      setGitSnapshot: vi.fn(),
      setView: vi.fn(),
      setPaletteOpen: vi.fn(),
      setToast,
      setSubmitting: vi.fn(),
      refreshSchedules: vi.fn(),
      refreshHeartbeats: vi.fn(),
      resetBrowserView: vi.fn(),
      closeTerminalForSession: vi.fn(),
      clearSessionAttention: vi.fn(),
      reportError,
    } as unknown as WorkspaceActionsDeps))

    return { actions, command, queuePrompt, setToast, reportError, messages: () => messages }
  }

  it('delivers /vclaw status as a prompt while streaming, leaving no streaming assistant row', async () => {
    const state = fixture({ runtime: runtime('streaming-runtime', true), ownsStreaming: true, availableCommands: [vclaw] })

    await state.actions.sendPrompt('/vclaw status', [], 'steer')

    expect(state.command).toHaveBeenCalledOnce()
    expect(state.command).toHaveBeenCalledWith('streaming-runtime', {
      type: 'prompt',
      message: '/vclaw status',
      streamingBehavior: 'followUp',
    })
    expect(state.command).not.toHaveBeenCalledWith('streaming-runtime', expect.objectContaining({ type: 'steer' }))
    expect(state.queuePrompt).not.toHaveBeenCalled()
    expect(state.messages().filter((message) => message.role === 'user')).toHaveLength(1)
    expect(state.messages().filter((message) => message.role === 'assistant')).toHaveLength(0)
  })

  it('still queues an ordinary prompt while streaming', async () => {
    const state = fixture({ runtime: runtime('streaming-runtime', true), ownsStreaming: true, availableCommands: [vclaw] })

    await state.actions.sendPrompt('hello', [], 'queue')

    expect(state.queuePrompt).toHaveBeenCalledWith('hello', 'queue')
    expect(state.command).not.toHaveBeenCalled()
  })

  it('finalizes an agentInvoked:false response without an error row', async () => {
    const state = fixture({
      runtime: runtime('idle-runtime'),
      availableCommands: [vclaw],
      commandResponse: { success: true, data: { agentInvoked: false } },
    })

    await state.actions.sendPrompt('/vclaw status')

    expect(state.command).toHaveBeenCalledWith('idle-runtime', {
      type: 'prompt',
      message: '/vclaw status',
      streamingBehavior: 'followUp',
    })
    expect(state.messages().filter((message) => message.role === 'user')).toHaveLength(1)
    expect(state.messages().filter((message) => message.role === 'assistant')).toHaveLength(0)
    expect(state.messages().filter((message) => message.role === 'system')).toHaveLength(0)
    expect(state.setToast).not.toHaveBeenCalled()
    expect(state.reportError).not.toHaveBeenCalled()
  })

  it('keeps builtin commands on their own path even with a catalog', async () => {
    const state = fixture({
      runtime: runtime('idle-runtime'),
      availableCommands: [{ name: 'compact', source: 'builtin', description: 'Compact session context' }],
    })

    await state.actions.sendPrompt('/compact')

    expect(state.command).toHaveBeenCalledWith('idle-runtime', { type: 'compact' })
    expect(state.messages().filter((message) => message.role === 'user')).toHaveLength(0)
  })
})
