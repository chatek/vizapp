import { ArrowLeft, ExternalLink } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { Sidebar } from '@/components/Sidebar'
import { TitleToolbar } from '@/components/TitleToolbar'
import type { ProjectScriptKind } from '@/components/ProjectRunControl'
import { Composer } from '@/components/Composer'
import { VizshowChip } from '@/components/VizshowChip'
import { requestVizShowsBrowse, type VizShowShareActions } from '@/components/VizShowsIndex'
import type { TerminalDrawerHandle } from '@/components/TerminalDrawer'
import { ResizeHandle } from '@/components/ResizeHandle'
import { NoHarnessPrompt } from '@/components/NoHarnessPrompt'
import { createAppKeydownHandler } from '@/lib/app-shortcuts'
import { detectRendererPlatform } from '@/lib/platform-shortcuts'
import { activityNotificationSignature, readClearedActivity, readClearedAttention, sessionCompanionNotificationSignature } from '@/app/session-attention'
import { errorMessage } from '@/lib/errors'
import { I18nProvider } from '@/lib/i18n'
import { setVizshowNavigator } from '@/lib/vizshow-open'
import { connectStepError, connectStepTarget } from '@/lib/connect-agent'
import { openExternalUrl, revealPath } from '@/lib/desktop-actions'
import { dismissSplashOverlay, primeSplashOverlayCap } from '@/lib/splash-overlay'
import { availableCommandsFromEvent, availableCommandsFromResponse } from '@/lib/available-commands'
import { createSingleFlightAdmission, findProjectForSession, gitStatusForWorkspace, shouldRefreshGitOnSessionTransition, workspaceCwd } from '@/lib/workspace'
import { waitForVoiceSession } from '@/lib/voice'
import { titleBarThemeOf } from '@/lib/theme'
import { activeProjectScriptKind, ProjectScriptBusyError, setupNeedsRun } from '@/lib/project-scripts'
import { SAMPLE_GIT, SAMPLE_PROJECTS, SAMPLE_SCHEDULES, SAMPLE_SESSIONS, SAMPLE_SKILLS, SAMPLE_TRANSCRIPT } from '@/lib/data'
import { HARNESS_AGENT_NAMES, HARNESS_PRODUCT_NAMES, HARNESS_SHORT_NAMES } from '@/lib/harness'
import { AgentBrowserLayer, type AgentSlotRect } from '@/components/AgentBrowserLayer'
import { useAgentBrowserTabs } from '@/hooks/useAgentBrowserTabs'
import { useVizshow } from '@/hooks/useVizshow'
import { useAgentEvents } from '@/hooks/useAgentEvents'
import { useVclawChannel } from '@/hooks/useVclawChannel'
import { useAppSettings } from '@/hooks/useAppSettings'
import { useBootstrap } from '@/hooks/useBootstrap'
import { useBrowserAnnotations } from '@/hooks/useBrowserAnnotations'
import { useCurrentShow } from '@/hooks/useCurrentShow'
import { useExtensionUi } from '@/hooks/useExtensionUi'
import { INSPECTOR_DEFAULT, INSPECTOR_MIN, TERMINAL_DEFAULT, TERMINAL_MIN, usePanelLayout } from '@/hooks/usePanelLayout'
import { usePluginSkills } from '@/hooks/usePluginSkills'
import { useProviderCatalog } from '@/hooks/useProviderCatalog'
import { useSidebarActions } from '@/hooks/useSidebarActions'
import { useStableCallback } from '@/hooks/useStableCallback'
import { useToast } from '@/hooks/useToast'
import { useWorkspaceActions } from '@/hooks/useWorkspaceActions'
import { useWorkspaceRuntime } from '@/hooks/useWorkspaceRuntime'
import { HARNESS_IDS, type AvailableCommand, type CheckoutAction, type CheckoutCatalog, type GitStatus, type HarnessId, type InspectorTab, type NativeHeartbeatRecord, type PrimeModelDescriptor, type PrimeProviderDescriptor, type ProjectRecord, type AutomationScheduleRecord, type QueuedPrompt, type RegistryState, type ScheduleTiming, type SessionRecord, type TerminalSelectionContext, type TranscriptMessage, type VizshowBuild, type VoiceTaskStarted, type WorkspaceView } from '@/types/api'
import { VIZAPP_DOWNLOAD_URL, type ManualUpdateAvailability } from '@/types/manual-update'

const Transcript = lazy(() => import('@/components/Transcript').then((module) => ({ default: module.Transcript })))
const Inspector = lazy(() => import('@/components/Inspector').then((module) => ({ default: module.Inspector })))
const TerminalDrawer = lazy(() => import('@/components/TerminalDrawer').then((module) => ({ default: module.TerminalDrawer })))
const CommandPalette = lazy(() => import('@/components/CommandPalette').then((module) => ({ default: module.CommandPalette })))
const ExtensionUiModal = lazy(() => import('@/components/ExtensionUiModal').then((module) => ({ default: module.ExtensionUiModal })))
const ProviderAuthModal = lazy(() => import('@/components/ProviderAuthModal').then((module) => ({ default: module.ProviderAuthModal })))
const VoiceOrb = lazy(() => import('@/components/VoiceOrb').then((module) => ({ default: module.VoiceOrb })))
const DesktopPet = lazy(() => import('@/components/DesktopPet').then((module) => ({ default: module.DesktopPet })))
const ProjectsPage = lazy(() => import('@/pages/ProjectsPage').then((module) => ({ default: module.ProjectsPage })))
const ActivityPage = lazy(() => import('@/pages/ActivityPage').then((module) => ({ default: module.ActivityPage })))
const ScheduledPage = lazy(() => import('@/pages/ScheduledPage').then((module) => ({ default: module.ScheduledPage })))
const PluginsPage = lazy(() => import('@/pages/PluginsPage').then((module) => ({ default: module.PluginsPage })))
const SettingsPage = lazy(() => import('@/pages/SettingsPage').then((module) => ({ default: module.SettingsPage })))

const hasBridge = () => typeof window !== 'undefined' && typeof window.prime !== 'undefined'
const EMPTY_BUILDS: VizshowBuild[] = []
// Stable fallback identities keep memoized children from re-rendering while the catalog loads.
const EMPTY_MODELS: PrimeModelDescriptor[] = []
const EMPTY_PROVIDERS: PrimeProviderDescriptor[] = []
// Stable identity for the Inspector while the Summary tab is inactive: the
// streaming transcript array must not reach the memoized inspector subtree.
const EMPTY_MESSAGES: TranscriptMessage[] = []
const HARNESS_PROVIDER_DOCS: Record<HarnessId, string> = {
  omp: 'https://github.com/can1357/oh-my-pi/blob/main/docs/providers.md',
  prime: 'https://github.com/PrimeIntellect-ai/prime-agent',
  pi: 'https://pi.dev',
}

// vizmaster: the provider row's "Subscribe this LLM" link is per-provider, not
// harness-wide. Families without an entry fall back to the harness docs URL.
const PROVIDER_SUBSCRIBE_URLS: Record<string, string> = {
  vclaw: 'https://vclawhub.com/',
  deepseek: 'https://www.deepseek.com/',
  glm: 'https://open.bigmodel.cn/',
  anthropic: 'https://www.anthropic.com/',
  openai: 'https://www.openai.com/',
  mistral: 'https://mistral.ai/',
  moonshot: 'https://www.moonshot.ai/',
  'kimi-code': 'https://www.moonshot.ai/',
}
const LoadingPanel = ({ label }: { label: string }) => <div className="empty-state" role="status">Loading {label}…</div>
const TerminalLoadingPanel = () => <div className="terminal-drawer terminal-drawer--loading" role="status">Loading terminal…</div>

interface TerminalSessionMount {
  id: string
  workspaceKey: string
  cwd?: string
  sessionPath?: string
  initialCommand?: { id: string; command: string; label: string; onExit(exitCode: number): void }
}
interface ActiveProjectScriptRun {
  requestId: string
  projectId: string
  kind: ProjectScriptKind
  command: string
  harness: HarnessId
  drawerId?: string
  tabId?: string
  ownsDrawer: boolean
}
type ProjectScriptRunOutcome = { cancelled: true } | { exitCode: number }

interface VizFocusState {
  title: string
  source: 'local' | 'hosted' | 'web'
  /** Pane URL: the raw artefact for local builds, the hosted play surface for published links. */
  url: string
  /** What the overlay's Open external action should open. */
  externalUrl: string
}

