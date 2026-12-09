import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  pinProfileSdkEnvironment,
  resetProfileSdkEnvironmentForTests,
  withProfileSdkEnvironment,
} from '../../electron/main/vclaw-profile-env'
import { setVclawSdkRootDirectory } from '../../electron/main/vclaw-sdk-root'

// The connect flow can hold the member-profile env pin for the full 10-minute
// sign-in while roster polls and fabric intents run verbs against the same
// process-global VCLAW_HOME/VCLAW_CREDS_DIR. A per-run save/set/restore let an
// older run clear the pin mid-connect and mint under ~/.config/vclaw.

const ROOT = join(homedir(), '.vizmaster')

let savedHome: string | undefined
let savedCreds: string | undefined

const restore = (name: 'VCLAW_HOME' | 'VCLAW_CREDS_DIR', value: string | undefined): void => {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

beforeEach(() => {
  savedHome = process.env.VCLAW_HOME
  savedCreds = process.env.VCLAW_CREDS_DIR
  delete process.env.VCLAW_HOME
  delete process.env.VCLAW_CREDS_DIR
  resetProfileSdkEnvironmentForTests()
  setVclawSdkRootDirectory('vizmaster')
})

afterEach(() => {
  resetProfileSdkEnvironmentForTests()
  setVclawSdkRootDirectory('vclaw')
  restore('VCLAW_HOME', savedHome)
  restore('VCLAW_CREDS_DIR', savedCreds)
})

describe('profile SDK env pin', () => {
  it('keeps the pin until the LAST overlapping run releases', async () => {
    let releaseFirst!: () => void
    let releaseSecond!: () => void
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
    const secondGate = new Promise<void>((resolve) => { releaseSecond = resolve })

    const first = withProfileSdkEnvironment(() => firstGate)
    const second = withProfileSdkEnvironment(() => secondGate)
    expect(process.env.VCLAW_HOME).toBe(ROOT)
    expect(process.env.VCLAW_CREDS_DIR).toBe(join(ROOT, 'config'))

    // The older run finishing must NOT clear the pin under the newer one.
    releaseFirst()
    await first
    expect(process.env.VCLAW_HOME).toBe(ROOT)
    expect(process.env.VCLAW_CREDS_DIR).toBe(join(ROOT, 'config'))

    releaseSecond()
    await second
    expect(process.env.VCLAW_HOME).toBeUndefined()
    expect(process.env.VCLAW_CREDS_DIR).toBeUndefined()
  })

  it('restores the values present before the first acquire, not an intermediate snapshot', async () => {
    process.env.VCLAW_HOME = '/pre-existing/home'
    process.env.VCLAW_CREDS_DIR = '/pre-existing/creds'
    await withProfileSdkEnvironment(async () => undefined)
    expect(process.env.VCLAW_HOME).toBe('/pre-existing/home')
    expect(process.env.VCLAW_CREDS_DIR).toBe('/pre-existing/creds')
  })

  it('makes release idempotent so a double-release cannot drop someone else’s hold', async () => {
    const release = pinProfileSdkEnvironment()
    let innerReleased!: () => void
    const inner = withProfileSdkEnvironment(() => new Promise<void>((resolve) => { innerReleased = resolve }))
    release()
    release()
    expect(process.env.VCLAW_HOME).toBe(ROOT)
    innerReleased()
    await inner
    expect(process.env.VCLAW_HOME).toBeUndefined()
  })

  it('is a no-op for the generic profile, which keeps the SDK legacy layout', async () => {
    setVclawSdkRootDirectory('vclaw')
    process.env.VCLAW_HOME = '/host/home'
    await withProfileSdkEnvironment(async () => undefined)
    expect(process.env.VCLAW_HOME).toBe('/host/home')
  })
})
