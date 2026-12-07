import { memo } from 'react'
import { Layers, PanelRightClose, Terminal, Users } from 'lucide-react'
import type { BrowserAnnotationsApi } from '@/hooks/useBrowserAnnotations'
import type { StampedPointerEvent } from '@/hooks/useAgentBrowserTabs'
import type { AgentBrowserTabRecord, AutomationScheduleRecord, GitStatus, InspectorTab, NativeHeartbeatRecord, ProjectRecord, RuntimeInfo, TranscriptMessage } from '@/types/api'
import type { VclawChannelEntry } from '@/lib/vclaw-channel'
import type { AgentSlotRect } from './AgentBrowserLayer'
import { BrowserPanel } from './inspector/BrowserPanel'
import { ChangesPanel } from './inspector/ChangesPanel'
import { FilesPanel } from './inspector/FilesPanel'
import { PeoplePanel, useFabricRosterCount } from './inspector/PeoplePanel'
import { PresenceChip } from './inspector/PresenceChip'
import { SummaryPanel } from './inspector/SummaryPanel'
import { VclawPanel } from './inspector/VclawPanel'
import { VizShowsIndex, type VizShowsIndexProps } from './VizShowsIndex'
import { IconButton, useFocusTrap } from './ui'

export interface InspectorProps {
  platform?: NodeJS.Platform
  /** The desktop's resolved theme family, passed down to the embedded pane. */
  appThemeMode?: 'light' | 'dark'
  activeTab: InspectorTab
  onTabChange(tab: InspectorTab): void
  /** The VClaw tab's own OMP channel: entries, busy state, and its run entry point. */
  vclawChannel: { entries: VclawChannelEntry[]; busy: boolean; disabledReason?: string; run(command: string): void }
  onClose(): void
  /** Active harness agent name ("Prime Agent" / "OMP"). */
  agentName?: string
  /** Short harness name for working copy ("Prime" / "OMP"). */
  shortName?: string
  project?: ProjectRecord
  cwd?: string
  runtime?: RuntimeInfo | null
  messages: TranscriptMessage[]
  git: GitStatus
  automations: AutomationScheduleRecord[]
  heartbeats: NativeHeartbeatRecord[]
  onOpenAutomation(id: string): void
  browserHome: string
  browserNavigationRequest?: { id: number; url: string }
  onBrowserNavigationRequestHandled?(id: number): void
  browserAnnotations: BrowserAnnotationsApi
  agentBrowserTabs: AgentBrowserTabRecord[]
  activeAgentTabId: string | null
  agentPreviewSelected: boolean
  onSelectAgentTab(tabId: string): void
  onCloseAgentTab(tabId: string): void
  onShowBrowserPreview(): void
  onAgentSlotRect(rect: AgentSlotRect | null): void
  agentSessionKey?: string
  onPreviewContext(webContentsId: number | null, sessionFile: string | null): void
  previewPointerEvent: StampedPointerEvent | null
  onNavigateAgentTab(tabId: string, action: 'back' | 'forward' | 'reload'): void
  onRefreshGit(): Promise<void> | void
  onOpenExternal(url: string): void
  onRevealPath(path: string): void
  onGrantProject(): Promise<void> | void
  /** Current composed show id, for the People tab's Share Show intent. */
  shareShowId?: string | null
  /** Shelf data for the VizShows tab. */
  vizShows?: VizShowsIndexProps
  overlay?: boolean
}

// vizmaster posture (operator 2026-11-05): People first, then VizShows, VClaw,
// Files, Summary. The Changes tab is hidden — the transcript still surfaces file
// changes through the changes popup and git rows, and 'changes' remains a valid
// stored defaultInspectorTab value so old state files keep parsing (it falls back
// to the first tab when selected). The Browser tab is hidden from the strip:
// session selection previews a local build there, and Canvas/focus and agent
// previews still select it programmatically, so its body stays mounted below.
// VClaw occupies the slot Browser used to hold in the strip.
const tabs: Array<{ id: InspectorTab; label: string; icon?: typeof Users }> = [{ id: 'people', label: 'People', icon: Users }, { id: 'vizshows', label: 'VizShows', icon: Layers }, { id: 'vclaw', label: 'VClaw', icon: Terminal }, { id: 'files', label: 'Files' }, { id: 'summary', label: 'Summary' }]

