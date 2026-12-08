import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { CURRENT_DESKTOP_STATE_FILENAME, LEGACY_DESKTOP_STATE_FILENAME } from '../../electron/main/store'

/**
 * VizMaster desktop smoke — the SHIPPED posture (product/profile.json):
 * OMP-only harness, a single machine default project seeded at ~/.vizmaster/default,
 * the sidebar folded by default, and the 24-group preload bridge.
 */

const EXAMPLE_VIZSHOW_IDS = ['20261208T043544Z-what-is-vizmaster-de9e', '20261208T043544Z-the-chicago-machine-8612'] as const
const EXAMPLE_VIZSHOW_FIXTURE = fileURLToPath(new URL('./fixtures/vizshow', import.meta.url))

const EXPECTED_BRIDGE_GROUPS = [
  'a2ui',
  'agent',
  'app',
  'browser',
  'fabricIntents',
  'git',
  'heartbeats',
  'inbox',
  'pets',
  'plugins',
  'projects',
  'providerSetup',
  'providers',
  'registry',
  'roster',
  'schedules',
  'sessions',
  'settings',
  'suggestions',
  'terminal',
  'updates',
  'vclawIdentity',
  'vizshow',
  'voice',
]

interface HermeticFixture {
  userData: string
  home: string
  ompExecutable: string
  cuaExecutable: string
  defaultProjectPath: () => string
  sessionsRoot: () => string
}

let app: ElectronApplication | undefined
let page: Page
let fixtureRoot = ''
let currentFixture: HermeticFixture | undefined
const pageErrors: string[] = []
const consoleErrors: string[] = []
const cspViolations: string[] = []

const instrumentedPages = new WeakSet<Page>()

const attachDiagnostics = (target: Page) => {
  if (instrumentedPages.has(target)) return
  instrumentedPages.add(target)
  target.on('pageerror', (error) => pageErrors.push(error.message))
  target.on('console', (message) => {
    if (message.type() !== 'error') return
    consoleErrors.push(message.text())
    if (/Content-Security-Policy|Refused to (load|execute|connect)/i.test(message.text())) cspViolations.push(message.text())
  })
}

async function closeHermeticApp(target: ElectronApplication | undefined): Promise<void> {
  if (!target) return
  const child = target.process()
  const closeEvent = target.waitForEvent('close', { timeout: 15_000 }).then(
    () => undefined,
    () => undefined,
  )
  const gracefulClose = target.close().then(
    () => true,
    () => false,
  )
  const closedGracefully = await Promise.race([gracefulClose, new Promise<false>((resolve) => setTimeout(() => resolve(false), 10_000))])
  if (closedGracefully) return
  if (child.exitCode === null) child.kill('SIGKILL')
  await closeEvent
}

