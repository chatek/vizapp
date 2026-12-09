import { homedir } from 'node:os'
import { join } from 'node:path'

import { vclawSdkRootDirectory } from './vclaw-sdk-root'

/**
 * Refcounted pin for the member-profile agent-sdk root.
 *
 * Three call sites run in-process verbs against the same process-global
 * `VCLAW_HOME` / `VCLAW_CREDS_DIR` (identity connect, roster polls, fabric
 * intents). The previous save/set/restore copies each captured the env at entry
 * and restored it at exit, so an overlapping run that started first could
 * DELETE the pin while a longer run (the connect flow's 10-minute signin) was
 * still inside it — redirecting the next verb to `~/.config/vclaw` and minting
 * a second identity there. One identity-keyed baseline per active window fixes
 * that: env stays pinned until the LAST holder releases.
 */
interface ProfileEnvBaseline {
  home: string | undefined
  credsDir: string | undefined
}

let activeHolders = 0
let baseline: ProfileEnvBaseline | null = null

/**
 * Acquire the profile pin. The returned release is idempotent; the env is
 * restored only when the final holder releases (to the values present before
 * the FIRST acquire).
 */
export function pinProfileSdkEnvironment(): () => void {
  const sdkRoot = vclawSdkRootDirectory()
  if (!sdkRoot) return () => undefined
  if (activeHolders === 0) {
    baseline = { home: process.env.VCLAW_HOME, credsDir: process.env.VCLAW_CREDS_DIR }
    const root = join(homedir(), sdkRoot)
    process.env.VCLAW_HOME = root
    process.env.VCLAW_CREDS_DIR = join(root, 'config')
  }
  activeHolders += 1
  let released = false
  return () => {
    if (released) return
    released = true
    activeHolders -= 1
    if (activeHolders > 0 || baseline === null) return
    const previous = baseline
    baseline = null
    if (previous.home === undefined) delete process.env.VCLAW_HOME
    else process.env.VCLAW_HOME = previous.home
    if (previous.credsDir === undefined) delete process.env.VCLAW_CREDS_DIR
    else process.env.VCLAW_CREDS_DIR = previous.credsDir
  }
}

export async function withProfileSdkEnvironment<T>(run: () => Promise<T>): Promise<T> {
  const release = pinProfileSdkEnvironment()
  try {
    return await run()
  } finally {
    release()
  }
}

/** Test hook: drop the refcount and restore any baseline still held. */
export function resetProfileSdkEnvironmentForTests(): void {
  while (activeHolders > 0) activeHolders -= 1
  const previous = baseline
  baseline = null
  if (previous === null) return
  if (previous.home === undefined) delete process.env.VCLAW_HOME
  else process.env.VCLAW_HOME = previous.home
  if (previous.credsDir === undefined) delete process.env.VCLAW_CREDS_DIR
  else process.env.VCLAW_CREDS_DIR = previous.credsDir
}
