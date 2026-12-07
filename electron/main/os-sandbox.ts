import { existsSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * OS-level containment for harness children on macOS.
 *
 * A packaged member product isolates its own state from the host (~/.omp,
 * ~/.pi, ~/.vclaw, ~/.config, Documents, ...). Env redirection alone does not
 * stop a harness (or a tool it runs) from reading or writing those paths, so
 * every harness child is launched through `sandbox-exec` with a per-spawn
 * Scheme profile that denies the user's home and re-allows only the VizMaster
 * roots. The generic build and every development run are unchanged: the flag
 * is off and `wrapHarnessInvocation` returns its input untouched.
 */

export const MACOS_SANDBOX_EXEC = '/usr/bin/sandbox-exec'
export const OS_SANDBOX_ENV = 'VIZMASTER_OS_SANDBOX'
const OS_SANDBOX_ENV_VALUE = '1'

/** The generic product keeps the host's own OMP layout, so it is never sandboxed. */
const GENERIC_OMP_STATE_DIR = '.omp'

let osSandboxEnabled = false

/** Turns the OS sandbox on/off. Called once at bootstrap from the product profile. */
export function setOsSandboxEnabled(enabled: boolean): void {
  osSandboxEnabled = enabled
}

export function isOsSandboxEnabled(): boolean {
  return osSandboxEnabled
}

export interface OsSandboxGate {
  readonly isPackaged: boolean
  readonly stateDirectory: string
  readonly platform?: NodeJS.Platform
}

/**
 * The sandbox is opt-in for packaged member builds on macOS only. The generic
 * product (`ompStateDirectory() === '.omp'`) and development runs keep host
 * behavior byte-for-byte.
 */
export function shouldEnableOsSandbox(gate: OsSandboxGate): boolean {
  return gate.isPackaged && (gate.platform ?? process.platform) === 'darwin' && gate.stateDirectory !== GENERIC_OMP_STATE_DIR
}

export interface OsSandboxInvocation {
  file: string
  args: string[]
  env: NodeJS.ProcessEnv
}

export interface OsSandboxWrapOptions {
  /** Test seam; production always uses `process.platform`. */
  readonly platform?: NodeJS.Platform
  /** Test seam; production uses `os.homedir()`. */
  readonly home?: string
  /** Test seam; production uses `MACOS_SANDBOX_EXEC`. */
  readonly sandboxExecPath?: string
  /** The spawn's working directory: the active project's folder, which the
   * harness must be able to read and write (multi-project OS runtime). */
  readonly workingDirectory?: string
}

/**
 * Wraps one harness invocation in `sandbox-exec -p <profile> <file> <args...>`.
 *
 * Disabled mode (and an already-sandboxed child) returns the input unchanged.
 * Enabled mode fails closed: a missing sandbox binary or a missing executable
 * directory throws instead of silently spawning the harness unsandboxed.
 */
export function wrapHarnessInvocation(file: string, args: readonly string[], env: NodeJS.ProcessEnv, options: OsSandboxWrapOptions = {}): OsSandboxInvocation {
  if (!osSandboxEnabled) return { file, args: [...args], env }

  const platform = options.platform ?? process.platform
  if (platform !== 'darwin') {
    throw new Error('The macOS OS sandbox can only wrap harness processes on macOS')
  }

  const sandboxExec = options.sandboxExecPath ?? MACOS_SANDBOX_EXEC
  // Structural idempotence: the sandbox binary itself is never wrapped again.
  // (The env marker is informational and must not let a hostile environment
  // opt an invocation out of containment.)
  if (file === sandboxExec) return { file, args: [...args], env }
  if (!existsSync(sandboxExec)) {
    throw new Error(`The macOS OS sandbox binary is missing at ${sandboxExec}; refusing to start an unsandboxed harness`)
  }

  const home = options.home ?? homedir()
  if (!home.startsWith('/')) {
    throw new Error(`The macOS OS sandbox needs an absolute home directory, received "${home}"`)
  }

  // Follow symlinks so the sandbox sees (and the profile permits) the real
  // executable path rather than a shim that lives somewhere else on disk.
  const executable = realpathOrSelf(file)
  const executableDirectory = dirname(executable)
  if (!existsSync(executableDirectory) || !statSync(executableDirectory).isDirectory()) {
    throw new Error(`The harness executable directory does not exist at ${executableDirectory}; refusing to start an unsandboxed harness`)
  }
  if (!existsSync(executable)) {
    throw new Error(`The harness executable does not exist at ${executable}; refusing to start an unsandboxed harness`)
  }

  const profile = buildOsSandboxProfile(home, executable, options.workingDirectory)
  return {
    file: sandboxExec,
    args: ['-p', profile, executable, ...args],
    env: { ...env, [OS_SANDBOX_ENV]: OS_SANDBOX_ENV_VALUE },
  }
}

function realpathOrSelf(file: string): string {
  try {
    return realpathSync(file)
  } catch {
    return file
  }
}

/** Escape a value for a Scheme string literal; reject control characters. */
function schemeString(value: string): string {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f) {
      throw new Error('The macOS OS sandbox profile cannot contain control characters in a path')
    }
  }
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
}