function createHermeticFixture(settings: Record<string, unknown> = {}, seedSession = false): HermeticFixture {
  fixtureRoot = mkdtempSync(join(tmpdir(), 'vizmaster-e2e-'))
  const userData = join(fixtureRoot, 'user-data')
  const home = join(fixtureRoot, 'home')
  mkdirSync(userData, { recursive: true })
  mkdirSync(home, { recursive: true })
  // The QA smoke fixture includes the two example local VizShows so the local
  // store is populated before the app launches.
  const vizmasterHome = join(home, '.vizmaster')
  mkdirSync(vizmasterHome, { recursive: true })
  cpSync(EXAMPLE_VIZSHOW_FIXTURE, join(vizmasterHome, 'vizshow'), { recursive: true })

  // v1 legacy authority state: exercises the one-way legacy migration on first run.
  writeFileSync(
    join(userData, LEGACY_DESKTOP_STATE_FILENAME),
    JSON.stringify({
      version: 1,
      projects: [],
      settings: { activeHarness: 'omp', browserHome: 'about:blank', telemetry: true, locale: 'en', ...settings },
      archivedSessions: [],
      dismissedProjectPaths: [],
    }),
  )

  // Pre-seed an OMP-layout session for the (soon-to-be-seeded) default project so the
  // initial catalog scan picks it up without depending on the late-started watcher.
  const defaultProjectRealPath = join(realpathSync(fixtureRoot), 'home', '.vizmaster', 'default')
  if (seedSession) {
    const bucketDir = join(home, '.vizmaster', 'agent', 'sessions', 'default-project')
    mkdirSync(bucketDir, { recursive: true })
    const titleUnpadded = JSON.stringify({ type: 'title', v: 1, title: 'OMP smoke fixture', updatedAt: '2026-02-01T00:00:00.000Z', pad: '' })
    const titleSlot = JSON.stringify({ type: 'title', v: 1, title: 'OMP smoke fixture', updatedAt: '2026-02-01T00:00:00.000Z', pad: ' '.repeat(256 - 1 - Buffer.byteLength(titleUnpadded, 'utf8')) })
    writeFileSync(
      join(bucketDir, '2026-02-01T00-00-00-000Z_019fdf24-aaaa-7000-8000-000000000001.jsonl'),
      [
        titleSlot,
        JSON.stringify({ type: 'session', version: 3, id: '019fdf24-aaaa-7000-8000-000000000001', timestamp: '2026-02-01T00:00:00.000Z', cwd: defaultProjectRealPath }),
        JSON.stringify({
          type: 'message',
          id: 'smoke-user',
          parentId: null,
          timestamp: '2026-02-01T00:00:01.000Z',
          message: { role: 'user', content: [{ type: 'text', text: 'OMP smoke fixture' }], timestamp: 1774915201000 },
        }),
        JSON.stringify({
          type: 'message',
          id: 'smoke-assistant',
          parentId: 'smoke-user',
          timestamp: '2026-02-01T00:00:02.000Z',
          message: { role: 'assistant', content: [{ type: 'text', text: 'OMP fixture reply.' }] },
        }),
        '',
      ].join('\n'),
    )
  }

  const ompExecutable = join(fixtureRoot, 'omp-fixture.cjs')
  const ompSessionFile = join(home, '.vizmaster', 'agent', 'sessions', 'bootstrap', '2026-02-01T00-00-00-000Z_019fdf24-aaaa-7000-8000-000000000001.jsonl')
  writeFileSync(
    ompExecutable,
    `#!/usr/bin/env node
const fs = require('node:fs')
const readline = require('node:readline')
const args = process.argv.slice(2)
if (args.includes('--version')) { process.stdout.write('omp/17.2.11\\n'); process.exit(0) }
if (args[0] === 'models' && args.includes('--json')) {
  process.stdout.write(JSON.stringify({ models: [
    { provider: 'anthropic', id: 'claude-fixture', name: 'Claude Fixture', contextWindow: 200000, maxTokens: 8192, reasoning: true, thinking: ['low', 'high'], input: ['text'] },
  ] })); process.exit(0)
}
if (!args.includes('--mode') || args[args.indexOf('--mode') + 1] !== 'rpc') process.exit(2)
fs.writeFileSync(${JSON.stringify(join(fixtureRoot, 'omp-runtime-args.json'))}, JSON.stringify(args))
const resumeIndex = args.indexOf('--resume')
const sessionFile = resumeIndex >= 0 ? args[resumeIndex + 1] : ${JSON.stringify(ompSessionFile)}
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
let negotiated = false
send({ type: 'ready', protocolVersion: 1, supportedProtocolVersions: [1, 2] })
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line)
  if (command.type === 'negotiate_protocol') {
    negotiated = true
    send({ id: command.id, type: 'response', command: command.type, success: true, data: { protocolVersion: 2 } })
  } else if (!negotiated) {
    send({ id: command.id, type: 'response', command: command.type, success: false, error: 'Protocol was not negotiated' })
  } else if (command.type === 'get_state') {
    send({ id: command.id, type: 'response', command: command.type, success: true, data: {
      sessionId: '019fdf24-aaaa-7000-8000-000000000001', sessionFile, isStreaming: false, thinkingLevel: 'off',
      model: { provider: 'anthropic', id: 'claude-fixture', name: 'Claude Fixture' },
      contextUsage: { tokens: 1000, contextWindow: 200000, percent: 0.5 },
    } })
  } else if (command.type === 'get_session_stats') {
    send({ id: command.id, type: 'response', command: command.type, success: true, data: { contextUsage: { tokens: 1000, contextWindow: 200000, percent: 0.5 } } })
  } else if (command.type === 'prompt' || command.type === 'follow_up') {
    const message = typeof command.message === 'string' ? command.message : ''
    fs.writeFileSync(${JSON.stringify(join(fixtureRoot, 'omp-prompt.json'))}, JSON.stringify({ type: command.type, message }))
    send({ type: 'agent_start' })
    send({ type: 'extension_ui_request', id: 'notice-smoke', method: 'notify', message: 'vclaw status: online as fixture https://example.test/vclaw', notifyType: 'info' })
    send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'OMP smoke reply.' } })
    send({ type: 'agent_end' })
    send({ id: command.id, type: 'response', command: command.type, success: true, data: { agentInvoked: true } })
  } else if (command.id) {
    send({ id: command.id, type: 'response', command: command.type, success: true, data: {} })
  }
})
`,
  )
  chmodSync(ompExecutable, 0o755)

  const cuaExecutable = join(fixtureRoot, 'cua-driver-fixture.cjs')
  writeFileSync(cuaExecutable, '#!/usr/bin/env node\nprocess.exit(0)\n')
  chmodSync(cuaExecutable, 0o755)

  return {
    userData,
    home,
    ompExecutable,
    cuaExecutable,
    defaultProjectPath: () => realpathSync(join(home, '.vizmaster', 'default')),
    sessionsRoot: () => join(home, '.vizmaster', 'agent', 'sessions'),
  }
}

