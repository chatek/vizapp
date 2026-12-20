import { ipcMain, shell, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'
import type { ApplicationMenuName, AppMeta, ConnectAgentStep, HarnessId, SessionChangeEvent, TitleBarTheme } from '../../src/types/api'
import type { AgentRpcManager } from './agent-rpc'
import type { GitService } from './git'
import type { CuaDriverService } from './cua-driver'
import type { ModelCatalogProvider } from './model-catalog'
import { providerSetupFamilies, VCLAW_LLM_BASE_URL, VCLAW_LLM_STANZA_SPEC, type ProviderSetupService } from './provider-setup'
import type { PluginService } from './plugins'
import type { PetService } from './pets'
import type { PrimeProviderService } from './providers'
import type { ProjectService } from './projects'
import type { CheckoutService } from './checkouts'
import type { SettingsService } from './settings-schedules'
import type { AutomationService } from './schedules/service'
import type { HeartbeatService } from './schedules/heartbeats'
import type { SessionService } from './sessions'
import type { VclawInboxService } from './inbox-service'
import { emptyRosterSnapshot, type VclawRosterService } from './roster-service'
import { FabricIntentExecutor } from './fabric-intents'
import type { TerminalService } from './terminal'
import type { VoiceService } from './voice'
import { getManualUpdateAvailability } from './manual-update'
import type { AgentBrowserService } from './browser/agent-service'
import { isRecord, requireExistingPath, requireRecord, requireString, requireWebUrl } from './validation'
import type { A2uiPersonCardInput } from '../../src/types/a2ui'
import type { A2uiService } from './people/a2ui-service'
import type { SuggestionsService } from './suggestions-service'
import type { ShowsService } from './shows-service'
import { newestShowBuild } from './shows-service'
import type { VizshowService } from './vizshow-service'
import type { RegistrySyncService } from './registry-sync'
import { ensureProjectPreview } from './vizmaster-preview'
import { findVizShowForSession } from './vizshow-session'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { vizmasterHome } from './vizshow-service'
import { connectVclawIdentity } from './vclaw-identity'

interface Services {
  meta: AppMeta
  refreshHarnesses(): Promise<{ meta: AppMeta; settings: ReturnType<SettingsService['get']> }>
  popupApplicationMenu(sender: WebContents, menu: ApplicationMenuName, x: number, y: number): boolean
  setTitleBarTheme(sender: WebContents, theme: TitleBarTheme): boolean
  projects: ProjectService
  checkouts: Record<HarnessId, CheckoutService>
  sessions: SessionService
  agents: AgentRpcManager
  terminals: TerminalService
  git: GitService
  plugins: PluginService
  /** Member-profile provider setup; null for the generic app (member-only surface). */
  providerSetup: ProviderSetupService | null
  providers: PrimeProviderService
  settings: SettingsService
  cuaDriver: CuaDriverService
  heartbeats: HeartbeatService
  schedules: AutomationService
  browser: AgentBrowserService
  voice: VoiceService
  pets: PetService
  /** OMP-harness counterparts; always constructed, even when the omp CLI is absent. */
  omp: HarnessServices
  /** Pi-harness counterparts; always constructed, even when the pi CLI is absent. */
  pi: HarnessServices
  /** Applies the persisted interface scale to every live app renderer. */
  applyInterfaceZoom?(scale: number): void
  /** vclaw inbox: reads the frozen spool and pushes state changes. */
  inbox: VclawInboxService
  /**
   * vclaw roster: flag-gated room membership poll with the spool fallback.
   * Optional so suites that exercise other channels keep compiling; absent
   * means every roster channel answers an honest "not available" snapshot.
   */
  roster?: VclawRosterService
  /**
   * People-surface intent executor (connect → `follow`; the rest fail closed).
   * Optional: when absent but `roster` is present, `registerIpc` constructs the
   * default executor over that roster, so the live wiring needs no extra
   * composition step. Suites may inject a stub instead.
   */
  fabricIntents?: FabricIntentExecutor
  /** Per-prompt VizShow builds: the loopback static server and the build watch. */
  vizshow: VizshowService
  /** Creator-composed shows (`~/.vizmaster/shows/`), announced on each SHOW.json change. */
  shows: ShowsService
  /**
   * Local build → registry draft sync. Optional so suites and pre-sync builds
   * that never touch this channel still compile; absent answers an empty state
   * and an honest "not available" sync result.
   */
  registry?: RegistrySyncService
  /**
   * Shared prompt auto-complete: NATS subscriber + invoke bridge (contract §4). ABSENT while
   * `VCLAW_PROMPTS` is off — that absence is how the flag reaches the IPC layer, where every
   * call then answers `{ok:false,error:'disabled'}`.
   */
  suggestions?: SuggestionsService
  /**
   * S2 A2UI publication over the ARC room seam. Optional and fail-closed: ABSENT
   * (flag off / not constructed) the send answers `{ok:false,error:'disabled'}` and no
   * `a2ui:surfaces` publisher is registered.
   */
  a2ui?: A2uiService
}

interface HarnessServices {
  projects: ProjectService
  sessions: SessionService
  agents: AgentRpcManager
  catalog: ModelCatalogProvider
  plugins: PluginService
}

/** Strict enum gate for the untrusted optional harness argument; absence means 'prime'. */
function requireHarness(value: unknown): HarnessId {
  if (value === undefined) return 'prime'
  if (value === 'prime' || value === 'omp' || value === 'pi') return value
  throw new TypeError('Invalid harness')
}

function requireApplicationMenu(value: unknown): ApplicationMenuName {
  if (value === 'file' || value === 'edit' || value === 'view' || value === 'window' || value === 'help') return value
  throw new TypeError('Invalid application menu')
}

function requireMenuCoordinate(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 10_000) throw new TypeError('Invalid menu coordinate')
  return Math.round(value)
}

function requireTitleBarTheme(value: unknown): TitleBarTheme {
  if (value === 'light' || value === 'dark') return value
  throw new TypeError('Invalid title-bar theme (expected light|dark)')
}

type IpcEvent = IpcMainInvokeEvent | IpcMainEvent

export function isTrustedRendererUrl(url: string, expectedRendererUrl: string): boolean {
  try {
    const actual = new URL(url)
    const expected = new URL(expectedRendererUrl)
    // Fragments never cross the document/security boundary; allow in-document anchors only.
    actual.hash = ''
    expected.hash = ''
    return actual.href === expected.href
  } catch { return false }
}

