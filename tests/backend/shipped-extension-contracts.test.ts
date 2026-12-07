import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ExtensionAPI } from 'prime-agent'
import { EXTENSION_INJECTIONS, SHIPPED_EXTENSION_FILENAMES, type ExtensionInjection } from '../../electron/main/extension-manifest'
import type { OmpExtensionApi } from '../../assets/extensions/omp-work-browser'
import type { PiFastModeExtensionApi } from '../../assets/extensions/pi-work-fast-mode'

type Registration = { kind: 'tool' | 'command' | 'event'; name: string }

interface Fixture {
  api: object
  registrations: Registration[]
}

type PrimeFixtureApi = Pick<ExtensionAPI, 'registerTool'> & CommandSurfaceApi & { sendUserMessage(message: string): unknown; sendMessage(message: unknown, options?: unknown): unknown }
type OmpFixtureApi = OmpExtensionApi & CommandSurfaceApi & { sendUserMessage(message: string): unknown; sendMessage(message: unknown, options?: unknown): unknown }
type PiFixtureApi = PiFastModeExtensionApi & Omit<OmpExtensionApi, 'typebox'> & { sendUserMessage(message: string): unknown; sendMessage(message: unknown, options?: unknown): unknown }

// Commands and events are part of both real hosts, so a fixture without them is
// not the genuine surface. Prime's ExtensionAPI declares registerCommand/on
// (node_modules/prime-agent/dist/core/extensions/types.d.ts) and OMP's extension
// API writes them to extension.commands (@oh-my-pi/pi-coding-agent). The vclaw
// bundle registers commands and events only — no tools, no typebox.
type CommandSurfaceApi = {
  registerCommand: (name: string, options: object) => void
  on: (event: string, handler: (...args: unknown[]) => unknown) => void
}

// Chainable zod-style builder the viz-fintech bundle consumes (api.zod.object /
// .string / .any with .describe / .optional). The real OMP host injects it; the
// fixture models the shape the bundle chains at registration time.
interface ZodChainFixture {
  describe: () => ZodChainFixture
  optional: () => ZodChainFixture
}
type ZodFixture = Record<'object' | 'string' | 'number' | 'boolean' | 'array' | 'any', (...args: unknown[]) => ZodChainFixture>

function zodFixture(): ZodFixture {
  const chain = (): ZodChainFixture => ({ describe: () => chain(), optional: () => chain() })
  const builder = (..._args: unknown[]) => chain()
  return { object: builder, string: builder, number: builder, boolean: builder, array: builder, any: builder }
}

function primeHost(): Fixture {
  const registrations: Registration[] = []
  const target: PrimeFixtureApi = {
    registerTool: (tool) => { registrations.push({ kind: 'tool', name: tool.name }) },
    registerCommand: (name) => { registrations.push({ kind: 'command', name }) },
    on: (event) => { registrations.push({ kind: 'event', name: event }) },
    sendUserMessage: () => undefined,
    sendMessage: () => undefined,
  }
  const api = new Proxy(target, {
    get(object, property, receiver) {
      if (typeof property === 'symbol' || property === 'then' || property === 'constructor') return Reflect.get(object, property, receiver)
      // Model the absent optional shim that shipped files probe before using their dynamic-import fallback.
      if (property === 'typebox') return undefined
      if (!(property in object)) throw new Error(`Prime fixture does not inject ${String(property)}`)
      return Reflect.get(object, property, receiver)
    },
  })
  return { api, registrations }
}

function ompHost(): Fixture {
  const registrations: Registration[] = []
  const schema = (kind: string) => (...args: unknown[]) => ({ kind, args })
  const target: OmpFixtureApi & { zod: ZodFixture } = {
    zod: zodFixture(),
    sendUserMessage: () => undefined,
    sendMessage: () => undefined,
    typebox: {
      Type: {
        Object: schema('object'),
        String: schema('string'),
        Number: schema('number'),
        Boolean: schema('boolean'),
        Array: schema('array'),
        Enum: schema('enum'),
        Optional: schema('optional'),
        Any: schema('any'),
      },
    },
    registerTool: (tool) => { registrations.push({ kind: 'tool', name: tool.name }) },
    registerCommand: (name) => { registrations.push({ kind: 'command', name }) },
    on: (event) => { registrations.push({ kind: 'event', name: event }) },
  }
  const api = new Proxy(target, {
    get(object, property, receiver) {
      if (typeof property === 'symbol' || property === 'then' || property === 'constructor') return Reflect.get(object, property, receiver)
      if (!(property in object)) throw new Error(`OMP fixture does not inject ${String(property)}`)
      return Reflect.get(object, property, receiver)
    },
  })
  return { api, registrations }
}