function hermeticEnvironment(fixture: HermeticFixture): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    HOME: fixture.home,
    PATH: process.env.PATH,
    TMPDIR: fixtureRoot,
    SHELL: '/bin/zsh',
    LANG: 'C',
    LC_ALL: 'C',
    NO_COLOR: '1',
    PRIME_WORK_E2E_HIDE_WINDOWS: '1',
    OMP_BINARY: fixture.ompExecutable,
    CUA_DRIVER_PATH: fixture.cuaExecutable,
  }
  for (const key of ['USER', 'LOGNAME', '__CF_USER_TEXT_ENCODING', 'DISPLAY', 'XAUTHORITY']) if (process.env[key]) env[key] = process.env[key]
  return env
}

async function launchHermeticApp(settings: Record<string, unknown> = {}, seedSession = false): Promise<HermeticFixture> {
  let startupError: unknown
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const fixture = createHermeticFixture(settings, seedSession)
    currentFixture = fixture
    try {
      app = await electron.launch({
        args: ['.', `--user-data-dir=${fixture.userData}`],
        cwd: process.cwd(),
        env: hermeticEnvironment(fixture) as Record<string, string>,
        timeout: 20_000,
      })
      app.context().on('page', attachDiagnostics)
      for (const target of app.windows()) attachDiagnostics(target)
      page = await app.firstWindow({ timeout: 15_000 })
      attachDiagnostics(page)
      await expect(page.locator('.app-shell')).toHaveAttribute('data-ready', 'true', { timeout: 20_000 })
      return fixture
    } catch (error) {
      startupError = error
      await closeHermeticApp(app)
      app = undefined
      if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true })
      fixtureRoot = ''
      currentFixture = undefined
    }
  }
  throw startupError ?? new Error('VizMaster did not create its initial window')
}

test.afterEach(async () => {
  await closeHermeticApp(app)
  app = undefined
  if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true })
  fixtureRoot = ''
  currentFixture = undefined
})