export interface IpcRegistration {
  authorize(webContents: WebContents): void
  revoke(webContentsId: number): void
  dispose(): void
  /**
   * Resolves on the renderer bootstrap's first `app:get-meta` invoke, which
   * only reaches its handler once `verify` has admitted an authorized sender on
   * the trusted main frame. Nothing else observes it, so no verification work
   * is added to the shared invoke path.
   */
  whenRendererReady: Promise<void>
}

let activeIpcRegistration: IpcRegistration | null = null

/**
 * Duck-typed guard for the OPTIONAL injected executor. Suites that stub the
 * whole `Services` surface return a bare `vi.fn()` for every property, so a
 * truthy value is not enough; a real executor must expose both methods.
 */
function isFabricIntentExecutor(value: unknown): value is FabricIntentExecutor {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as { dispatch?: unknown; onResult?: unknown }
  return typeof candidate.dispatch === 'function' && typeof candidate.onResult === 'function'
}

/** A VizShow id as the broker accepts it (segment alphabet, bounded length). */
function requireVizShowId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)) {
    throw new TypeError('Invalid VizShow id')
  }
  return value
}

/** A recipient's share code: the keyed `subHmac` digest, never a raw subject. */
function requireShareCode(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) {
    throw new TypeError('Invalid share code (expected 64 lowercase hex characters)')
  }
  return value
}

/**
 * Session files accepted by the session→VizShow resolver: JSONL transcripts under a harness
 * session root (member or generic). Anything else is refused — the renderer must not be able
 * to make the main process read an arbitrary path.
 */
function isSessionFile(candidate: string): boolean {
  if (!candidate.endsWith('.jsonl')) return false
  const roots = [
    join(vizmasterHome(), 'agent', 'sessions'),
    join(homedir(), '.omp', 'agent', 'sessions'),
    join(homedir(), '.pi', 'agent', 'sessions'),
  ].map((root) => resolve(root))
  return roots.some((root) => candidate === root || candidate.startsWith(`${root}/`))
}

