#!/usr/bin/env node
/**
 * Fast local QA rebuild.
 *
 * The packaged app is a build artifact, never a patch target. This wrapper
 * refuses to build from a checkout that is missing a required hot-patch marker,
 * then packages through the sanctioned local-QA npm script with verification
 * skipped, checks the resulting ASAR, and opens the fresh app.
 *
 * Usage:
 *   npm run qa:mac:check
 *   npm run qa:mac
 *   npm run qa:mac -- --no-open
 *   npm run qa:mac -- --replace-dev
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

const PACKAGED_FILES = [
  'node_modules/@sinclair/typebox/package.json',
  'node_modules/partial-json/package.json',
  'node_modules/@vizmaster/vizshow-contract/dist/index.js',
  'node_modules/@a2ui/web_core/package.json',
  'node_modules/@a2ui/react/package.json',
]

const SANDBOX_MARKERS = ['appBundleRoot', "join(root, '.omp', ...segments)"]

function argumentValue(name) {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]
}

function hasFile(root, relativePath) {
  return existsSync(join(root, relativePath))
}

function hasDirectory(root, relativePath) {
  const path = join(root, relativePath)
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function hasBundledOmp(root, arch) {
  const releases = resolve(root, '..', 'vendors', 'oh-my-pi', 'releases')
  if (!existsSync(releases)) return false
  return readdirSync(releases, { withFileTypes: true }).some((entry) => entry.isDirectory() && hasFile(releases, join(entry.name, `omp-darwin-${arch}`)))
}

/** Every reason the current checkout cannot produce a complete local QA app. */
export function missingLocalQaMarkers(root, arch) {
  const missing = []
  let packageJson
  try {
    packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  } catch {
    missing.push('package.json is unreadable')
  }
  if (packageJson && packageJson.dependencies?.['@sinclair/typebox'] === undefined) {
    missing.push('package.json dependency @sinclair/typebox')
  }
  for (const file of PACKAGED_FILES) {
    if (!hasFile(root, file)) missing.push(file)
  }
  const sandboxSource = join(root, 'electron/main/os-sandbox.ts')
  if (!existsSync(sandboxSource)) {
    missing.push('electron/main/os-sandbox.ts')
  } else {
    const source = readFileSync(sandboxSource, 'utf8')
    for (const marker of SANDBOX_MARKERS) {
      if (!source.includes(marker)) missing.push(`electron/main/os-sandbox.ts marker: ${marker}`)
    }
  }
  if (!hasFile(root, 'product/payload/BUILD.json')) missing.push('product/payload/BUILD.json')
  if (!hasDirectory(root, 'product/payload/dist')) missing.push('product/payload/dist')
  if (!hasBundledOmp(root, arch)) missing.push(`vendors/oh-my-pi/releases/*/omp-darwin-${arch}`)
  return missing
}

function failMissing(missing) {
  console.error('Local QA rebuild is missing hot-patch prerequisites:')
  for (const item of missing) console.error(`  - ${item}`)
  console.error('')
  console.error('Update VizApp to the fixed release branch and run `npm install`; do not hand-patch `release/`.')
  process.exit(1)
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: repoRoot, stdio: 'inherit', ...options })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

function findApp(releaseRoot) {
  const found = []
  const stack = [releaseRoot]
  while (stack.length > 0) {
    const directory = stack.pop()
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'VizMaster.app') found.push(path)
        else if (!['node_modules', '.git'].includes(entry.name)) stack.push(path)
      }
    }
  }
  if (found.length !== 1) {
    throw new Error(`expected one VizMaster.app under ${releaseRoot}, found ${found.length}`)
  }
  return found[0]
}

function verifyPackagedApp(appPath) {
  const asar = join(appPath, 'Contents', 'Resources', 'app.asar')
  if (!existsSync(asar)) throw new Error(`packaged app has no app.asar at ${asar}`)
  const asarBin = join(repoRoot, 'node_modules', '.bin', 'asar')
  const result = spawnSync(process.execPath, [asarBin, 'list', asar], { cwd: repoRoot, encoding: 'utf8' })
  if (result.status !== 0) {
    const detail = result.error?.message ?? (result.stderr ?? '').trim() ?? `exit ${result.status}`
    throw new Error(`asar list failed: ${detail}`)
  }
  const entries = new Set(result.stdout.split('\n').map((line) => line.trim()))
  const missing = PACKAGED_FILES.filter((file) => !entries.has(`/${file}`))
  if (missing.length > 0) {
    throw new Error(`packaged app is missing required dependencies:\n${missing.map((file) => `  - ${file}`).join('\n')}`)
  }
}

function processAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function commandFor(pid) {
  const result = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' })
  return (result.stdout ?? '').trim()
}

function parentOf(pid) {
  const result = spawnSync('ps', ['-p', String(pid), '-o', 'ppid='], { encoding: 'utf8' })
  const parent = Number.parseInt((result.stdout ?? '').trim(), 10)
  return Number.isSafeInteger(parent) && parent > 1 ? parent : undefined
}

function singletonHolder() {
  const lockPaths = [join(homedir(), 'Library', 'Application Support', 'vizmaster', 'SingletonLock'), join(repoRoot, 'release', 'qa-user-data', 'SingletonLock')]
  for (const lock of lockPaths) {
    try {
      if (!lstatSync(lock).isSymbolicLink()) continue
    } catch {
      continue
    }
    const target = readlinkSync(lock)
    const match = /-(\d+)$/.exec(target)
    if (!match) continue
    const pid = Number.parseInt(match[1], 10)
    if (processAlive(pid)) return { pid, command: commandFor(pid) }
  }
  return undefined
}

function descendantsOf(pid) {
  const result = spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' })
  return (result.stdout ?? '')
    .split('\n')
    .map((line) => Number.parseInt(line.trim(), 10))
    .filter((child) => Number.isSafeInteger(child) && child > 1)
}

function terminateTree(pid) {
  for (const child of descendantsOf(pid)) terminateTree(child)
  try {
    process.kill(pid, 'SIGTERM')
  } catch {
    // Already gone.
  }
}

function openApp(appPath, arch) {
  const userData = join(repoRoot, 'release', 'qa-user-data')
  mkdirSync(userData, { recursive: true })
  const child = spawn('open', ['-n', appPath, '--args', `--user-data-dir=${userData}`], {
    cwd: repoRoot,
    detached: true,
    stdio: 'ignore',
  })
  child.unref()
  console.log(`LOCAL-QA OPEN ${appPath} (${arch}, user-data ${userData})`)
}

function main() {
  const checkOnly = process.argv.includes('--check')
  const noOpen = process.argv.includes('--no-open')
  const replaceDev = process.argv.includes('--replace-dev')
  const arch = argumentValue('--arch') ?? (process.arch === 'arm64' ? 'arm64' : 'x64')
  if (process.platform !== 'darwin') {
    console.error('qa:mac only runs on macOS')
    process.exit(2)
  }
  if (arch !== 'arm64' && arch !== 'x64') {
    console.error('--arch must be arm64 or x64')
    process.exit(2)
  }

  const missing = missingLocalQaMarkers(repoRoot, arch)
  if (missing.length > 0) failMissing(missing)
  if (checkOnly) {
    console.log(`LOCAL-QA READY ${repoRoot} (${arch})`)
    return
  }

  run('npm', ['run', 'package:mac:local-qa', '--', '--skip-verify', '--arch', arch])
  const appPath = findApp(join(repoRoot, 'release', 'mac', arch))
  verifyPackagedApp(appPath)

  if (noOpen) {
    console.log(`LOCAL-QA APP ${appPath} (${arch})`)
    return
  }

  const holder = singletonHolder()
  if (holder && replaceDev) {
    console.log(`Replacing running VizMaster process ${holder.pid}: ${holder.command}`)
    const parent = parentOf(holder.pid)
    const parentCommand = parent === undefined ? '' : commandFor(parent)
    if (parent !== undefined && parentCommand.includes('electron-vite')) terminateTree(parent)
    else terminateTree(holder.pid)
    const deadline = Date.now() + 3000
    while (Date.now() < deadline && singletonHolder()) {
      spawnSync('sleep', ['0.2'])
    }
  }
  const stillHeld = singletonHolder()
  if (stillHeld) {
    console.error(`A VizMaster instance is still running (pid ${stillHeld.pid}): ${stillHeld.command}`)
    console.error('Quit it, or rerun with `--replace-dev` to stop the exact local dev tree.')
    process.exit(1)
  }
  openApp(appPath, arch)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
