import { describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  app: { getAppPath: vi.fn(() => '/tmp/vizmaster'), isPackaged: false, on: vi.fn(), quit: vi.fn(), requestSingleInstanceLock: vi.fn(() => false) },
  BrowserWindow: class {},
  dialog: { showMessageBoxSync: vi.fn() },
  Menu: { buildFromTemplate: vi.fn(() => ({ popup: vi.fn() })) },
  nativeImage: { createFromPath: vi.fn() },
  protocol: { registerSchemesAsPrivileged: vi.fn() },
  session: {},
  Tray: class {},
}))

vi.mock('electron', () => electron)

import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { extensionRuntimeEnvironment, type CapabilityExtensionPaths } from '../../electron/main/index'
import { extensionInjection, extensionInjections } from '../../electron/main/extension-manifest'

// S2 injection: the composer extension is an omp-only manifest row whose env
// var is set ONLY while VIZMASTER_A2UI=1 — a flag-off desktop registers no
// a2ui extension at all.

const extensionPaths: CapabilityExtensionPaths = {
  schedule: '/app/extensions/omp-work-schedules.ts',
  browser: '/app/extensions/omp-work-browser.ts',
  askUser: '/app/extensions/omp-work-ask-user.ts',
  vclaw: '/app/extensions/vclaw-agent.js',
  fintech: '/app/extensions/viz-fintech.js',
  a2ui: '/app/extensions/a2ui-agent.js',
}

describe('a2ui extension manifest + env injection', () => {
  it('declares the a2ui row on omp only, pointing at the bundled asset', () => {
    const injection = extensionInjection('omp', 'a2ui')
    expect(injection.filename).toBe('a2ui-agent.js')
    expect(injection.environmentVariable).toBe('VIZMASTER_A2UI_EXTENSION_PATH')
    for (const harness of ['prime', 'pi'] as const) {
      expect(extensionInjections(harness).some((candidate) => candidate.capability === 'a2ui')).toBe(false)
    }
    const assetRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'extensions')
    expect(existsSync(join(assetRoot, 'a2ui-agent.js'))).toBe(true)
  })

  it('sets VIZMASTER_A2UI_EXTENSION_PATH only while the flag is the literal 1', () => {
    vi.stubEnv('VIZMASTER_A2UI', undefined)
    expect(extensionRuntimeEnvironment({}, () => ({}), extensionPaths).VIZMASTER_A2UI_EXTENSION_PATH).toBeUndefined()
    vi.stubEnv('VIZMASTER_A2UI', '0')
    expect(extensionRuntimeEnvironment({}, () => ({}), extensionPaths).VIZMASTER_A2UI_EXTENSION_PATH).toBeUndefined()
    vi.stubEnv('VIZMASTER_A2UI', '1')
    expect(extensionRuntimeEnvironment({}, () => ({}), extensionPaths).VIZMASTER_A2UI_EXTENSION_PATH).toBe('/app/extensions/a2ui-agent.js')
    vi.unstubAllEnvs()
  })

  it('sets no path even under the flag when the injection is absent', () => {
    vi.stubEnv('VIZMASTER_A2UI', '1')
    const { a2ui: _absent, ...withoutA2ui } = extensionPaths
    expect(extensionRuntimeEnvironment({}, () => ({}), withoutA2ui).VIZMASTER_A2UI_EXTENSION_PATH).toBeUndefined()
    vi.unstubAllEnvs()
  })
})
