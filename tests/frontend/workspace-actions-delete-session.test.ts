import { describe, expect, it, vi } from 'vitest'
import { createWorkspaceActions, type WorkspaceActionsDeps } from '../../src/hooks/useWorkspaceActions'
import type { PrimeWorkApi, SessionRecord } from '../../src/types/api'

const session: SessionRecord = {
  id: 'session', harness: 'prime', filePath: '/project/sessions/session.jsonl', projectPath: '/project', title: 'Session',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', status: 'idle', depth: 0,
}
const sibling: SessionRecord = { ...session, id: 'sibling', filePath: '/project/sessions/sibling.jsonl', title: 'Sibling' }

function fixture(remove = vi.fn(async () => true)) {
  const setSessions = vi.fn()
  const setToast = vi.fn()
  const closeTerminalForSession = vi.fn()
  const clearSessionAttention = vi.fn()
  const reportError = vi.fn()
  const actions = createWorkspaceActions(() => ({
    bridge: { sessions: { remove } } as unknown as PrimeWorkApi,
    projects: [],
    sessions: [session, sibling],
    activeProject: undefined,
    // No active session: delete must not need to reset the workspace.
    workspace: { workspaceRef: { current: { session: undefined } } },
    settingsState: { settings: { activeHarness: 'prime' } },
    provider: { model: 'auto', effort: 'medium', fast: false },
    submissionAdmissionRef: { current: { active: false, run: async (task: () => Promise<void>) => { await task(); return true } } },
    initialized: true,
    layout: {},
    pluginSkills: {},
    gitRequestRef: { current: 0 },
    demoTimerRef: { current: [] },
    setProjects: vi.fn(),
    setSessions,
    setGitSnapshot: vi.fn(),
    setView: vi.fn(),
    setPaletteOpen: vi.fn(),
    setToast,
    setSubmitting: vi.fn(),
    refreshSchedules: vi.fn(),
    refreshHeartbeats: vi.fn(),
    resetBrowserView: vi.fn(),
    closeTerminalForSession,
    clearSessionAttention,
    reportError,
  } as unknown as WorkspaceActionsDeps))
  return { actions, remove, setSessions, setToast, closeTerminalForSession, clearSessionAttention, reportError }
}

describe('setSessionRemoved dispatch', () => {
  it('calls the listing-only bridge and drops the row from renderer state', async () => {
    const { actions, remove, setSessions, setToast, closeTerminalForSession, clearSessionAttention, reportError } = fixture()

    await actions.setSessionRemoved(session, true)

    expect(remove).toHaveBeenCalledWith(session.filePath, true)
    expect(closeTerminalForSession).toHaveBeenCalledWith(session.filePath)
    expect(clearSessionAttention).toHaveBeenCalledWith(session)
    expect(setSessions).toHaveBeenCalledOnce()
    const update = setSessions.mock.calls[0]![0] as (items: SessionRecord[]) => SessionRecord[]
    expect(update([session, sibling])).toEqual([sibling])
    expect(setToast).toHaveBeenCalledWith('Session deleted. Files and shows were kept.')
    expect(reportError).not.toHaveBeenCalled()
  })

  it('restore clears the marker and puts the row back', async () => {
    const { actions, remove, setSessions, setToast, closeTerminalForSession } = fixture()

    await actions.setSessionRemoved(session, false)

    expect(remove).toHaveBeenCalledWith(session.filePath, false)
    expect(closeTerminalForSession).not.toHaveBeenCalled()
    const update = setSessions.mock.calls[0]![0] as (items: SessionRecord[]) => SessionRecord[]
    expect(update([sibling])).toEqual([sibling, session])
    expect(setToast).toHaveBeenCalledWith('Session restored.')
  })
})
