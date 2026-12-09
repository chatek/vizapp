import {
  AudioWaveform,
  GitBranch,
  Laptop,
  Moon,
  Palette,
  PanelLeft,
  PanelRight,
  Sun,
  Terminal,
} from 'lucide-react'
import type { ApplicationMenuName, ProjectRecord, ThemeMode, WorkspaceView } from '@/types/api'
import { useI18n, type MessageKey } from '@/lib/i18n'
import { shortcutLabel } from '@/lib/platform-shortcuts'
import { BrowserGlobe, IconButton } from './ui'
import { ProjectRunControl, type ProjectScriptKind } from './ProjectRunControl'
import { ConnectAgentButton } from './ConnectAgentButton'
import type { MouseEvent } from 'react'

/**
 * The top-right ConnectAgentButton is disabled: the /vclaw panel composer
 * exposes the same path (signin --wait 600000, then login/signup --wait 90).
 * The implementation stays compiled for a future explicit re-enable.
 */
const CONNECT_AGENT_BUTTON_ENABLED = false

const viewTitles: Record<Exclude<WorkspaceView, 'session'>, MessageKey> = {
  projects: 'nav.projects', activity: 'nav.activity', scheduled: 'nav.scheduled', plugins: 'nav.capabilities', settings: 'nav.settings',
}

const windowsMenus: ReadonlyArray<{ name: ApplicationMenuName; label: string }> = [
  { name: 'file', label: 'File' },
  { name: 'edit', label: 'Edit' },
  { name: 'view', label: 'View' },
  { name: 'window', label: 'Window' },
  { name: 'help', label: 'Help' },
]

function openApplicationMenu(menu: ApplicationMenuName, event: MouseEvent<HTMLButtonElement>): void {
  const rect = event.currentTarget.getBoundingClientRect()
  void window.prime?.app.popupMenu?.(menu, rect.left, rect.bottom).catch(() => undefined)
}

interface TitleToolbarProps {
  project?: ProjectRecord
  gitBranch?: string
  view: WorkspaceView
  /** Active harness product name; the session view's fallback title. */
  productName?: string
  sidebarOpen: boolean
  inspectorOpen: boolean
  terminalOpen: boolean
  /** Current appearance mode; the toolbar toggle cycles light → dark → system. */
  theme: ThemeMode
  onSetTheme(mode: ThemeMode): void
  onToggleSidebar(): void
  onToggleInspector(): void
  onToggleTerminal(): void
  onOpenBrowser(): void
  /** Agentic-identity state: null while the first inbox read is in flight. */
  identityLinked?: boolean | null
  connectAgentBusy?: boolean
  onConnectAgent?(): void
  onCancelConnectAgent?(): void
  voiceOpen?: boolean
  onToggleVoice?(): void
  activeProjectScriptKind?: ProjectScriptKind
  onRunProjectScript?(kind: ProjectScriptKind): Promise<void> | void
  onStopProjectScript?(): void
  onSaveProjectScripts?(scripts: { setup: string; run: string }): Promise<void>
  platform?: NodeJS.Platform
}