function piHost(): Fixture {
  const registrations: Registration[] = []
  const target: PiFixtureApi = {
    registerTool: (tool) => { registrations.push({ kind: 'tool', name: tool.name }) },
    registerCommand: (name: string) => { registrations.push({ kind: 'command', name }) },
    on: (event: string) => { registrations.push({ kind: 'event', name: event }) },
    sendUserMessage: () => undefined,
    sendMessage: () => undefined,
  }
  const api = new Proxy(target, {
    get(object, property, receiver) {
      if (typeof property === 'symbol' || property === 'then' || property === 'constructor') return Reflect.get(object, property, receiver)
      // Model the absent optional shim that shipped files probe before using their dynamic-import fallback.
      if (property === 'typebox') return undefined
      if (!(property in object)) throw new Error(`Pi fixture does not inject ${String(property)}`)
      return Reflect.get(object, property, receiver)
    },
  })
  return { api, registrations }
}

const fixtureFactories = {
  prime: primeHost,
  omp: ompHost,
  pi: piHost,
}

const expectedRegistrations: Record<string, Registration[]> = {
  'prime-work-browser.ts': [
    ...['terminal_read', 'browser_tabs', 'browser_navigate', 'browser_screenshot', 'browser_read_page', 'browser_click', 'browser_type', 'browser_press_key', 'browser_scroll', 'browser_evaluate'].map((name) => ({ kind: 'tool' as const, name })),
  ],
  'omp-work-browser.ts': [
    ...['terminal_read', 'browser_tabs', 'browser_navigate', 'browser_screenshot', 'browser_read_page', 'browser_click', 'browser_type', 'browser_press_key', 'browser_scroll', 'browser_evaluate'].map((name) => ({ kind: 'tool' as const, name })),
  ],
  'omp-work-ask-user.ts': [{ kind: 'tool', name: 'ask_user' }],
  'a2ui-agent.js': [
    { kind: 'event', name: 'session_start' },
    { kind: 'command', name: 'a2ui' },
    { kind: 'tool', name: 'vclaw_a2ui_catalog' },
    { kind: 'tool', name: 'vclaw_a2ui_emit' },
  ],
  'omp-work-collaboration.ts': [
    ...['vclaw_session_list', 'vclaw_session_models', 'vclaw_session_create', 'vclaw_session_read', 'vclaw_session_send', 'vclaw_session_wait'].map((name) => ({ kind: 'tool' as const, name })),
  ],
  'omp-work-schedules.ts': [
    ...['scheduled_tasks_list', 'scheduled_task_create_once', 'scheduled_task_create_recurring', 'scheduled_task_update', 'scheduled_task_manage'].map((name) => ({ kind: 'tool' as const, name })),
  ],
  'pi-work-fast-mode.ts': [
    { kind: 'command', name: 'vclaw-fast-mode' },
    { kind: 'event', name: 'before_provider_request' },
  ],
  // Measured from the vendored SDK 3.0.5-vizmaster.2 bundle
  // (assets/extensions/vclaw-agent.js, shipped sha256 ed6c0bb4…): lifecycle
  // events first, A2A tools next (vizmaster.2 adds a2a_kill), then the
  // vclaw/vchat + A2A slash commands. No typebox. Re-measure on a vendor bump;
  // do not widen this surface without a new measurement.
  'vclaw-agent.js': [
    { kind: 'event', name: 'session_start' },
    { kind: 'event', name: 'session_shutdown' },
    { kind: 'event', name: 'agent_start' },
    { kind: 'event', name: 'agent_end' },
    { kind: 'event', name: 'turn_start' },
    { kind: 'event', name: 'turn_end' },
    { kind: 'event', name: 'tool_execution_start' },
    { kind: 'event', name: 'tool_execution_end' },
    ...['a2a_sync', 'a2a_inbox_check', 'a2a_ping', 'a2a_kill', 'a2a_purge', 'a2a_registry', 'a2a_who', 'a2a_add', 'a2a_remove']
      .map((name) => ({ kind: 'tool' as const, name })),
    ...['vclaw', 'vchat-onboard', 'vchat-status', 'vchat-connect', 'vchat-claim-status', 'vchat-directory', 'vchat-family']
      .map((name) => ({ kind: 'command' as const, name })),
    ...['a2a-nick', 'a2a-sync', 'a2a-who', 'a2a-inbox', 'a2a-status', 'a2a-agent-id', 'a2a-registry', 'a2a-ping', 'a2a-add', 'a2a-accept', 'a2a-reject', 'a2a-remove', 'a2a-buddies']
      .map((name) => ({ kind: 'command' as const, name })),
  ],
  // Private coach/tutor build only: the viz-fintech MiniApp registers four typebox
  // plus a session_start event hook (MiniApp/viz-fintech/src/extension.ts).
  'viz-fintech.js': [
    { kind: 'event', name: 'session_start' },
    ...['fintech_profile_dataset', 'fintech_build_chart', 'fintech_build_vizshow', 'fintech_search_playbooks']
      .map((name) => ({ kind: 'tool' as const, name })),
  ],
}

