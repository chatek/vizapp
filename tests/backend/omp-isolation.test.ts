import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  app: {
    getAppPath: vi.fn(() => '/tmp/prime-work'),
    isPackaged: false,
    on: vi.fn(),
    quit: vi.fn(),
    requestSingleInstanceLock: vi.fn(() => false),
  },
  BrowserWindow: class {},
  dialog: { showMessageBoxSync: vi.fn() },
  Menu: { buildFromTemplate: vi.fn(() => ({ popup: vi.fn() })) },
  nativeImage: { createFromPath: vi.fn() },
  protocol: { registerSchemesAsPrivileged: vi.fn() },
  session: {},
  Tray: class {},
}))

vi.mock('electron', () => electron)

import { extensionRuntimeEnvironment, type CapabilityExtensionPaths } from '../../electron/main/index'
import { OMP_RPC_ADAPTER, PRIME_RPC_ADAPTER } from '../../electron/main/agent-rpc'
import { setOmpStateDirectory } from '../../electron/main/harness'
import { setVclawSdkRootDirectory } from '../../electron/main/vclaw-sdk-root'
import { safeChildEnvironment } from '../../electron/main/process-utils'

const extensionPaths: CapabilityExtensionPaths = {
  schedule: '/app/extensions/omp-work-schedules.ts',
  browser: '/app/extensions/omp-work-browser.ts',
  askUser: '/app/extensions/omp-work-ask-user.ts',
  vclaw: '/app/extensions/vclaw-agent.js',
  fintech: '/app/extensions/viz-fintech.js',
}

const scheduleBridgeEnvironment = {
  PRIME_WORK_SCHEDULE_URL: 'http://127.0.0.1:45001',
  PRIME_WORK_SCHEDULE_TOKEN: 'schedule-token',
  PRIME_WORK_SCHEDULE_SKILL_PATH: '/app/skills/prime-work-schedules',
}
const browserBridgeEnvironment = {
  PRIME_WORK_BROWSER_URL: 'http://127.0.0.1:45002',
  PRIME_WORK_BROWSER_TOKEN: 'browser-token',
  PRIME_WORK_BROWSER_EXTENSION_PATH: '/app/extensions/prime-work-browser.ts',
  PRIME_WORK_BROWSER_SKILL_PATH: '/app/skills/prime-work-browser',
}

const runtimeEnvironment = (): NodeJS.ProcessEnv =>
  extensionRuntimeEnvironment(scheduleBridgeEnvironment, () => browserBridgeEnvironment, extensionPaths)

const injectedExtensions = (args: readonly string[]): string[] => {
  const injected: string[] = []
  for (let index = 0; index < args.length - 1; index += 1) {
    if (args[index] === '--extension') injected.push(args[index + 1])
  }
  return injected
}

const HOST_ROUTING_KEYS = [
  'VCHAT_SEGMENT', 'VCHAT_HOME', 'VCHAT_CREDS_DIR',
  'SYNADIA_SEGMENT', 'SYNADIA_OWNER', 'SYNADIA_PI_AGENT_ID', 'SYNADIA_HOST_NS',
  'SYNADIA_FABRIC', 'SYNADIA_SESSION', 'SYNADIA_LOCAL_NATS_URL', 'SYNADIA_LOCAL_NATS_TOKEN',
] as const