export function registerIpc(services: Services, expectedRendererUrl: string): IpcRegistration {
  if (activeIpcRegistration) {
    console.warn('registerIpc called while a previous registration was still active; disposing the previous registration')
    activeIpcRegistration.dispose()
  }
  const authorized = new Map<number, WebContents>()
  const invokeChannels: string[] = []
  const eventChannels: string[] = []
  let closed = false
  let announceRendererReady: (() => void) | null = null
  const whenRendererReady = new Promise<void>((resolve) => { announceRendererReady = resolve })

  const verify = (event: IpcEvent): void => {
    const trustedFrame = event.senderFrame === event.sender.mainFrame
      && isTrustedRendererUrl(event.senderFrame.url, expectedRendererUrl)
      && isTrustedRendererUrl(event.sender.getURL(), expectedRendererUrl)
    if (closed || !authorized.has(event.sender.id) || event.sender.isDestroyed() || !trustedFrame) throw new Error('IPC sender is not authorized')
  }
  const handle = (channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown | Promise<unknown>): void => {
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, (event, ...args) => { verify(event); return listener(event, ...args) })
    invokeChannels.push(channel)
  }
  const on = (channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void): void => {
    const wrapped = (event: IpcMainEvent, ...args: unknown[]) => {
      try { verify(event); listener(event, ...args) } catch (error) { console.warn(`Rejected ${channel}:`, error instanceof Error ? error.message : error) }
    }
    // Symmetric with handle(): these are private fixed channels, so any prior listener is stale.
    ipcMain.removeAllListeners(channel)
    ipcMain.on(channel, wrapped)
    eventChannels.push(channel)
  }

  const projectServices: Record<HarnessId, ProjectService> = { prime: services.projects, omp: services.omp.projects, pi: services.pi.projects }
  const sessionServices: Record<HarnessId, SessionService> = { prime: services.sessions, omp: services.omp.sessions, pi: services.pi.sessions }
  const agentManagers: Record<HarnessId, AgentRpcManager> = { prime: services.agents, omp: services.omp.agents, pi: services.pi.agents }
  const pluginServices: Record<HarnessId, PluginService> = { prime: services.plugins, omp: services.omp.plugins, pi: services.pi.plugins }
  const projectsFor = (harness: HarnessId): ProjectService => projectServices[harness]
  const checkoutsFor = (harness: HarnessId): CheckoutService => services.checkouts[harness]
  const sessionsFor = (harness: HarnessId): SessionService => sessionServices[harness]
  const agentsFor = (harness: HarnessId): AgentRpcManager => agentManagers[harness]
  const pluginsFor = (harness: HarnessId): PluginService => pluginServices[harness]
  // Runtime ids route by ownership; ids no manager owns fall through to the
  // Prime manager so requireRuntime keeps its exact not-found semantics.
  const agentsForRuntime = (runtimeId: unknown): AgentRpcManager => {
    if (typeof runtimeId === 'string') {
      for (const manager of [services.omp.agents, services.pi.agents]) if (manager.has(runtimeId)) return manager
    }
    return services.agents
  }
  /**
   * Routes a session file to the harness whose validated session root contains
   * it, using each service's own canonicalizing path authorization (never
   * substring checks). Paths no root accepts rethrow the Prime error, so
   * rejection shape and text are unchanged.
   */
  const sessionsForPath = async (filePath: unknown): Promise<{ harness: HarnessId; service: SessionService }> => {
    try {
      await services.sessions.requireSessionPath(filePath)
      return { harness: 'prime', service: services.sessions }
    } catch (primeError) {
      for (const harness of ['omp', 'pi'] as const) {
        try { await sessionServices[harness].requireSessionPath(filePath) } catch { continue }
        return { harness, service: sessionServices[harness] }
      }
      throw primeError
    }
  }
  /** OMP and pi credentials stay CLI-owned; desktop-only visibility is routed separately below. */
  const cliOwnedProviderAuth: Partial<Record<HarnessId, string>> = {
    omp: 'OMP provider authentication is managed by the omp CLI',
    pi: 'Pi provider authentication is managed by the pi CLI',
  }
  const requirePrimeProviderAuth = (harness: unknown): void => {
    const rejection = cliOwnedProviderAuth[requireHarness(harness)]
    if (rejection) throw new Error(rejection)
  }

  handle('app:get-meta', () => {
    announceRendererReady?.()
    announceRendererReady = null
    return services.meta
  })
  handle('app:refresh-harnesses', () => services.refreshHarnesses())
  handle('app:popup-menu', (event, menu, x, y) => services.popupApplicationMenu(event.sender, requireApplicationMenu(menu), requireMenuCoordinate(x), requireMenuCoordinate(y)))
  handle('app:set-title-bar-theme', (event, theme) => services.setTitleBarTheme(event.sender, requireTitleBarTheme(theme)))
  handle('manual-update:latest', () => getManualUpdateAvailability())
  handle('app:open-external', async (_event, url) => {
    try { await shell.openExternal(requireWebUrl(url, { mailto: true }), { activate: true }); return true } catch (error) {
      console.warn('Rejected app:open-external:', error instanceof Error ? error.message : error)
      return false
    }
  })
  handle('app:reveal-path', async (_event, path) => {
    let requested: string
    try { requested = await requireExistingPath(path) } catch (error) {
      console.warn('Rejected app:reveal-path:', error instanceof Error ? error.message : error)
      return false
    }
    const authorizations: Array<() => Promise<string> | string> = [
      () => services.projects.authorizePath(requested),
      () => services.sessions.requireSessionPath(requested),
      () => services.plugins.authorizeReveal(requested),
      () => services.omp.projects.authorizePath(requested),
      () => services.omp.sessions.requireSessionPath(requested),
      () => services.omp.plugins.authorizeReveal(requested),
      () => services.pi.projects.authorizePath(requested),
      () => services.pi.sessions.requireSessionPath(requested),
      () => services.pi.plugins.authorizeReveal(requested),
    ]
    for (const authorize of authorizations) {
      let authorized: string
      try { authorized = await authorize() } catch { continue /* denial here defers to the next authorization domain */ }
      try {
        shell.showItemInFolder(authorized)
        return true
      } catch (error) {
        console.warn('Rejected app:reveal-path:', error instanceof Error ? error.message : error)
        return false
      }
    }
    console.warn('Rejected app:reveal-path: no authorization domain covers the path')
    return false
  })
  handle('projects:list', (_event, harness) => projectsFor(requireHarness(harness)).list())
  handle('projects:list-files', (_event, root, harness) => projectsFor(requireHarness(harness)).listFiles(root))
  handle('projects:list-checkouts', (_event, projectId, harness) => checkoutsFor(requireHarness(harness)).list(projectId))
  handle('projects:execute-checkout', (_event, projectId, action, harness) => checkoutsFor(requireHarness(harness)).execute(projectId, action))
  handle('projects:add', (_event, harness) => projectsFor(requireHarness(harness)).add())
  handle('projects:grant-inferred', (_event, path, harness) => projectsFor(requireHarness(harness)).grantInferred(path))
  handle('projects:remove', (_event, id, harness) => projectsFor(requireHarness(harness)).remove(id))
  handle('projects:touch', (_event, id, harness) => projectsFor(requireHarness(harness)).touch(id))
  handle('projects:pin', (_event, id, pinned, harness) => projectsFor(requireHarness(harness)).setPinned(id, pinned))
  handle('projects:update-scripts', (_event, id, scripts, harness) => projectsFor(requireHarness(harness)).updateScripts(id, scripts))
  handle('projects:mark-setup-started', (_event, id, setup, harness) => projectsFor(requireHarness(harness)).markSetupStarted(id, setup))
  handle('projects:finish-setup', (_event, id, setup, exitCode, harness) => projectsFor(requireHarness(harness)).finishSetup(id, setup, exitCode))

  handle('sessions:list', (_event, projectPath, includeArchived, harness, force) => sessionsFor(requireHarness(harness)).list(projectPath, includeArchived, force))
  handle('sessions:read', async (_event, filePath) => (await sessionsForPath(filePath)).service.read(filePath))
  handle('sessions:follow-up', async (_event, filePath, message, intent) => {
    const routed = await sessionsForPath(filePath)
    // Daemon-socket follow-up is Prime-only; an OMP or pi session answers
    // exactly like an inactive Prime session instead of a new error shape.
    if (routed.harness !== 'prime') return false
    return routed.service.followUp(filePath, message, intent)
  })
  handle('sessions:rename', async (_event, filePath, title) => (await sessionsForPath(filePath)).service.rename(filePath, title))
  handle('sessions:archive', async (_event, filePath, archived) => {
    const routed = await sessionsForPath(filePath)
    const result = await routed.service.archive(filePath, archived)
    if (archived === true) {
      services.browser.closeForSession(filePath)
      await services.terminals.killForSession(filePath)
    }
    return result
  })
  // Delete is LISTING-ONLY. The service records the path in
  // `removedSessions`; it never unlinks, renames or moves the session file or
  // the VizShow builds the session produced. Like archive, it releases the
  // session's browser tab and terminals before hiding the row.
  handle('sessions:remove', async (_event, filePath, removed) => {
    const routed = await sessionsForPath(filePath)
    const result = await routed.service.remove(filePath, removed)
    if (removed === true) {
      services.browser.closeForSession(filePath)
      await services.terminals.killForSession(filePath)
    }
    return result
  })

  handle('agent:start', (_event, rawOptions) => {
    const options = requireRecord(rawOptions, 'options')
    const harness = requireHarness(options.harness)
    // The manager start schema rejects unknown keys; the routing field must
    // not reach it.
    const { harness: _harness, ...startOptions } = options
    return agentsFor(harness).start(startOptions)
  })
  handle('agent:command', (_event, runtimeId, command) => agentsForRuntime(runtimeId).command(runtimeId, command))
  handle('agent:stop', (_event, runtimeId) => agentsForRuntime(runtimeId).stop(runtimeId))
  handle('agent:list', () => [...services.agents.list(), ...services.omp.agents.list(), ...services.pi.agents.list()])

  const providerCatalog = (force = false) => services.providers.catalog(force, new Set(services.settings.get().disabledProviders), new Set(services.settings.get().disabledModels))
  const ompProviderCatalog = (force = false) => services.omp.catalog.catalog(force, new Set(services.settings.get().ompDisabledProviders), new Set(services.settings.get().ompDisabledModels))
  const piProviderCatalog = (force = false) => services.pi.catalog.catalog(force, new Set(services.settings.get().piDisabledProviders), new Set(services.settings.get().piDisabledModels))
  const providerCatalogs: Record<HarnessId, (force?: boolean) => ReturnType<ModelCatalogProvider['catalog']>> = {
    prime: providerCatalog, omp: ompProviderCatalog, pi: piProviderCatalog,
  }
  /** Desktop-owned provider/model visibility settings keys per harness. */
  const disabledProvidersKeys = { prime: 'disabledProviders', omp: 'ompDisabledProviders', pi: 'piDisabledProviders' } as const
  const disabledModelsKeys = { prime: 'disabledModels', omp: 'ompDisabledModels', pi: 'piDisabledModels' } as const
  handle('providers:catalog', (_event, force, harness) => providerCatalogs[requireHarness(harness)](force === true))
  handle('providers:save-api-key', async (_event, providerId, apiKey, harness) => {
    requirePrimeProviderAuth(harness)
    await services.providers.saveApiKey(providerId, apiKey)
    return providerCatalog(true)
  })
  handle('providers:logout', async (_event, providerId, harness) => {
    requirePrimeProviderAuth(harness)
    await services.providers.logout(providerId)
    return providerCatalog(true)
  })
  handle('providers:set-enabled', async (_event, providerId, enabled, harness) => {
    const target = requireHarness(harness)
    const id = requireString(providerId, 'providerId', { min: 1, max: 128, trim: true })
    if (typeof enabled !== 'boolean') throw new TypeError('enabled must be a boolean')
    const catalog = await providerCatalogs[target]()
    if (!catalog.providers.some((provider) => provider.id === id)) throw new Error('Provider was not found')
    const providerSettingsKey = disabledProvidersKeys[target]
    const modelSettingsKey = disabledModelsKeys[target]
    const settings = services.settings.get()
    const disabledProviders = new Set(settings[providerSettingsKey])
    const disabledModels = new Set(settings[modelSettingsKey])
    if (enabled) {
      disabledProviders.delete(id)
      for (const model of catalog.models) if (model.provider === id) disabledModels.delete(model.key)
    } else disabledProviders.add(id)
    await services.settings.update({
      [providerSettingsKey]: [...disabledProviders].sort(),
      [modelSettingsKey]: [...disabledModels].sort(),
    })
    return providerCatalogs[target]()
  })
  handle('providers:set-disabled', async (_event, providerIds, harness) => {
    const target = requireHarness(harness)
    if (!Array.isArray(providerIds) || providerIds.length > 256) throw new TypeError('providerIds must be a bounded array')
    const ids = [...new Set(providerIds.map((value, index) => requireString(value, `providerIds[${index}]`, { min: 1, max: 128, trim: true })))].sort()
    const catalog = await providerCatalogs[target]()
    const known = new Set(catalog.providers.map((provider) => provider.id))
    if (ids.some((id) => !known.has(id))) throw new Error('Provider was not found')
    const providerSettingsKey = disabledProvidersKeys[target]
    const modelSettingsKey = disabledModelsKeys[target]
    const disabledModels = ids.length ? services.settings.get()[modelSettingsKey] : []
    await services.settings.update({ [providerSettingsKey]: ids, [modelSettingsKey]: disabledModels })
    return providerCatalogs[target]()
  })
  handle('providers:set-model-enabled', async (_event, modelKey, enabled, harness) => {
    const target = requireHarness(harness)
    const key = requireString(modelKey, 'modelKey', { min: 3, max: 385, trim: true })
    if (typeof enabled !== 'boolean') throw new TypeError('enabled must be a boolean')
    const catalog = await providerCatalogs[target]()
    const model = catalog.models.find((candidate) => candidate.key === key)
    if (!model) throw new Error('Model was not found')
    const provider = catalog.providers.find((candidate) => candidate.id === model.provider)
    if (!provider) throw new Error('Provider was not found')
    const providerSettingsKey = disabledProvidersKeys[target]
    const modelSettingsKey = disabledModelsKeys[target]
    const settings = services.settings.get()
    const disabledProviders = new Set(settings[providerSettingsKey])
    const disabledModels = new Set(settings[modelSettingsKey])
    const siblingKeys = catalog.models.filter((candidate) => candidate.provider === model.provider).map((candidate) => candidate.key)
    if (enabled) {
      if (!provider.enabled) {
        disabledProviders.delete(model.provider)
        for (const siblingKey of siblingKeys) if (siblingKey !== key) disabledModels.add(siblingKey)
      }
      disabledModels.delete(key)
    } else {
      disabledModels.add(key)
      if (!siblingKeys.some((siblingKey) => !disabledModels.has(siblingKey))) disabledProviders.add(model.provider)
    }
    await services.settings.update({
      [providerSettingsKey]: [...disabledProviders].sort(),
      [modelSettingsKey]: [...disabledModels].sort(),
    })
    return providerCatalogs[target]()
  })
  handle('providers:start-oauth', (_event, providerId, harness) => {
    requirePrimeProviderAuth(harness)
    return services.providers.startOAuth(providerId)
  })
  handle('providers:respond-oauth', (_event, flowId, promptId, value) => services.providers.respondOAuth(flowId, promptId, value))
  handle('providers:cancel-oauth', (_event, flowId) => services.providers.cancelOAuth(flowId))
  // Member-only provider setup (vizmaster): writes OMP models.yml stanzas with
  // `!cmd` key resolution; the generic app (profile 'vclaw') has no write path.
  const requireProviderSetup = (): ProviderSetupService => {
    const service = services.providerSetup
    if (!service) throw new Error('Provider setup is only available in member product builds')
    return service
  }
  handle('providers:setup-options', () => {
    requireProviderSetup()
    return { families: providerSetupFamilies(), vclawLlm: { baseUrl: VCLAW_LLM_BASE_URL, modelIds: VCLAW_LLM_STANZA_SPEC.models.map((model) => model.id) } }
  })
  handle('providers:setup-vclaw-llm', async (_event, apiKey) => {
    const result = await requireProviderSetup().setupVclawLlm(apiKey)
    await ompProviderCatalog(true).catch(() => undefined)
    return result
  })
  handle('providers:setup-own-provider', async (_event, familyId, apiKey, modelIds) => {
    const result = await requireProviderSetup().setupOwnProvider(familyId, apiKey, modelIds)
    await ompProviderCatalog(true).catch(() => undefined)
    return result
  })
  handle('providers:vclaw-status', () => requireProviderSetup().vclawDoorStatus())
  handle('providers:vclaw-usage', () => requireProviderSetup().vclawUsage())

  handle('voice:credential-status', () => services.voice.credentialStatus())
  handle('voice:save-api-key', (_event, provider, apiKey) => services.voice.saveApiKey(provider, apiKey))
  handle('voice:delete-api-key', (_event, provider) => services.voice.deleteApiKey(provider))
  handle('voice:create-realtime-call', (_event, request) => services.voice.createRealtimeCall(request))
  handle('voice:transcribe', (_event, request) => services.voice.transcribe(request))
  handle('voice:test-self-hosted', (_event, request) => services.voice.testSelfHosted(request))
  handle('voice:execute-tool', (_event, request, harness) => services.voice.executeTool(request, requireHarness(harness)))

  handle('pets:list', () => services.pets.list())
  handle('pets:sprite', (_event, id) => services.pets.sprite(id))

  handle('terminal:create', (event, options) => services.terminals.create(event.sender, options))
  handle('terminal:bind-session', (event, terminalId, sessionPath) => services.terminals.bindSession(event.sender, terminalId, sessionPath))
  on('terminal:input', (event, terminalId, data) => services.terminals.input(event.sender, terminalId, data))
  on('terminal:resize', (event, terminalId, cols, rows) => services.terminals.resize(event.sender, terminalId, cols, rows))
  on('terminal:set-active-context', (event, terminalId, context) => services.terminals.setActiveContext(event.sender, terminalId, context))
  on('terminal:clear-active-context', (event, terminalId) => services.terminals.clearActiveContext(event.sender, terminalId))
  handle('terminal:kill', (event, terminalId) => services.terminals.kill(event.sender, terminalId))

  handle('git:status', (_event, cwd) => services.git.status(cwd))
  handle('git:diff', (_event, cwd, path, staged) => services.git.diff(cwd, path, staged))
  handle('git:stage', (_event, cwd, paths) => services.git.stage(cwd, paths))
  handle('git:unstage', (_event, cwd, paths) => services.git.unstage(cwd, paths))
  handle('git:restore', (_event, cwd, paths) => services.git.restore(cwd, paths))
  handle('git:commit', (_event, cwd, message) => services.git.commit(cwd, message))

  handle('plugins:list', (_event, projectPath, harness) => pluginsFor(requireHarness(harness)).list(projectPath))
  handle('plugins:install', (_event, source, harness) => pluginsFor(requireHarness(harness)).install(source))
  handle('plugins:install-extension', (_event, input, harness) => pluginsFor(requireHarness(harness)).installExtension(input))
  handle('plugins:set-mcp-support', (_event, enabled, harness) => pluginsFor(requireHarness(harness)).setMcpSupport(enabled))
  handle('plugins:connect-mcp', (_event, input, harness) => pluginsFor(requireHarness(harness)).connectMcp(input))
  handle('plugins:set-mcp-enabled', (_event, input, harness) => pluginsFor(requireHarness(harness)).setMcpEnabled(input))
  handle('plugins:mutate-capability', (_event, input, harness) => pluginsFor(requireHarness(harness)).mutateCapability(input))
  handle('plugins:refresh', (_event, harness) => pluginsFor(requireHarness(harness)).refresh())

  handle('settings:get', () => services.settings.get())
  handle('settings:update', async (_event, patch) => {
    const previous = services.settings.get()
    const patchRecord = requireRecord(patch, 'settings patch')
    if (patchRecord.computerUseEnabled === true && !previous.computerUseEnabled) await services.cuaDriver.requireAvailable()
    const settings = await services.settings.update(patch)
    if (settings.interfaceFontScale !== previous.interfaceFontScale) services.applyInterfaceZoom?.(settings.interfaceFontScale)
    if (settings.askUserEnabled !== previous.askUserEnabled || settings.browserEnabled !== previous.browserEnabled || settings.computerUseEnabled !== previous.computerUseEnabled) {
      await Promise.all([
        services.agents.requestRuntimeEnvironmentRefresh(),
        services.omp.agents.requestRuntimeEnvironmentRefresh(),
        services.pi.agents.requestRuntimeEnvironmentRefresh(),
      ])
    }
    return settings
  })
  handle('settings:reset-browser-data', () => services.settings.resetBrowserData())

  handle('browser:state', () => services.browser.state())
  handle('browser:attach-tab', (_event, tabId, webContentsId) => services.browser.attachTab(tabId, webContentsId))
  handle('browser:select-tab', (_event, tabId) => services.browser.selectTab(tabId))
  handle('browser:close-tab', (_event, tabId) => services.browser.closeTab(tabId))
  handle('browser:set-preview-context', (_event, webContentsId, sessionFile) => services.browser.setPreviewContext(webContentsId, sessionFile))
  handle('browser:navigate-tab', (_event, tabId, action, url) => services.browser.navigateTab(tabId, action, url))

  handle('heartbeats:list', () => services.heartbeats.list())
  handle('heartbeats:manage', (_event, id, action) => services.heartbeats.manage(id, action))

  handle('schedules:list', (_event, harness) => services.schedules.list(requireHarness(harness)))
  handle('schedules:get', (_event, id) => services.schedules.get(id))
  handle('schedules:preview', (_event, timing, count) => services.schedules.preview(timing, count))
  handle('schedules:create', (_event, input, harness) => services.schedules.create(input, 'user', requireHarness(harness)))
  handle('schedules:update', (_event, id, patch) => services.schedules.update(id, patch))
  handle('schedules:pause', (_event, id) => services.schedules.pause(id))
  handle('schedules:resume', (_event, id) => services.schedules.resume(id))
  handle('schedules:delete', (_event, id) => services.schedules.delete(id))
  handle('schedules:run-now', (_event, id) => services.schedules.runNow(id))
  // A read recomputes: the spool watcher only sees the inbox directory, while
  // approval writes credentials in the config directory. A cached snapshot
  // would keep reporting the pre-approval identity forever.
  handle('vclaw-inbox:read', () => services.inbox.refresh())
  // The roster reads exactly like the inbox: a snapshot for `read`, a poll for
  // `refresh` (the renderer calls it after a `/vclaw join` completes; there is
  // no main-process join event to observe). Flag-off publishes nothing, so the
  // fan-out below simply never fires.
  handle('vclaw-roster:read', () => services.roster?.snapshot() ?? emptyRosterSnapshot('roster service is not available'))
  handle('vclaw-roster:refresh', () => services.roster?.refresh() ?? emptyRosterSnapshot('roster service is not available'))
  // 'Sign up / Sign in' (operator ruling 2026-12-09): the top-right affordance
  // is a human OIDC sign-up/sign-in plus an agent claim, and it issues the same
  // verbs the `/vclaw` panel does. The vendored CLI's own verbs run in-process
  // — `signin --wait` first (the human signs in against
  // auth.vclawhub.com), then the no-wait `login` probe / `signup --wait 0`
  // mint the claim link immediately and a bounded `login --wait` poll observes
  // approval. Progress reaches every trusted renderer so the pane can follow
  // the auth → claim handoff live. Identity changes land in the CONFIG
  // directory (invisible to the spool watcher), so the claim and authenticated
  // steps refresh the snapshot before the fan-out carries it to every pane.
  const broadcastIdentityStep = (step: ConnectAgentStep): void => {
    // Identity is a filesystem fact that lands in the CONFIG directory, which
    // the spool watcher never sees. A claim link means credentials exist but
    // approval is pending (the pending-aware snapshot keeps reporting
    // unlinked); the authenticated step means the flag cleared and the shell
    // must flip WITHOUT a restart.
    if (step.step === 'claim') services.inbox.refresh()
    if (step.step === 'authenticated') services.inbox.refresh(true)
    for (const [id, contents] of authorized) {
      if (contents.isDestroyed()) { authorized.delete(id); continue }
      if (isTrustedRendererUrl(contents.getURL(), expectedRendererUrl)
        && isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)) contents.send('vclaw-identity:step', step)
    }
  }
  let connectAbort: AbortController | null = null
  handle('vclaw-identity:connect', async () => {
    connectAbort?.abort()
    const controller = new AbortController()
    connectAbort = controller
    try {
      return await connectVclawIdentity(broadcastIdentityStep, controller.signal)
    } finally {
      if (connectAbort === controller) connectAbort = null
    }
  })
  // Bounded cancel for the 10-minute sign-in wait. The verb itself cannot be
  // interrupted, but the renderer stops waiting and can retry immediately.
  on('vclaw-identity:cancel', () => { connectAbort?.abort() })
  const unsubscribeInbox = services.inbox.onSnapshot((snapshot) => {
    for (const [id, contents] of authorized) {
      if (contents.isDestroyed()) { authorized.delete(id); continue }
      if (isTrustedRendererUrl(contents.getURL(), expectedRendererUrl)
        && isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)) contents.send('vclaw-inbox:changed', snapshot)
    }
  })
  const unsubscribeRoster = services.roster?.onSnapshot((snapshot) => {
    for (const [id, contents] of authorized) {
      if (contents.isDestroyed()) { authorized.delete(id); continue }
      if (isTrustedRendererUrl(contents.getURL(), expectedRendererUrl)
        && isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)) contents.send('vclaw-roster:changed', snapshot)
    }
  }) ?? (() => undefined)
  // People-surface intents: ONE one-way channel in, typed results out. The
  // executor fails closed against the current roster snapshot; accept/request
  // and share never reach a verb today (see fabric-intents.ts dependency map).
  const injectedFabricIntents = services.fabricIntents
  const fabricIntentExecutor = isFabricIntentExecutor(injectedFabricIntents)
    ? injectedFabricIntents
    : services.roster === undefined ? undefined : new FabricIntentExecutor({ roster: services.roster })
  on('fabric-intent:dispatch', (_event, intent) => { fabricIntentExecutor?.dispatch(intent) })
  const fabricIntentResultSubscription = fabricIntentExecutor?.onResult((result) => {
    for (const [id, contents] of authorized) {
      if (contents.isDestroyed()) { authorized.delete(id); continue }
      if (isTrustedRendererUrl(contents.getURL(), expectedRendererUrl)
        && isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)) contents.send('fabric-intent:result', result)
    }
  })
  const unsubscribeFabricIntents = typeof fabricIntentResultSubscription === 'function'
    ? fabricIntentResultSubscription
    : () => undefined
  // The renderer names an OPERATION, never a subject. Both verbs answer typed values: a refusal
  // (`not_mutual`, `room_closed`, …) is something the UI renders, and `disabled` is the only
  // trace the `VCLAW_PROMPTS` flag leaves.
  handle('vclaw-suggestions:consent', (_event, request) => {
    const service = services.suggestions
    if (!service) return { ok: false, error: 'disabled' }
    if (!isRecord(request)) return { ok: false, error: 'invalid_payload' }
    if (request.action === 'open') {
      const peer = typeof request.peer === 'string' ? request.peer.trim() : ''
      const conversationId = typeof request.conversationId === 'string' ? request.conversationId.trim() : ''
      if (!peer || !conversationId) return { ok: false, error: 'invalid_payload' }
      const ttlS = typeof request.ttlS === 'number' && Number.isFinite(request.ttlS) && request.ttlS > 0 ? request.ttlS : undefined
      return service.openSession({ action: 'open', peer, conversationId, ...(ttlS === undefined ? {} : { ttlS }) })
    }
    if (request.action === 'close') {
      const roomId = typeof request.roomId === 'string' && request.roomId.trim() ? request.roomId.trim() : undefined
      return service.closeSession(roomId)
    }
    return { ok: false, error: 'unknown_action' }
  })
  // One-time enrolment: the owner's OIDC token authorises the call, the assertion proves this
  // host holds the seed. Idempotent server-side; every failure is a typed code.
  handle('vclaw-suggestions:link', () => {
    const service = services.suggestions
    if (!service) return { ok: false, error: 'disabled' }
    return service.link()
  })
  // The vizshow surface: state + URL resolution + the live-project preview. The URL is ALWAYS
  // resolved by main, so the renderer never composes a loopback origin of its own.
  handle('vclaw-vizshow:state', () => services.vizshow.snapshot())
  handle('vclaw-vizshow:url', (_event, buildId) => {
    if (buildId !== null && buildId !== undefined && typeof buildId !== 'string') return { ok: false, error: 'invalid_build' }
    return services.vizshow.urlFor(typeof buildId === 'string' ? buildId : undefined)
  })
  handle('vclaw-vizshow:preview', (_event, mode) => ensureProjectPreview({ mode: mode === 'dev' ? 'dev' : 'preview' }))
  // Soft-delete surface: trash/restore/purge operate on the LOCAL scan only. The service owns
  // id validation (sanitized errors) and rescans after every marker op so the changed snapshot
  // reaches the renderer even where the flat watcher needs the nudge.
  handle('vclaw-vizshow:trash', (_event, buildId) => services.vizshow.softDelete(String(buildId)))
  handle('vclaw-vizshow:restore', (_event, buildId) => services.vizshow.restore(String(buildId)))
  handle('vclaw-vizshow:purge', (_event, buildId) => services.vizshow.purge(String(buildId)))
  // The session view: resolve the selected chat session to ITS VizShow. A finished build
  // navigates to the artefact; a staging/broken/missing one navigates to the local status page
  // so the Browser explains the state instead of 404ing.
  handle('vclaw-vizshow:for-session', async (_event, sessionFile) => {
    if (typeof sessionFile !== 'string' || !sessionFile.trim()) return { ok: false, error: 'invalid_session' }
    const resolved = resolve(sessionFile)
    if (!isSessionFile(resolved)) return { ok: false, error: 'invalid_session' }
    const match = await findVizShowForSession({ sessionFile: resolved, entries: services.vizshow.scanAll() })
    if (!match) {
      const page = await services.vizshow.statusUrl()
      return page.ok ? { ok: true, url: page.url, status: 'missing' as const, matchedBy: null } : { ok: false, error: page.error }
    }
    if (match.status === 'done') {
      const resolvedUrl = await services.vizshow.urlFor(match.buildId)
      if (resolvedUrl.ok) {
        return { ok: true, url: resolvedUrl.url, build: resolvedUrl.build, status: 'done' as const, matchedBy: match.matchedBy }
      }
    }
    const page = await services.vizshow.statusUrl(match.buildId)
    return page.ok
      ? { ok: true, url: page.url, status: match.status, matchedBy: match.matchedBy, buildId: match.buildId }
      : { ok: false, error: page.error }
  })
  handle('vclaw-vizshow:shows', () => services.shows.snapshot())
  // Local registry sync: reads the dataset cache, POSTs eligible builds through the broker.
  handle('vclaw-registry:state', async () => (await services.registry?.state()) ?? { links: [], eligible: [], lastSyncedAt: null })
  handle('vclaw-registry:sync', async () => {
    const service = services.registry
    if (!service) return { status: 'error' as const, synced: 0, skipped: 0, failed: 0, error: 'Registry sync is not available' }
    const items = await service.syncAll()
    let synced = 0
    let skipped = 0
    let failed = 0
    let firstError: string | undefined
    for (const item of items) {
      if (item.status === 'synced') synced += 1
      else if (item.status === 'skipped') skipped += 1
      else if (item.status === 'pending') failed += 1
      if (firstError === undefined && item.error !== undefined) firstError = item.error
    }
    const state = await service.state()
    const error = firstError ?? state.error
    const authRequired = state.authRequired === true || items.some((item) => item.status === 'auth_required')
    const status = authRequired ? 'auth_required' as const : failed > 0 || error !== undefined ? 'error' as const : 'ok' as const
    return {
      status,
      synced,
      skipped,
      failed,
      ...(error === undefined ? {} : { error }),
      state,
    }
  })
  // Member/public sharing: the renderer names a show, a member digest or an
  // access channel; the main-process service talks to the broker, which owns
  // the OIDC token. No token, header or registry URL crosses this boundary.
  handle('vclaw-registry:members', async (_event, query) => {
    const service = services.registry
    const trimmed = typeof query === 'string' ? query : ''
    if (!service) return { members: [], canManageAccess: false }
    return service.searchMembers(trimmed)
  })
  handle('vclaw-registry:share', async (_event, showId, grantee) => {
    const service = services.registry
    if (!service) throw new Error('Registry sharing is not available')
    return service.share(requireVizShowId(showId), requireShareCode(grantee))
  })
  handle('vclaw-registry:unshare', async (_event, showId, grantee) => {
    const service = services.registry
    if (!service) throw new Error('Registry sharing is not available')
    await service.unshare(requireVizShowId(showId), requireShareCode(grantee))
  })
  handle('vclaw-registry:shares', async (_event, showId) => {
    const service = services.registry
    if (!service) return { shares: [], access: null, canManageAccess: false }
    return service.shares(requireVizShowId(showId))
  })
  handle('vclaw-registry:share-access', async (_event, showId, access) => {
    const service = services.registry
    if (!service) throw new Error('Registry sharing is not available')
    if (access !== 'member' && access !== 'public') throw new TypeError('Share access must be member or public')
    return service.setShareAccess(requireVizShowId(showId), access)
  })
  handle('vclaw-registry:clear-share-access', async (_event, showId) => {
    const service = services.registry
    if (!service) throw new Error('Registry sharing is not available')
    await service.clearShareAccess(requireVizShowId(showId))
  })
  // A show's builds ARE vizshow build ids, so opening one is the same resolution (and the same
  // lazy loopback bind) as a `vizshow://` link — newest by the build watch's own ordering.
  handle('vclaw-vizshow:show-url', async (_event, showId) => {
    if (showId !== null && showId !== undefined && typeof showId !== 'string') return { ok: false, error: 'invalid_show' }
    const snapshot = services.shows.snapshot()
    const show = typeof showId === 'string'
      ? snapshot.shows.find((candidate) => candidate.id === showId) ?? null
      : snapshot.latest
    if (!show) return { ok: false, error: typeof showId === 'string' ? 'unknown_show' : 'no_show' }
    const build = newestShowBuild(show, services.vizshow.builds)
    if (!build) return { ok: false, error: 'no_build' }
    const resolved = await services.vizshow.urlFor(build.id)
    return resolved.ok ? { ok: true, url: resolved.url, build, show } : resolved
  })
  const unsubscribeVizshow = services.vizshow.onChanged((snapshot) => {
    for (const [id, contents] of authorized) {
      if (contents.isDestroyed()) { authorized.delete(id); continue }
      if (isTrustedRendererUrl(contents.getURL(), expectedRendererUrl)
        && isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)) contents.send('vclaw-vizshow:changed', snapshot)
    }
  })
  const unsubscribeShows = services.shows.onChanged((snapshot) => {
    for (const [id, contents] of authorized) {
      if (contents.isDestroyed()) { authorized.delete(id); continue }
      if (isTrustedRendererUrl(contents.getURL(), expectedRendererUrl)
        && isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)) contents.send('vclaw-vizshow:shows-changed', snapshot)
    }
  })
  // Cached in main for the process lifetime: the endpoint costs ~2 s, and the renderer may ask
  // on every mount. A failure is a typed value, never a throw.
  handle('vclaw-suggestions:catalogue', () => services.suggestions
    ? services.suggestions.catalogue()
    : { entries: [], error: 'disabled' })
  handle('vclaw-suggestions:feedback', (_event, suggestionId, outcome, ms) => {
    const service = services.suggestions
    if (!service) return { ok: false, error: 'disabled' }
    if (typeof suggestionId !== 'string' || !suggestionId.trim()) return { ok: false, error: 'invalid_payload' }
    if (outcome !== 'accepted' && outcome !== 'rejected' && outcome !== 'superseded') return { ok: false, error: 'invalid_payload' }
    const elapsed = typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : undefined
    return service.feedback(suggestionId.trim(), outcome, elapsed)
  })
  // Fire-and-forget by design: the service both GATES (no open session ⇒ dropped) and throttles,
  // so a keystroke never waits on IPC or on the fabric.
  on('vclaw-suggestions:draft', (_event, input) => {
    if (!services.suggestions || !isRecord(input) || typeof input.text !== 'string') return
    const cursor = typeof input.cursor === 'number' && Number.isFinite(input.cursor) ? input.cursor : undefined
    services.suggestions.setDraft({
      text: input.text,
      ...(typeof input.locale === 'string' && input.locale ? { locale: input.locale } : {}),
      ...(cursor === undefined ? {} : { cursor }),
      ...(typeof input.vizshowId === 'string' && input.vizshowId ? { vizshowId: input.vizshowId } : {}),
    })
  })
  // A refused draft is a state the student must be able to see: the send is fire-and-forget,
  // so this event is its only voice. Same gate as every other main->renderer push.
  const unsubscribeDraftOutcomes = services.suggestions
    ? services.suggestions.onDraftOutcome((outcome) => {
      for (const [id, contents] of authorized) {
        if (contents.isDestroyed()) { authorized.delete(id); continue }
        if (isTrustedRendererUrl(contents.getURL(), expectedRendererUrl)
          && isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)) contents.send('vclaw-suggestions:draft-state', outcome)
      }
    })
    : () => undefined
  const unsubscribeSuggestions = services.suggestions
    ? services.suggestions.onSuggestion((suggestion) => {
      for (const [id, contents] of authorized) {
        if (contents.isDestroyed()) { authorized.delete(id); continue }
        if (isTrustedRendererUrl(contents.getURL(), expectedRendererUrl)
          && isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)) contents.send('vclaw-suggestions:changed', suggestion)
      }
    })
    : () => undefined
  // S2 A2UI: ONE publish verb (typed result, never a throw) and ONE surfaces
  // fan-out. The service is optional: absent (flag off / not constructed) the
  // verb answers `disabled` and no publisher is registered at all.
  handle('a2ui:send-person-card', (_event, input) => {
    const service = services.a2ui
    if (!service) return { ok: false, error: 'disabled' }
    // Strict admission happens inside the service (every field re-checked, typed
    // failure codes); the IPC layer only rejects non-objects outright.
    if (!isRecord(input)) return { ok: false, error: 'invalid_input' }
    return service.publishPersonCard(input as unknown as A2uiPersonCardInput)
  })
  const unsubscribeA2uiSurfaces = services.a2ui?.onSurfaces((event) => {
    for (const [id, contents] of authorized) {
      if (contents.isDestroyed()) { authorized.delete(id); continue }
      if (isTrustedRendererUrl(contents.getURL(), expectedRendererUrl)
        && isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)) contents.send('a2ui:surfaces', event)
    }
  }) ?? (() => undefined)

  const forwardSessionChange = (change: SessionChangeEvent): void => {
    for (const [id, contents] of authorized) {
      if (contents.isDestroyed()) { authorized.delete(id); continue }
      if (isTrustedRendererUrl(contents.getURL(), expectedRendererUrl)
        && isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)) contents.send('sessions:changed', change)
    }
  }
  const unsubscribeSessionChanges = services.sessions.onDidChange(forwardSessionChange)
  const unsubscribeOmpSessionChanges = services.omp.sessions.onDidChange(forwardSessionChange)
  const unsubscribePiSessionChanges = services.pi.sessions.onDidChange(forwardSessionChange)
  const scheduleSubscription = services.schedules.onDidChange((change) => {
    for (const [id, contents] of authorized) {
      if (contents.isDestroyed()) { authorized.delete(id); continue }
      if (isTrustedRendererUrl(contents.getURL(), expectedRendererUrl)
        && isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)) contents.send('schedules:changed', change)
    }
  })
  const unsubscribeScheduleChanges = typeof scheduleSubscription === 'function' ? scheduleSubscription : () => undefined
  const browserSubscription = services.browser.onDidChange((state) => {
    for (const [id, contents] of authorized) {
      if (contents.isDestroyed()) { authorized.delete(id); continue }
      if (isTrustedRendererUrl(contents.getURL(), expectedRendererUrl)
        && isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)) contents.send('browser:changed', state)
    }
  })
  const unsubscribeBrowserChanges = typeof browserSubscription === 'function' ? browserSubscription : () => undefined
  const pointerSubscription = services.browser.onPointer((event) => {
    for (const [id, contents] of authorized) {
      if (contents.isDestroyed()) { authorized.delete(id); continue }
      if (isTrustedRendererUrl(contents.getURL(), expectedRendererUrl)
        && isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)) contents.send('browser:pointer', event)
    }
  })
  const unsubscribeBrowserPointer = typeof pointerSubscription === 'function' ? pointerSubscription : () => undefined
  const activitySubscription = services.browser.onActivity((event) => {
    for (const [id, contents] of authorized) {
      if (contents.isDestroyed()) { authorized.delete(id); continue }
      if (isTrustedRendererUrl(contents.getURL(), expectedRendererUrl)
        && isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)) contents.send('browser:activity', event)
    }
  })
  const unsubscribeBrowserActivity = typeof activitySubscription === 'function' ? activitySubscription : () => undefined

  const registration: IpcRegistration = {
    whenRendererReady,
    authorize(webContents) { if (!closed) authorized.set(webContents.id, webContents) },
    revoke(webContentsId) { authorized.delete(webContentsId); void services.terminals.killOwner(webContentsId) },
    dispose() {
      if (closed) return
      closed = true
      if (activeIpcRegistration === registration) activeIpcRegistration = null
      authorized.clear()
      unsubscribeSessionChanges()
      unsubscribeOmpSessionChanges()
      unsubscribePiSessionChanges()
      unsubscribeInbox()
      unsubscribeRoster()
      unsubscribeFabricIntents()
      unsubscribeSuggestions()
      unsubscribeA2uiSurfaces()
      unsubscribeVizshow()
      unsubscribeShows()
      unsubscribeDraftOutcomes()
      if (typeof unsubscribeScheduleChanges === 'function') unsubscribeScheduleChanges()
      if (typeof unsubscribeBrowserChanges === 'function') unsubscribeBrowserChanges()
      if (typeof unsubscribeBrowserPointer === 'function') unsubscribeBrowserPointer()
      if (typeof unsubscribeBrowserActivity === 'function') unsubscribeBrowserActivity()
      for (const channel of invokeChannels) ipcMain.removeHandler(channel)
      // Event listeners are removed wholesale only for our private fixed channels.
      for (const channel of eventChannels) ipcMain.removeAllListeners(channel)
    },
  }
  activeIpcRegistration = registration
  return registration
}