/** The enclosing macOS .app bundle, or the executable's directory when there is none. */
function appBundleRoot(executable: string): string {
  const marker = '.app/'
  const index = executable.indexOf(marker)
  return index > 0 ? executable.slice(0, index + marker.length - 1) : dirname(executable)
}

/**
 * Builds the per-spawn profile. Rule order matters: `sandbox-exec` applies the
 * last matching rule, so the broad home deny comes first and the narrow
 * VizMaster allows come after it.
 */
function buildOsSandboxProfile(home: string, executable: string, workingDirectory?: string): string {
  // macOS resolves /Users through a firmlink; deny and allow both spellings so
  // the kernel's resolved path is covered as well as the lexical one.
  const homeRoots = [...new Set([home, realpathOrSelf(home)])].filter((root) => root.startsWith('/'))
  const vizmasterRoots = homeRoots.map((root) => join(root, '.vizmaster'))
  const readWriteRoots = ['default', 'agent', 'config', 'vizshow', 'run', 'natives'].flatMap((name) => vizmasterRoots.map((root) => join(root, name)))

  const rules = ['(version 1)', '(allow default)']
  for (const root of homeRoots) {
    rules.push(`(deny file-read* file-write* (subpath ${schemeString(root)}))`)
  }
  // VizMaster-owned state is readable (config/skills/agent/state/builds live here).
  for (const root of vizmasterRoots) {
    rules.push(`(allow file-read* (subpath ${schemeString(root)}))`)
  }
  // The working roots the harness and preview server must write inside.
  for (const root of readWriteRoots) {
    rules.push(`(allow file-read* file-write* (subpath ${schemeString(root)}))`)
  }
  // Scratch space and character devices the harness needs to function.
  for (const root of ['/private/tmp', '/private/var/folders']) {
    rules.push(`(allow file-write* (subpath ${schemeString(root)}))`)
  }
  for (const device of ['/dev/null', '/dev/tty']) {
    rules.push(`(allow file-write* (literal ${schemeString(device)}))`)
  }
  // Stat the home directory itself (cwd/project resolution) without granting
  // access to anything below it.
  for (const root of homeRoots) {
    rules.push(`(allow file-read-metadata (literal ${schemeString(root)}))`)
  }
  // The executable itself must be readable/executable even when it lives in a
  // package-manager directory under the (denied) home. OMP's bundled runtime
  // also reads its own directory and the app bundle (extensions live in
  // Contents/Resources/extensions), which is under home for an unpacked QA app.
  const executableDirectory = dirname(executable)
  const appRoot = appBundleRoot(executable)
  for (const root of new Set([executableDirectory, appRoot])) {
    rules.push(`(allow file-read* (subpath ${schemeString(root)}))`)
  }
  // OMP's Bun runtime keeps two caches at its legacy ~/.omp root even when
  // PI_CONFIG_DIR points the agent state at ~/.vizmaster: the native addon
  // extraction and the touch-hook preload. Allow only those caches; sessions,
  // credentials and every other ~/.omp path stay denied.
  for (const root of homeRoots) {
    for (const segments of [['agent', 'cache'], ['natives']] as const) {
      rules.push(`(allow file-read* file-write* (subpath ${schemeString(join(root, '.omp', ...segments))}))`)
    }
  }
  // The active project's folder: multi-project members keep their work anywhere
  // on the OS, and the harness's cwd IS that folder. Allow it read/write after
  // the home deny; everything else under the home stays denied.
  if (workingDirectory) {
    const projectRoots = [...new Set([workingDirectory, realpathOrSelf(workingDirectory)])].filter((root) => root.startsWith('/'))
    for (const root of projectRoots) {
      rules.push(`(allow file-read* file-write* (subpath ${schemeString(root)}))`)
    }
  }
  return rules.join('\n')
}
