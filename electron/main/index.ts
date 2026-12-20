import { app, BrowserWindow, dialog, Menu, nativeTheme, Notification, protocol, safeStorage, session, shell, webContents } from 'electron'
import type { BrowserWindowConstructorOptions, Input, WebContents } from 'electron'
import { isPaneSignInUrl, isVizmasterAppUrl, withEmbedHint } from '../../src/lib/pane-urls'
import { extname, isAbsolute, join, relative, resolve, win32 as win32Path } from 'node:path'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { assertNoMcpAuthenticationCommand } from '../../src/lib/mcp-policy'
import {
  BROWSER_PARTITION,
  HARNESS_IDS,
  type ApplicationMenuName,
  type AppMeta,
  type AppUpdateState,
  type HarnessId,
  type PrimeEventEnvelope,
  type ProviderAuthEvent,
  type RuntimeInfo,
  type ThemeMode,
  type TitleBarTheme,
} from '../../src/types/api'
import { AgentRpcManager, OMP_RPC_ADAPTER, PI_RPC_ADAPTER } from './agent-rpc'
import { installApplicationMenu } from './application-menu'
import { closePeopleFocusBridge, closePeopleUiWindow, ensurePeopleFocusBridge, openPeopleUiWindow, peopleFocusEnvironment, setA2uiEmissionHandler, setPeopleRoomsConsent } from './people/open-ui'
import { MacBackgroundController, shouldStartInBackground } from './background'
import { memberProviderSetupPaths, ProviderSetupService } from './provider-setup'
import { BrowserDownloadGuard, type DownloadCompleted } from './browser-downloads'
import { installCrashGuards } from './crash-guard'
import { CuaDriverService } from './cua-driver'
import { GitService } from './git'
import { CheckoutService } from './checkouts'
import { isTrustedRendererUrl, registerIpc, type IpcRegistration } from './ipc'
import { HarnessDiscoveryService, makeDefaultProtocolProbe, reconcileActiveHarness } from './harness-discovery'
import { offeredHarnesses } from './harness-offering'
import { ompStateDirectory, setOmpStateDirectory } from './harness'
import { setOsSandboxEnabled, shouldEnableOsSandbox } from './os-sandbox'
import { setVclawSdkRootDirectory, vclawSdkRootDirectory } from './vclaw-sdk-root'
import { beginProcessShutdown, runProcess, stopChildProcesses } from './process-utils'
import { PluginService, beginPluginDiscoveryShutdown } from './plugins'
import { PrimeProviderService } from './providers'
import { OmpModelCatalogService } from './providers-omp'
import { PiModelCatalogService } from './providers-pi'
import { PACKAGED_RENDERER_URL, PACKAGED_SMOKE_READY_EVENT, packagedSmokeMarker, packagedSmokeMarkerPath, serializePackagedSmokeMarker, type PackagedSmokeProductEvidence } from './packaged-smoke'
import { PetService } from './pets'
import { seedDefaultProject } from './default-project'
import { seedVlinkSkills } from './vlink-skills'
import { ProjectService } from './projects'
import { BUILT_IN_PROFILE, describeProductProfile, expandDefaultProjectTarget, loadProductProfile, ProductProfileError, type ProductProfile } from './product-profile'
import { SettingsService } from './settings-schedules'
import { ScheduledRunExecutor } from './schedules/executor'
import { HeartbeatService } from './schedules/heartbeats'
import { AutomationService } from './schedules/service'
import { AgentScheduleBridge } from './schedules/agent-bridge'
import { AgentBrowserBridge } from './browser/agent-bridge'
import { AgentBrowserService } from './browser/agent-service'
import { AgentCollaborationBridge } from './collaboration/agent-bridge'
import { configureVClawAgentMessageSigning, loadOrCreateVClawAgentMessageKey } from './collaboration/message-envelope'
import { extensionInjection, resolveExtensionPath, type ExtensionCapability } from './extension-manifest'
import { SessionService } from './sessions'
import { VclawInboxService } from './inbox-service'
import { rosterEnabled, ROSTER_ROOM_ENV, VclawRosterService } from './roster-service'
import { createIdentityResolver, identityResolveGate } from './identity-resolver'
import { consentReadGate, createConsentClient } from './consent-client'
import { RosterPresencePublisher, publishEnabled } from './roster-presence-publisher'
import { isA2uiEnabled } from './a2ui'
import { createA2uiService, type A2uiService } from './people/a2ui-service'
import { VizshowService } from './vizshow-service'
import { ShowsService } from './shows-service'
import { RegistrySyncService } from './registry-sync'
import { SuggestionsService, connectSuggestionsNats, resolvePromptConfig, shouldStartPrompts } from './suggestions-service'
import { ompSessionServiceOptions } from './sessions/omp'
import { piSessionServiceOptions } from './sessions/pi'
import { type JsonStateStore, openDesktopStateStore, StateCompatibilityError, StateMigrationError } from './store'
import { startVizShare } from './vizshare'
import { TerminalService } from './terminal'
import { RepositoryUseGate } from './repository-use-gate'
import { VoiceService, voiceSecretStorageStatus } from './voice'
import { isAllowedRendererAudioPermission } from './voice-permissions'
import { beginSplash, shouldPresentMainWindow, shouldShowSplash, SPLASH_OVERLAY_REMOVE_SCRIPT, type SplashOverlayPresentation } from './splash'
import { createManualUpdateCheck, getAutoUpdater, UpdateService } from './updates'

protocol.registerSchemesAsPrivileged([{ scheme: 'prime-work', privileges: { standard: true, secure: true, supportFetchAPI: true } }])

let mainWindow: BrowserWindow | null = null
let ipc: IpcRegistration | null = null
let agents: AgentRpcManager | null = null
let ompAgents: AgentRpcManager | null = null
let piAgents: AgentRpcManager | null = null
let terminals: TerminalService | null = null
let downloads: BrowserDownloadGuard | null = null
let providerService: PrimeProviderService | null = null
let updateService: UpdateService | null = null
let store: JsonStateStore | null = null
// Product identity for this build. Set in bootstrap(); BUILT_IN_PROFILE until then so any
// early reader sees the generic product rather than an undefined.
let productProfile: ProductProfile = BUILT_IN_PROFILE
let smokeProductEvidence: PackagedSmokeProductEvidence | undefined
let smokeProjectEvidence: { count: number; active?: string } | undefined
let seededOutcome: Awaited<ReturnType<typeof seedDefaultProject>> | undefined
let automation: AutomationService | null = null
let agentScheduleBridges: AgentScheduleBridge[] = []
let agentBrowser: AgentBrowserService | null = null
let agentBrowserBridge: AgentBrowserBridge | null = null
let agentCollaborationBridge: AgentCollaborationBridge | null = null
let vizshowService: VizshowService | null = null
let showsService: ShowsService | null = null
let suggestionsService: SuggestionsService | null = null
let rosterPresencePublisher: RosterPresencePublisher | null = null
let a2uiService: A2uiService | null = null
let backgroundMode: MacBackgroundController | null = null
let shutdownStarted = false
let shutdownApproved = false
let confirmingShutdown = false
let trustedRendererUrl = ''
let packagedSmokeMarkerFile: string | null = null
let windowCreation: Promise<BrowserWindow | null> | null = null
let startInBackground = false
const keepTestWindowsHidden = process.env.PRIME_WORK_E2E_HIDE_WINDOWS === '1'

installCrashGuards({
  logPath: () => {
    try {
      return join(app.getPath('userData'), 'crash.log')
    } catch {
      return null
    }
  },
  cleanup: async () => {
    agents?.beginShutdown()
    ompAgents?.beginShutdown()
    piAgents?.beginShutdown()
    beginProcessShutdown()
    await Promise.allSettled([agents?.stopAll() ?? Promise.resolve(), ompAgents?.stopAll() ?? Promise.resolve(), piAgents?.stopAll() ?? Promise.resolve(), stopChildProcesses()])
  },
})

function appIconPath(): string {
  return app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(app.getAppPath(), 'assets', 'icon.png')
}

// One policy for every surface that serves renderer content: the app protocol
// response headers and the packaged browser-session header rewrite.
const RENDERER_CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"

const rendererContentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
}

