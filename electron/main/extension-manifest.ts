import { join } from 'node:path'
import type { HarnessId } from '../../src/types/api'

export type ExtensionCapability = 'schedule' | 'browser' | 'askUser' | 'collaboration' | 'piFastMode' | 'vclaw' | 'fintech' | 'a2ui'

export interface ExtensionInjection {
  readonly capability: ExtensionCapability
  readonly filename: string
  readonly environmentVariable: string
}

const injectionsByHarness = {
  prime: [
    { capability: 'browser', filename: 'prime-work-browser.ts', environmentVariable: 'PRIME_WORK_BROWSER_EXTENSION_PATH' },
    { capability: 'askUser', filename: 'omp-work-ask-user.ts', environmentVariable: 'PRIME_WORK_ASK_USER_EXTENSION_PATH' },
    { capability: 'collaboration', filename: 'omp-work-collaboration.ts', environmentVariable: 'VCLAW_COLLABORATION_EXTENSION_PATH' },
    // agent-sdk's /vclaw surface (status · doctor · signup · who · peers) — ONE
    // capability covering all verbs; the legacy /vchat-* names are aliases inside
    // the bundle and get no rows of their own. Vendored from the npm pack tarball
    // (vendor/vclawhub-agent-3.1.2.md); the verbs degrade themselves when no
    // identity exists, so the injection is unconditional.
    { capability: 'vclaw', filename: 'vclaw-agent.js', environmentVariable: 'VCLAW_AGENT_EXTENSION_PATH' },
  ],
  omp: [
    { capability: 'schedule', filename: 'omp-work-schedules.ts', environmentVariable: 'PRIME_WORK_SCHEDULE_EXTENSION_PATH' },
    { capability: 'browser', filename: 'omp-work-browser.ts', environmentVariable: 'PRIME_WORK_BROWSER_EXTENSION_PATH' },
    { capability: 'askUser', filename: 'omp-work-ask-user.ts', environmentVariable: 'PRIME_WORK_ASK_USER_EXTENSION_PATH' },
    { capability: 'collaboration', filename: 'omp-work-collaboration.ts', environmentVariable: 'VCLAW_COLLABORATION_EXTENSION_PATH' },
    { capability: 'vclaw', filename: 'vclaw-agent.js', environmentVariable: 'VCLAW_AGENT_EXTENSION_PATH' },
    // Private coach/tutor build only (release/viz-fintech-coaches): the viz-fintech
    // MiniApp tools. omp-only — the adapter speaks omp's typebox/zod surface.
    { capability: 'fintech', filename: 'viz-fintech.js', environmentVariable: 'VIZMASTER_FINTECH_EXTENSION_PATH' },
    // The A2UI composer extension (S2): read-only `vclaw_a2ui_emit` authoring tool.
    // omp-only; the env var is injected only while VIZMASTER_A2UI=1, so a
    // flag-off desktop registers no composer tool at all.
    { capability: 'a2ui', filename: 'a2ui-agent.js', environmentVariable: 'VIZMASTER_A2UI_EXTENSION_PATH' },
  ],
  pi: [
    { capability: 'piFastMode', filename: 'pi-work-fast-mode.ts', environmentVariable: 'VCLAW_PI_FAST_MODE_EXTENSION_PATH' },
    { capability: 'schedule', filename: 'omp-work-schedules.ts', environmentVariable: 'PRIME_WORK_SCHEDULE_EXTENSION_PATH' },
    { capability: 'browser', filename: 'omp-work-browser.ts', environmentVariable: 'PRIME_WORK_BROWSER_EXTENSION_PATH' },
    { capability: 'askUser', filename: 'omp-work-ask-user.ts', environmentVariable: 'PRIME_WORK_ASK_USER_EXTENSION_PATH' },
    { capability: 'collaboration', filename: 'omp-work-collaboration.ts', environmentVariable: 'VCLAW_COLLABORATION_EXTENSION_PATH' },
    { capability: 'vclaw', filename: 'vclaw-agent.js', environmentVariable: 'VCLAW_AGENT_EXTENSION_PATH' },
  ],
} as const satisfies Readonly<Record<HarnessId, readonly ExtensionInjection[]>>

export const EXTENSION_INJECTIONS = Object.freeze(injectionsByHarness)

export const SHIPPED_EXTENSION_FILENAMES = [...new Set(
  Object.values(injectionsByHarness).flatMap((injections) => injections.map(({ filename }) => filename)),
)].sort()

export function extensionInjections(harness: HarnessId): readonly ExtensionInjection[] {
  return EXTENSION_INJECTIONS[harness]
}

export function extensionInjection(harness: HarnessId, capability: ExtensionCapability): ExtensionInjection {
  const injection = extensionInjections(harness).find((candidate) => candidate.capability === capability)
  if (!injection) throw new Error(`Harness ${harness} does not inject the ${capability} extension`)
  return injection
}

export interface ExtensionPathContext {
  readonly isPackaged: boolean
  readonly appPath: string
  readonly resourcesPath: string
}

export function resolveExtensionPath(filename: string, context: ExtensionPathContext): string {
  const root = context.isPackaged ? context.resourcesPath : join(context.appPath, 'assets')
  return join(root, 'extensions', filename)
}