/** Memoized so streaming transcript updates (which this component only consumes in the Summary and VClaw tabs) do not re-render the inspector shell. */
export const Inspector = memo(function Inspector({ activeTab, onTabChange, vclawChannel, onClose, agentName, shortName, project, cwd, runtime, messages, git, automations, heartbeats, onOpenAutomation, browserHome, browserNavigationRequest, onBrowserNavigationRequestHandled, browserAnnotations, agentBrowserTabs, activeAgentTabId, agentPreviewSelected, onSelectAgentTab, onCloseAgentTab, onShowBrowserPreview, onAgentSlotRect, agentSessionKey, onPreviewContext, previewPointerEvent, onNavigateAgentTab, onRefreshGit, onOpenExternal, onRevealPath, onGrantProject, shareShowId, vizShows, overlay = false, platform = 'darwin', appThemeMode = 'light' }: InspectorProps) {
  const inspectorRef = useFocusTrap<HTMLElement>(overlay, onClose)
  const rosterCount = useFabricRosterCount()
  // Legacy stored state: 'inbox' was absorbed into 'people'. Normalize once, here,
  // so every aria/panel/body decision below sees the same tab.
  const resolvedTab: InspectorTab = activeTab === 'inbox' ? 'people' : activeTab
  const moveTab = (current: number, key: string) => {
    let next = current
    if (key === 'ArrowRight') next = (current + 1) % tabs.length
    else if (key === 'ArrowLeft') next = (current - 1 + tabs.length) % tabs.length
    else if (key === 'Home') next = 0
    else if (key === 'End') next = tabs.length - 1
    else return
    const tab = tabs[next]
    onTabChange(tab.id)
    requestAnimationFrame(() => document.getElementById(`inspector-tab-${tab.id}`)?.focus())
  }
  return <aside ref={inspectorRef} className="inspector" aria-label="Session inspector" tabIndex={overlay ? -1 : undefined}>
    <div className="inspector__tabs" role="tablist" aria-label="Inspector views">
      {tabs.map((tab, index) => <button id={`inspector-tab-${tab.id}`} type="button" role="tab" aria-selected={resolvedTab === tab.id} aria-controls={`inspector-panel-${tab.id}`} tabIndex={resolvedTab === tab.id ? 0 : -1} className={resolvedTab === tab.id ? 'is-active' : ''} key={tab.id} onKeyDown={(event) => { if (['ArrowRight','ArrowLeft','Home','End'].includes(event.key)) { event.preventDefault(); moveTab(index, event.key) } }} onClick={() => onTabChange(tab.id)}>{tab.icon !== undefined ? <tab.icon size={13} strokeWidth={1.75}/> : null}{tab.label}{tab.id === 'changes' && git.files.length ? <span>{git.files.length}</span> : null}{tab.id === 'people' && rosterCount > 0 ? <span>{rosterCount}</span> : null}</button>)}
      <span className="inspector__tab-spacer"/>
      <PresenceChip className="inspector__presence"/>
      <IconButton label="Close inspector" onClick={onClose}><PanelRightClose size={15}/></IconButton>
    </div>
    <div id={`inspector-panel-${resolvedTab}`} className="inspector__body" role="tabpanel" aria-labelledby={`inspector-tab-${resolvedTab}`} tabIndex={0}>
      {resolvedTab === 'summary' ? <SummaryPanel agentName={agentName} shortName={shortName} project={project} runtime={runtime} messages={messages} git={git} automations={automations} heartbeats={heartbeats} onOpenAutomation={onOpenAutomation}/> : null}
      {resolvedTab === 'changes' ? <ChangesPanel key={cwd ?? 'no-workspace'} cwd={cwd} git={git} readOnly={project?.readOnly === true} onGrantProject={onGrantProject} onRefreshGit={onRefreshGit}/> : null}
      {resolvedTab === 'browser' ? <BrowserPanel platform={platform} home={browserHome} appThemeMode={appThemeMode} navigationRequest={browserNavigationRequest} onNavigationRequestHandled={onBrowserNavigationRequestHandled} onOpenExternal={onOpenExternal} annotations={browserAnnotations} agentTabs={agentBrowserTabs} activeAgentTabId={activeAgentTabId} previewSelected={agentPreviewSelected} onSelectAgentTab={onSelectAgentTab} onCloseAgentTab={onCloseAgentTab} onShowPreview={onShowBrowserPreview} onAgentSlotRect={onAgentSlotRect} agentSessionKey={agentSessionKey} onPreviewContext={onPreviewContext} previewPointerEvent={previewPointerEvent} onNavigateAgentTab={onNavigateAgentTab}/> : null}
      {resolvedTab === 'vclaw' ? <VclawPanel entries={vclawChannel.entries} busy={vclawChannel.busy} disabledReason={vclawChannel.disabledReason} onRunCommand={vclawChannel.run}/> : null}
      {resolvedTab === 'files' ? <FilesPanel project={project} git={git} onReveal={onRevealPath}/> : null}
      {resolvedTab === 'people' ? <PeoplePanel showId={shareShowId ?? null}/> : null}
      {resolvedTab === 'vizshows' && vizShows ? <VizShowsIndex {...vizShows} compact /> : null}
    </div>
  </aside>
})