function registerRendererProtocol(): void {
  if (!app.isPackaged) return
  const rendererRoot = resolve(__dirname, '../renderer')
  protocol.handle('prime-work', async (request) => {
    try {
      const url = new URL(request.url)
      if (url.hostname !== 'app' || url.username || url.password || url.search || url.hash) return new Response('Not found', { status: 404 })
      const decoded = decodeURIComponent(url.pathname)
      const candidate = resolveRendererAssetPath(rendererRoot, decoded)
      if (!candidate) return new Response('Not found', { status: 404 })
      const body = await readFile(candidate)
      return new Response(body, {
        headers: {
          'Content-Type': rendererContentTypes[extname(candidate).toLowerCase()] ?? 'application/octet-stream',
          'Content-Security-Policy': RENDERER_CONTENT_SECURITY_POLICY,
          'X-Content-Type-Options': 'nosniff',
        },
      })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
}

/** Resolves a renderer URL path without relying on a platform-specific separator. */
export function resolveRendererAssetPath(rendererRoot: string, decodedPath: string): string | null {
  if (!decodedPath.startsWith('/') || decodedPath.includes('\0') || decodedPath.includes('\\')) return null
  const pathApi = /^[A-Za-z]:[\\/]/.test(rendererRoot) ? win32Path : { resolve, relative, isAbsolute }
  const candidate = pathApi.resolve(rendererRoot, `.${decodedPath === '/' ? '/index.html' : decodedPath}`)
  const relativePath = pathApi.relative(rendererRoot, candidate)
  if (!relativePath || relativePath.startsWith('..') || pathApi.isAbsolute(relativePath)) return null
  return candidate
}

function resolveRendererUrl(): string {
  const developmentUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined
  if (!developmentUrl) return app.isPackaged ? PACKAGED_RENDERER_URL : pathToFileURL(join(__dirname, '../renderer/index.html')).href
  const parsed = new URL(developmentUrl)
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
    throw new Error('ELECTRON_RENDERER_URL must use an uncredentialed loopback HTTP(S) origin')
  }
  return parsed.href
}

function isAllowedBrowserUrl(raw: string): boolean {
  if (raw === 'about:blank') return true
  try {
    const url = new URL(raw)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
  } catch {
    return false
  }
}

/**
 * D3 child-tab sign-in: the guest's sign-in/renewal navigation is redirected
 * into a small child window sharing the pane's partition (cookies + session
 * origin), while the pane itself stays on /play. A bounded poll watches the
 * pane's `vm-auth-profile` mirror — once the profile appears (the landing
 * wrote it after sign-in), the child closes and /play resumes intact.
 */
let signInChild: BrowserWindow | null = null
let signInWatch: NodeJS.Timeout | null = null

function closeSignInChild(): void {
  if (signInWatch !== null) {
    clearInterval(signInWatch)
    signInWatch = null
  }
  if (signInChild !== null && !signInChild.isDestroyed()) signInChild.close()
  signInChild = null
}

function stopSignInWatch(): void {
  if (signInWatch !== null) {
    clearInterval(signInWatch)
    signInWatch = null
  }
}

function openSignInChild(url: string, owner?: WebContents): void {
  if (signInChild !== null && !signInChild.isDestroyed()) {
    signInChild.loadURL(url)
    signInChild.focus()
    return
  }
  signInChild = new BrowserWindow({
    width: 1024,
    height: 760,
    autoHideMenuBar: true,
    title: 'VizMaster — sign in',
    webPreferences: {
      partition: BROWSER_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  signInChild.on('closed', () => {
    if (signInWatch !== null) {
      clearInterval(signInWatch)
      signInWatch = null
    }
    signInChild = null
  })
  void signInChild.loadURL(url)
  // Bounded poll of the pane's auth mirror: the landing writes
  // `vm-auth-profile` to localStorage after sign-in, which is visible to the
  // pane (same partition/session, cross-window storage event + poll).
  let ticks = 0
  signInWatch = setInterval(() => {
    ticks += 1
    if (ticks > 90 || owner === undefined || owner.isDestroyed() || signInChild === null || signInChild.isDestroyed()) {
      stopSignInWatch()
      return
    }
    void owner
      .executeJavaScript("(() => { try { return localStorage.getItem('vm-auth-profile') } catch { return null } })()", true)
      .then((profile) => {
        if (typeof profile === 'string' && profile.length > 0) closeSignInChild()
      })
      .catch(() => {})
  }, 2000)
}

export function hardenRenderer(window: BrowserWindow, trustedUrl: () => string = () => trustedRendererUrl): void {
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('context-menu', (_event, params) => {
    if (params.mediaType !== 'image' || !params.hasImageContents) return
    const contents = window.webContents
    Menu.buildFromTemplate([
      {
        label: 'Copy Image',
        click: () => {
          if (!window.isDestroyed() && !contents.isDestroyed()) contents.copyImageAt(params.x, params.y)
        },
      },
    ]).popup({ window })
  })
  window.webContents.on('will-attach-webview', (event, preferences, params) => {
    delete preferences.preload
    preferences.nodeIntegration = false
    preferences.nodeIntegrationInSubFrames = false
    preferences.contextIsolation = true
    preferences.sandbox = true
    preferences.webSecurity = true
    preferences.allowRunningInsecureContent = false
    // A guest page must never be able to attach a nested guest of its own.
    preferences.webviewTag = false
    const partition = typeof params.partition === 'string' ? params.partition : ''
    if (partition !== BROWSER_PARTITION || !isAllowedBrowserUrl(params.src)) event.preventDefault()
  })
  window.webContents.on('did-attach-webview', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    // The Canvas focus frame lives in this guest, so the host window never sees
    // its Escape key. Forward it; the renderer only listens while focus is on.
    contents.on('before-input-event', (_inputEvent, input) => {
      if (input.type !== 'keyDown' || input.key !== 'Escape') return
      if (!window.isDestroyed()) window.webContents.send('vizfocus:escape')
    })
    contents.on('will-navigate', (event, target) => {
      // D3: sign-in / renewal goes to a child tab in the same partition so
      // /play state survives; sign-out stays a top-level action.
      if (isPaneSignInUrl(target) && !new URL(target).searchParams.has('signout')) {
        event.preventDefault()
        openSignInChild(target, contents)
        return
      }
      if (!isAllowedBrowserUrl(target)) event.preventDefault()
    })
    contents.on('will-redirect', (event) => {
      if (!isAllowedBrowserUrl(event.url)) event.preventDefault()
    })
    contents.on('will-frame-navigate', (event) => {
      if (!isAllowedBrowserUrl(event.url)) event.preventDefault()
    })
    contents.once('destroyed', () => {
      downloads?.cancelOwner(contents.id)
      stopSignInWatch()
    })
    // Guests reaching this point passed the will-attach-webview partition and
    // URL gates above, which makes them eligible for agent control.
    agentBrowser?.approveGuest(contents)
  })
  window.webContents.on('will-navigate', (event, target) => {
    const current = window.webContents.getURL()
    if (target !== current) event.preventDefault()
  })
  // Server redirects and sub-frame navigations bypass will-navigate; hold them
  // to the same trusted-renderer predicate the IPC gate uses.
  window.webContents.on('will-redirect', (event) => {
    if (!isTrustedRendererUrl(event.url, trustedUrl())) event.preventDefault()
  })
  window.webContents.on('will-frame-navigate', (event) => {
    if (!isTrustedRendererUrl(event.url, trustedUrl())) event.preventDefault()
  })
}

interface InitialRendererWindow {
  loadURL(url: string): Promise<unknown>
  isDestroyed(): boolean
  destroy(): void
}

export async function loadInitialRenderer(window: InitialRendererWindow, rendererUrl: string): Promise<void> {
  try {
    await window.loadURL(rendererUrl)
  } catch (error) {
    if (!window.isDestroyed()) window.destroy()
    throw error
  }
}

/** Work that would be lost by quitting: in-flight agent turns and armed schedules. */
export interface ActiveShutdownWork {
  runningAgents: number
  activeSchedules: boolean
}

export interface ShutdownPrompt {
  message: string
  detail: string
}

export function activeShutdownWork(runtimes: readonly RuntimeInfo[], hasActiveSchedules: boolean): ActiveShutdownWork {
  const running = runtimes.filter((runtime) => runtime.isStreaming || runtime.isCompacting === true || runtime.sessionActions?.active !== undefined || (runtime.sessionActions?.queuedCount ?? 0) > 0)
  return { runningAgents: running.length, activeSchedules: hasActiveSchedules }
}

/** Null when nothing is active, which is the signal to close without a prompt. */
export function shutdownPrompt(work: ActiveShutdownWork): ShutdownPrompt | null {
  const details: string[] = []
  if (work.runningAgents > 0) {
    details.push(work.runningAgents === 1 ? 'An agent run is still in progress and will be stopped.' : `${work.runningAgents} agent runs are still in progress and will be stopped.`)
  }
  if (work.activeSchedules) details.push('Scheduled automations will not run while VizMaster is closed.')
  if (details.length === 0) return null
  return {
    message: work.runningAgents > 0 ? 'Close VizMaster while an agent is running?' : 'Close VizMaster?',
    detail: details.join(' '),
  }
}

export async function confirmAppClose(window: BrowserWindow | null, prompt: ShutdownPrompt): Promise<boolean> {
  const options = {
    type: 'warning' as const,
    buttons: ['Cancel', 'Close VizMaster'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: 'VizMaster',
    ...prompt,
  }
  const { response } = window && !window.isDestroyed() ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options)
  return response === 1
}

function pendingShutdownPrompt(): ShutdownPrompt | null {
  const runtimes = [...(agents?.list() ?? []), ...(ompAgents?.list() ?? []), ...(piAgents?.list() ?? [])]
  return shutdownPrompt(activeShutdownWork(runtimes, automation?.hasActiveSchedules() ?? false))
}

/**
 * The one confirmation path for both ✕ and Quit: the dialog is async so agent
 * RPC, IPC, and schedule ticks keep running while it is open, and the approved
 * flag lets the programmatic quit through without re-asking.
 */
function requestShutdown(window: BrowserWindow | null, prompt: ShutdownPrompt): void {
  confirmingShutdown = true
  void confirmAppClose(window, prompt)
    .then((approved) => {
      if (!approved) return
      shutdownApproved = true
      app.quit()
    })
    .catch((error: unknown) => {
      console.error(`VizMaster close confirmation failed: ${boundedErrorMessage(error)}`)
    })
    .finally(() => {
      confirmingShutdown = false
    })
}

export function interfaceZoomFactor(): number {
  return (store?.getSettings().interfaceFontScale ?? 110) / 100
}

/**
 * App windows only: embedded browser guests and their views keep their own
 * zoom, so the app scale is applied through the window list rather than to
 * every webContents in the process.
 */
function applyInterfaceZoom(scale: number): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue
    const contents = window.webContents
    if (!contents.isDestroyed()) contents.setZoomFactor(scale / 100)
  }
}

type ResolvedTheme = TitleBarTheme

function windowsTitleBarOverlay(theme: ResolvedTheme): { color: string; symbolColor: string; height: number } {
  return theme === 'dark' ? { color: '#171716', symbolColor: '#f1f1ee', height: 32 } : { color: '#ffffff', symbolColor: '#20201e', height: 32 }
}

function resolvedWindowTheme(theme: ThemeMode | undefined): ResolvedTheme {
  // 'light' is the only light-family mode today; every named theme (catppuccin-mocha) is
  // dark-family. When a light-family named theme lands, this becomes a family map.
  if (theme === 'light') return 'light'
  if (theme === 'system' && !nativeTheme.shouldUseDarkColors) return 'light'
  return 'dark'
}

export function mainWindowChromeOptions(platform: NodeJS.Platform = process.platform, theme: ResolvedTheme = 'light'): BrowserWindowConstructorOptions {
  if (platform === 'darwin')
    return {
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 18, y: 18 },
      vibrancy: 'sidebar',
      visualEffectState: 'active',
    }
  if (platform === 'win32')
    return {
      // The native caption controls share a dedicated menu row. VClaw's own
      // 52px toolbar remains a separate application surface below it.
      titleBarStyle: 'hidden',
      titleBarOverlay: windowsTitleBarOverlay(theme),
      autoHideMenuBar: true,
    }
  if (platform === 'linux')
    return {
      titleBarStyle: 'hidden',
      titleBarOverlay: { height: 52 },
      autoHideMenuBar: true,
    }
  return { titleBarStyle: 'default' }
}

export function isMacWindowCloseShortcut(input: Pick<Input, 'type' | 'key' | 'shift' | 'control' | 'alt' | 'meta'>, platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'darwin' && input.type === 'keyDown' && input.key.toLowerCase() === 'q' && input.meta && !input.shift && !input.control && !input.alt
}

export function popupApplicationMenu(sender: WebContents, menuName: ApplicationMenuName, x: number, y: number): boolean {
  const window = BrowserWindow.fromWebContents(sender)
  const applicationMenu = Menu.getApplicationMenu()
  const menuItem = applicationMenu?.items.find((item) => item.label.replaceAll('&', '').toLowerCase() === menuName)
  if (!window || window.isDestroyed() || !menuItem?.submenu) return false
  const zoom = sender.getZoomFactor()
  menuItem.submenu.popup({ window, x: Math.round(x * zoom), y: Math.round(y * zoom) })
  return true
}

export function setTitleBarTheme(sender: WebContents, theme: ResolvedTheme): boolean {
  const window = BrowserWindow.fromWebContents(sender)
  if (process.platform !== 'win32' || !window || window.isDestroyed()) return false
  window.setTitleBarOverlay(windowsTitleBarOverlay(theme))
  return true
}

async function createWindow(): Promise<BrowserWindow | null> {
  if (shutdownStarted) return null
  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: '#f5f5f4',
    icon: appIconPath(),
    ...mainWindowChromeOptions(process.platform, resolvedWindowTheme(store?.getSettings().theme)),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      zoomFactor: interfaceZoomFactor(),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: true,
    },
  })
  mainWindow = window
  const renderer = window.webContents
  const rendererId = renderer.id
  hardenRenderer(window)
  renderer.on('before-input-event', (event, input) => {
    if (!isMacWindowCloseShortcut(input)) return
    event.preventDefault()
    if (!window.isDestroyed()) window.close()
  })
  renderer.on('did-finish-load', () => {
    if (renderer.isDestroyed()) return
    // A reload resets the zoom factor, so the persisted scale is re-applied
    // on every load rather than only at window creation.
    renderer.setZoomFactor(interfaceZoomFactor())
    if (isTrustedRendererUrl(renderer.getURL(), trustedRendererUrl)) ipc?.authorize(renderer)
  })
  // Authorize at navigation START, not when the load finishes: the renderer's
  // bootstrap calls IPC (the roster catch-up read) from module eval, which runs
  // before `did-finish-load` — measured 2026-12-07 as a startup
  // 'vclaw-roster:read: IPC sender is not authorized'. did-start-navigation is
  // emitted before any document script can run, so the trusted main frame is
  // already in the authorized set when its first invoke arrives.
  //
  // This does NOT widen trust: `verify` independently requires the sender to be
  // the main frame AND both the frame URL and WebContents URL to match the
  // trusted renderer URL, so a navigation that commits anywhere else (or a
  // guest/sub-frame sender) is still rejected. Untrusted main-frame navigations
  // revoke the entry exactly as before.
  renderer.on('did-start-navigation', (details) => {
    if (!details.isMainFrame) return
    if (isTrustedRendererUrl(details.url, trustedRendererUrl)) ipc?.authorize(renderer)
    else ipc?.revoke(rendererId)
  })
  renderer.on('render-process-gone', () => ipc?.revoke(rendererId))
  let rendererLoaded = false
  let readyToShow = false
  // Member products paint the in-frame splash overlay (static HTML in index.html)
  // at first paint; the generic build strips its unused overlay copy before the
  // window can ever present it, keeping its show-on-loaded timing unchanged.
  const splashOverlay = shouldShowSplash(productProfile.id, {
    startInBackground,
    hiddenForTests: keepTestWindowsHidden,
    smokeRun: Boolean(packagedSmokeMarkerFile),
  })
  let overlayCleared = splashOverlay
  const presentWhenAllowed = () => {
    if (!shouldPresentMainWindow({ splashOverlay, readyToShow, rendererLoaded, overlayCleared })) return
    if (!keepTestWindowsHidden && !backgroundMode?.isBackgrounded() && !shutdownStarted && !window.isDestroyed() && mainWindow === window) window.show()
  }
  window.once('ready-to-show', () => {
    readyToShow = true
    if (splashOverlay || overlayCleared) {
      presentWhenAllowed()
      return
    }
    // The window is still hidden here, so the generic build's overlay copy can be
    // removed outright — no fade, no flash — before its historical show gate opens.
    void renderer
      .executeJavaScript(SPLASH_OVERLAY_REMOVE_SCRIPT)
      .catch(() => {})
      .then(() => {
        overlayCleared = true
        presentWhenAllowed()
      })
  })
  window.on('close', (event) => {
    if (shutdownStarted || shutdownApproved) return
    if (backgroundMode?.handleWindowClose(window)) {
      event.preventDefault()
      return
    }
    const prompt = pendingShutdownPrompt()
    if (!prompt) return
    event.preventDefault()
    if (!confirmingShutdown) requestShutdown(window, prompt)
  })
  window.on('closed', () => {
    ipc?.revoke(rendererId)
    if (mainWindow === window) mainWindow = null
  })
  try {
    await loadInitialRenderer(window, trustedRendererUrl)
  } catch (error) {
    ipc?.revoke(rendererId)
    if (mainWindow === window) mainWindow = null
    throw error
  }
  if (shutdownStarted || window.isDestroyed() || mainWindow !== window) {
    ipc?.revoke(rendererId)
    if (!window.isDestroyed()) window.destroy()
    if (mainWindow === window) mainWindow = null
    return null
  }
  rendererLoaded = true
  presentWhenAllowed()
  return window
}

