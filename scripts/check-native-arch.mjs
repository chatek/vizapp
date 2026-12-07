#!/usr/bin/env node
/**
 * Guard against a mixed-architecture node-pty install.
 *
 * Measured 2026-12-07: on arm64 macOS, `node_modules/node-pty/build/Release`
 * held x86_64 `pty.node` + `spawn-helper` (a rebuild ran under Rosetta), so
 * every terminal open failed with `posix_spawnp failed.` — node-pty's loader
 * prefers `build/Release` over the correct `prebuilds/<platform>-<arch>`
 * directory. The failure is fatal at the first keystroke of a user session,
 * so it is detected here before dev/test instead of after a shell refuses to
 * start.
 *
 * Behaviour:
 *  1. Probe a real pty spawn in this process.
 *  2. On failure with a matching prebuild available, copy its binaries over
 *     `build/Release` and re-probe.
 *  3. Still failing -> exit 1 with the probe error.
 *
 * A machine whose binaries are already correct exits without touching files.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const ptyDir = join(root, 'node_modules', 'node-pty')
const releaseDir = join(ptyDir, 'build', 'Release')
const prebuildDir = join(ptyDir, 'prebuilds', `${process.platform}-${process.arch}`)

function probe() {
  try {
    const pty = require('node-pty')
    const shell = process.env.SHELL && process.env.SHELL.startsWith('/') ? process.env.SHELL : '/bin/sh'
    const term = pty.spawn(shell, ['-c', 'exit 0'], {
      cwd: root,
      cols: 40,
      rows: 10,
      env: process.env,
    })
    try { term.kill() } catch { /* already gone */ }
    return undefined
  } catch (error) {
    return error
  }
}

function repair() {
  if (!existsSync(prebuildDir)) return false
  const binaries = readdirSync(prebuildDir).filter((name) => name === 'pty.node' || name === 'spawn-helper')
  if (!binaries.includes('pty.node')) return false
  mkdirSync(releaseDir, { recursive: true })
  for (const name of binaries) copyFileSync(join(prebuildDir, name), join(releaseDir, name))
  // npm re-extraction can drop the exec bit on spawn-helper; posix_spawnp then
  // fails even though the arch is correct (measured 2026-12-07).
  if (binaries.includes('spawn-helper')) chmodSync(join(releaseDir, 'spawn-helper'), 0o755)
  return true
}

const first = probe()
if (first === undefined) process.exit(0)

const repaired = repair()
const second = repaired ? probe() : first
if (second === undefined) {
  console.log(`node-pty: repaired build/Release from prebuilds/${process.platform}-${process.arch}`)
  process.exit(0)
}

console.error('node-pty cannot spawn a pty in this environment:')
console.error(second instanceof Error ? second.message : String(second))
console.error(`Checked ${releaseDir} and ${prebuildDir}.`)
process.exit(1)
