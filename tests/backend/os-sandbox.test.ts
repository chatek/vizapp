import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isOsSandboxEnabled, MACOS_SANDBOX_EXEC, OS_SANDBOX_ENV, setOsSandboxEnabled, shouldEnableOsSandbox, wrapHarnessInvocation } from '../../electron/main/os-sandbox'

const dirs: string[] = []
afterEach(() => {
  setOsSandboxEnabled(false)
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vizmaster-os-sandbox-'))
  dirs.push(dir)
  return dir
}

/** Creates a fake sandbox-exec and a fake harness inside `root`, returning both paths. */
function fakeHarnessLayout(root: string): { sandboxExec: string; executable: string } {
  const sandboxExec = join(root, 'sandbox-exec')
  const executableDirectory = join(root, 'harness', 'bin')
  mkdirSync(executableDirectory, { recursive: true })
  writeFileSync(sandboxExec, '#!/bin/sh\n')
  const executable = join(executableDirectory, 'omp')
  writeFileSync(executable, '#!/bin/sh\n')
  return { sandboxExec, executable }
}

describe('shouldEnableOsSandbox', () => {
  it('is opt-in only for packaged member builds on macOS', () => {
    expect(shouldEnableOsSandbox({ isPackaged: true, stateDirectory: '.vizmaster', platform: 'darwin' })).toBe(true)
    expect(shouldEnableOsSandbox({ isPackaged: false, stateDirectory: '.vizmaster', platform: 'darwin' })).toBe(false)
    expect(shouldEnableOsSandbox({ isPackaged: true, stateDirectory: '.omp', platform: 'darwin' })).toBe(false)
    expect(shouldEnableOsSandbox({ isPackaged: true, stateDirectory: '.vizmaster', platform: 'linux' })).toBe(false)
  })
})

describe('wrapHarnessInvocation', () => {
  it('returns its input unchanged while disabled', () => {
    setOsSandboxEnabled(false)
    const env = { PATH: '/usr/bin' }
    const invocation = wrapHarnessInvocation('/usr/bin/true', ['--version'], env)
    expect(invocation).toEqual({ file: '/usr/bin/true', args: ['--version'], env })
    expect(invocation.env[OS_SANDBOX_ENV]).toBeUndefined()
    expect(isOsSandboxEnabled()).toBe(false)
  })

  it('wraps an enabled invocation in the macOS sandbox and its exact allow list', () => {
    setOsSandboxEnabled(true)
    const root = tempRoot()
    const { sandboxExec, executable } = fakeHarnessLayout(root)
    const home = join(root, 'home')
    mkdirSync(home)

    const invocation = wrapHarnessInvocation(executable, ['--version'], {}, { platform: 'darwin', home, sandboxExecPath: sandboxExec })

    expect(MACOS_SANDBOX_EXEC).toBe('/usr/bin/sandbox-exec')
    expect(invocation.file).toBe(sandboxExec)
    expect(invocation.args[0]).toBe('-p')
    expect(invocation.args[2]).toBe(realpathSync(executable))
    expect(invocation.args.slice(3)).toEqual(['--version'])
    expect(invocation.env[OS_SANDBOX_ENV]).toBe('1')

    const profile = invocation.args[1]
    expect(profile).toContain('(version 1)')
    expect(profile).toContain('(allow default)')
    expect(profile).toContain(`(deny file-read* file-write* (subpath "${home}"))`)
    expect(profile).toContain(`(allow file-read* (subpath "${join(home, '.vizmaster')}"))`)
    for (const name of ['default', 'agent', 'config', 'vizshow', 'run', 'natives']) {
      expect(profile).toContain(`(allow file-read* file-write* (subpath "${join(home, '.vizmaster', name)}"))`)
    }
    for (const cache of [join(home, '.omp', 'agent', 'cache'), join(home, '.omp', 'natives')]) {
      expect(profile).toContain(`(allow file-read* file-write* (subpath "${cache}"))`)
    }
    expect(profile).toContain('(allow file-write* (subpath "/private/tmp"))')
    expect(profile).toContain('(allow file-write* (subpath "/private/var/folders"))')
    expect(profile).toContain('(allow file-write* (literal "/dev/null"))')
    expect(profile).toContain('(allow file-write* (literal "/dev/tty"))')
    expect(profile).toContain(`(allow file-read-metadata (literal "${home}"))`)
    expect(profile).toContain(`(allow file-read* (subpath "${dirname(realpathSync(executable))}"))`)
  })

  it('allows reads of the enclosing .app bundle for packaged extensions', () => {
    setOsSandboxEnabled(true)
    const root = tempRoot()
    const app = join(root, 'VizMaster.app')
    const executableDirectory = join(app, 'Contents', 'Resources', 'harness', 'bin')
    mkdirSync(executableDirectory, { recursive: true })
    const sandboxExec = join(root, 'sandbox-exec')
    writeFileSync(sandboxExec, '#!/bin/sh\n')
    const executable = join(executableDirectory, 'omp')
    writeFileSync(executable, '#!/bin/sh\n')
    const home = join(root, 'home')
    mkdirSync(home)

    const invocation = wrapHarnessInvocation(executable, [], {}, { platform: 'darwin', home, sandboxExecPath: sandboxExec })
    const profile = invocation.args[1]
    expect(profile).toContain(`(allow file-read* (subpath "${realpathSync(app)}"))`)
  })

  it.skipIf(process.platform !== 'darwin')('uses /usr/bin/sandbox-exec by default on macOS', () => {
    setOsSandboxEnabled(true)
    const root = tempRoot()
    const { executable } = fakeHarnessLayout(root)
    const home = join(root, 'home')
    mkdirSync(home)

    const invocation = wrapHarnessInvocation(executable, [], {}, { platform: 'darwin', home })
    expect(invocation.file).toBe(MACOS_SANDBOX_EXEC)
  })

  it('escapes quotes and backslashes in the generated Scheme profile', () => {
    setOsSandboxEnabled(true)
    const root = tempRoot()
    const { sandboxExec, executable } = fakeHarnessLayout(root)
    const home = join(root, 'home "quoted" \\ slash')
    mkdirSync(home)

    const invocation = wrapHarnessInvocation(executable, [], {}, { platform: 'darwin', home, sandboxExecPath: sandboxExec })
    const escapedHome = home.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
    expect(invocation.args[1]).toContain(`(subpath "${escapedHome}")`)
  })

  it('never wraps the same invocation twice', () => {
    setOsSandboxEnabled(true)
    const root = tempRoot()
    const { sandboxExec, executable } = fakeHarnessLayout(root)
    const home = join(root, 'home')
    mkdirSync(home)
    const options = { platform: 'darwin' as const, home, sandboxExecPath: sandboxExec }

    const once = wrapHarnessInvocation(executable, ['--version'], {}, options)
    const twice = wrapHarnessInvocation(once.file, once.args, once.env, options)
    expect(twice.file).toBe(once.file)
    expect(twice.args).toEqual(once.args)
    expect(twice.env).toBe(once.env)
  })

  it('fails closed when the executable directory is absent', () => {
    setOsSandboxEnabled(true)
    const root = tempRoot()
    const { sandboxExec } = fakeHarnessLayout(root)
    const home = join(root, 'home')
    mkdirSync(home)

    expect(() => wrapHarnessInvocation(join(root, 'missing', 'omp'), [], {}, { platform: 'darwin', home, sandboxExecPath: sandboxExec })).toThrow(/executable directory does not exist/)
  })

  it('fails closed when sandbox-exec is absent', () => {
    setOsSandboxEnabled(true)
    const root = tempRoot()
    const { executable } = fakeHarnessLayout(root)

    expect(() => wrapHarnessInvocation(executable, [], {}, { platform: 'darwin', home: root, sandboxExecPath: join(root, 'missing-sandbox-exec') })).toThrow(/sandbox binary is missing/)
  })

  it.skipIf(process.platform !== 'darwin')('enforces the profile with a real sandbox-exec child', () => {
    setOsSandboxEnabled(true)
    // The sandbox's home deny only matters on the real home path: macOS grants
    // /private/var/folders writes independently of this profile.
    const home = homedir()
    const project = join(home, '.vizmaster', 'default', `.sandbox-test-${process.pid}`)
    const allowedFile = join(project, 'ok')
    const outsideFile = join(home, `.sandbox-test-outside-${process.pid}`)
    const secretFile = join(home, `.sandbox-test-secret-${process.pid}`)
    mkdirSync(project, { recursive: true })
    writeFileSync(secretFile, 'host')
    const options = { platform: 'darwin' as const, home }
    const run = (script: string) => {
      const invocation = wrapHarnessInvocation('/bin/sh', ['-c', script], {}, options)
      return spawnSync(invocation.file, invocation.args, { env: invocation.env, encoding: 'utf8' })
    }
    try {
      const allowed = run(`printf ok > ${JSON.stringify(allowedFile)}`)
      expect(allowed.status).toBe(0)
      expect(readFileSync(allowedFile, 'utf8')).toBe('ok')
      const outside = run(`printf bad > ${JSON.stringify(outsideFile)}`)
      expect(outside.status).not.toBe(0)
      const hostRead = run(`cat ${JSON.stringify(secretFile)}`)
      expect(hostRead.status).not.toBe(0)
    } finally {
      rmSync(project, { recursive: true, force: true })
      rmSync(outsideFile, { force: true })
      rmSync(secretFile, { force: true })
    }
  })

  it('fails closed off macOS', () => {
    setOsSandboxEnabled(true)
    const root = tempRoot()
    const { sandboxExec, executable } = fakeHarnessLayout(root)

    expect(() => wrapHarnessInvocation(executable, [], {}, { platform: 'linux', home: root, sandboxExecPath: sandboxExec })).toThrow(/only wrap harness processes on macOS/)
  })
})