function ensureWindow(): Promise<BrowserWindow | null> {
  if (shutdownStarted) return Promise.resolve(null)
  if (mainWindow && !mainWindow.isDestroyed()) return windowCreation ?? Promise.resolve(mainWindow)
  if (windowCreation) return windowCreation
  const creation = createWindow()
  windowCreation = creation
  const clearCreation = () => {
    if (windowCreation === creation) windowCreation = null
  }
  void creation.then(clearCreation, clearCreation)
  return creation
}

function boundedErrorMessage(error: unknown, maxLength = 512): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/[\r\n\t]+/g, ' ').slice(0, maxLength) || 'Unknown error'
}

export interface StartupFailureDialog {
  title: string
  detail: string
}

export function startupFailureDialog(error: unknown): StartupFailureDialog | null {
  if (error instanceof ProductProfileError) {
    // The build's variant identity failed validation: the app refuses to start rather
    // than degrade into the generic product, so this dialog is the only place the
    // reason is named. Without it a packaged profile error quits silently.
    return { title: 'VizMaster product profile invalid', detail: boundedErrorMessage(error, 2_048) }
  }
  if (error instanceof StateMigrationError) {
    return { title: 'VizMaster state migration failed', detail: boundedErrorMessage(error, 2_048) }
  }
  if (error instanceof StateCompatibilityError) {
    return { title: 'VizMaster update required', detail: boundedErrorMessage(error, 2_048) }
  }
  return null
}

/** Filesystem locations of the three shared capability extensions injected into extension-based harnesses. */
export interface CapabilityExtensionPaths {
  schedule: string
  browser: string
  askUser: string
  vclaw: string
  /** Present only in QA/private builds; public packages exclude the bundle file. */
  fintech?: string
  /** Composer extension; injected only while `VIZMASTER_A2UI=1`. */
  a2ui?: string
}

/**
 * Runtime environment for the extension-injected harnesses (OMP and pi, which
 * share pi's ancestral extension API): the capability-broker variables from
 * the schedule bridge and lazily enabled browser bridge minus the Prime-only
 * --skill paths, plus the three PRIME_WORK_*_EXTENSION_PATH variables the harness adapters turn
 * into --extension argv. Both harnesses must receive the identical surface.
 */
export function extensionRuntimeEnvironment(
  scheduleBridgeEnvironment: NodeJS.ProcessEnv,
  browserBridgeEnvironment: () => NodeJS.ProcessEnv,
  extensionPaths: CapabilityExtensionPaths,
  askUserEnabled = true,
  browserEnabled = true,
  extraEnvironment: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  const { PRIME_WORK_SCHEDULE_SKILL_PATH: _scheduleSkill, ...scheduleEnvironment } = scheduleBridgeEnvironment
  const browserEnvironment = browserEnabled ? browserBridgeEnvironment() : {}
  const { PRIME_WORK_BROWSER_SKILL_PATH: _browserSkill, ...runtimeBrowserEnvironment } = browserEnvironment
  // App-level segment pin: only an explicit, non-empty VIZMASTER_SEGMENT is
  // honoured. Product-scoped children never inherit the host's segment/creds
  // (safeChildEnvironment strips every VCHAT_*/SYNADIA_* key), so this is the
  // single deterministic source; absent, no segment is set at all.
  const pinnedSegment = process.env.VIZMASTER_SEGMENT?.trim()
  return {
    ...scheduleEnvironment,
    ...runtimeBrowserEnvironment,
    ...extraEnvironment,
    ...(pinnedSegment ? { VCLAW_SEGMENT: pinnedSegment, VCLAW_PROMPTS_SEGMENT: pinnedSegment } : {}),
    PRIME_WORK_SCHEDULE_EXTENSION_PATH: extensionPaths.schedule,
    PRIME_WORK_BROWSER_EXTENSION_PATH: browserEnabled ? extensionPaths.browser : undefined,
    PRIME_WORK_ASK_USER_EXTENSION_PATH: askUserEnabled ? extensionPaths.askUser : undefined,
    VCLAW_MANAGES_ASK_USER: '1',

    // /vclaw verbs degrade themselves with no identity, so unlike the brokered
    // capabilities above this one is not settings-gated.
    VCLAW_AGENT_EXTENSION_PATH: extensionPaths.vclaw,

    // Private coach/tutor build only: viz-fintech MiniApp tools (omp harness).
    VIZMASTER_FINTECH_EXTENSION_PATH: extensionPaths.fintech,

    // A2UI composer extension (S2): registered only while the flag is the
    // literal `1`; a flag-off desktop sets no path and gets no `vclaw_a2ui_emit`.
    ...(isA2uiEnabled() && extensionPaths.a2ui !== undefined ? { VIZMASTER_A2UI_EXTENSION_PATH: extensionPaths.a2ui } : {}),

    // The desktop keeps the whole bind dance in-pane (D5 amendment 2): the
    // bundle's /vclaw signup auto-open is gated on this variable (vclaw-agent.js
    // openInBrowser gate), so setting it keeps the auth link out of the system
    // browser — the printed claimUrl reaches the Browser pane instead.
    VCLAW_MANAGES_OPEN_URL: '1',

    // The VizShow build tool spawns vite. Inside the app, process.execPath is
    // THIS binary (Electron), not node — advertise it so the tool's resolver can
    // use Electron as node (it probes and spawns with ELECTRON_RUN_AS_NODE=1)
    // when no node is on PATH. It never overrides a real node: the resolver
    // validates every candidate by its `--version` output.
    VIZMASTER_NODE: process.execPath,
  }
}