export function TitleToolbar({ project, gitBranch, view, productName = 'Prime Work', sidebarOpen, inspectorOpen, terminalOpen, voiceOpen = false, activeProjectScriptKind, identityLinked = null, connectAgentBusy = false, onConnectAgent, onCancelConnectAgent, theme, onSetTheme, onToggleSidebar, onToggleInspector, onToggleTerminal, onOpenBrowser, onToggleVoice, onRunProjectScript, onStopProjectScript, onSaveProjectScripts, platform = 'darwin' }: TitleToolbarProps) {
  const { t } = useI18n()
  const sidebarShortcut = shortcutLabel(platform, ['Primary', 'B'])
  const terminalShortcut = shortcutLabel(platform, ['Primary', 'J'])
  const browserShortcut = shortcutLabel(platform, ['Primary', 'Shift', 'B'])
  const appearanceModes: ReadonlyArray<{ id: 'light' | 'dark' | 'system'; icon: typeof Sun; label: string }> = [
    { id: 'light', icon: Sun, label: 'Light' },
    { id: 'dark', icon: Moon, label: 'Dark' },
    { id: 'system', icon: Laptop, label: 'System' },
  ]
  const currentAppearance = appearanceModes.find((mode) => mode.id === theme)
  const CurrentAppearanceIcon = currentAppearance?.icon ?? Palette
  const nextAppearance = appearanceModes[currentAppearance ? (appearanceModes.indexOf(currentAppearance) + 1) % appearanceModes.length : 0]
  return (
    <header className="title-toolbar drag-region">
      {!sidebarOpen && platform === 'darwin' ? <div className="traffic-light-clearance traffic-light-clearance--toolbar" aria-hidden="true" /> : null}
      {platform === 'win32' ? <nav className="windows-app-menu" aria-label="Application menu">
        {windowsMenus.map(({ name, label }) => <button key={name} type="button" className="windows-app-menu__button" onClick={(event) => openApplicationMenu(name, event)}>{label}</button>)}
      </nav> : null}
      <div className="title-toolbar__nav no-drag">
        {!sidebarOpen ? <IconButton label={`Show sidebar (${sidebarShortcut})`} onClick={onToggleSidebar}><PanelLeft size={16} /></IconButton> : null}
      </div>
      <div className="title-toolbar__identity">
        <strong>{project?.name ?? (view === 'session' ? productName : t(viewTitles[view]))}</strong>
        {(gitBranch ?? project?.gitBranch) && view === 'session' ? <span className="branch-pill"><GitBranch size={12} />{gitBranch ?? project?.gitBranch}</span> : null}
      </div>
      <div className="title-toolbar__actions no-drag">
        {CONNECT_AGENT_BUTTON_ENABLED && identityLinked === false && onConnectAgent ? <ConnectAgentButton busy={connectAgentBusy} onConnect={onConnectAgent} /> : null}
        {CONNECT_AGENT_BUTTON_ENABLED && identityLinked === false && connectAgentBusy && onCancelConnectAgent
          ? <button type="button" className="button" onClick={onCancelConnectAgent}>{t('identity.connect.cancel')}</button>
          : null}
        {view === 'session' && project && onRunProjectScript && onStopProjectScript && onSaveProjectScripts
          ? <ProjectRunControl project={project} activeKind={activeProjectScriptKind} onRun={onRunProjectScript} onStop={onStopProjectScript} onSave={onSaveProjectScripts} />
          : null}
        {view === 'session' && onToggleVoice ? <IconButton className={voiceOpen ? 'is-active voice-toggle--active' : ''} label={voiceOpen ? 'Close realtime voice' : 'Open realtime voice'} onClick={onToggleVoice}><AudioWaveform size={17} /></IconButton> : null}
        {view === 'session' ? <IconButton className={terminalOpen ? 'is-active' : ''} label={`Toggle terminal (${terminalShortcut})`} onClick={onToggleTerminal}><Terminal size={17} /></IconButton> : null}
        {view === 'session' ? <IconButton label={`Open browser (${browserShortcut})`} onClick={onOpenBrowser}><BrowserGlobe size={18} /></IconButton> : null}
        <IconButton label={`Appearance: ${currentAppearance?.label ?? 'Theme'} — click for ${nextAppearance.label}`} onClick={() => onSetTheme(nextAppearance.id)}><CurrentAppearanceIcon size={16} /></IconButton>
        {view === 'session' ? <IconButton className={inspectorOpen ? 'is-active' : ''} label="Toggle inspector" onClick={onToggleInspector}><PanelRight size={16} /></IconButton> : null}
        {view !== 'session' && sidebarOpen ? <IconButton label={`Hide sidebar (${sidebarShortcut})`} onClick={onToggleSidebar}><PanelLeft size={16} /></IconButton> : null}
      </div>
    </header>
  )
}