const savedEnv: Record<string, string | undefined> = {}
beforeEach(() => {
  for (const key of [...HOST_ROUTING_KEYS, 'VIZMASTER_SEGMENT', 'VCLAW_SEGMENT', 'VCLAW_PROMPTS_SEGMENT']) {
    savedEnv[key] = process.env[key]
    delete process.env[key]
  }
})
afterEach(() => {
  setOmpStateDirectory('vclaw')
  setVclawSdkRootDirectory('vclaw')
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe('OMP explicit-only extension startup', () => {
  it('requests --no-extensions and keeps every injected --extension module', () => {
    const args = OMP_RPC_ADAPTER.buildStartArgs({ cwd: '/work', environment: runtimeEnvironment() })
    expect(args).toContain('--no-extensions')
    expect(injectedExtensions(args)).toEqual([
      '/app/extensions/omp-work-schedules.ts',
      '/app/extensions/omp-work-browser.ts',
      '/app/extensions/omp-work-ask-user.ts',
      '/app/extensions/vclaw-agent.js',
      '/app/extensions/viz-fintech.js',
    ])
  })

  it('injects the active project .omp root only when the project carries tools', () => {
    const project = mkdtempSync(join(tmpdir(), 'omp-project-tools-'))
    const bare = mkdtempSync(join(tmpdir(), 'omp-project-bare-'))
    try {
      mkdirSync(join(project, '.omp', 'tools'), { recursive: true })
      writeFileSync(join(project, '.omp', 'tools', 'build-vizshow.ts'), 'export default () => []\n')
      const args = OMP_RPC_ADAPTER.buildStartArgs({ cwd: project, environment: runtimeEnvironment() })
      expect(args.slice(0, 2)).toEqual(['--mode', 'rpc'])
      expect(injectedExtensions(args)).toEqual([
        '/app/extensions/omp-work-schedules.ts',
        '/app/extensions/omp-work-browser.ts',
        '/app/extensions/omp-work-ask-user.ts',
        '/app/extensions/vclaw-agent.js',
        '/app/extensions/viz-fintech.js',
        join(project, '.omp'),
      ])
      const bareArgs = OMP_RPC_ADAPTER.buildStartArgs({ cwd: bare, environment: runtimeEnvironment() })
      expect(injectedExtensions(bareArgs)).not.toContain(join(bare, '.omp'))
    } finally {
      rmSync(project, { recursive: true, force: true })
      rmSync(bare, { recursive: true, force: true })
    }
  })

  it('leaves the prime start args unchanged', () => {
    const args = PRIME_RPC_ADAPTER.buildStartArgs({ cwd: '/work', environment: runtimeEnvironment() })
    expect(args).not.toContain('--no-extensions')
    expect(args).toEqual([
      '--mode', 'rpc', '--cwd', '/work',
      '--extension', '/app/extensions/omp-work-browser.ts',
      '--extension', '/app/extensions/omp-work-ask-user.ts',
      '--extension', '/app/extensions/vclaw-agent.js',
    ])
  })
})

describe('product-scoped child environment isolation', () => {
  const hostLeak = (): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = {}
    for (const key of HOST_ROUTING_KEYS) {
      process.env[key] = `host-${key}`
      env[key] = `host-${key}`
    }
    return env
  }

  it('strips host VChat/Synadia routing keys while keeping injected extras', () => {
    const leaked = hostLeak()
    expect(Object.keys(leaked)).toHaveLength(HOST_ROUTING_KEYS.length)
    setOmpStateDirectory('vizmaster')
    setVclawSdkRootDirectory('vizmaster')

    const environment = safeChildEnvironment({ EXTRA_KEPT: 'kept', VCHAT_SEGMENT: 'extra-segment' })

    for (const key of HOST_ROUTING_KEYS) expect(environment[key]).toBeUndefined()
    expect(environment.EXTRA_KEPT).toBe('kept')
    expect(environment.VCLAW_SEGMENT).toBeUndefined()
    expect(environment.PI_CONFIG_DIR).toBe('.vizmaster')
  })

  it('keeps the generic profile on host env passthrough', () => {
    const leaked = hostLeak()
    const environment = safeChildEnvironment({ EXTRA_KEPT: 'kept' })
    for (const key of HOST_ROUTING_KEYS) expect(environment[key]).toBe(leaked[key])
    expect(environment.EXTRA_KEPT).toBe('kept')
    expect(environment.PI_CONFIG_DIR).toBeUndefined()
  })
})

describe('deterministic segment pin', () => {
  it('pins VCLAW_SEGMENT and VCLAW_PROMPTS_SEGMENT from VIZMASTER_SEGMENT', () => {
    process.env.VIZMASTER_SEGMENT = '  tenant-x  '
    const environment = runtimeEnvironment()
    expect(environment.VCLAW_SEGMENT).toBe('tenant-x')
    expect(environment.VCLAW_PROMPTS_SEGMENT).toBe('tenant-x')
  })

  it('sets neither segment key when VIZMASTER_SEGMENT is absent or blank', () => {
    const absent = runtimeEnvironment()
    expect(absent.VCLAW_SEGMENT).toBeUndefined()
    expect(absent.VCLAW_PROMPTS_SEGMENT).toBeUndefined()

    process.env.VIZMASTER_SEGMENT = '   '
    const blank = runtimeEnvironment()
    expect(blank.VCLAW_SEGMENT).toBeUndefined()
    expect(blank.VCLAW_PROMPTS_SEGMENT).toBeUndefined()
  })
})