export async function settleShutdown(steps: ReadonlyArray<PromiseLike<unknown>>, options: { watchdogMs?: number; log?: (message: string) => void } = {}): Promise<void> {
  const log = options.log ?? ((message: string) => console.error(message))
  const watchdogMs = options.watchdogMs ?? 10_000
  const settled = Promise.allSettled(steps).then((results) => {
    for (const result of results) {
      if (result.status === 'rejected') log(`VizMaster shutdown step failed: ${boundedErrorMessage(result.reason)}`)
    }
  })
  let timer: NodeJS.Timeout | undefined
  const watchdog = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      log(`VizMaster shutdown did not finish within ${watchdogMs} ms; quitting anyway`)
      resolve()
    }, watchdogMs)
    timer.unref?.()
  })
  try {
    await Promise.race([settled, watchdog])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function requestWindow(reason: 'activation' | 'second instance' | 'menu bar' | 'settings', afterOpen?: (window: BrowserWindow) => void): void {
  void ensureWindow()
    .then((window) => {
      if (!window || shutdownStarted || window.isDestroyed()) return
      if (!keepTestWindowsHidden) {
        if (window.isMinimized()) window.restore()
        window.show()
        window.focus()
      }
      afterOpen?.(window)
    })
    .catch((error: unknown) => {
      if (!shutdownStarted) console.error(`VizMaster failed to open a window after ${reason}: ${boundedErrorMessage(error)}`)
    })
}

function revealApplication(reason: 'activation' | 'second instance'): void {
  if (backgroundMode) backgroundMode.open()
  else requestWindow(reason)
}

export function routeAllWindowsClosed(shutdownInProgress: boolean, background: Pick<MacBackgroundController, 'handleAllWindowsClosed'> | null, quit: () => void): void {
  if (shutdownInProgress) return
  if (!background?.handleAllWindowsClosed()) quit()
}

async function bootstrap(): Promise<void> {
  // The profile decides where this product's state lives, so it must be read before anything
  // touches userData. Electron derives userData from package.json `name` (always "vclaw"), NOT
  // from productName or appId — so without this a VizMaster build and the generic build would
  // share one state file and fight over projects. Measured on macOS 2026-11-01.
  const productProfileContext = {
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
  }
  productProfile = loadProductProfile(productProfileContext)
  // Environments that override HOME (hermetic e2e, sandboxed runs) must keep
  // their state under that HOME: NSSearchPath ignores $HOME, so appData would
  // otherwise point at the real user's Library and every run would seed and
  // register its projects in the real user's state file (measured: 126
  // accumulated "default" rows from test and sandbox homes).
  if (process.platform === 'darwin' && homedir() !== app.getPath('home')) {
    app.setPath('appData', join(homedir(), 'Library', 'Application Support'))
  }
  // An explicit --user-data-dir is the caller's isolation choice and must win
  // over the product profile's directory.
  const userDataExplicit = process.argv.some((argument) => argument === '--user-data-dir' || argument.startsWith('--user-data-dir='))
  if (productProfile.id !== 'vclaw' && !userDataExplicit) {
    app.setPath('userData', join(app.getPath('appData'), productProfile.id))
  }
  // Product-scoped OMP state: a member product keeps ALL of its OMP state —
  // session roots, skills and plugin paths, and the harness child's own writes
  // (PI_CONFIG_DIR at spawn) — under ~/.<profile-id> instead of host ~/.omp.
  // Must run before any harness state is resolved; the generic build is a no-op.
  setOmpStateDirectory(productProfile.id)
  // OS-level containment: a packaged member build launches every harness child
  // through sandbox-exec so a harness (or a tool it runs) cannot read or write
  // the host's ~/.omp, ~/.pi, ~/.vclaw, ~/.config or Documents. This must be
  // decided right after the profile load and before the first harness spawns;
  // dev and generic builds stay off.
  setOsSandboxEnabled(
    shouldEnableOsSandbox({
      isPackaged: app.isPackaged,
      stateDirectory: ompStateDirectory(),
    }),
  )
  // Product-scoped agent-sdk root: a member product's spool and credentials live
  // under ~/.<profile-id> (read here, and written by the child via VCLAW_HOME).
  setVclawSdkRootDirectory(productProfile.id)
  // First-run seeding of the bundled VLink skills into the OMP agent skills directory
  // (the directory the OMP harness discovers skills in). Copy-if-absent, never overwrite:
  // after seeding the files are the user's. Runs after setOmpStateDirectory so a member
  // product seeds into its own isolated state root, and before any OMP child spawns.
  const vlinkSkillsSeeded = await seedVlinkSkills({
    sourceRoot: app.isPackaged ? join(process.resourcesPath, 'skills') : join(app.getAppPath(), 'assets', 'skills'),
    targetRoot: join(homedir(), ompStateDirectory(), 'agent', 'skills'),
  })
  const vlinkSkillsMissing = vlinkSkillsSeeded.filter((result) => result.status === 'absent')
  if (vlinkSkillsMissing.length > 0) {
    console.warn(`bundled vlink skills missing: ${vlinkSkillsMissing.map((result) => result.id).join(', ')}; starting without them`)
  }
  // Member products paint the in-frame splash overlay (static HTML in index.html)
  // while the rest of bootstrap runs; the generic product never does, and neither
  // do background/test/smoke launches. Selection starts now so the scene is ready
  // the moment the main window's overlay can receive it.
  const splash: SplashOverlayPresentation | null = shouldShowSplash(productProfile.id, {
    startInBackground,
    hiddenForTests: keepTestWindowsHidden,
    smokeRun: Boolean(packagedSmokeMarkerFile),
  })
    ? beginSplash({
        homeDir: homedir(),
        profileId: productProfile.id,
        bundledDir: app.isPackaged ? join(process.resourcesPath, 'splash') : join(app.getAppPath(), 'assets', 'splash'),
      })
    : null
  const userDataPath = app.getPath('userData')
  configureVClawAgentMessageSigning(loadOrCreateVClawAgentMessageKey(join(userDataPath, 'agent-message-signing.key')))
  // The S3 focus channel exists for the whole run: the omp extension connects to
  // this socket, so it must be listening before the first runtime spawns. A
  // failure degrades focus only (rooms and the pane are unaffected).
  await ensurePeopleFocusBridge()
  const stateStore = await openDesktopStateStore(userDataPath)
  // VizMaster@VClaw: local share broker for the dashboard (127.0.0.1)
  const vizshare = await startVizShare({ app, session, shell, safeStorage })
  // Registry drafts travel through the same loopback broker the agent tools use:
  // the broker owns the OIDC token and maps the body by buildId. Its capability
  // file is the JSON envelope written above; the service reads the inner `cap`.
  const registrySync = new RegistrySyncService({
    brokerUrl: `http://127.0.0.1:${vizshare.port}`,
    capPath: vizshare.agentCapabilityHomePath,
  })
  store = stateStore
  backgroundMode = new MacBackgroundController({
    iconPath: appIconPath(),
    getSettings: () => stateStore.getSettings(),
    onOpen: () => requestWindow('menu bar'),
    onSettings: () =>
      requestWindow('settings', (window) => {
        if (!window.webContents.isDestroyed()) window.webContents.send('app:open-settings')
      }),
    onQuit: () => app.quit(),
    startInBackground,
  })
  const discovery = new HarnessDiscoveryService(() => stateStore.getSettings().runtimePaths, { probeProtocol: makeDefaultProtocolProbe() })
  // Discovery says what is installed; the product says what it offers. Nulling the rest here is
  // what makes an OMP-only product show one harness without touching the selector.
  const initialHarnesses = offeredHarnesses(await discovery.refresh(), productProfile.harnesses)
  await reconcileActiveHarness(stateStore, initialHarnesses, productProfile.harnesses)
  if (shutdownStarted) return
  const primeExecutable = () => discovery.executable('prime')
  const ompExecutable = () => discovery.executable('omp')
  const piExecutable = () => discovery.executable('pi')
  const sessions = new SessionService(stateStore, primeExecutable)
  // OMP has no live-CLI overlay (`omp list --json` does not exist), so the OMP
  // catalog is constructed with a null executable and JSONL-only metadata.
  const ompSessions = new SessionService(stateStore, null, undefined, ompSessionServiceOptions())
  // Pi likewise has no live-CLI overlay; its catalog is JSONL-only.
  const piSessions = new SessionService(stateStore, null, undefined, piSessionServiceOptions())
  const projects = new ProjectService(stateStore, () => mainWindow)
  const ompProjects = new ProjectService(stateStore, () => mainWindow, 'omp')
  const piProjects = new ProjectService(stateStore, () => mainWindow, 'pi')
  // A product build seeds its own project once, through the same grant path a folder picker
  // takes. Records are harness-scoped, so the service must be the one for the profile's first
  // harness — seeding through another instance would create a project this product cannot show.
  if (productProfile.defaultProject) {
    const productHarness = productProfile.harnesses[0]
    const productProjects = productHarness === 'prime' ? projects : productHarness === 'pi' ? piProjects : ompProjects
    const seeded = await seedDefaultProject({ profile: productProfile, context: productProfileContext, homeDir: homedir(), projects: productProjects })
    seededOutcome = seeded
    // payload-absent is legitimate in a build that ships no payload; a product that intends to
    // seed but cannot find its bytes is a packaging defect, so say so rather than start silent.
    if (seeded.status === 'skipped' && seeded.reason === 'payload-absent') {
      console.warn(`default project payload missing for product ${productProfile.id}; starting without it`)
    }
    // A product that ships ONE project must not present a list where it is merely first.
    if (productProfile.projects === 'single' && productProfile.defaultProject) {
      await productProjects.restrictTo(expandDefaultProjectTarget(productProfile, homedir()))
    }
    // What the product actually PRESENTS — the claim the operator checks, not the seeding result.
    const presented = await productProjects.list()
    smokeProjectEvidence = { count: presented.length, ...(presented[0] ? { active: presented[0].name } : {}) }
  }
  const repositoryUseGate = new RepositoryUseGate()
  const checkouts: Record<HarnessId, CheckoutService> = {
    prime: new CheckoutService(() => stateStore.getSettings().checkoutStrategy, projects, repositoryUseGate),
    omp: new CheckoutService(() => stateStore.getSettings().checkoutStrategy, ompProjects, repositoryUseGate),
    pi: new CheckoutService(() => stateStore.getSettings().checkoutStrategy, piProjects, repositoryUseGate),
  }
  // Git and terminals are harness-agnostic: a cwd (or bound session) is valid
  // when any harness's own grants authorize it. Prime is consulted first so
  // Prime-only setups keep their exact behavior and error text.
  const authorizeEitherCwd = async (cwd: string): Promise<string> => {
    try {
      return await projects.authorizeCwd(cwd)
    } catch (error) {
      for (const fallback of [ompProjects, piProjects]) {
        try {
          return await fallback.authorizeCwd(cwd)
        } catch {
          /* try the next harness; the Prime error is rethrown */
        }
      }
      throw error
    }
  }
  const authorizeEitherReadOnlyCwd = async (cwd: string): Promise<string> => {
    try {
      return await projects.authorizeReadOnlyCwd(cwd)
    } catch (error) {
      for (const fallback of [ompProjects, piProjects]) {
        try {
          return await fallback.authorizeReadOnlyCwd(cwd)
        } catch {
          /* try the next harness; the Prime error is rethrown */
        }
      }
      throw error
    }
  }
  const requireEitherSessionPath = async (path: string): Promise<string> => {
    try {
      return await sessions.requireSessionPath(path)
    } catch (error) {
      for (const fallback of [ompSessions, piSessions]) {
        try {
          return await fallback.requireSessionPath(path)
        } catch {
          /* try the next harness; the Prime error is rethrown */
        }
      }
      throw error
    }
  }
  const git = new GitService(authorizeEitherCwd, authorizeEitherReadOnlyCwd)
  // This matches the renderer's startup query so both consumers share SessionService's coalesced catalog scan.
  const listCatalogSessions = (): ReturnType<SessionService['list']> => sessions.list(undefined, true)

  const providers = new PrimeProviderService({
    openExternal: async (url) => {
      await shell.openExternal(url, { activate: true })
    },
  })
  providerService = providers
  const disabledProviders = () => new Set(stateStore.getSettings().disabledProviders)
  const disabledModels = () => new Set(stateStore.getSettings().disabledModels)
  const ompDisabledProviders = () => new Set(stateStore.getSettings().ompDisabledProviders)
  const ompDisabledModels = () => new Set(stateStore.getSettings().ompDisabledModels)
  const piDisabledProviders = () => new Set(stateStore.getSettings().piDisabledProviders)
  const piDisabledModels = () => new Set(stateStore.getSettings().piDisabledModels)
  // Member-profile provider setup: resolves the SAME isolated dirs the OMP
  // harness uses (~/.<profile-id>/agent for models.yml, the sdk root's config
  // for the 0600 key store). The generic app passes null and gets no surface.
  const providerSetupPaths = memberProviderSetupPaths(homedir(), ompStateDirectory(), vclawSdkRootDirectory())
  const providerSetup = providerSetupPaths ? new ProviderSetupService(providerSetupPaths) : null
  // First run seeds the default catalogue (operator choice 2026-11-19: door inline +
  // the top global families) so Settings → Providers is never empty; an existing
  // models.yml is never touched. Failures are loud but never block startup.
  void providerSetup
    ?.seedDefaultCatalog()
    .then((outcome) => {
      if (outcome === 'created') console.log('providers: seeded the default catalogue into models.yml')
    })
    .catch((error: unknown) => {
      console.error(`providers: default-catalogue seed failed: ${boundedErrorMessage(error)}`)
    })
  const ompCatalog = new OmpModelCatalogService(ompExecutable)
  const piCatalog = new PiModelCatalogService(piExecutable)
  agents = new AgentRpcManager(
    primeExecutable,
    (cwd) => projects.authorizeCwd(cwd),
    (path) => sessions.requireSessionPath(path),
    providers,
    disabledProviders,
  )
  agents.setDisabledModelsProvider(disabledModels)
  agents.setWorkspaceUseProvider((cwd, owner, retireIfIdle) => repositoryUseGate.beginWorkspaceUse(cwd, owner, retireIfIdle))
  // The OMP manager exists whether or not the omp CLI is installed; starting a
  // runtime without it fails with the adapter's per-harness not-found error.
  // OMP provider visibility is desktop-owned and independent from both Prime's
  // provider policy and OMP's own CLI configuration.
  const ompManager = new AgentRpcManager(
    ompExecutable,
    (cwd) => ompProjects.authorizeCwd(cwd),
    (path) => ompSessions.requireSessionPath(path),
    ompCatalog,
    ompDisabledProviders,
    OMP_RPC_ADAPTER,
    () => {
      const mode = stateStore.getSettings().ompApprovalMode
      return mode === 'inherit' ? undefined : mode
    },
  )
  ompManager.setDisabledModelsProvider(ompDisabledModels)
  ompManager.setWorkspaceUseProvider((cwd, owner, retireIfIdle) => repositoryUseGate.beginWorkspaceUse(cwd, owner, retireIfIdle))
  ompAgents = ompManager
  // Pi mirrors the OMP construction, minus the approval-mode getter: pi has no
  // permission system, so the manager keeps its default (undefined) override.
  const piManager = new AgentRpcManager(
    piExecutable,
    (cwd) => piProjects.authorizeCwd(cwd),
    (path) => piSessions.requireSessionPath(path),
    piCatalog,
    piDisabledProviders,
    PI_RPC_ADAPTER,
  )
  piManager.setDisabledModelsProvider(piDisabledModels)
  piManager.setWorkspaceUseProvider((cwd, owner, retireIfIdle) => repositoryUseGate.beginWorkspaceUse(cwd, owner, retireIfIdle))
  piAgents = piManager
  sessions.bindRuntimeHooks({
    get: (path) => agents?.getForSession(path),
    all: () => agents?.list() ?? [],
    stop: async (path) => {
      await agents?.stopForSession(path)
    },
    rename: async (path, title) => agents?.renameForSession(path, title) ?? false,
  })
  ompSessions.bindRuntimeHooks({
    get: (path) => ompAgents?.getForSession(path),
    all: () => ompAgents?.list() ?? [],
    stop: async (path) => {
      await ompAgents?.stopForSession(path)
    },
    rename: async (path, title) => ompAgents?.renameForSession(path, title) ?? false,
  })
  piSessions.bindRuntimeHooks({
    get: (path) => piAgents?.getForSession(path),
    all: () => piAgents?.list() ?? [],
    stop: async (path) => {
      await piAgents?.stopForSession(path)
    },
    rename: async (path, title) => piAgents?.renameForSession(path, title) ?? false,
  })
  terminals = new TerminalService(
    authorizeEitherCwd,
    () => stateStore.getSettings().terminalShell,
    requireEitherSessionPath,
    (cwd, owner) => repositoryUseGate.beginWorkspaceUse(cwd, owner),
  )
  // The member product's own state directory: session records pointing inside
  // it are harness/spool state and must not be inferred as member projects.
  const memberStateRoot = ompStateDirectory() === '.omp' ? null : join(homedir(), ompStateDirectory())
  const memberProduct = memberStateRoot !== null
  projects.bindProviders({
    sessions: listCatalogSessions,
    branch: (cwd) => git.branch(cwd),
    stateRoot: memberStateRoot,
    memberProduct,
    stopProjectProcesses: async (roots) => {
      plugins.evictProjects(roots)
      await Promise.all([agents!.stopForProjectRoots(roots), terminals!.killForProjectRoots(roots)])
    },
  })
  ompProjects.bindProviders({
    sessions: () => ompSessions.list(undefined, true),
    branch: (cwd) => git.branch(cwd),
    stateRoot: memberStateRoot,
    memberProduct,
    stopProjectProcesses: async (roots) => {
      ompPlugins.evictProjects(roots)
      await Promise.all([ompManager.stopForProjectRoots(roots), terminals!.killForProjectRoots(roots)])
    },
  })
  piProjects.bindProviders({
    sessions: () => piSessions.list(undefined, true),
    branch: (cwd) => git.branch(cwd),
    stateRoot: memberStateRoot,
    memberProduct,
    stopProjectProcesses: async (roots) => {
      piPlugins.evictProjects(roots)
      await Promise.all([piManager.stopForProjectRoots(roots), terminals!.killForProjectRoots(roots)])
    },
  })
  // The seeding block measured the presentation before the providers (and the
  // member gating they carry) were bound. Re-measure so the packaged smoke's
  // claim reflects what the product actually presents after binding.
  if (productProfile.defaultProject && smokeProjectEvidence !== undefined) {
    const productHarness = productProfile.harnesses[0]
    const productProjectsService = productHarness === 'prime' ? projects : productHarness === 'pi' ? piProjects : ompProjects
    const postBind = await productProjectsService.list()
    smokeProjectEvidence = { count: postBind.length, ...(postBind[0] ? { active: postBind[0].name } : {}) }
  }
  downloads = new BrowserDownloadGuard(isAllowedBrowserUrl, app.getPath('downloads'), {
    isCoreHost: (url) => isVizmasterAppUrl(url),
    onCompleted: (completed: DownloadCompleted) => {
      // D3: surface silent auto-saves — an in-pane download must not be invisible.
      if (Notification.isSupported()) {
        new Notification({ title: 'Download complete', body: `${completed.filename}\n${completed.savePath}` }).show()
      }
    },
  })
  const settings = new SettingsService(
    stateStore,
    (shell) => terminals!.validateShell(shell),
    () => downloads?.cancelAll(true),
    (previous, next) => backgroundMode?.applySettings(previous, next),
  )
  const cuaDriver = new CuaDriverService()
  // The disabled-by-default integration probes PATH and may spawn a version
  // command. Defer that work until it is enabled or its settings UI is opened.
  if (stateStore.getSettings().computerUseEnabled) await cuaDriver.status()
  const voice = new VoiceService({
    secretPath: join(app.getPath('userData'), 'voice-secrets.json'),
    secretCodec: {
      status: () => voiceSecretStorageStatus(process.platform, safeStorage.isEncryptionAvailable(), process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : undefined),
      encrypt: (value) => safeStorage.encryptString(value),
      decrypt: (value) => safeStorage.decryptString(value),
    },
    settings: () => stateStore.getSettings(),
    projects: { prime: projects, omp: ompProjects, pi: piProjects },
    agents: { prime: agents, omp: ompManager, pi: piManager },
    catalogs: { prime: providers, omp: ompCatalog, pi: piCatalog },
    runProcess,
  })
  const pets = new PetService({
    builtInRoot: app.isPackaged ? join(process.resourcesPath, 'pets') : join(app.getAppPath(), 'assets', 'pets'),
    codexRoot: join(homedir(), '.codex', 'pets'),
  })
  const browserProfile = session.fromPartition(BROWSER_PARTITION)
  browserProfile.on('will-download', (event, item, owner) => downloads?.handle(event, item, owner, settings.get().browserAskForDownloads))
  const scheduleSkillPath = app.isPackaged ? join(process.resourcesPath, 'skills', 'prime-work-schedules') : join(app.getAppPath(), 'assets', 'skills', 'prime-work-schedules')
  const browserSkillPath = app.isPackaged ? join(process.resourcesPath, 'skills', 'prime-work-browser') : join(app.getAppPath(), 'assets', 'skills', 'prime-work-browser')
  const computerUseSkillPath = app.isPackaged ? join(process.resourcesPath, 'skills', 'vclaw-computer-use', 'SKILL.md') : join(app.getAppPath(), 'assets', 'skills', 'vclaw-computer-use', 'SKILL.md')
  const extensionPathContext = {
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
  }
  const extensionPathFor = (harness: HarnessId, capability: ExtensionCapability): string => resolveExtensionPath(extensionInjection(harness, capability).filename, extensionPathContext)
  const primeBrowserExtensionPath = extensionPathFor('prime', 'browser')
  const ompBrowserExtensionPath = extensionPathFor('omp', 'browser')
  const ompScheduleExtensionPath = extensionPathFor('omp', 'schedule')
  const ompAskUserExtensionPath = extensionPathFor('omp', 'askUser')
  const collaborationExtensionPath = extensionPathFor('omp', 'collaboration')
  const piFastModeExtensionPath = extensionPathFor('pi', 'piFastMode')
  const vclawAgentExtensionPath = extensionPathFor('omp', 'vclaw')
  // Operator policy: viz-fintech ships only in QA/private builds — public packages
  // exclude the bundle file, so the injection must not fire there.
  const fintechBundlePath = extensionPathFor('omp', 'fintech')
  const fintechExtensionPath = existsSync(fintechBundlePath) ? fintechBundlePath : undefined
  // omp-only composer extension (S2); the env var is gated on VIZMASTER_A2UI.
  const a2uiAgentExtensionPath = extensionPathFor('omp', 'a2ui')
  const computerUseSkill = async () => {
    const status = await cuaDriver.status()
    return {
      id: 'vclaw-computer-use',
      name: 'Computer Use | TryCUA',
      description: 'Drive native apps through a separately installed TryCUA driver. Install the driver before enabling.',
      kind: 'extension' as const,
      location: 'system' as const,
      path: computerUseSkillPath,
      enabled: stateStore.getSettings().computerUseEnabled,
      availability: { available: status.available, detail: status.detail, actionUrl: status.available ? undefined : status.installUrl },
    }
  }
  const plugins = new PluginService(primeExecutable, (path) => projects.authorizeProjectRoot(path), {
    builtInSkills: async () => [
      {
        id: 'prime-work-schedules',
        name: 'Scheduled tasks',
        description: 'Create and manage durable project and thread schedules from an agent.',
        kind: 'skill',
        location: 'system',
        path: scheduleSkillPath,
        enabled: true,
      },
      {
        id: 'vclaw-ask-user',
        name: 'Ask user',
        description: 'Ask focused multiple-choice questions in the VizMaster app across Prime, OMP, and Pi.',
        kind: 'extension',
        location: 'system',
        path: ompAskUserExtensionPath,
        enabled: stateStore.getSettings().askUserEnabled,
      },
      {
        id: 'prime-work-browser',
        name: 'Browser',
        description: 'Drive the in-app browser for this thread: tabs, navigation, clicks, typing, and screenshots.',
        kind: 'skill',
        location: 'system',
        path: browserSkillPath,
        enabled: stateStore.getSettings().browserEnabled,
      },
      await computerUseSkill(),
      ...providers.mcpCapabilities(),
    ],
  })
  const ompPlugins = new PluginService(ompExecutable, (path) => ompProjects.authorizeProjectRoot(path), {
    harness: 'omp',
    builtInSkills: async () => [
      {
        id: 'omp-work-schedules',
        name: 'Scheduled tasks',
        description: 'OMP extension for durable project and thread schedules managed by VizMaster.',
        kind: 'extension',
        location: 'system',
        path: ompScheduleExtensionPath,
        enabled: true,
      },
      {
        id: 'omp-work-browser',
        name: 'Browser',
        description: "OMP extension for driving this thread's in-app browser.",
        kind: 'extension',
        location: 'system',
        path: ompBrowserExtensionPath,
        enabled: stateStore.getSettings().browserEnabled,
      },
      {
        id: 'vclaw-ask-user',
        name: 'Ask user',
        description: 'OMP extension for asking focused multiple-choice questions in the VizMaster app.',
        kind: 'extension',
        location: 'system',
        path: ompAskUserExtensionPath,
        enabled: stateStore.getSettings().askUserEnabled,
      },
      await computerUseSkill(),
    ],
  })
  // Pi's extension API is the ancestor of OMP's, so pi runtimes inject the
  // same omp-work-* extension files (accepted naming drift; never forked).
  const piPlugins = new PluginService(piExecutable, (path) => piProjects.authorizeProjectRoot(path), {
    harness: 'pi',
    builtInSkills: async () => [
      {
        id: 'omp-work-schedules',
        name: 'Scheduled tasks',
        description: 'Pi extension for durable project and thread schedules managed by VizMaster.',
        kind: 'extension',
        location: 'system',
        path: ompScheduleExtensionPath,
        enabled: true,
      },
      {
        id: 'omp-work-browser',
        name: 'Browser',
        description: "Pi extension for driving this thread's in-app browser.",
        kind: 'extension',
        location: 'system',
        path: ompBrowserExtensionPath,
        enabled: stateStore.getSettings().browserEnabled,
      },
      {
        id: 'vclaw-ask-user',
        name: 'Ask user',
        description: 'Pi extension for asking focused multiple-choice questions in the VizMaster app.',
        kind: 'extension',
        location: 'system',
        path: ompAskUserExtensionPath,
        enabled: stateStore.getSettings().askUserEnabled,
      },
      await computerUseSkill(),
    ],
  })
  const heartbeats = new HeartbeatService(agents, primeExecutable)
  const primeScheduledRuns = new ScheduledRunExecutor(
    projects,
    sessions,
    agents,
    providers,
    () => new Set(stateStore.getSettings().disabledProviders),
    () => new Set(stateStore.getSettings().disabledModels),
  )
  const ompScheduledRuns = new ScheduledRunExecutor(
    ompProjects,
    ompSessions,
    ompManager,
    ompCatalog,
    () => new Set(stateStore.getSettings().ompDisabledProviders),
    () => new Set(stateStore.getSettings().ompDisabledModels),
  )
  const piScheduledRuns = new ScheduledRunExecutor(
    piProjects,
    piSessions,
    piManager,
    piCatalog,
    () => new Set(stateStore.getSettings().piDisabledProviders),
    () => new Set(stateStore.getSettings().piDisabledModels),
  )
  const scheduledRuns: Record<HarnessId, ScheduledRunExecutor> = { prime: primeScheduledRuns, omp: ompScheduledRuns, pi: piScheduledRuns }
  const schedules = new AutomationService(stateStore, {
    validateTarget: (target, harness) => scheduledRuns[harness].validateTarget(target),
    validateExecution: (execution, harness) => scheduledRuns[harness].validateExecution(execution),
    validatePrompt: assertNoMcpAuthenticationCommand,
    run: (task) => scheduledRuns[task.harness].run(task),
  })
  automation = schedules
  await schedules.start()
  const scheduleBridge = new AgentScheduleBridge({
    service: schedules,
    harness: 'prime',
    skillPath: scheduleSkillPath,
    resolveScope: async ({ cwd, sessionPath }) => {
      const catalog = await projects.list()
      const canonicalCwd = resolve(cwd)
      const project = catalog.find(
        (candidate) =>
          !candidate.inferred &&
          candidate.folders.some((folder) => {
            const root = resolve(folder)
            return canonicalCwd === root || canonicalCwd.startsWith(`${root}${process.platform === 'win32' ? '\\' : '/'}`)
          }),
      )
      if (!project) throw new Error('The agent is not running in an explicitly granted Prime Work project')
      if (!sessionPath) return { projectId: project.id }
      const scheduledSession = (await sessions.list(undefined, true)).find((candidate) => resolve(candidate.filePath) === resolve(sessionPath))
      return { projectId: project.id, sessionId: scheduledSession?.id }
    },
  })
  const ompScheduleBridge = new AgentScheduleBridge({
    service: schedules,
    harness: 'omp',
    skillPath: scheduleSkillPath,
    resolveScope: async ({ cwd, sessionPath }) => {
      const catalog = await ompProjects.list()
      const canonicalCwd = resolve(cwd)
      const project = catalog.find(
        (candidate) =>
          !candidate.inferred &&
          candidate.folders.some((folder) => {
            const root = resolve(folder)
            return canonicalCwd === root || canonicalCwd.startsWith(`${root}${process.platform === 'win32' ? '\\' : '/'}`)
          }),
      )
      if (!project) throw new Error('The agent is not running in an explicitly granted OMP Work project')
      if (!sessionPath) return { projectId: project.id }
      const scheduledSession = (await ompSessions.list(undefined, true)).find((candidate) => resolve(candidate.filePath) === resolve(sessionPath))
      return { projectId: project.id, sessionId: scheduledSession?.id }
    },
  })
  const piScheduleBridge = new AgentScheduleBridge({
    service: schedules,
    harness: 'pi',
    skillPath: scheduleSkillPath,
    resolveScope: async ({ cwd, sessionPath }) => {
      const catalog = await piProjects.list()
      const canonicalCwd = resolve(cwd)
      const project = catalog.find(
        (candidate) =>
          !candidate.inferred &&
          candidate.folders.some((folder) => {
            const root = resolve(folder)
            return canonicalCwd === root || canonicalCwd.startsWith(`${root}${process.platform === 'win32' ? '\\' : '/'}`)
          }),
      )
      if (!project) throw new Error('The agent is not running in an explicitly granted Pi Work project')
      if (!sessionPath) return { projectId: project.id }
      const scheduledSession = (await piSessions.list(undefined, true)).find((candidate) => resolve(candidate.filePath) === resolve(sessionPath))
      return { projectId: project.id, sessionId: scheduledSession?.id }
    },
  })
  const browserService = new AgentBrowserService({
    getGuest: (webContentsId) => {
      const contents = webContents.fromId(webContentsId)
      return contents && !contents.isDestroyed() ? contents : undefined
    },
  })
  agentBrowser = browserService
  const browserBridge = new AgentBrowserBridge({ service: browserService, terminals, extensionPath: primeBrowserExtensionPath, skillPath: browserSkillPath })
  const collaborationBridge = new AgentCollaborationBridge({
    extensionPath: collaborationExtensionPath,
    sessions: { prime: sessions, omp: ompSessions, pi: piSessions },
    agents: { prime: agents, omp: ompManager, pi: piManager },
    catalogs: { prime: providers, omp: ompCatalog, pi: piCatalog },
    disabledProviders: { prime: disabledProviders, omp: ompDisabledProviders, pi: piDisabledProviders },
    disabledModels: { prime: disabledModels, omp: ompDisabledModels, pi: piDisabledModels },
  })
  await Promise.all([scheduleBridge.start(), ompScheduleBridge.start(), piScheduleBridge.start(), browserBridge.start(), collaborationBridge.start()])
  agentScheduleBridges = [scheduleBridge, ompScheduleBridge, piScheduleBridge]
  agentBrowserBridge = browserBridge
  agentCollaborationBridge = collaborationBridge
  const revokeRuntimeCapabilities = (environment: NodeJS.ProcessEnv, runtimeScheduleBridge: AgentScheduleBridge): void => {
    const claims: Array<[string, { revoke(token: string | undefined): boolean }, string | undefined]> = [
      ['schedule', runtimeScheduleBridge, environment.PRIME_WORK_SCHEDULE_TOKEN],
      ['browser', browserBridge, environment.PRIME_WORK_BROWSER_TOKEN],
      ['collaboration', collaborationBridge, environment.VCLAW_COLLABORATION_TOKEN],
    ]
    for (const [name, bridge, token] of claims) {
      try {
        bridge.revoke(token)
      } catch (error) {
        console.error(`VizMaster failed to revoke ${name} runtime capability: ${boundedErrorMessage(error)}`)
      }
    }
  }
  agents.setRuntimeEnvironmentProvider((scope) => ({
    ...scheduleBridge.environmentFor(scope),
    ...(stateStore.getSettings().browserEnabled ? browserBridge.environmentFor(scope) : {}),
    ...collaborationBridge.environmentFor({ ...scope, harness: 'prime' }),
    PRIME_WORK_ASK_USER_EXTENSION_PATH: stateStore.getSettings().askUserEnabled && scope.interactive ? ompAskUserExtensionPath : undefined,
    VCLAW_MANAGES_ASK_USER: '1',
    // Prime's ExtensionAPI declares registerCommand/on, which is the whole surface the
    // SDK bundle uses (no tools, no typebox), and the manifest lists the capability for
    // all three harnesses — so omitting this variable silently cost Prime Work /vclaw.
    VCLAW_AGENT_EXTENSION_PATH: vclawAgentExtensionPath,
    // In-pane bind dance (D5 amendment 2): gate off the bundle's system-browser
    // auto-open of the signup claim URL — the Browser pane owns that navigation.
    VCLAW_MANAGES_OPEN_URL: '1',
    // Same VizShow-build runtime advertisement as extensionRuntimeEnvironment.
    VIZMASTER_NODE: process.execPath,
    VCLAW_CUA_DRIVER_PATH: stateStore.getSettings().computerUseEnabled ? (cuaDriver.executable() ?? undefined) : undefined,
    VCLAW_COMPUTER_USE_SKILL_PATH: stateStore.getSettings().computerUseEnabled && cuaDriver.executable() ? computerUseSkillPath : undefined,
  }))
  agents.setRuntimeStartListener((environment, info) => {
    browserBridge.bindSession(environment.PRIME_WORK_BROWSER_TOKEN, info.sessionFile)
    collaborationBridge.bindSession(environment.VCLAW_COLLABORATION_TOKEN, info.sessionFile, info.runtimeId)
  })
  agents.setRuntimeEndListener((environment) => revokeRuntimeCapabilities(environment, scheduleBridge))
  // OMP runtimes get the same capability-scoped brokers through OMP-flavored
  // extensions. OMP has no --skill flag, so their tool descriptions carry the
  // app-specific usage guidance while OMP's own skills stay discovery-based.
  const capabilityExtensionPaths: CapabilityExtensionPaths = {
    schedule: ompScheduleExtensionPath,
    browser: ompBrowserExtensionPath,
    askUser: ompAskUserExtensionPath,
    vclaw: vclawAgentExtensionPath,
    fintech: fintechExtensionPath,
    a2ui: a2uiAgentExtensionPath,
  }
  ompManager.setRuntimeEnvironmentProvider((scope) => ({
    ...extensionRuntimeEnvironment(
      ompScheduleBridge.environmentFor(scope),
      () => browserBridge.environmentFor(scope),
      capabilityExtensionPaths,
      stateStore.getSettings().askUserEnabled && scope.interactive,
      stateStore.getSettings().browserEnabled,
      peopleFocusEnvironment(),
    ),
    ...collaborationBridge.environmentFor({ ...scope, harness: 'omp' }),
    VCLAW_CUA_DRIVER_PATH: stateStore.getSettings().computerUseEnabled ? (cuaDriver.executable() ?? undefined) : undefined,
    VCLAW_COMPUTER_USE_SKILL_PATH: stateStore.getSettings().computerUseEnabled && cuaDriver.executable() ? computerUseSkillPath : undefined,
  }))
  ompManager.setRuntimeStartListener((environment, info) => {
    browserBridge.bindSession(environment.PRIME_WORK_BROWSER_TOKEN, info.sessionFile)
    collaborationBridge.bindSession(environment.VCLAW_COLLABORATION_TOKEN, info.sessionFile, info.runtimeId)
  })
  ompManager.setRuntimeEndListener((environment) => revokeRuntimeCapabilities(environment, ompScheduleBridge))
  // Pi runtimes receive the identical capability surface: pi's extension API
  // is the ancestor of OMP's, so the omp-work-* files are shared by design.
  piManager.setRuntimeEnvironmentProvider((scope) => ({
    ...extensionRuntimeEnvironment(
      piScheduleBridge.environmentFor(scope),
      () => browserBridge.environmentFor(scope),
      capabilityExtensionPaths,
      stateStore.getSettings().askUserEnabled && scope.interactive,
      stateStore.getSettings().browserEnabled,
    ),
    ...collaborationBridge.environmentFor({ ...scope, harness: 'pi' }),
    VCLAW_PI_FAST_MODE_EXTENSION_PATH: piFastModeExtensionPath,
    VCLAW_CUA_DRIVER_PATH: stateStore.getSettings().computerUseEnabled ? (cuaDriver.executable() ?? undefined) : undefined,
    VCLAW_COMPUTER_USE_SKILL_PATH: stateStore.getSettings().computerUseEnabled && cuaDriver.executable() ? computerUseSkillPath : undefined,
  }))
  piManager.setRuntimeStartListener((environment, info) => {
    browserBridge.bindSession(environment.PRIME_WORK_BROWSER_TOKEN, info.sessionFile)
    collaborationBridge.bindSession(environment.VCLAW_COLLABORATION_TOKEN, info.sessionFile, info.runtimeId)
  })
  piManager.setRuntimeEndListener((environment) => revokeRuntimeCapabilities(environment, piScheduleBridge))
  if (shutdownStarted) return
  const meta: AppMeta = {
    version: app.getVersion(),
    platform: process.platform,
    homeDir: homedir(),
    harnesses: initialHarnesses,
    product: describeProductProfile(productProfile),
  }
  smokeProductEvidence = {
    id: productProfile.id,
    harnesses: [...productProfile.harnesses],
    detected: HARNESS_IDS.filter((harness) => meta.harnesses[harness].path !== null),
    ...(seededOutcome ? { defaultProject: { status: seededOutcome.status, path: productProfile.defaultProject?.to } } : {}),
    // Only for products: the generic build's list is the user's own, and reporting it would put
    // their project names into a diagnostic marker.
    ...(productProfile.id === 'vclaw' || !smokeProjectEvidence ? {} : { projects: smokeProjectEvidence }),
  }
  const updates = new UpdateService(getAutoUpdater(), { enabled: app.isPackaged })
  updateService = updates
  const refreshHarnesses = async () => {
    const harnesses = offeredHarnesses(await discovery.refresh(), productProfile.harnesses)
    const currentSettings = await reconcileActiveHarness(stateStore, harnesses, productProfile.harnesses)
    meta.harnesses = harnesses
    return { meta: structuredClone(meta), settings: currentSettings }
  }
  trustedRendererUrl = resolveRendererUrl()
  // The per-prompt VizShow surface. Constructing it only WATCHES: the loopback listener binds on
  // the first URL the renderer asks for, so a desktop that never shows a build opens no port.
  const vizshow = new VizshowService()
  vizshowService = vizshow
  const shows = new ShowsService()
  showsService = shows
  // Migration step 1 (converged design §D): the prompt plane is constructed ONLY behind
  // `VCLAW_PROMPTS=1`. With the flag off nothing is built and no credential file is read, so
  // every `vclaw-suggestions:*` handler keeps answering `disabled` exactly as it did before.
  // Constructing is inert (no connection); `start()` below is what subscribes.
  if (shouldStartPrompts(process.env)) {
    const promptConfig = resolvePromptConfig(process.env)
    if (promptConfig.ok) {
      const config = promptConfig.config
      suggestionsService = new SuggestionsService({
        config,
        connector: () => connectSuggestionsNats(config),
      })
    } else {
      console.warn(`[vclaw-prompts] prompt plane not started: ${promptConfig.error}`)
    }
  }
  // One predicate for both vclaw services: LIVE spool vocabulary and room polling
  // are gated on the same harness-session fact.
  const isHarnessSessionOpen = (): boolean => (agents?.list().length ?? 0) > 0 || ompManager.list().length > 0 || piManager.list().length > 0
  const inboxService = new VclawInboxService({
    isSessionOpen: isHarnessSessionOpen,
  })
  // Roster is DEFAULT-ON for the member profile: an unset flag enables only
  // `vizmaster`, explicit VIZMASTER_ROSTER=1 enables any profile, and explicit
  // 0 disables even the member profile. Construction is
  // inert; with the flag off `start()` returns before polling or publishing.
  // The room is EXPLICIT (ruling 2: no default room) because the installed vclaw
  // CLI exposes no machine-readable joined-room report — see roster-service.ts.
  // Presence publisher (§7.3 probe hook): opt-in on top of the roster flag
  // (VIZMASTER_ROSTER_PUBLISH=1 — publish implies read for the live map).
  // Constructed BEFORE the roster service so the service's hbLive seam reads
  // the live heartbeat map; each beat triggers a presence-only refresh.
  // Construction is inert; with either flag off nothing connects or publishes.
  rosterPresencePublisher = new RosterPresencePublisher({
    publishEnabled: publishEnabled(),
    rosterEnabled: rosterEnabled(process.env, productProfile.id),
    sdkRoot: vclawSdkRootDirectory(),
    onBeat: () => rosterService.refreshFromPresence?.(),
  })
  // R10 identity resolution (People-tab completeness): constructed ONCE, next
  // to the roster service, on its own flag (`VIZMASTER_IDENTITY_RESOLVE=1`;
  // vgate URL from `VIZMASTER_VGATE_URL`, default `https://api.vclawhub.com`).
  // Flag-off construction is INERT — `resolve()` answers null without any
  // fetch and no network module is touched at import time.
  const identityResolver = createIdentityResolver(identityResolveGate())
  // D-1 consent READ (People-tab completeness, wave 2): same one-shot
  // construction rule, on its own flag (`VIZMASTER_CONSENT_READ=1`, same
  // `VIZMASTER_VGATE_URL` / default endpoint). Flag-off construction is INERT —
  // `read()` answers null without any fetch — and the reader is passed to the
  // roster service ONLY when enabled, so a flag-off desktop keeps today's
  // byte-identical snapshots (no `consentVerdict` field anywhere).
  const consentGate = consentReadGate()
  const consentReader = consentGate.enabled ? createConsentClient(consentGate) : undefined
  // The People pane's rooms seam reads the SAME clients: its roster resolves
  // handles and projects consent through the G2 map instead of forcing 'none'.
  setPeopleRoomsConsent({
    identityResolver,
    ...(consentReader !== undefined ? { consentReader } : {}),
  })
  const rosterService = new VclawRosterService({
    enabled: rosterEnabled(process.env, productProfile.id),
    room: process.env[ROSTER_ROOM_ENV],
    isSessionOpen: isHarnessSessionOpen,
    inboxSnapshot: () => inboxService.snapshot(),
    hbLive: () => rosterPresencePublisher?.hbLive() ?? new Map(),
    identityResolver,
    consentReader,
  })
  // A2UI publication (S2): flag-gated like every mesh surface (VIZMASTER_A2UI=1).
  // Construction is INERT — the rooms seam is created lazily on the first publish
  // attempt — so a flag-off desktop keeps zero extra connections, `services.a2ui`
  // stays absent, and every `a2ui:*` channel answers fail-closed (`disabled`).
  if (isA2uiEnabled()) a2uiService = createA2uiService()
  // Compose the publication service into the focus bridge: the composer's
  // `vclaw_a2ui_emit` tool publishes through it. Flag-off (or a reset) keeps the
  // handler absent, so every emission answers `a2ui_disabled` — fail closed.
  setA2uiEmissionHandler(a2uiService === undefined ? undefined : (message) => a2uiService!.publishSurface(message))
  ipc = registerIpc(
    {
      providerSetup,
      meta,
      refreshHarnesses,
      projects,
      checkouts,
      sessions,
      agents,
      terminals,
      git,
      plugins,
      providers,
      settings,
      updates,
      cuaDriver,
      heartbeats,
      schedules,
      browser: browserService,
      voice,
      pets,
      popupApplicationMenu,
      setTitleBarTheme,
      inbox: inboxService,
      roster: rosterService,
      a2ui: a2uiService ?? undefined,
      vizshow,
      shows,
      registry: registrySync,
      suggestions: suggestionsService ?? undefined,
      omp: { projects: ompProjects, sessions: ompSessions, agents: ompManager, catalog: ompCatalog, plugins: ompPlugins },
      pi: { projects: piProjects, sessions: piSessions, agents: piManager, catalog: piCatalog, plugins: piPlugins },
      applyInterfaceZoom,
    },
    trustedRendererUrl,
  )
  inboxService.start()
  // Flag-off resolves immediately; flag-on performs the first gated poll.
  void rosterService.start()
  // Fire-and-forget: a missing human store or dead mesh must not delay startup
  // (the publisher logs and stays inert rather than throwing).
  void rosterPresencePublisher.start()
  vizshow.start()
  shows.start()
  // Fire-and-forget by design: a dead broker must not delay startup (the service's own
  // connection attempt catches and logs; consent/catalogue retry later).
  void suggestionsService?.start()
  // Both managers share the one renderer forwarding path: envelopes carry the
  // runtimeId and RuntimeInfo carries the harness, so the renderer can route.
  const forwardAgentEvent = (envelope: PrimeEventEnvelope): void => {
    const renderer = mainWindow?.webContents
    if (!shutdownStarted && renderer && !renderer.isDestroyed() && isTrustedRendererUrl(renderer.getURL(), trustedRendererUrl) && isTrustedRendererUrl(renderer.mainFrame.url, trustedRendererUrl)) {
      renderer.send('agent:event', envelope)
    }
  }
  agents.setEventSink(forwardAgentEvent)
  ompManager.setEventSink(forwardAgentEvent)
  piManager.setEventSink(forwardAgentEvent)
  providers.setEventSink((event: ProviderAuthEvent) => {
    const renderer = mainWindow?.webContents
    if (!shutdownStarted && renderer && !renderer.isDestroyed() && isTrustedRendererUrl(renderer.getURL(), trustedRendererUrl) && isTrustedRendererUrl(renderer.mainFrame.url, trustedRendererUrl)) {
      renderer.send('providers:auth-event', event)
    }
  })
  updates.setEventSink((state: AppUpdateState) => {
    const renderer = mainWindow?.webContents
    if (!shutdownStarted && renderer && !renderer.isDestroyed() && isTrustedRendererUrl(renderer.getURL(), trustedRendererUrl) && isTrustedRendererUrl(renderer.mainFrame.url, trustedRendererUrl)) {
      renderer.send('updates:changed', state)
    }
  })
  installApplicationMenu({
    appName: 'VizMaster',
    updatesEnabled: updates.isEnabled(),
    openPeople: () => {
      void openPeopleUiWindow({ isSessionOpen: isHarnessSessionOpen })
    },
    closeWindow: () => {
      const window = mainWindow
      if (!window || window.isDestroyed()) app.quit()
      else window.close()
    },
    checkForUpdates: createManualUpdateCheck(
      () => updates.check(),
      async (notification) => {
        await dialog.showMessageBox({
          type: notification.type,
          title: 'VizMaster',
          message: notification.message,
          detail: notification.detail,
        })
      },
    ),
  })
  backgroundMode.start()
  const window = await ensureWindow()
  splash?.deliverTo(window?.webContents ?? null)
  // The branded startup chime: same authority as the scene swap, same moment as the
  // logo overlay — the main process, at the member splash. The renderer defines the
  // player (public/vclaw-splash-chime.js, an original NES-idiom composition — actual
  // Nintendo audio is copyrighted); the call is fire-and-forget and a missing player
  // (generic build, devtools experiment) is never an error.
  if (splash && window && !window.isDestroyed()) {
    // The chime module is self-hosted (public/vclaw-splash-chime.js, served by the
    // renderer's own origin), loaded ONLY at the member splash moment via dynamic
    // import — CSP script-src 'self' permits it, the overlay stays script-free,
    // and the generic build never loads it at all. splash.holdMs is the SAME value
    // the scene swap waits, so the piece is timed to end with the logo set; the
    // player's own watchdog fades it out early if the overlay leaves sooner.
    void window.webContents
      .executeJavaScript(`import('/vclaw-splash-chime.js')` + `.then(() => (window.__vclawSplashChime ? window.__vclawSplashChime(${splash.holdMs}) : false))` + `.catch(() => false)`, true)
      .catch(() => {})
  }
  if (packagedSmokeMarkerFile) {
    await runPackagedSmoke(window, packagedSmokeMarkerFile)
    return
  }
  updates.start()
}

/**
 * Reports packaged readiness once the trusted renderer has completed an
 * authorized IPC round trip, then quits. The launcher owns the deadline, so
 * nothing here polls or waits on a timer.
 */
async function runPackagedSmoke(window: BrowserWindow | null, markerPath: string): Promise<void> {
  if (!window || window.isDestroyed()) throw new Error('Packaged smoke mode could not open the renderer window')
  if (!ipc) throw new Error('Packaged smoke mode has no registered IPC surface to observe')
  await ipc.whenRendererReady
  const marker = serializePackagedSmokeMarker(packagedSmokeMarker(trustedRendererUrl, app.getVersion(), smokeProductEvidence))
  await writeFile(markerPath, marker, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
  console.log(`${PACKAGED_SMOKE_READY_EVENT} ${trustedRendererUrl}`)
  shutdownApproved = true
  app.quit()
}

const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) app.quit()
else
  void app
    .whenReady()
    .then(async () => {
      // Parsed from the first instance's own argv only: a second-instance command
      // line must never be able to make a running application write a marker and quit.
      const requestedSmokeMarker = packagedSmokeMarkerPath(process.argv)
      if (requestedSmokeMarker) {
        if (!app.isPackaged) throw new Error('Packaged smoke mode is only available in packaged builds')
        packagedSmokeMarkerFile = requestedSmokeMarker
      }
      registerRendererProtocol()
      let wasOpenedAtLogin = false
      if (process.platform === 'darwin' && app.isPackaged) {
        try {
          wasOpenedAtLogin = app.getLoginItemSettings().wasOpenedAtLogin
        } catch {
          /* The explicit flag remains available if the OS lookup fails. */
        }
      }
      startInBackground = shouldStartInBackground(process.argv, wasOpenedAtLogin)
      if (process.platform === 'darwin') {
        app.setActivationPolicy(startInBackground ? 'accessory' : 'regular')
        if (!startInBackground) app.dock?.setIcon(appIconPath())
      }
      const browserSession = session.defaultSession
      browserSession.setPermissionRequestHandler((contents, permission, callback, details) => {
        const mediaTypes = permission === 'media' && 'mediaTypes' in details ? details.mediaTypes : undefined
        callback(permission === 'media' && isAllowedRendererAudioPermission(contents.getURL(), contents.mainFrame.url, trustedRendererUrl, mediaTypes))
      })
      browserSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
        Boolean(
          contents &&
            permission === 'media' &&
            details.isMainFrame &&
            isAllowedRendererAudioPermission(contents.getURL(), contents.mainFrame.url, trustedRendererUrl, details.mediaType ? [details.mediaType] : undefined),
        ),
      )
      const browserProfile = session.fromPartition(BROWSER_PARTITION)
      browserProfile.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
      browserProfile.setPermissionCheckHandler(() => false)
      if (app.isPackaged) {
        browserSession.webRequest.onHeadersReceived((details, callback) => {
          callback({
            responseHeaders: {
              ...details.responseHeaders,
              'Content-Security-Policy': [RENDERER_CONTENT_SECURITY_POLICY],
            },
          })
        })
      }
      await bootstrap()
      app.on('second-instance', () => {
        if (!shutdownStarted) revealApplication('second instance')
      })
      app.on('activate', () => {
        if (!shutdownStarted && (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible())) revealApplication('activation')
      })
    })
    .catch((error: unknown) => {
      const failureDialog = startupFailureDialog(error)
      if (failureDialog) dialog.showErrorBox(failureDialog.title, failureDialog.detail)
      if (!shutdownStarted) console.error(`VizMaster failed to start: ${boundedErrorMessage(error)}`)
      app.quit()
    })