test.describe('VizMaster desktop smoke (OMP posture)', () => {
  test.beforeEach(async () => {
    // Console diagnostics are per-test: teardown races from a previous leg
    // (SIGTERM'd git probes, shutdown-closed admission) must not bleed in.
    pageErrors.length = 0
    consoleErrors.length = 0
    cspViolations.length = 0
    currentFixture = await launchHermeticApp({}, true)
  })

  test.describe.configure({ mode: 'serial' })

  test('boots on the OMP harness with the folded sidebar default and the OMP-only single project', async () => {
    // Folded sidebar is the shipped default (store.ts sidebarOpen: false); the harness brand lives inside it.
    await expect(page.getByRole('button', { name: /Show sidebar/ })).toBeVisible()
    await page.getByRole('button', { name: /Show sidebar/ }).click()
    await expect(page.locator('.sidebar')).toBeVisible()
    await expect(page.getByRole('button', { name: 'OMP Work — switch harness' })).toBeVisible()

    // Exactly one project: the machine default seeded from product/payload.
    const projects = await page.evaluate(async () => {
      const prime = (window as { prime?: unknown }).prime
      const projectsApi = prime && typeof prime === 'object' && 'projects' in prime ? prime.projects : undefined
      const list = projectsApi && typeof projectsApi === 'object' && 'list' in projectsApi && typeof projectsApi.list === 'function' ? projectsApi.list : undefined
      if (!list) throw new Error('prime.projects.list missing')
      return list('omp')
    })
    expect(projects).toHaveLength(1)
    const [project] = projects as Array<{ name: string; path: string }>
    // The project record's name derives from its folder (default); the payload's display
    // name is the profile's defaultProject.name, not the record name.
    expect(project.name).toBe('default')
    expect(project.path).toBe(currentFixture!.defaultProjectPath())
  })

  test('exposes the sandboxed preload bridge with the shipped 24-group surface', async () => {
    const bridge = await page.evaluate(() => {
      const prime = (window as { prime?: unknown }).prime
      const voice = prime && typeof prime === 'object' && 'voice' in prime ? prime.voice : undefined
      return {
        type: typeof prime,
        groups: prime && typeof prime === 'object' ? Object.keys(prime).sort() : [],
        voiceMethods: voice && typeof voice === 'object' ? Object.keys(voice).sort() : [],
      }
    })
    expect(bridge.type).toBe('object')
    expect(bridge.groups).toEqual(EXPECTED_BRIDGE_GROUPS)
    expect(bridge.voiceMethods).toContain('testSelfHosted')
    const updateMenu = await app!.evaluate(({ Menu }) => {
      const parents = Menu.getApplicationMenu()?.items ?? []
      const parent = parents.find((item) => item.submenu?.items.some((child) => child.label === 'Check for Updates…'))
      return { found: Boolean(parent), parent: parent?.label, platform: process.platform }
    })
    expect(updateMenu.found).toBe(true)
    expect(updateMenu.parent).toBe(updateMenu.platform === 'darwin' ? 'VizMaster' : 'Help')
    await expect(
      page.evaluate(() => {
        const prime = (window as { prime?: unknown }).prime
        const updates = prime && typeof prime === 'object' && 'updates' in prime ? prime.updates : undefined
        const getState = updates && typeof updates === 'object' && 'getState' in updates && typeof updates.getState === 'function' ? updates.getState : undefined
        if (!getState) throw new Error('prime.updates.getState missing')
        return getState()
      }),
    ).resolves.toMatchObject({ phase: 'unsupported' })
  })

  test('seeds both example local VizShows into the hermetic store', async () => {
    await expect
      .poll(async () =>
        page.evaluate(async () => {
          const prime = 'prime' in window ? window.prime : undefined
          const vizshow = prime && typeof prime === 'object' && 'vizshow' in prime ? prime.vizshow : undefined
          const getState = vizshow && typeof vizshow === 'object' && 'state' in vizshow && typeof vizshow.state === 'function' ? vizshow.state : undefined
          if (!getState) return []
          const state = await getState()
          const builds = state && typeof state === 'object' && 'builds' in state && Array.isArray(state.builds) ? state.builds : []
          return builds
            .map((build) => (build && typeof build === 'object' && 'id' in build && typeof build.id === 'string' ? build.id : ''))
            .sort()
        }),
      )
      .toEqual([...EXAMPLE_VIZSHOW_IDS].sort())
  })

  test('lists a live OMP session in the sidebar and routes a prompt through the OMP runtime', async () => {
    await page.getByRole('button', { name: /Show sidebar/ }).click()
    await expect(page.locator('.sidebar')).toBeVisible()

    const row = page.locator('.session-row-wrap').filter({ hasText: 'OMP smoke fixture' }).locator('.session-row')
    await expect(row).toBeVisible({ timeout: 15_000 })
    await row.click()

    const composer = page.getByRole('combobox', { name: 'Message OMP' })
    await expect(composer).toBeVisible()
    await composer.fill('Explain the terminal output')
    await composer.press('Enter')

    await expect.poll(() => existsSync(join(fixtureRoot, 'omp-prompt.json'))).toBe(true)
    const prompt = JSON.parse(readFileSync(join(fixtureRoot, 'omp-prompt.json'), 'utf8')) as { type: string; message: string }
    expect(prompt.type).toBe('prompt')
    expect(prompt.message).toBe('Explain the terminal output')
    // The runtime was spawned against the seeded session in rpc mode.
    const runtimeArgs = JSON.parse(readFileSync(join(fixtureRoot, 'omp-runtime-args.json'), 'utf8')) as string[]
    expect(runtimeArgs).toContain('--mode')
    expect(runtimeArgs).toContain('rpc')
    // Extension notices (`ctx.ui.notify`) — the only /vclaw output channel in rpc mode —
    // render below the composer input in the real Electron window.
    const notice = page.locator('.composer-notice')
    await expect(notice).toContainText('vclaw status: online as fixture')
    await expect(notice.getByRole('link')).toHaveAttribute('href', 'https://example.test/vclaw')
    // The turn completed without a runtime failure surfacing in the transcript.
    await expect(page.getByText(/OMP message failed|OMP RPC exited/)).toHaveCount(0)
  })

  test('persists an unfolded sidebar across restart', async () => {
    await page.getByRole('button', { name: /Show sidebar/ }).click()
    await expect(page.locator('.sidebar')).toBeVisible()
    await expect.poll(() => JSON.parse(readFileSync(join(currentFixture!.userData, CURRENT_DESKTOP_STATE_FILENAME), 'utf8')).settings.sidebarOpen).toBe(true)

    const userData = currentFixture!.userData
    const ompExecutable = currentFixture!.ompExecutable
    const cuaExecutable = currentFixture!.cuaExecutable
    const home = currentFixture!.home
    await closeHermeticApp(app)
    app = undefined
    fixtureRoot = ''

    // Relaunch on the SAME user data with a fresh fixture shell (same fixture layout, new temp root).
    const restartRoot = mkdtempSync(join(tmpdir(), 'vizmaster-e2e-restart-'))
    fixtureRoot = restartRoot
    const ompFixtureRestart = join(restartRoot, 'omp-fixture.cjs')
    writeFileSync(ompFixtureRestart, readFileSync(ompExecutable, 'utf8'))
    chmodSync(ompFixtureRestart, 0o755)
    writeFileSync(join(restartRoot, 'cua-driver-fixture.cjs'), readFileSync(cuaExecutable, 'utf8'))
    const cuaRestart = join(restartRoot, 'cua-driver-fixture.cjs')
    chmodSync(cuaRestart, 0o755)
    currentFixture = {
      userData,
      home,
      ompExecutable: ompFixtureRestart,
      cuaExecutable: cuaRestart,
      defaultProjectPath: () => realpathSync(join(home, '.vizmaster', 'default')),
      sessionsRoot: () => join(home, '.vizmaster', 'agent', 'sessions'),
    }
    app = await electron.launch({
      args: ['.', `--user-data-dir=${userData}`],
      cwd: process.cwd(),
      env: hermeticEnvironment(currentFixture) as Record<string, string>,
      timeout: 20_000,
    })
    app.context().on('page', attachDiagnostics)
    for (const target of app.windows()) attachDiagnostics(target)
    page = await app.firstWindow({ timeout: 15_000 })
    attachDiagnostics(page)
    await expect(page.locator('.app-shell')).toHaveAttribute('data-ready', 'true', { timeout: 20_000 })

    // The persisted choice wins over the folded default.
    await expect(page.locator('.sidebar')).toBeVisible()
    await expect(page.getByRole('button', { name: /Hide sidebar/ })).toBeVisible()
  })

  test('keeps the console clean of CSP violations and page errors', async () => {
    await expect(page.locator('.app-shell')).toHaveAttribute('data-ready', 'true')
    await page.waitForTimeout(3_000)
    expect(cspViolations).toEqual([])
    expect(pageErrors).toEqual([])
    // The preload wrapper quiets the roster authorize-race denials inside the
    // 5 s boot window (findings F2), so roster noise must be GONE. Only the
    // settings:update handler-registration race stays tolerated.
    const knownNoise = (text: string) => text.includes("'settings:update'") && text.includes('No handler registered')
    const unexpectedConsoleErrors = consoleErrors.filter((text) => !knownNoise(text))
    expect(unexpectedConsoleErrors).toEqual([])
  })
})