export default function App() {
  const bridge = hasBridge() ? window.prime : null
  const initialProject = bridge ? undefined : SAMPLE_PROJECTS[0]
  const initialSession = bridge ? undefined : SAMPLE_SESSIONS[0]
  const [projects, setProjects] = useState<ProjectRecord[]>(() => bridge ? [] : SAMPLE_PROJECTS)
  const [sessions, setSessions] = useState<SessionRecord[]>(() => bridge ? [] : SAMPLE_SESSIONS)
  const [clearedAttention, setClearedAttention] = useState<Record<string, string>>(() => readClearedAttention())
  const [clearedActivity, setClearedActivity] = useState<Record<string, string>>(() => readClearedActivity())
  const [schedules, setSchedules] = useState<AutomationScheduleRecord[]>(() => bridge ? [] : SAMPLE_SCHEDULES)
  const [heartbeats, setHeartbeats] = useState<NativeHeartbeatRecord[]>([])
  const [scheduleFocusId, setScheduleFocusId] = useState<string | null>(null)
  const [scheduleError, setScheduleError] = useState('')
  const [gitSnapshot, setGitSnapshot] = useState(() => ({ cwd: bridge ? undefined : SAMPLE_PROJECTS[0]?.primaryFolder, status: bridge ? { isRepo: false, files: [] } as GitStatus : SAMPLE_GIT }))
  const [checkoutCatalog, setCheckoutCatalog] = useState<CheckoutCatalog>()
  const [checkoutsLoading, setCheckoutsLoading] = useState(false)
  const [view, setView] = useState<WorkspaceView>('session')
  const [settingsSectionRequest, setSettingsSectionRequest] = useState<{ section: 'general' | 'agent'; id: number }>({ section: 'general', id: 0 })
  const [noHarnessPromptDismissed, setNoHarnessPromptDismissed] = useState(false)
  const [manualUpdate, setManualUpdate] = useState<ManualUpdateAvailability | null>(null)
  const manualUpdateRequestRef = useRef<Promise<ManualUpdateAvailability> | null>(null)
  // Agentic identity (ruling 2026-11-19): linked/not is the inbox snapshot's
  // state vocabulary — 'unavailable' means no nkey and no spool on this host.
  const [identityLinked, setIdentityLinked] = useState<boolean | null>(null)
  const [connectAgentBusy, setConnectAgentBusy] = useState(false)
  const [browserGeneration, setBrowserGeneration] = useState(0)
  const [browserNavigationRequest, setBrowserNavigationRequest] = useState<{ id: number; url: string }>()
  const [vizFocus, setVizFocus] = useState<VizFocusState | null>(null)
  const vizFocusSidebarRestoreRef = useRef(false)
  const sessionPreviewRequestRef = useRef(0)
  const [registryState, setRegistryState] = useState<RegistryState | null>(null)
  const [registrySyncPending, setRegistrySyncPending] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [voiceOrbOpen, setVoiceOrbOpen] = useState(false)
  const [focusPetVoiceControl, setFocusPetVoiceControl] = useState(false)
  const [restorePetVoiceFocus, setRestorePetVoiceFocus] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  // The active runtime's live slash-command catalog. Null means "no catalog",
  // which keeps the static menu and plain-prompt admission.
  const [availableCommands, setAvailableCommands] = useState<AvailableCommand[] | null>(null)
  const { toast, setToast } = useToast()
  const submissionAdmissionRef = useRef(createSingleFlightAdmission())
  const queuedFlushRef = useRef(false)
  const gitRequestRef = useRef(0)
  const checkoutRequestRef = useRef(0)
  const scheduleRequestRef = useRef(0)
  const demoTimerRef = useRef<number[]>([])
  const [activeProjectScriptRun, setActiveProjectScriptRun] = useState<ActiveProjectScriptRun>()
  const activeProjectScriptRunRef = useRef<ActiveProjectScriptRun | undefined>(undefined)
  const projectScriptStartingRef = useRef(false)
  activeProjectScriptRunRef.current = activeProjectScriptRun

  const reportError = useCallback((error: unknown) => {
    setToast(errorMessage(error))
  }, [])
  // The shell handlers answer with false instead of rejecting, so the refusal
  // reaches the user as a toast rather than disappearing into a dropped result.
  const openExternal = useCallback((url: string) => {
    if (!bridge) return
    void openExternalUrl(bridge.app, url).then((failure) => { if (failure) setToast(failure) })
  }, [bridge])
  const revealInFileManager = useCallback((path: string) => {
    if (!bridge) return
    void revealPath(bridge.app, path).then((failure) => { if (failure) setToast(failure) })
  }, [bridge])
  const openLatestVizApp = useCallback(() => { openExternal(VIZAPP_DOWNLOAD_URL) }, [openExternal])
  // One read-only version check at mount; failures leave the manual CTA alone and
  // nothing here retries, polls, downloads, or installs.
  useEffect(() => {
    const api = bridge?.manualUpdate
    if (!api || typeof api.latest !== 'function') return
    // One request per app session, even under StrictMode's double effect.
    const request = manualUpdateRequestRef.current ?? api.latest()
    manualUpdateRequestRef.current = request
    let active = true
    void request.then(
      (availability) => { if (active) setManualUpdate(availability) },
      () => undefined,
    )
    return () => { active = false }
  }, [bridge])
  useEffect(() => {
    window.localStorage.setItem('prime-work.cleared-session-attention', JSON.stringify(clearedAttention))
  }, [clearedAttention])
  useEffect(() => {
    window.localStorage.setItem('prime-work.cleared-activity', JSON.stringify(clearedActivity))
  }, [clearedActivity])
  const clearSessionAttention = useCallback((session: SessionRecord) => {
    const signature = sessionCompanionNotificationSignature(session)
    if (!signature) return
    setClearedAttention((current) => current[session.id] === signature ? current : { ...current, [session.id]: signature })
  }, [])
  const clearActivity = useCallback((activitySessions: SessionRecord[]) => {
    if (!activitySessions.length) return
    const ids = new Set(activitySessions.map((session) => session.id))
    setClearedActivity((current) => {
      const next = { ...current }
      for (const session of activitySessions) {
        const signature = activityNotificationSignature(session)
        if (signature) next[session.id] = signature
      }
      return next
    })
    setClearedAttention((current) => {
      const next = { ...current }
      for (const session of activitySessions) {
        const signature = sessionCompanionNotificationSignature(session)
        if (signature) next[session.id] = signature
      }
      return next
    })
    setSessions((items) => items.map((session) => ids.has(session.id) ? { ...session, unread: false } : session))
  }, [])
  const settingsState = useAppSettings({ bridge, reportError })
  const activeHarness = settingsState.settings.activeHarness
  const selectHarness = useCallback((harness: HarnessId) => {
    setVoiceOrbOpen(false)
    setFocusPetVoiceControl(false)
    setRestorePetVoiceFocus(false)
    void settingsState.updateSettings({ activeHarness: harness })
  }, [settingsState.updateSettings])
  const browserAnnotations = useBrowserAnnotations()
  const workspace = useWorkspaceRuntime({
    bridge, harness: activeHarness, initialProject, initialSession, sessions,
    initialMessages: bridge ? [] : SAMPLE_TRANSCRIPT, reportError,
  })
  const syncProviderRuntime = useCallback(async (runtimeId: string) => {
    if (!bridge) return
    const generation = workspace.workspaceRef.current.generation
    const next = (await bridge.agent.list()).find((candidate) => candidate.runtimeId === runtimeId)
    if (next && workspace.workspaceRef.current.generation === generation) workspace.attachRuntime(next, generation)
  }, [bridge, workspace.attachRuntime, workspace.workspaceRef])
  const rememberSelectedModel = useCallback((modelKey: string) => {
    void settingsState.updateSettings({
      lastSelectedModels: { ...settingsState.settings.lastSelectedModels, [activeHarness]: modelKey },
    })
  }, [activeHarness, settingsState.settings.lastSelectedModels, settingsState.updateSettings])
  const activeSession = useMemo(() => sessions.find((session) => session.id === workspace.activeSessionId), [sessions, workspace.activeSessionId])
  const provider = useProviderCatalog({
    bridge,
    ready: settingsState.initialized,
    harness: activeHarness,
    runtime: workspace.runtime,
    activeSession,
    lastSelectedModel: settingsState.settings.lastSelectedModels[activeHarness],
    rememberModel: rememberSelectedModel,
    syncRuntime: syncProviderRuntime,
    reportError,
  })
  const activeRuntimeId = workspace.runtime?.runtimeId
  // Fetch the catalog when a runtime becomes active for this workspace. A
  // failure or malformed payload leaves the static menu in place.
  useEffect(() => {
    if (!bridge || !activeRuntimeId) { setAvailableCommands(null); return }
    let cancelled = false
    setAvailableCommands(null)
    void bridge.agent.command(activeRuntimeId, { type: 'get_available_commands' }).then((response) => {
      if (cancelled) return
      const next = availableCommandsFromResponse(response)
      if (next) setAvailableCommands(next)
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [bridge, activeRuntimeId])
  // Unsolicited catalog refreshes from the runtime replace the list; a
  // malformed event is ignored so the last valid catalog survives.
  useEffect(() => {
    if (!bridge) return
    return bridge.agent.onEvent(({ runtimeId, event }) => {
      if (event.type !== 'available_commands_update' || runtimeId !== workspace.runtimeIdRef.current) return
      const next = availableCommandsFromEvent(event)
      if (next) setAvailableCommands(next)
    })
  }, [bridge, workspace.runtimeIdRef])
  const activeProject = useMemo(() => findProjectForSession(projects, activeSession)
    ?? projects.find((project) => project.id === workspace.activeProjectId)
    ?? projects[0], [projects, activeSession, workspace.activeProjectId])
  const activeCwd = workspaceCwd(activeProject, activeSession)
  const mentionableSessions = useMemo(() => sessions.filter((session) => !session.archived
    && session.depth === 0
    && session.id !== activeSession?.id
    && session.projectPath === activeCwd), [activeCwd, activeSession?.id, sessions])
  const terminalSessionKey = workspace.activeSessionId
    ? `${activeProject?.id ?? 'no-project'}:${workspace.activeSessionId}`
    : `${activeProject?.id ?? 'no-project'}:new:${workspace.workspaceGeneration}`
  const activeTerminalSessionPath = workspace.runtime?.sessionFile ?? activeSession?.filePath
  const [terminalSessions, setTerminalSessions] = useState<TerminalSessionMount[]>([])
  const [terminalDrawerRevision, setTerminalDrawerRevision] = useState(0)
  const activeTerminalSession = useMemo(() => terminalSessions.find((terminal) => terminal.workspaceKey === terminalSessionKey
    || Boolean(activeTerminalSessionPath && terminal.sessionPath === activeTerminalSessionPath)), [activeTerminalSessionPath, terminalSessionKey, terminalSessions])
  const terminalOpen = Boolean(activeTerminalSession)
  const git = gitStatusForWorkspace(gitSnapshot, activeCwd)
  const closeSmallestPanels = useCallback((patch: { sidebarOpen?: false; inspectorOpen?: false }) => {
    void settingsState.updateSettings(patch)
  }, [settingsState.updateSettings])
  const layout = usePanelLayout({
    sidebarOpen: settingsState.sidebarOpen,
    inspectorOpen: settingsState.inspectorOpen, setInspectorOpen: settingsState.setInspectorOpen,
    closeSmallestPanels,
    terminalOpen, view,
  })
  const sidebarVisible = settingsState.sidebarOpen && !layout.sidebarSuppressed
  const inspectorVisible = settingsState.inspectorOpen && !layout.inspectorSuppressed
  const extension = useExtensionUi({
    bridge, activeRuntimeId: workspace.runtime?.runtimeId, runtimeSessionsRef: workspace.runtimeSessionsRef,
    setSessions, setRuntime: workspace.setRuntime, reportError,
  })
  // Stable identity: the harness-switch reset lives inside the bootstrap
  // effect, and an unstable callback would re-run the whole bootstrap.
  // Shared views stay in place while their harness-scoped data refreshes.
  const onHarnessSwitch = useCallback(() => {
    setScheduleFocusId(null)
  }, [])
  const { meta, initialized, refreshHarnesses } = useBootstrap({
    bridge, ready: settingsState.initialized, harness: activeHarness, setProjects, setSessions, setSchedules, setScheduleError,
    runtimeSessionsRef: workspace.runtimeSessionsRef, workspaceRef: workspace.workspaceRef,
    activateWorkspace: workspace.activateWorkspace, attachRuntime: workspace.attachRuntime,
    sessionHasOpenExtensionUi: extension.hasOpenRequestForSession, onHarnessSwitch, reportError,
  })
  // The pre-React splash overlay (member builds) holds 3-5s and crossfades out
  // once the app UI is initialized; a no-op everywhere the overlay is absent
  // or already gone. The cap is armed once at mount so a stuck init can never
  // hide the app's own loading state past the 5s bound.
  useEffect(() => { primeSplashOverlayCap() }, [])
  useEffect(() => {
    if (initialized) dismissSplashOverlay()
  }, [initialized])
  const platform = meta?.platform ?? detectRendererPlatform()
  // Member builds default new sessions to the VClaw provider's model once its
  // catalogue row is live (docs/VCLAW_LLM.md §3.3); one-time seeding, never a
  // running override of the member's later choice.
  const seededMemberDefault = useRef(false)
  const memberProfile = meta?.product && meta.product.id !== 'vclaw' ? meta.product.id : null
  useEffect(() => {
    if (seededMemberDefault.current || !memberProfile) return
    const vclawModel = provider.catalog?.models.find((model) => model.provider === 'vclaw' && model.enabled !== false && model.available)
    if (!vclawModel) return
    seededMemberDefault.current = true
    if (settingsState.settings.lastSelectedModels[activeHarness] === vclawModel.key) return
    void settingsState.updateSettings({ lastSelectedModels: { ...settingsState.settings.lastSelectedModels, [activeHarness]: vclawModel.key } })
  }, [activeHarness, memberProfile, provider.catalog?.models, settingsState.settings.lastSelectedModels, settingsState.updateSettings])
  const detectedHarnesses = useMemo(
    () => meta ? HARNESS_IDS.filter((harness) => Boolean(meta.harnesses[harness].path)) : [],
    [meta],
  )
  const refreshDetectedHarnesses = useCallback(async () => {
    const result = await settingsState.reconcileExternalSettings(refreshHarnesses)
    if (!result) return
    if (result.settings.activeHarness === activeHarness && result.meta.harnesses[activeHarness].path) {
      await provider.refresh(true)
    }
  }, [activeHarness, provider.refresh, refreshHarnesses, settingsState.reconcileExternalSettings])
  useEffect(() => {
    if (detectedHarnesses.length) setNoHarnessPromptDismissed(false)
  }, [detectedHarnesses.length])
  useEffect(() => {
    if (view !== 'settings') {
      setSettingsSectionRequest((current) => current.section === 'general' ? current : { section: 'general', id: current.id + 1 })
    }
  }, [view])

  const refreshGit = useCallback(async () => {
    const requestId = ++gitRequestRef.current
    const cwd = activeCwd
    if (!bridge || !cwd) { setGitSnapshot({ cwd, status: { isRepo: false, files: [] } }); return }
    try {
      const next = await bridge.git.status(cwd)
      if (gitRequestRef.current === requestId && workspace.workspaceRef.current.cwd === cwd) setGitSnapshot({ cwd, status: next })
    } catch (error) { if (gitRequestRef.current === requestId && workspace.workspaceRef.current.cwd === cwd) reportError(error) }
  }, [activeCwd, bridge, reportError, workspace.workspaceRef])

  const vclawChannel = useVclawChannel({ bridge, cwd: activeCwd })

  useAgentEvents({
    bridge, runtimeIdRef: workspace.runtimeIdRef, runtimeSessionsRef: workspace.runtimeSessionsRef,
    runtimeOwnerRef: workspace.runtimeOwnerRef, workspaceRef: workspace.workspaceRef,
    setSessions, setRuntime: workspace.setRuntime, reconcileQueuedPrompts: workspace.reconcileQueuedPrompts,
    clearQueuedPromptFlushFailures: workspace.clearQueuedPromptFlushFailures,
    clearQueuedPrompts: workspace.clearQueuedPrompts, queueAgentEvent: workspace.queueAgentEvent,
    reconcileTranscriptForEvent: workspace.reconcileTranscriptForEvent,
    isForeignRuntime: vclawChannel.isChannelRuntime,
    showExtensionUi: extension.showExtensionUi, clearExtensionUi: extension.clearExtensionUi,
    refreshGit, refreshGitOnTerminalEvent: Boolean(activeCwd),
    activeSessionVisible: view === 'session',
  })

  useEffect(() => { void refreshGit(); return () => { gitRequestRef.current += 1 } }, [refreshGit])
  const refreshCheckouts = useCallback(async () => {
    const requestId = ++checkoutRequestRef.current
    if (!bridge || !activeProject || activeProject.inferred) { setCheckoutCatalog(undefined); setCheckoutsLoading(false); return }
    setCheckoutsLoading(true)
    try {
      const next = await bridge.projects.listCheckouts(activeProject.id, activeProject.harness)
      if (checkoutRequestRef.current === requestId) setCheckoutCatalog(next)
    } catch (error) {
      if (checkoutRequestRef.current === requestId) { setCheckoutCatalog(undefined); reportError(error) }
    } finally {
      if (checkoutRequestRef.current === requestId) setCheckoutsLoading(false)
    }
  }, [activeProject, bridge, reportError, settingsState.settings.checkoutStrategy])
  useEffect(() => { void refreshCheckouts(); return () => { checkoutRequestRef.current += 1 } }, [refreshCheckouts])
  const previousSessionStatusRef = useRef<SessionRecord['status'] | undefined>(undefined)
  const activeSessionStatus = activeSession?.status
  const locallyOwnedActiveSession = Boolean(activeSession && workspace.runtime?.sessionFile === activeSession.filePath)
  useEffect(() => {
    const previousStatus = previousSessionStatusRef.current
    previousSessionStatusRef.current = activeSessionStatus
    if (shouldRefreshGitOnSessionTransition(previousStatus, activeSessionStatus, locallyOwnedActiveSession)) void refreshGit()
  }, [activeSessionStatus, locallyOwnedActiveSession, refreshGit])
  const agentBrowser = useAgentBrowserTabs({ bridge, reportError })
  const terminalDrawerRefs = useRef(new Map<string, TerminalDrawerHandle>())
  const [terminalSelection, setTerminalSelection] = useState<TerminalSelectionContext>()
  const [agentPreviewSelected, setAgentPreviewSelected] = useState(true)
  const [agentSlotRect, setAgentSlotRect] = useState<AgentSlotRect | null>(null)
  const activeRuntimeSessionFile = workspace.runtime?.sessionFile
  const activeSessionFilePath = activeSession?.filePath
  const activeAgentTabs = useMemo(() => {
    const keys = new Set<string>()
    if (activeRuntimeSessionFile) keys.add(activeRuntimeSessionFile)
    if (activeSessionFilePath) keys.add(activeSessionFilePath)
    return agentBrowser.tabs.filter((tab) => keys.has(tab.sessionFile))
  }, [agentBrowser.tabs, activeRuntimeSessionFile, activeSessionFilePath])
  const activeAgentTabId = activeAgentTabs.find((tab) => tab.active)?.tabId ?? activeAgentTabs[0]?.tabId ?? null
  // Every agent browser action in the active thread surfaces the Browser
  // panel: open the inspector, select the Browser tab, and show the tab being
  // driven (the user's Preview or an agent tab), whatever was showing before.
  useEffect(() => {
    const activity = agentBrowser.activityEvent
    if (!activity) return
    if (activity.sessionFile !== activeRuntimeSessionFile && activity.sessionFile !== activeSessionFilePath) return
    setAgentPreviewSelected(activity.tabId === 'preview')
    settingsState.setInspectorOpen(true)
    settingsState.selectInspectorTab('browser')
  }, [agentBrowser.activityEvent, activeRuntimeSessionFile, activeSessionFilePath, settingsState.setInspectorOpen, settingsState.selectInspectorTab])
  useEffect(() => { if (!activeAgentTabs.length) setAgentPreviewSelected(true) }, [activeAgentTabs.length])
  const agentTabVisible = view === 'session' && settingsState.inspectorOpen && settingsState.inspectorTab === 'browser' && !agentPreviewSelected && activeAgentTabId !== null
  const pluginScope = activeProject?.primaryFolder && !activeProject.inferred ? activeProject.primaryFolder : undefined
  const pluginSkills = usePluginSkills({ bridge, harness: activeHarness, scope: pluginScope, generation: workspace.workspaceGeneration, initialSkills: bridge ? [] : SAMPLE_SKILLS, reportError })
  useEffect(() => () => { demoTimerRef.current.forEach(window.clearTimeout) }, [])

  const refreshSchedules = useCallback(async () => {
    if (!bridge) return
    const requestId = ++scheduleRequestRef.current
    try {
      const next = await bridge.schedules.list(activeHarness)
      if (scheduleRequestRef.current === requestId) { setSchedules(next); setScheduleError('') }
    } catch (error) {
      if (scheduleRequestRef.current === requestId) setScheduleError(errorMessage(error))
      reportError(error)
    }
  }, [activeHarness, bridge, reportError])
  useEffect(() => {
    if (!bridge) return
    return bridge.schedules.onChanged(() => { void refreshSchedules() })
  }, [bridge, refreshSchedules])
  const refreshHeartbeats = useCallback(async () => {
    if (!bridge) return
    try { setHeartbeats(await bridge.heartbeats.list()) } catch (error) { reportError(error) }
  }, [bridge, reportError])
  useEffect(() => {
    if (!bridge) return
    void refreshHeartbeats()
    // Prime Agent emits this event for both /heartbeat and rlm_heartbeat
    // mutations. The 30s poll remains a recovery path for jobs created by a
    // resident daemon outside this renderer, but normal changes are immediate.
    const unsubscribe = bridge.agent.onEvent(({ event }) => {
      if (event.type === 'heartbeats_changed') void refreshHeartbeats()
    })
    const interval = window.setInterval(() => { void refreshHeartbeats() }, 30_000)
    return () => { unsubscribe(); window.clearInterval(interval) }
  }, [bridge, refreshHeartbeats])
  const patchProjectScripts = useCallback((projectId: string, scripts: NonNullable<ProjectRecord['scripts']>) => {
    setProjects((current) => current.map((project) => project.id === projectId ? { ...project, scripts } : project))
  }, [])
  const finishProjectScriptRun = useCallback((run: ActiveProjectScriptRun, outcome: ProjectScriptRunOutcome) => {
    if (activeProjectScriptRunRef.current?.requestId !== run.requestId) return
    activeProjectScriptRunRef.current = undefined
    setActiveProjectScriptRun(undefined)
    if ('cancelled' in outcome) return
    const message = outcome.exitCode === 0 ? `${run.kind === 'setup' ? 'Setup' : 'Run'} completed.` : `${run.kind === 'setup' ? 'Setup' : 'Run'} exited with code ${outcome.exitCode}.`
    if (run.kind === 'setup' && bridge) {
      void bridge.projects.finishSetup(run.projectId, run.command, outcome.exitCode, run.harness)
        .then((scripts) => {
          if (!scripts) return
          patchProjectScripts(run.projectId, scripts)
          setToast(message)
        })
        .catch(reportError)
      return
    }
    setToast(message)
  }, [bridge, patchProjectScripts, reportError])

  const {
    toggleSidebar, toggleInspector, grantProject,
    selectProject, selectSession, newSession, navigate, renameSession, setSessionArchived, setSessionRemoved,
    addProject, removeProject, togglePinProject, setProjectSortMode, sendPrompt, stopRuntime, installSkill, installExtension, setMcpSupport, connectMcp, setMcpEnabled, mutateCapability,
    createSchedule, updateSchedule, mutateSchedule, manageHeartbeat, openScheduledSession,
    openChanges,
  } = useWorkspaceActions({
    bridge, availableCommands, initialized, projects, sessions, activeProject,
    workspace, settingsState, layout, provider, pluginSkills,
    submissionAdmissionRef, gitRequestRef, demoTimerRef,
    setProjects, setSessions, setGitSnapshot, setView, setPaletteOpen, setToast, setSubmitting,
    refreshSchedules, refreshHeartbeats,
    resetBrowserView: () => setBrowserGeneration((value) => value + 1),
    closeTerminalForSession: (sessionPath) => {
      const removed = terminalSessions.find((terminal) => terminal.sessionPath === sessionPath)
      const projectRun = activeProjectScriptRunRef.current
      if (removed && projectRun?.drawerId === removed.id) finishProjectScriptRun(projectRun, { cancelled: true })
      setTerminalSessions((current) => current.filter((terminal) => terminal.sessionPath !== sessionPath))
    },
    clearSessionAttention, reportError,
  })
  const openInspectorTab = useCallback((tab: InspectorTab) => {
    settingsState.selectInspectorTab(tab)
    if (!inspectorVisible) toggleInspector()
  }, [inspectorVisible, settingsState.selectInspectorTab, toggleInspector])

  // Stable identity for the memoized Inspector: an inline arrow here would
  // defeat React.memo on every App render (the memo contract the re-render
  // containment test pins).
  const handleInspectorTabChange = useCallback((tab: InspectorTab) => {
    if (tab === 'vizshows') openInspectorTab(tab); else settingsState.selectInspectorTab(tab)
  }, [openInspectorTab, settingsState.selectInspectorTab])

  // Stable identity: transcript-link effects install this as the vizshow
  // navigator and the inbox login jump depends on it; a new callback every
  // sidebar toggle would replay those effects.
  const openVizShowsBrowse = useCallback(() => {
    requestVizShowsBrowse()
    openInspectorTab('vizshows')
  }, [openInspectorTab])

  // Clicking a session row previews that session's local build in the right-pane
  // Browser tab — selection never takes over the window. Resolution is
  // best-effort: a session with no build leaves whatever the pane was showing.
  const previewSessionBuild = useCallback((session: SessionRecord) => {
    const requestId = ++sessionPreviewRequestRef.current
    void selectSession(session)
    const api = window.prime?.vizshow
    if (!api?.forSession) return
    void api.forSession(session.filePath).then((result) => {
      if (!result.ok || sessionPreviewRequestRef.current !== requestId) return
      setAgentPreviewSelected(true)
      openInspectorTab('browser')
      setBrowserNavigationRequest((current) => ({ id: (current?.id ?? 0) + 1, url: result.url }))
    }).catch(() => undefined)
  }, [openInspectorTab, selectSession])

  const enterVizFocus = useStableCallback((next: VizFocusState) => {
    // A pending session preview must not overwrite an explicit focus navigation.
    sessionPreviewRequestRef.current += 1
    // Compact layout auto-closes one of two visible panes; close the sidebar first so it
    // cannot steal the inspector the focus frame needs.
    if (layout.compactLayout && settingsState.sidebarOpen) {
      vizFocusSidebarRestoreRef.current = true
      settingsState.setSidebarOpen(false)
    }
    setAgentPreviewSelected(true)
    openInspectorTab('browser')
    setVizFocus(next)
    setBrowserNavigationRequest((current) => ({ id: (current?.id ?? 0) + 1, url: next.url }))
  })

  const enterWebFocus = useCallback((url: string, title = 'Web') => {
    enterVizFocus({ title, source: 'web', url, externalUrl: url })
  }, [enterVizFocus])

  // In-app transcript links take over the window via the focus frame; the Browser
  // pane is also a normal inspector tab for previews. External links still leave
  // the app.
  const openTerminalLink = useCallback((url: string, external: boolean) => {
    if (external) {
      openExternal(url)
      return
    }
    enterWebFocus(url)
  }, [enterWebFocus, openExternal])

  const exitVizFocus = useCallback(() => {
    setVizFocus(null)
    settingsState.selectInspectorTab('vizshows')
    settingsState.setInspectorOpen(true)
    if (!vizFocusSidebarRestoreRef.current) return
    vizFocusSidebarRestoreRef.current = false
    settingsState.setSidebarOpen(true)
  }, [settingsState.selectInspectorTab, settingsState.setInspectorOpen, settingsState.setSidebarOpen])

  const openVizshowBuild = useCallback((buildId: string) => {
    const api = window.prime?.vizshow
    if (!api) return
    void api.url(buildId).then((resolved) => {
      if (!resolved.ok) {
        setToast(resolved.error === 'no_build' ? 'That VizShow build is no longer available.' : 'Could not open this VizShow build.')
        return
      }
      // The shell URL ends at the build directory; the raw artefact is the entry document
      // beside it, so relative assets keep resolving exactly as they were built.
      const entryPath = (resolved.build.entry || 'index.html').replace(/\\/g, '/').split('/').filter(Boolean).map(encodeURIComponent).join('/')
      const url = `${resolved.url.replace(/\/+$/, '')}/${entryPath || 'index.html'}`
      enterVizFocus({ title: resolved.build.prompt?.trim() || resolved.build.id, source: 'local', url, externalUrl: resolved.url })
    }).catch(() => setToast('Could not open this VizShow build.'))
  }, [enterVizFocus, setToast])

  const openVizshowPublished = useCallback((ulid: string, title: string) => {
    const url = `https://vizmaster.app/play/${encodeURIComponent(ulid)}?focus=1`
    enterVizFocus({ title, source: 'hosted', url, externalUrl: url })
  }, [enterVizFocus])

  const openVizshowShared = useCallback((ulid: string, title: string) => {
    const url = `https://vizmaster.app/share/${encodeURIComponent(ulid)}`
    enterVizFocus({ title, source: 'hosted', url, externalUrl: url })
  }, [enterVizFocus])

  const openHostedGallery = useCallback(() => {
    enterWebFocus('https://vizmaster.app/play/', 'VizMaster on the web')
  }, [enterWebFocus])

  const openWebHome = useCallback(() => {
    enterWebFocus(settingsState.settings.browserHome)
  }, [enterWebFocus, settingsState.settings.browserHome])

  const openVizshowBuildExternal = useCallback((buildId: string) => {
    const api = window.prime?.vizshow
    if (!api) return
    void api.url(buildId).then((resolved) => {
      if (resolved.ok) openExternal(resolved.url)
    }).catch(() => undefined)
  }, [openExternal])

  useEffect(() => {
    if (!vizFocus) return
    const offEscape = window.prime?.app.onVizFocusEscape?.(() => exitVizFocus())
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      exitVizFocus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      offEscape?.()
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [exitVizFocus, vizFocus])

  // Registry sync is optional: a preload without the service leaves the index purely local.
  const refreshRegistry = useCallback(() => {
    const api = window.prime?.registry
    if (!api) return Promise.resolve()
    return api.state().then(setRegistryState).catch(() => undefined)
  }, [])
  // Sharing is a separate optional capability on the same preload: a build
  // without the bridge renders local-only and never offers a fake share.
  const vizShareActions = useMemo<VizShowShareActions | null>(() => {
    const api = typeof window === 'undefined' ? undefined : window.prime?.registry
    if (!api
      || typeof api.searchMembers !== 'function'
      || typeof api.share !== 'function'
      || typeof api.unshare !== 'function'
      || typeof api.shares !== 'function'
      || typeof api.setShareAccess !== 'function'
      || typeof api.clearShareAccess !== 'function') return null
    return {
      searchMembers: (query) => api.searchMembers(query),
      share: (showId, grantee) => api.share(showId, grantee),
      unshare: (showId, grantee) => api.unshare(showId, grantee),
      shares: (showId) => api.shares(showId),
      setShareAccess: (showId, access) => api.setShareAccess(showId, access),
      clearShareAccess: (showId) => api.clearShareAccess(showId),
    }
  }, [])
  const syncRegistry = useCallback(async () => {
    const api = window.prime?.registry
    if (!api || registrySyncPending) return
    setRegistrySyncPending(true)
    try {
      const result = await api.sync()
      if (result.state !== undefined) setRegistryState(result.state)
      else await refreshRegistry()
      if (result.status === 'auth_required') setToast('Sign in to share or sync VizShows.')
      else if (result.status === 'error') setToast(result.error ?? 'VizShow sync failed.')
    } catch (error) {
      setToast(`Could not sync VizShows: ${errorMessage(error)}`)
    } finally {
      setRegistrySyncPending(false)
    }
  }, [refreshRegistry, registrySyncPending, setToast])
  // `vizshow://` transcript links and the VizShow chip both hand a resolved loopback URL here.
  const vizshow = useVizshow(activeSession?.filePath)
  // The chip's VizShow button opens the loopback server's ROOT hub, never a build. A port is
  // known once the server has bound; otherwise `url()` binds it lazily and `state()` re-reads
  // the resolved base URL. The fixed fallback only applies when no bridge can answer.
  const openVizShowHub = useCallback(() => {
    const openHub = (baseUrl: string | null): void => {
      const root = `${(baseUrl ?? 'http://127.0.0.1:47361').replace(/\/+$/, '')}/`
      enterWebFocus(root)
    }
    if (vizshow.snapshot?.baseUrl) {
      openHub(vizshow.snapshot.baseUrl)
      return
    }
    const api = window.prime?.vizshow
    if (!api) {
      openHub(null)
      return
    }
    void (async () => {
      // Binding is best-effort: even a failed build resolution leaves the server bound.
      try { await api.url() } catch { /* fall through to a fresh state read */ }
      const snapshot = await api.state().catch(() => null)
      openHub(snapshot?.baseUrl ?? null)
    })()
  }, [enterWebFocus, vizshow.snapshot])
  const currentShowId = useCurrentShow()
  useEffect(() => setVizshowNavigator((url) => openTerminalLink(url, false)), [openTerminalLink])
  // Play-streams delta 1 (login-jump, D5): when the desktop gains its vclaw identity
  // (the operator's 'app login' — the inbox spool appears), the Browser pane jumps to
  // the play surface. TWO LOGINS BY DESIGN: this jump does NOT carry a web session —
  // the pane arrives empty and runs the landing's Authelia sign-in once (D5); the play
  // shell then reads that same-origin session. Fired only on the no-identity → identity
  // transition, once per app run, so a re-derive or spool refresh never re-navigates.
  useEffect(() => {
    const inbox = bridge?.inbox
    if (!inbox?.read || !inbox.onChanged) return
    let hadIdentity = false
    let active = true
    const jumpIfNewIdentity = (snapshot: { spoolPath?: string }) => {
      if (!active) return
      const hasIdentity = Boolean(snapshot.spoolPath)
      if (hasIdentity && !hadIdentity) {
        hadIdentity = true
        openTerminalLink('https://vizmaster.app/play/', false)
      } else if (!hasIdentity) {
        hadIdentity = false
      }
    }
    void inbox.read().then(jumpIfNewIdentity).catch(() => {})
    const unsubscribe = inbox.onChanged(jumpIfNewIdentity)
    return () => { active = false; unsubscribe() }
  }, [bridge, openTerminalLink])
  // Linked/not rides the SAME inbox snapshot the jump effect reads: state
  // 'unavailable' is exactly "no nkey in credentials AND no inbox spool"
  // (inbox-spool classifyState), so there is no second identity probe.
  useEffect(() => {
    const inbox = bridge?.inbox
    if (!inbox?.read || !inbox.onChanged) return
    let active = true
    const apply = (snapshot: { state?: string }) => {
      if (active) setIdentityLinked(snapshot.state !== undefined ? snapshot.state !== 'unavailable' : null)
    }
    void inbox.read().then(apply).catch(() => setIdentityLinked(null))
    const unsubscribe = inbox.onChanged(apply)
    return () => { active = false; unsubscribe() }
  }, [bridge])
  // Every step of the 'Sign up / Sign in' flow lands here while the bridge lives:
  // the sign-in link and the later claim link both open in-pane — pane navigation,
  // never the system browser — and a mid-flow error is the only toast. Terminal
  // outcomes still come back from `connect()` itself.
  //
  // A URL is opened at most ONCE per attempt: the claim step and the resolved
  // `link` outcome carry the same URL, and the approval page carries a bearer
  // proof, so a second navigation must never happen.
  const openedConnectTargetsRef = useRef<Set<string> | null>(null)
  const openConnectTarget = useCallback((url: string) => {
    let opened = openedConnectTargetsRef.current
    if (!opened) {
      opened = new Set<string>()
      openedConnectTargetsRef.current = opened
    }
    if (opened.has(url)) return
    opened.add(url)
    openTerminalLink(url, false)
  }, [openTerminalLink])
  useEffect(() => {
    const identity = bridge?.vclawIdentity
    if (!identity?.onStep) return
    return identity.onStep((step) => {
      const target = connectStepTarget(step)
      if (target !== null) {
        openConnectTarget(target)
        return
      }
      const message = connectStepError(step)
      if (message !== null) setToast(message)
    })
  }, [bridge, openConnectTarget, setToast])
  const handleConnectAgent = useCallback(() => {
    const identity = bridge?.vclawIdentity
    if (!identity || connectAgentBusy) return
    openedConnectTargetsRef.current?.clear()
    setConnectAgentBusy(true)
    void identity.connect().then((outcome) => {
      if (outcome.status === 'link' && outcome.claimUrl) {
        // The bind dance stays in-pane (D5 amendment 2): the approval page is
        // pane navigation, never the system browser.
        openConnectTarget(outcome.claimUrl)
      } else if (outcome.status === 'error' && outcome.code !== 'cancelled') {
        setToast(outcome.message)
      }
      // 'authenticated': the main process refreshed the spool, the push lands,
      // identityLinked flips, and the identity-gain jump effect above takes over.
    }).catch((error: unknown) => {
      reportError(error)
    }).finally(() => {
      setConnectAgentBusy(false)
    })
  }, [bridge, connectAgentBusy, openConnectTarget, setToast, reportError])
  const handleCancelConnect = useCallback(() => {
    // Bounded cancel for the 10-minute sign-in wait: release the UI; the main
    // process returns `code: 'cancelled'` and the button re-enables on settle.
    bridge?.vclawIdentity?.cancel()
  }, [bridge])
  useEffect(() => () => { bridge?.vclawIdentity?.cancel() }, [bridge])
  const handleBrowserNavigationRequest = useCallback((id: number) => {
    setBrowserNavigationRequest((current) => current?.id === id ? undefined : current)
  }, [])
  useEffect(() => {
    const onOpenSettings = bridge?.app.onOpenSettings
    if (!onOpenSettings) return
    return onOpenSettings(() => {
      setSettingsSectionRequest((current) => ({ section: 'general', id: current.id + 1 }))
      navigate('settings')
    })
  }, [bridge, navigate])
  const handleVoiceTaskStarted = useCallback(async (task: VoiceTaskStarted) => {
    if (!bridge) return
    const projectCatalog = task.harness === activeHarness ? projects : await bridge.projects.list(task.harness)
    const project = projectCatalog.find((candidate) => candidate.id === task.projectId && candidate.harness === task.harness)
    if (!project) {
      const error = new Error('The voice task started, but its project is no longer available.')
      reportError(error)
      throw error
    }
    try {
      const [runtime, sessionResolution] = await Promise.all([
        bridge.agent.list().then((items) => items.find((candidate) => candidate.runtimeId === task.runtimeId)),
        waitForVoiceSession(task.sessionFile, task.sessionId, (force) => bridge.sessions.list(project.primaryFolder, true, task.harness, force)),
      ])
      if (!sessionResolution) throw new Error('The voice task started, but its saved session did not appear in the project catalog.')
      const { session, sessions: sessionCatalog } = sessionResolution
      if (task.harness !== activeHarness) await settingsState.updateSettings({ activeHarness: task.harness })
      setProjects(projectCatalog)
      setSessions(sessionCatalog)
      workspace.activateWorkspace(project, session, runtime)
      setView('session')
      setPaletteOpen(false)
      setToast(`Started “${session.title}” in ${project.name} with ${HARNESS_SHORT_NAMES[task.harness]}.`)
    } catch (error) { reportError(error); throw error }
  }, [activeHarness, bridge, projects, reportError, settingsState.updateSettings, workspace.activateWorkspace])
  const addOrReplaceProject = useCallback((project: ProjectRecord) => {
    setProjects((current) => {
      const absorbed = new Set([project.path, project.primaryFolder, ...project.folders])
      const kept = current.filter((item) => item.id === project.id || !absorbed.has(item.path) && !absorbed.has(item.primaryFolder))
      const existing = kept.findIndex((item) => item.id === project.id)
      if (existing < 0) return [...kept, project]
      return kept.map((item, index) => index === existing ? project : item)
    })
  }, [])
  const executeCheckout = useCallback(async (action: CheckoutAction) => {
    if (!bridge || !activeProject) return
    try {
      const result = await bridge.projects.executeCheckout(activeProject.id, action, activeProject.harness)
      if (result.kind === 'refused') throw new Error(result.message)
      if (result.kind !== 'applied') return
      addOrReplaceProject(result.project)
      newSession(result.project)
    } catch (error) { reportError(error); throw error }
  }, [activeProject, addOrReplaceProject, bridge, newSession, reportError])

  const closeTerminal = useCallback((id: string) => {
    const projectRun = activeProjectScriptRunRef.current
    if (projectRun?.drawerId === id) finishProjectScriptRun(projectRun, { cancelled: true })
    terminalDrawerRefs.current.delete(id)
    setTerminalSessions((current) => current.filter((terminal) => terminal.id !== id))
    if (activeTerminalSession?.id === id) setTerminalSelection(undefined)
  }, [activeTerminalSession?.id, finishProjectScriptRun])
  const toggleTerminal = useCallback(async () => {
    if (activeTerminalSession) {
      closeTerminal(activeTerminalSession.id)
      return
    }
    if (!activeProject || !activeCwd) return
    if (activeProject.inferred) {
      try { await grantProject(activeProject) } catch (error) { reportError(error); return }
    }
    setTerminalSessions((current) => {
      const existing = current.find((terminal) => terminal.workspaceKey === terminalSessionKey
        || Boolean(activeTerminalSessionPath && terminal.sessionPath === activeTerminalSessionPath))
      if (existing) return current
      return [...current, { id: crypto.randomUUID(), workspaceKey: terminalSessionKey, cwd: activeCwd, sessionPath: activeTerminalSessionPath }]
    })
  }, [activeCwd, activeProject, activeTerminalSession, activeTerminalSessionPath, closeTerminal, grantProject, reportError, terminalSessionKey])
  useEffect(() => {
    settingsState.setTerminalOpen(terminalOpen)
  }, [settingsState.setTerminalOpen, terminalOpen])
  useEffect(() => {
    if (!activeTerminalSession) { setTerminalSelection(undefined); return }
    setTerminalSessions((current) => current.map((terminal) => {
      if (terminal.id !== activeTerminalSession.id) return terminal
      const sessionPath = activeTerminalSessionPath ?? terminal.sessionPath
      if (terminal.cwd === activeCwd && terminal.sessionPath === sessionPath) return terminal
      return { ...terminal, cwd: activeCwd, sessionPath }
    }))
    setTerminalSelection(terminalDrawerRefs.current.get(activeTerminalSession.id)?.readSelectionContext())
  }, [activeCwd, activeTerminalSession?.id, activeTerminalSessionPath])
  // Stable identities keep the memoized Inspector and Composer from
  // re-rendering at streaming-frame rate; useStableCallback always dispatches
  // to the latest render's closures.
  const inspectorAutomations = useMemo(
    () => activeSession ? schedules.filter((task) => task.harness === activeHarness && task.target.kind === 'session' && task.target.sessionId === activeSession.id) : [],
    [activeHarness, activeSession, schedules],
  )
  const inspectorHeartbeats = useMemo(
    () => activeHarness === 'prime' && activeSession ? heartbeats.filter((heartbeat) => heartbeat.sessionId === activeSession.id || heartbeat.sessionFile === activeSession.filePath) : [],
    [activeHarness, activeSession, heartbeats],
  )
  const openAutomation = useCallback((id: string) => {
    setScheduleFocusId(id)
    setView('scheduled')
  }, [])
  const selectAgentTab = useStableCallback((tabId: string) => { setAgentPreviewSelected(false); agentBrowser.select(tabId) })
  const showBrowserPreview = useCallback(() => setAgentPreviewSelected(true), [])
  const previewContext = useStableCallback((webContentsId: number | null, sessionFile: string | null) => {
    if (bridge) void bridge.browser.setPreviewContext(webContentsId, sessionFile).catch(() => undefined)
  })
  const navigateAgentTab = useStableCallback((tabId: string, action: 'back' | 'forward' | 'reload') => {
    if (bridge) void bridge.browser.navigateTab(tabId, action).catch(reportError)
  })
  const grantActiveProject = useStableCallback(() => activeProject ? grantProject(activeProject).then(() => undefined).catch(reportError) : undefined)
  const getTerminalContext = useStableCallback(() => activeTerminalSession ? terminalDrawerRefs.current.get(activeTerminalSession.id)?.readSelectionContext() : undefined)
  const removeQueuedMessage = useStableCallback((message: QueuedPrompt) => workspace.removeQueuedPrompt(message.id))
  const clearTerminalSelection = useStableCallback(() => {
    if (activeTerminalSession) terminalDrawerRefs.current.get(activeTerminalSession.id)?.clearSelection()
  })
  const startProjectScript = useCallback(async (kind: ProjectScriptKind) => {
    if (!bridge || !activeProject || !activeCwd) throw new Error('Project scripts are available in the desktop app for an active project.')
    if (activeProjectScriptRunRef.current || projectScriptStartingRef.current) throw new ProjectScriptBusyError()
    projectScriptStartingRef.current = true
    try {
      const project = activeProject.inferred ? await grantProject(activeProject) : activeProject
      const command = project.scripts?.[kind]?.trim() ?? ''
      if (!command) throw new Error(`Configure a ${kind} command first.`)
      if (kind === 'setup') {
        const scripts = await bridge.projects.markSetupStarted(project.id, command, project.harness)
        patchProjectScripts(project.id, scripts)
      }
      const run: ActiveProjectScriptRun = { requestId: crypto.randomUUID(), projectId: project.id, harness: project.harness, kind, command, ownsDrawer: false }
      const existing = terminalSessions.find((terminal) => terminal.workspaceKey === terminalSessionKey
        || Boolean(activeTerminalSessionPath && terminal.sessionPath === activeTerminalSessionPath))
      if (existing) {
        const pending = { ...run, drawerId: existing.id, ownsDrawer: false }
        activeProjectScriptRunRef.current = pending
        setActiveProjectScriptRun(pending)
      } else {
        const drawerId = crypto.randomUUID()
        const tabId = crypto.randomUUID()
        const started = { ...run, drawerId, tabId, ownsDrawer: true }
        activeProjectScriptRunRef.current = started
        setActiveProjectScriptRun(started)
        setTerminalSessions((current) => [...current, {
          id: drawerId,
          workspaceKey: terminalSessionKey,
          cwd: activeCwd,
          sessionPath: activeTerminalSessionPath,
          initialCommand: {
            id: tabId,
            command,
            label: kind === 'setup' ? 'Setup' : 'Run',
            onExit: (exitCode) => finishProjectScriptRun(started, exitCode === undefined ? { cancelled: true } : { exitCode }),
          },
        }])
      }
    } finally {
      projectScriptStartingRef.current = false
    }
  }, [activeCwd, activeProject, activeTerminalSessionPath, bridge, finishProjectScriptRun, grantProject, patchProjectScripts, terminalSessionKey, terminalSessions])
  const saveProjectScripts = useCallback(async (scripts: { setup: string; run: string }) => {
    if (!bridge || !activeProject) throw new Error('Select a project first.')
    const project = activeProject.inferred ? await grantProject(activeProject) : activeProject
    const updated = await bridge.projects.updateScripts(project.id, scripts, project.harness)
    patchProjectScripts(project.id, updated)
  }, [activeProject, bridge, grantProject, patchProjectScripts])
  const stopProjectScript = useCallback(() => {
    const run = activeProjectScriptRunRef.current
    if (!run) return
    finishProjectScriptRun(run, { cancelled: true })
    if (!run.drawerId || !run.tabId) return
    const drawer = terminalDrawerRefs.current.get(run.drawerId)
    if (drawer) drawer.stopCommand(run.tabId)
    else setTerminalSessions((current) => current.filter((terminal) => terminal.id !== run.drawerId))
  }, [finishProjectScriptRun])
  useEffect(() => {
    if (view === 'session') return
    const run = activeProjectScriptRunRef.current
    if (!run) return
    finishProjectScriptRun(run, { cancelled: true })
    if (!run.drawerId) return
    const drawer = terminalDrawerRefs.current.get(run.drawerId)
    if (!run.ownsDrawer && drawer && run.tabId) drawer.stopCommand(run.tabId)
    if (run.ownsDrawer) setTerminalSessions((current) => current.filter((terminal) => terminal.id !== run.drawerId))
  }, [finishProjectScriptRun, view])
  useEffect(() => {
    const run = activeProjectScriptRun
    if (!run || run.tabId || !run.drawerId) return
    const drawer = terminalDrawerRefs.current.get(run.drawerId)
    if (!drawer) return
    try {
      const tabId = drawer.runCommand(run.command, run.kind === 'setup' ? 'Setup' : 'Run', (exitCode) => finishProjectScriptRun(run, exitCode === undefined ? { cancelled: true } : { exitCode }))
      const started = { ...run, tabId }
      activeProjectScriptRunRef.current = started
      setActiveProjectScriptRun(started)
    } catch (error) {
      finishProjectScriptRun(run, { cancelled: true })
      reportError(error)
    }
  }, [activeProjectScriptRun, finishProjectScriptRun, reportError, terminalDrawerRevision])
  useEffect(() => {
    const scripts = activeProject?.scripts
    if (!activeProject || !scripts || !setupNeedsRun(scripts) || activeProjectScriptRunRef.current) return
    void startProjectScript('setup').catch((error: unknown) => {
      if (!(error instanceof ProjectScriptBusyError)) reportError(error)
    })
  }, [activeProject?.id, activeProject?.scripts, activeProjectScriptRun, reportError, startProjectScript])
  const sidebarActions = useSidebarActions({
    onSelectProject: selectProject,
    onSelectSession: previewSessionBuild,
    onNavigate: navigate,
    onNewSession: newSession,
    onAddProject: () => { void addProject() },
    onRemoveProject: (project) => { void removeProject(project) },
    onSetProjectSortMode: setProjectSortMode,
    onTogglePinProject: (project) => { void togglePinProject(project) },
    onClose: toggleSidebar,
    onOpenPalette: () => setPaletteOpen(true),
    onRenameSession: renameSession,
    onArchiveSession: (session) => setSessionArchived(session, true),
    onDeleteSession: (session) => setSessionRemoved(session, true),
  })

  const onAppKeyDown = useStableCallback(createAppKeydownHandler({
    'open-palette': () => setPaletteOpen(true),
    'new-session': () => newSession(),
    'open-browser': () => openWebHome(),
    'toggle-sidebar': () => toggleSidebar(),
    'toggle-terminal': () => { void toggleTerminal() },
    'open-settings': () => navigate('settings'),
    'close-palette': () => setPaletteOpen(false),
    'close-settings': () => navigate('session'),
  }, document, view === 'settings'))

  useEffect(() => {
    window.addEventListener('keydown', onAppKeyDown)
    return () => window.removeEventListener('keydown', onAppKeyDown)
  }, [onAppKeyDown])

  const harnessQueuedMessageCount = activeHarness === 'omp'
    ? workspace.runtime?.sessionActions?.queuedCount ?? 0
    : 0
  const busy = Boolean(
    workspace.runtime?.isStreaming
    || workspace.runtime?.isCompacting
    || harnessQueuedMessageCount > 0
    || workspace.messages.some((message) => message.streaming),
  )
  const externalSessionRunning = Boolean(activeSession?.status === 'running' && workspace.runtime?.sessionFile !== activeSession.filePath)
  const queuedMessages = useMemo<QueuedPrompt[]>(
    () => workspace.pendingQueuedPrompts.filter((pending) => pending.intent === 'queue'),
    [workspace.pendingQueuedPrompts],
  )
  const toggleVoice = useCallback(() => {
    const nextOpen = !voiceOrbOpen
    setFocusPetVoiceControl(nextOpen)
    setRestorePetVoiceFocus(false)
    setVoiceOrbOpen(nextOpen)
  }, [voiceOrbOpen])
  useEffect(() => {
    if (!bridge || busy || externalSessionRunning || submitting || queuedFlushRef.current || queuedMessages.length === 0) return
    const next = queuedMessages[0]
    if (next.flushAttemptFailed) return
    queuedFlushRef.current = true
    void sendPrompt(next.text, [], 'queue', next.id)
      .finally(() => { queuedFlushRef.current = false })
  }, [bridge, busy, externalSessionRunning, queuedMessages, sendPrompt, submitting])

  const vizshowBuilds = vizshow.snapshot?.builds ?? EMPTY_BUILDS

  // Stable identity across App re-renders (sidebar toggles, transcript ticks):
  // the Inspector is React.memo'd and this whole payload is one prop. Built
  // from useCallback'd actions plus state that legitimately changes it.
  // newSession is a plain function from useWorkspaceActions, so it rides a ref.
  const newSessionRef = useRef(newSession)
  newSessionRef.current = newSession
  const inspectorVizShows = useMemo(() => ({
    builds: vizshowBuilds,
    trash: vizshow.snapshot?.trash ?? EMPTY_BUILDS,
    registry: registryState,
    syncPending: registrySyncPending,
    shared: registryState?.shared,
    sharedAuth: registryState?.sharedAuth,
    shareActions: vizShareActions,
    canManageAccess: registryState?.canManageAccess === true,
    onOpen: openVizshowBuild,
    onOpenPublished: openVizshowPublished,
    onOpenShared: openVizshowShared,
    onOpenExternal: openVizshowBuildExternal,
    onSync: syncRegistry,
    onCreate: () => newSessionRef.current(),
    onOpenWeb: openWebHome,
    onOpenLocalApp: openVizShowHub,
    onOpenHosted: openHostedGallery,
  }), [vizshowBuilds, vizshow.snapshot?.trash, registryState, registrySyncPending, vizShareActions, openVizshowBuild, openVizshowPublished, openVizshowShared, openVizshowBuildExternal, syncRegistry, openWebHome, openVizShowHub, openHostedGallery])
  // Fetch links/eligibility when the shelf tab opens and whenever the build list gains or loses a row.
  useEffect(() => {
    if (settingsState.inspectorTab !== 'vizshows') return
    void refreshRegistry()
  }, [settingsState.inspectorTab, refreshRegistry, vizshowBuilds.length])
  const page = view === 'projects' ? <ProjectsPage projects={projects} sortMode={settingsState.settings.projectSortMode} onAdd={() => void addProject()} onOpen={selectProject} onRemove={(project) => void removeProject(project)} onTogglePin={(project) => void togglePinProject(project)} />
    : view === 'activity' ? <ActivityPage sessions={sessions} projects={projects} clearedActivity={clearedActivity} onOpen={selectSession} onClear={clearActivity} />
    : view === 'scheduled' ? <ScheduledPage harness={activeHarness} schedules={schedules} nativeHeartbeats={activeHarness === 'prime' ? heartbeats : []} projects={projects} sessions={sessions} models={provider.catalog?.models ?? EMPTY_MODELS} lastSelectedModel={provider.model} error={scheduleError} initialProjectId={activeProject?.id} initialSessionId={activeSession?.id} selectedScheduleId={scheduleFocusId} onCreate={createSchedule} onUpdate={updateSchedule} onPause={(id: string) => mutateSchedule(() => bridge!.schedules.pause(id))} onResume={(id: string) => mutateSchedule(() => bridge!.schedules.resume(id))} onDelete={(id: string) => mutateSchedule(() => bridge!.schedules.delete(id))} onRunNow={(id: string) => mutateSchedule(() => bridge!.schedules.runNow(id))} onPreview={async (timing: ScheduleTiming) => bridge ? bridge.schedules.preview(timing, 3) : { timing, occurrences: [] }} onOpenSession={openScheduledSession} onManageHeartbeat={manageHeartbeat} />
    : view === 'plugins' ? <PluginsPage harness={activeHarness} skills={pluginSkills.skills} warnings={pluginSkills.warnings} loading={pluginSkills.loading} activeProjectPath={activeProject?.primaryFolder} askUserEnabled={settingsState.settings.askUserEnabled} onSetAskUserEnabled={(enabled) => settingsState.updateSettings({ askUserEnabled: enabled })} browserEnabled={settingsState.settings.browserEnabled} onSetBrowserEnabled={(enabled) => settingsState.updateSettings({ browserEnabled: enabled })} computerUseEnabled={settingsState.settings.computerUseEnabled} onSetComputerUseEnabled={(enabled) => settingsState.updateSettings({ computerUseEnabled: enabled })} onOpenExternal={openExternal} onRefresh={pluginSkills.refresh} onInstall={installSkill} onInstallExtension={installExtension} onSetMcpSupport={setMcpSupport} onConnectMcp={connectMcp} onSetMcpEnabled={setMcpEnabled} onMutateCapability={mutateCapability} />
    : view === 'settings' ? <SettingsPage initialSection={settingsSectionRequest.section} initialSectionRequestId={settingsSectionRequest.id} settings={settingsState.settings} meta={meta} providerCatalog={provider.catalog} voice={bridge?.voice ?? null} pets={bridge?.pets ?? null} onClose={() => navigate('session')} onUpdate={settingsState.updateSettings} onRefreshHarnesses={refreshDetectedHarnesses} onRefreshProviders={() => provider.refresh(true)} onSaveProviderApiKey={provider.saveApiKey} onLogoutProvider={provider.logout} onSetProviderEnabled={provider.setEnabled} onSetAllProvidersEnabled={provider.setAllEnabled} onSetAllProvidersDisabled={provider.setAllDisabled} onSetModelEnabled={provider.setModelEnabled} onStartProviderOAuth={provider.startOAuth} providerSetup={bridge?.providerSetup} onResetBrowser={async () => {
        if (!bridge) throw new Error('Browser data can only be cleared in the desktop app.')
        if (!await bridge.settings.resetBrowserData()) { const error = new Error('VizMaster could not clear all browser data. Close active downloads and try again.'); reportError(error); throw error }
        setBrowserGeneration((value) => value + 1)
      }} onOpenDocs={(providerId) => openExternal(PROVIDER_SUBSCRIBE_URLS[providerId ?? ''] ?? HARNESS_PROVIDER_DOCS[activeHarness])} /> : null

  const vizFocusActive = vizFocus !== null
  const inspectorPane = inspectorVisible ? <>
    <ResizeHandle orientation="vertical" label="Resize inspector" value={layout.inspectorWidth} min={INSPECTOR_MIN} max={layout.inspectorMax} defaultValue={INSPECTOR_DEFAULT} onChange={layout.setInspectorWidth} />
    <Suspense fallback={<LoadingPanel label="inspector" />}><Inspector key={`inspector-${browserGeneration}`} appThemeMode={titleBarThemeOf(settingsState.settings.theme, window.matchMedia('(prefers-color-scheme: dark)').matches)} activeTab={settingsState.inspectorTab} onTabChange={handleInspectorTabChange} vclawChannel={vclawChannel} onClose={toggleInspector} agentName={HARNESS_AGENT_NAMES[activeHarness]} shortName={HARNESS_SHORT_NAMES[activeHarness]} project={activeProject} cwd={activeCwd} runtime={workspace.runtime} messages={settingsState.inspectorTab === 'summary' ? workspace.messages : EMPTY_MESSAGES} git={git} automations={inspectorAutomations} heartbeats={inspectorHeartbeats} onOpenAutomation={openAutomation} browserHome={settingsState.settings.browserHome} browserNavigationRequest={browserNavigationRequest} onBrowserNavigationRequestHandled={handleBrowserNavigationRequest} browserAnnotations={browserAnnotations} agentBrowserTabs={activeAgentTabs} activeAgentTabId={activeAgentTabId} agentPreviewSelected={agentPreviewSelected} onSelectAgentTab={selectAgentTab} onCloseAgentTab={agentBrowser.close} onShowBrowserPreview={showBrowserPreview} onAgentSlotRect={setAgentSlotRect} agentSessionKey={activeRuntimeSessionFile ?? activeSessionFilePath} onPreviewContext={previewContext} previewPointerEvent={agentBrowser.pointerEvent?.tabId === 'preview' ? agentBrowser.pointerEvent : null} onNavigateAgentTab={navigateAgentTab} onRefreshGit={refreshGit} onOpenExternal={openExternal} onRevealPath={revealInFileManager} onGrantProject={grantActiveProject} shareShowId={currentShowId} vizShows={inspectorVizShows} overlay={layout.compactLayout} platform={platform} /></Suspense>
    <button type="button" className="panel-scrim panel-scrim--inspector" aria-label="Close inspector" onClick={toggleInspector} />
  </> : null

  return <I18nProvider preference={settingsState.settings.locale}><div className="app-shell" aria-busy={!initialized} data-platform={platform} data-ready={initialized ? 'true' : 'false'}>
    {sidebarVisible && initialized && !vizFocusActive ? <Sidebar projects={projects} sessions={sessions} clearedAttention={clearedAttention} manualUpdate={manualUpdate} activeProjectId={activeProject?.id} activeSessionId={workspace.activeSessionId} activeView={view} activeHarness={activeHarness} harnesses={meta?.harnesses ?? null} onGetLatest={openLatestVizApp} onSelectHarness={selectHarness} projectSortMode={settingsState.settings.projectSortMode} {...sidebarActions} overlay={layout.compactLayout} platform={platform} /> : null}
    {sidebarVisible && initialized && !vizFocusActive ? <button type="button" className="panel-scrim panel-scrim--sidebar" aria-label="Close sidebar" onClick={toggleSidebar} /> : null}
    <div className="workbench" inert={!vizFocusActive && layout.compactLayout && sidebarVisible ? true : undefined}>
      {vizFocusActive ? null : <TitleToolbar project={view === 'session' ? activeProject : undefined} gitBranch={git.branch} view={view} productName={HARNESS_PRODUCT_NAMES[activeHarness]} sidebarOpen={sidebarVisible} inspectorOpen={inspectorVisible} terminalOpen={terminalOpen} voiceOpen={voiceOrbOpen} activeProjectScriptKind={activeProjectScriptKind(activeProjectScriptRun, activeProject?.id)} theme={settingsState.settings.theme} onSetTheme={(theme) => { void settingsState.updateSettings({ theme }) }} identityLinked={identityLinked} connectAgentBusy={connectAgentBusy} onConnectAgent={handleConnectAgent} onCancelConnectAgent={handleCancelConnect} onRunProjectScript={startProjectScript} onStopProjectScript={stopProjectScript} onSaveProjectScripts={saveProjectScripts} onToggleSidebar={toggleSidebar} onToggleInspector={toggleInspector} onToggleTerminal={toggleTerminal} onToggleVoice={toggleVoice} onOpenBrowser={openWebHome} platform={platform} />}
      <div className="workbench__content">{view === 'session' ? <div ref={layout.workspaceRowRef} className={`session-workspace${vizFocusActive ? ' is-viz-focus' : ''}`} style={{ '--inspector-width': `${layout.inspectorWidth}px`, '--terminal-height': `${layout.terminalHeight}px` } as CSSProperties}>
        <div ref={layout.sessionWorkspaceRef} className="conversation-column">
          <main className="conversation-pane">
            <Suspense fallback={<LoadingPanel label="conversation" />}><Transcript key={workspace.activeSessionId ?? 'new-session'} messages={workspace.messages} git={git} harness={activeHarness} loading={workspace.loadingSession} active={busy || activeSession?.status === 'running'} showReasoning={settingsState.settings.showReasoningSummaries} showTools={settingsState.settings.showToolCalls} onOpenChanges={openChanges} onSuggestion={(prompt) => { void sendPrompt(prompt).catch(() => undefined) }} suggestionsDisabled={!activeProject || workspace.loadingSession || submitting} showPinnedChanges={Boolean(git.files.length && settingsState.settings.showFileChangesPopup)} bottomDockHasChanges={false} queuedMessageCount={queuedMessages.length + harnessQueuedMessageCount} onOpenSessionReference={(sessionId, harness) => { const session = sessions.find((candidate) => candidate.id === sessionId && candidate.harness === harness && !candidate.archived && candidate.depth === 0); if (session) void selectSession(session); else setToast('That referenced session is archived or no longer available.') }} /></Suspense>
            <div className="conversation-bottom-dock">
              <VizshowChip onOpenVizShow={openVizShowsBrowse} onOpenPeople={() => openInspectorTab('people')} />
              <Composer key={workspace.activeSessionId ? `${activeProject?.id ?? 'no-project'}:${workspace.activeSessionId}` : `${activeProject?.id ?? 'no-project'}:new:${workspace.workspaceGeneration}`} draftKey={workspace.activeSessionId ? `${activeProject?.id ?? 'no-project'}:${workspace.activeSessionId}` : `${activeProject?.id ?? 'no-project'}:new`} busy={busy} submitting={submitting} loading={workspace.loadingSession} disabled={!activeProject} messageEnterAction={settingsState.settings.messageEnterAction} voice={bridge?.voice} transcriptionProvider={settingsState.settings.voiceTranscriptionProvider} model={provider.model} effort={provider.effort} modelsByProvider={provider.modelsByProvider} providers={provider.catalog?.providers ?? EMPTY_PROVIDERS} reasoningLevels={provider.reasoningLevels} fast={provider.fast} fastSupported={provider.selectedModel?.fastModeSupported ?? false} fastAvailable={workspace.runtime?.fastModeAvailable !== false} checkoutCatalog={checkoutCatalog} checkoutLabel={git.branch ?? activeProject?.gitBranch ?? activeProject?.name} checkoutsLoading={checkoutsLoading} onExecuteCheckout={bridge && activeProject && !activeProject.inferred && checkoutCatalog ? executeCheckout : undefined} agentName={HARNESS_AGENT_NAMES[activeHarness]} shortName={HARNESS_SHORT_NAMES[activeHarness]} harness={activeHarness} imageInputSupported={Boolean(provider.selectedModel?.input.includes('image'))} contextUsage={workspace.runtime?.contextUsage} sessionUsage={workspace.runtime?.sessionUsage} executingModel={workspace.runtime?.executingModel} skills={pluginSkills.skills} sessions={mentionableSessions} annotations={browserAnnotations.annotations} terminalSelection={terminalSelection} getTerminalContext={getTerminalContext} queuedMessages={queuedMessages} harnessQueuedMessageCount={harnessQueuedMessageCount} onDeleteQueuedMessage={removeQueuedMessage} onEditQueuedMessage={removeQueuedMessage} sendSignal={browserAnnotations.sendSignal} onModelChange={provider.changeModel} onEffortChange={provider.changeEffort} onFastChange={provider.changeFast} onSend={sendPrompt} onStop={stopRuntime} onRemoveAnnotation={browserAnnotations.remove} onClearAnnotations={browserAnnotations.clear} onClearTerminalSelection={clearTerminalSelection} extensionWidgets={extension.extensionWidgets} extensionNotices={extension.extensionNotices} availableCommands={availableCommands} />
            </div>
          </main>
          {terminalSessions.map((terminal) => <Suspense key={terminal.id} fallback={terminal.id === activeTerminalSession?.id ? <TerminalLoadingPanel /> : null}><TerminalDrawer ref={(handle) => { if (handle) terminalDrawerRefs.current.set(terminal.id, handle); else terminalDrawerRefs.current.delete(terminal.id) }} visible={terminal.id === activeTerminalSession?.id} cwd={terminal.cwd} sessionPath={terminal.sessionPath} shell={settingsState.settings.terminalShell} initialCommand={terminal.initialCommand} height={layout.terminalHeight} minHeight={TERMINAL_MIN} maxHeight={layout.terminalMax} defaultHeight={TERMINAL_DEFAULT} onHeightChange={layout.setTerminalHeight} onClose={() => closeTerminal(terminal.id)} onError={reportError} onInitialCommandConsumed={() => setTerminalSessions((current) => current.map((item) => item.id === terminal.id ? { ...item, initialCommand: undefined } : item))} onOpenLink={openTerminalLink} onReady={() => setTerminalDrawerRevision((revision) => revision + 1)} onSelectionChange={(selection) => { if (terminal.id === activeTerminalSession?.id) setTerminalSelection(selection) }} /></Suspense>)}
        </div>
          {inspectorPane}
        {vizFocusActive && vizFocus ? <div className="viz-focus-bar" role="region" aria-label="VizShow focus">
          <button type="button" className="viz-focus-bar__back" aria-label="Back to VizShows (Esc)" title="Back to VizShows (Esc)" onClick={exitVizFocus}><ArrowLeft size={14} /> Back/Esc</button>
          <strong title={vizFocus.title}>{vizFocus.title}</strong>
          <span className={`viz-focus-bar__badge viz-focus-bar__badge--${vizFocus.source}`}>{vizFocus.source === 'local' ? 'Local' : vizFocus.source === 'hosted' ? 'Hosted' : 'Web'}</span>
          <button type="button" className="viz-focus-bar__external" onClick={() => openExternal(vizFocus.externalUrl)}><ExternalLink size={12} /> Open external</button>
        </div> : null}
      </div> : <Suspense fallback={<LoadingPanel label={view} />}>{page}</Suspense>}</div>
    </div>
    {voiceOrbOpen && bridge ? <Suspense fallback={null}><VoiceOrb voice={bridge.voice} harness={activeHarness} onClose={() => { setFocusPetVoiceControl(false); setVoiceOrbOpen(false); setRestorePetVoiceFocus(settingsState.settings.petEnabled) }} onTaskStarted={handleVoiceTaskStarted} pet={{ pets: bridge.pets, petId: settingsState.settings.petId, petSize: settingsState.settings.petSize, agentBusy: busy, reduceMotion: settingsState.settings.reduceMotion }} focusPetControl={focusPetVoiceControl} onPetControlFocused={() => setFocusPetVoiceControl(false)} /></Suspense> : null}
    {settingsState.settings.petEnabled && bridge && !voiceOrbOpen ? <Suspense fallback={null}><DesktopPet pets={bridge.pets} petId={settingsState.settings.petId} petSize={settingsState.settings.petSize} agentBusy={busy} voiceActive={false} reduceMotion={settingsState.settings.reduceMotion} focusVoiceControl={restorePetVoiceFocus} onVoiceControlFocused={() => setRestorePetVoiceFocus(false)} onDismiss={() => { setRestorePetVoiceFocus(false); void settingsState.updateSettings({ petEnabled: false }) }} onOpenVoice={() => { setRestorePetVoiceFocus(false); setFocusPetVoiceControl(true); setVoiceOrbOpen(true) }} /></Suspense> : null}
    {paletteOpen ? <Suspense fallback={null}><CommandPalette open onClose={() => setPaletteOpen(false)} onNavigate={navigate} onNewSession={newSession} onToggleSidebar={toggleSidebar} onToggleTerminal={toggleTerminal} onOpenBrowser={openWebHome} platform={platform} onVclawCommand={(command) => { if (!activeProject || workspace.loadingSession) return; void sendPrompt(command).catch(() => undefined) }} availableCommands={availableCommands} /></Suspense> : null}
    {extension.extensionUi ? <Suspense fallback={<LoadingPanel label="request" />}><ExtensionUiModal request={extension.extensionUi.request} onRespond={(response) => void extension.respondToExtensionUi(response)} platform={platform} /></Suspense> : null}
    {provider.authEvent ? <Suspense fallback={<LoadingPanel label="provider login" />}><ProviderAuthModal event={provider.authEvent} onOpen={openExternal} onRespond={provider.respondOAuth} onCancel={provider.cancelOAuth} /></Suspense> : null}
    {meta && !detectedHarnesses.length && !noHarnessPromptDismissed ? (
      <NoHarnessPrompt
        onClose={() => setNoHarnessPromptDismissed(true)}
        onOpenHarnessSettings={() => {
          setNoHarnessPromptDismissed(true)
          setSettingsSectionRequest((current) => ({ section: 'agent', id: current.id + 1 }))
          setView('settings')
        }}
      />
    ) : null}
    {toast ? <div className="toast" role="status">{toast}<button type="button" aria-label="Dismiss" onClick={() => setToast(null)}>×</button></div> : null}
    {bridge ? <AgentBrowserLayer tabs={agentBrowser.tabs} visibleTabId={agentTabVisible ? activeAgentTabId : null} rect={agentTabVisible ? agentSlotRect : null} pointerEvent={agentBrowser.pointerEvent} onAttach={agentBrowser.attach} /> : null}
  </div></I18nProvider>
}