app.on('window-all-closed', () => {
  routeAllWindowsClosed(shutdownStarted, backgroundMode, () => app.quit())
})

app.on('before-quit', (event) => {
  if (shutdownStarted) return
  if (!shutdownApproved) {
    const prompt = pendingShutdownPrompt()
    if (prompt) {
      event.preventDefault()
      if (!confirmingShutdown) requestShutdown(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? mainWindow : null, prompt)
      return
    }
  }
  event.preventDefault()
  shutdownStarted = true

  const registration = ipc
  ipc = null
  registration?.dispose()
  backgroundMode?.dispose()
  updateService?.dispose()
  void closePeopleUiWindow()
  setPeopleRoomsConsent(undefined)
  agents?.beginShutdown()
  ompAgents?.beginShutdown()
  piAgents?.beginShutdown()
  beginProcessShutdown()
  beginPluginDiscoveryShutdown()
  downloads?.cancelAll()
  providerService?.cancelAll()
  agentBrowser?.beginShutdown()
  void settleShutdown([
    closePeopleFocusBridge(),
    vizshowService?.stop() ?? Promise.resolve(),
    Promise.resolve(showsService?.stop()),
    suggestionsService?.stop() ?? Promise.resolve(),
    rosterPresencePublisher?.stop() ?? Promise.resolve(),
    a2uiService?.stop() ?? Promise.resolve(),
    ...agentScheduleBridges.map((bridge) => bridge.stop()),
    agentBrowserBridge?.stop() ?? Promise.resolve(),
    agentCollaborationBridge?.stop() ?? Promise.resolve(),
    automation?.stop() ?? Promise.resolve(),
    terminals?.killAll() ?? Promise.resolve(),
    agents?.stopAll() ?? Promise.resolve(),
    ompAgents?.stopAll() ?? Promise.resolve(),
    piAgents?.stopAll() ?? Promise.resolve(),
    stopChildProcesses(),
  ])
    .then(async () => {
      // Await the drain so the final persist lands before the process exits.
      try {
        await store?.beginShutdown()
      } catch (error) {
        console.error(`VizMaster store shutdown failed: ${boundedErrorMessage(error)}`)
      }
    })
    .finally(() => {
      // The graceful work above has completed (children stopped, store drained).
      // The native quit path can stall after will-quit in packaged builds, so
      // terminate deterministically; before-quit/will-quit already ran.
      app.exit(0)
    })
})