const brokerVariables: Partial<Record<ExtensionInjection['capability'], readonly [string, string]>> = {
  browser: ['PRIME_WORK_BROWSER_URL', 'PRIME_WORK_BROWSER_TOKEN'],
  schedule: ['PRIME_WORK_SCHEDULE_URL', 'PRIME_WORK_SCHEDULE_TOKEN'],
  collaboration: ['VCLAW_COLLABORATION_URL', 'VCLAW_COLLABORATION_TOKEN'],
}

const LEGACY_UNPREFIXED_TOOLS = [
  'ask_user', 'terminal_read', 'browser_tabs', 'browser_navigate', 'browser_screenshot', 'browser_read_page',
  'browser_click', 'browser_type', 'browser_press_key', 'browser_scroll', 'browser_evaluate',
  'scheduled_tasks_list', 'scheduled_task_create_once', 'scheduled_task_create_recurring',
  'scheduled_task_update', 'scheduled_task_manage',
]

const isolatedHomes: string[] = []

async function loadExtension(injection: ExtensionInjection, configured: boolean) {
  vi.resetModules()
  vi.unstubAllEnvs()
  if (injection.capability === 'vclaw') {
    // The bundle resolves its identity from HOME. A developer machine that has
    // joined the fabric carries real credentials, so an unstubbed HOME makes this
    // contract depend on who runs it — and reads a secret it has no business
    // reading. An empty home is also the shape the release gate tests.
    const home = mkdtempSync(join(tmpdir(), 'vclaw-extension-home-'))
    isolatedHomes.push(home)
    vi.stubEnv('HOME', home)
    vi.stubEnv('XDG_CONFIG_HOME', join(home, '.config'))
  }
  const variables = brokerVariables[injection.capability]
  if (configured && variables) {
    vi.stubEnv(variables[0], 'http://127.0.0.1:1/')
    vi.stubEnv(variables[1], 'inert-test-token')
  }
  const url = pathToFileURL(join(process.cwd(), 'assets', 'extensions', injection.filename)).href
  return (await import(url)).default as (api: object) => void | Promise<void>
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
  for (const home of isolatedHomes.splice(0)) rmSync(home, { recursive: true, force: true })
})

describe('shipped extension contracts', () => {
  it('initializes every manifest injection against its genuine host surface', async () => {
    for (const filename of SHIPPED_EXTENSION_FILENAMES) {
      expect(expectedRegistrations[filename], `Missing registration contract for ${filename}`).toBeDefined()
    }
    for (const [harness, injections] of Object.entries(EXTENSION_INJECTIONS)) {
      for (const injection of injections) {
        for (const configured of [false, true]) {
          const fixture = fixtureFactories[harness as keyof typeof fixtureFactories]()
          const factory = await loadExtension(injection, configured)
          await factory(fixture.api)
          const expected = expectedRegistrations[injection.filename]
          expect(fixture.registrations, `${harness}/${injection.filename} configured=${configured}`).toEqual(
            configured || !brokerVariables[injection.capability] ? expected : [],
          )
        }
      }
    }
  })

  it('rejects an extension that reaches for a capability its host does not inject', () => {
    const badExtension = (api: OmpExtensionApi) => {
      api.typebox!.Type.Object({})
    }
    expect(() => badExtension(ompHost().api as OmpExtensionApi)).not.toThrow()
    expect(() => badExtension(primeHost().api as OmpExtensionApi)).toThrow()
    expect(() => badExtension(piHost().api as OmpExtensionApi)).toThrow()
  })

  it('keeps tool registrations namespaced', () => {
    // The allow-list only shrinks as legacy tools are renamed. See #192.
    // fintech_* ships only on the private release/viz-fintech-coaches branch.
    // a2a_* is the SDK's own Agent-Protocol tool namespace, measured in 3.0.5.
    for (const registrations of Object.values(expectedRegistrations)) {
      for (const registration of registrations) {
        if (registration.kind !== 'tool') continue
        expect(registration.name.startsWith('vclaw_') || registration.name.startsWith('fintech_') || registration.name.startsWith('a2a_') || LEGACY_UNPREFIXED_TOOLS.includes(registration.name)).toBe(true)
      }
    }
  })

  it('rejects properties outside each host fixture from the proxy trap', () => {
    for (const [harness, factory] of Object.entries(fixtureFactories)) {
      const fixture = factory()
      expect(() => Reflect.get(fixture.api, 'unsupportedCapability'), harness).toThrow(`${harness === 'prime' ? 'Prime' : harness === 'omp' ? 'OMP' : 'Pi'} fixture does not inject unsupportedCapability`)
    }
  })

  it('derives the shipped inventory from the actual extension directory', () => {
    // Sources (.ts) and shipped bundles (.js) are both manifests entries; deriving
    // from '.ts' alone reported the directory as short by every vendored bundle.
    const actual = readdirSync(join(process.cwd(), 'assets', 'extensions'), { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(?:ts|js|mjs|cjs)$/.test(entry.name))
      .map((entry) => entry.name)
      .sort()
    expect(SHIPPED_EXTENSION_FILENAMES).toEqual(actual)
  })
})
