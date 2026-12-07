#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { extractFile, listPackage } from '@electron/asar'
import { builtinModules } from 'node:module'
import { FuseState, FuseV1Options, getCurrentFuseWire } from '@electron/fuses'
import {
  artifactArchitectures,
  assertAsarLayout,
  assertExactArchitectures,
  assertPackagedExtensionContent,
  assertPackagedExtensions,
  assertPackagedProductProfile,
  assertUnpackedNativeLayout,
  parseArchitectures,
  parseTeamIdentifier,
  readShippedAgentPin,
  requireReleaseArtifacts,
} from './lib.mjs'
import { assertPackageSizeBudgets, collectPackageSizeMetrics, describeSizeMetrics } from './size-budgets.mjs'

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const details = [result.stdout, result.stderr].filter(Boolean).join('\n').trim()
    throw new Error(`${command} failed with exit code ${result.status}${details ? `: ${details}` : ''}`)
  }
  return `${result.stdout ?? ''}${result.stderr ?? ''}`
}

function findFiles(directory, predicate, found = []) {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name)
    const stat = lstatSync(path)
    if (stat.isDirectory()) {
      if (predicate(path, stat)) found.push(path)
      else findFiles(path, predicate, found)
    } else if (predicate(path, stat)) found.push(path)
  }
  return found
}

// ---------------------------------------------------------------------------
// Packaged node_modules closure: every package inside app.asar must resolve
// its own declared dependencies inside the same archive (nearest
// node_modules ancestor first, then the top level), and every root
// package.json dependency must be present at the top level at all.
//
// This is the gate for a measured failure class: electron-builder's
// node_modules collector silently dropped packages on this checkout
// (@sinclair/typebox shipped 2026-12-06 crashing the main process with
// ERR_MODULE_NOT_FOUND; electron-updater's six runtime deps were missing from
// the 2026-12-07 QA build, crashing app open the same way). verify-package
// previously checked layout/fuses/sizes but never module resolution.
// ---------------------------------------------------------------------------

const PACKAGE_PREFIX = /\/?node_modules\/(@[^/]+\/[^/]+|[^@/]+)$/

// Packages whose imports are lazily-evaluated provider/feature code that the
// desktop product does not execute (pi-ai's alternative LLM providers, the
// agent's tooling scripts, OpenTelemetry on those paths). They are genuinely
// absent from the packaged tree — recorded here so the gates fail on REAL
// missing modules instead of drowning in these. Revisit when a product
// surface starts executing them.
const LAZILY_IMPORTED = new Set([
  '@anthropic-ai/sdk',
  '@aws-sdk/client-bedrock-runtime',
  '@google/genai',
  '@mistralai/mistralai',
  '@opentelemetry/api',
  'clang-format',
  // N-API headers: compile-time dep of node-pty's source tree, never runtime-required.
  'node-addon-api',
  // prime-agent-ai's alternative provider, same lazily-imported class as the pi-ai SDKs.
  'openai',
  'proxy-agent',
])
const LAZILY_IMPORTED_PREFIXES = ['@smithy/']

function isLazilyImported(name) {
  return LAZILY_IMPORTED.has(name) || LAZILY_IMPORTED_PREFIXES.some((prefix) => name.startsWith(prefix))
}

// Deliberately absent via build.files (verified desktop harnesses never load
// these paths); a bare import of them is dead code on this product.
const DELIBERATELY_ABSENT = new Set(['@earendil-works/pi-tui', 'koffi'])

/** Walks `prefix` up through nested node_modules, then the archive top level. */
export function resolveInAsar(asarFiles, prefix, name) {
  let dir = prefix
  while (true) {
    if (asarFiles.has(`${dir}/node_modules/${name}/package.json`)) return true
    const next = dir.replace(PACKAGE_PREFIX, '')
    if (next === dir || !next.includes('node_modules/')) break
    dir = next
  }
  return asarFiles.has(`node_modules/${name}/package.json`)
}

export function assertPackagedModuleClosure(asarPath, rootDependencies) {
  const asarFiles = new Set(listPackage(asarPath, { isPack: false }).map((entry) => entry.replace(/^\//, '')))
  const packagePrefixes = new Set()
  for (const file of asarFiles) {
    // A package root is a DIRECT child of a node_modules dir — including the
    // TOP-LEVEL node_modules itself (paths have no leading slash here). The
    // first cut required a character before `node_modules/` and silently
    // excluded every top-level package from this check (sax shipped missing,
    // 2026-12-07). Nested folders that merely carry their own package.json
    // (fast-uri/benchmark) are still not installed packages.
    const match = /^(?:(.+)\/)?(node_modules\/(?:@[^/]+\/)?[^/]+)\/package\.json$/.exec(file)
    if (match) packagePrefixes.add(match[1] ? `${match[1]}/${match[2]}` : match[2])
  }

  const missing = []
  const optionalNames = new Set()
  for (const [name] of Object.entries(rootDependencies ?? {})) {
    if (!asarFiles.has(`node_modules/${name}/package.json`)) missing.push(`${name} (declared in package.json but absent from app.asar)`)
  }
  for (const prefix of packagePrefixes) {
    let manifest = {}
    try {
      manifest = JSON.parse(extractFile(asarPath, `${prefix}/package.json`).toString('utf8'))
    } catch {
      continue // a package.json unreadable as JSON is asar-layout's domain, not resolution's
    }
    for (const dep of Object.keys(manifest.dependencies ?? {})) {
      if (isLazilyImported(dep) || DELIBERATELY_ABSENT.has(dep)) continue
      if (!resolveInAsar(asarFiles, prefix, dep)) missing.push(`${dep} (required by ${prefix})`)
    }
    for (const dep of Object.keys(manifest.optionalDependencies ?? {})) optionalNames.add(dep)
  }
  if (missing.length) {
    throw new Error(
      `app.asar node_modules closure is broken — ${missing.length} unresolvable module(s):\n  ${missing.sort().join('\n  ')}\nDeclare the missing packages as direct dependencies (electron-builder's collector drops transitive deps on this checkout) and rebuild.`,
    )
  }
  return optionalNames
}

const SPECIFIER_PATTERNS = [
  /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\brequire\.resolve\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\bimport\s+[^"'();]*?from\s+["']([^"']+)["']/g,
  /\bimport\s*["']([^"']+)["']/g,
  /\bexport\s+[^"'();]*?from\s+["']([^"']+)["']/g,
]

const BUILTIN_SKIP = new Set(['electron', ...builtinModules])

/** Package name for a bare specifier: scoped specifiers keep both segments. */
export function packageNameOf(specifier) {
  if (specifier.startsWith('@')) {
    const [scope, name] = specifier.split('/')
    return `${scope}/${name}`
  }
  return specifier.split('/')[0]
}

/** Bare (package) specifiers referenced by one JS source file. Builtins/relative/URL/#-imports excluded. */
export function bareSpecifiers(source) {
  const found = new Set()
  for (const pattern of SPECIFIER_PATTERNS) {
    pattern.lastIndex = 0
    let match
    while ((match = pattern.exec(source)) !== null) {
      const specifier = match[1]
      if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('#')) continue
      if (specifier.startsWith('node:') || BUILTIN_SKIP.has(packageNameOf(specifier))) continue
      if (/^(?:data|file|https?):/.test(specifier)) continue
      found.add(packageNameOf(specifier))
    }
  }
  return [...found]
}

function resolvesOnDisk(unpackedDirectory, prefix, name) {
  if (!unpackedDirectory) return false
  let dir = prefix
  while (true) {
    if (existsSync(join(unpackedDirectory, dir, 'node_modules', name))) return true
    const next = dir.replace(PACKAGE_PREFIX, '')
    if (next === dir || !next.includes('node_modules/')) break
    dir = next
  }
  return existsSync(join(unpackedDirectory, 'node_modules', name))
}

/**
 * Scans every packaged JS entry (out/**, node_modules/**) for bare specifiers
 * and fails on any that resolves neither inside app.asar nor in
 * app.asar.unpacked. This is the acceptance gate for the measured shipping
 * failure class — @sinclair/typebox (2026-12-06, fatal at startup) and
 * electron-updater's six runtime deps (2026-12-07, fatal at app open) both
 * passed every previous layout/fuse/size check while unable to load.
 */
export function assertPackagedBareSpecifiers(asarPath, unpackedDirectory, optionalNames = new Set()) {
  const asarFiles = new Set(listPackage(asarPath, { isPack: false }).map((entry) => entry.replace(/^\//, '')))
  // Bare-specifier scan covers the APP BUNDLE only (out/**): esbuild output's
  // external imports are the runtime surface we must prove resolvable.
  // Scanning node_modules vendor code too produced only false positives —
  // minified/bundled sources match string literals, and their declared-dep
  // resolution is already enforced by the closure gate above.
  const sources = [...asarFiles].filter((file) => /\.(?:js|cjs|mjs)$/.test(file) && file.startsWith('out/'))
  const unresolved = new Map()
  const optionalMissing = new Set()
  for (const file of sources) {
    let code
    try {
      code = extractFile(asarPath, file).toString('utf8')
    } catch {
      continue
    }
    for (const specifier of bareSpecifiers(code)) {
      const name = packageNameOf(specifier)
      if (isLazilyImported(name)) continue
      if (asarFiles.has(`node_modules/${name}/package.json`)) continue
      if (DELIBERATELY_ABSENT.has(name)) continue
      if (resolvesOnDisk(unpackedDirectory, file, name)) continue
      if (optionalNames.has(name)) {
        optionalMissing.add(name)
        continue
      }
      if (!unresolved.has(name)) unresolved.set(name, file)
    }
  }
  if (unresolved.size) {
    const optionalNote = optionalMissing.size ? `\n  (optional-dep packages also absent, tolerated: ${[...optionalMissing].sort().join(', ')})` : ''
    throw new Error(
      `app.asar has unresolved bare imports — ${unresolved.size} package(s) absent from asar and app.asar.unpacked:\n  ${[...unresolved.entries()]
        .map(([name, file]) => `${name} (first seen: ${file})`)
        .sort()
        .join('\n  ')}${optionalNote}\nDeclare the missing packages as direct dependencies and rebuild.`,
    )
  }
}

function findSingleApp(directory, label) {
  const apps = findFiles(directory, (path, stat) => stat.isDirectory() && path.endsWith('.app'))
  if (apps.length !== 1) throw new Error(`Expected exactly one packaged .app in ${label}, found ${apps.length}`)
  return apps[0]
}

function assertFuses(wire) {
  const expected = new Map([
    [FuseV1Options.RunAsNode, FuseState.DISABLE],
    [FuseV1Options.EnableCookieEncryption, FuseState.ENABLE],
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable, FuseState.DISABLE],
    [FuseV1Options.EnableNodeCliInspectArguments, FuseState.DISABLE],
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation, FuseState.ENABLE],
    [FuseV1Options.OnlyLoadAppFromAsar, FuseState.ENABLE],
    [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot, FuseState.DISABLE],
    [FuseV1Options.GrantFileProtocolExtraPrivileges, FuseState.DISABLE],
    [FuseV1Options.WasmTrapHandlers, FuseState.ENABLE],
  ])
  for (const [name, state] of expected) {
    if (wire[name] !== state) throw new Error(`Electron fuse ${name} is ${wire[name]}, expected ${state}`)
  }
}

export function assertBooleanEntitlement(output, key, label) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const xml = new RegExp(`<key>\\s*${escapedKey}\\s*</key>\\s*<true\\s*/>`, 'i')
  const dictionary = new RegExp(`\\[Key\\]\\s*${escapedKey}\\s*\\[Value\\]\\s*\\[Bool\\]\\s*true`, 'i')
  if (!xml.test(output) && !dictionary.test(output)) {
    throw new Error(`${label} is missing required true entitlement ${key}`)
  }
}

function assertPackagedMicrophoneEntitlements(app, productName) {
  const frameworks = join(app, 'Contents', 'Frameworks')
  const helpers = findFiles(frameworks, (path, stat) => stat.isDirectory() && basename(path).startsWith(`${productName} Helper`) && path.endsWith('.app'))
  if (!helpers.length) throw new Error(`${productName} package contains no Electron helper applications`)
  for (const target of [app, ...helpers]) {
    const label = target === app ? `${productName} app` : basename(target)
    assertBooleanEntitlement(run('codesign', ['-d', '--entitlements', '-', target]), 'com.apple.security.device.audio-input', label)
  }
}

async function verifyApp({ app, artifact, mode, expectedTeam }) {
  const productName = basename(app, '.app')
  const resources = join(app, 'Contents', 'Resources')
  const executable = join(app, 'Contents', 'MacOS', productName)
  const asar = join(resources, 'app.asar')
  const looseApp = join(resources, 'app')
  // Operator policy: viz-fintech is QA/private-only; public packages must not contain it.
  assertPackagedExtensions(resources, mode === 'public' ? ['viz-fintech.js'] : [])
  assertPackagedExtensionContent(resources, readShippedAgentPin())
  if (!existsSync(asar)) throw new Error(`${basename(artifact)} application must contain Resources/app.asar`)
  if (existsSync(looseApp)) throw new Error(`${basename(artifact)} contains forbidden loose Resources/app`)
  assertAsarLayout(listPackage(asar, { isPack: false }))

  const appArchitectures = parseArchitectures(run('lipo', ['-archs', executable]))
  assertExactArchitectures(appArchitectures, artifactArchitectures(artifact), basename(artifact))
  const unpacked = join(resources, 'app.asar.unpacked')
  if (!existsSync(unpacked)) throw new Error(`${basename(artifact)} application must contain Resources/app.asar.unpacked`)
  assertUnpackedNativeLayout(unpacked, appArchitectures, (path) => parseArchitectures(run('lipo', ['-archs', path])))
  assertFuses(await getCurrentFuseWire(executable))

  if (mode === 'public') {
    run('codesign', ['--verify', '--deep', '--strict', '--verbose=4', app])
    const signature = run('codesign', ['-dv', '--verbose=4', app])
    const actualTeam = parseTeamIdentifier(signature)
    if (actualTeam !== expectedTeam) throw new Error(`Signature Team ID ${actualTeam ?? '<missing>'} does not match ${expectedTeam}`)
    assertPackagedMicrophoneEntitlements(app, productName)
    run('xcrun', ['stapler', 'validate', app])
    run('spctl', ['--assess', '--type', 'execute', '--verbose=4', app])
  }

  return { app, asar }
}

function assertArtifactSizeBudgets(payload, artifacts) {
  const metrics = collectPackageSizeMetrics({ ...payload, ...artifacts })
  assertPackageSizeBudgets(metrics)
  return metrics
}

async function verifyZip(zip, options, artifacts) {
  run('unzip', ['-t', zip])
  const extractionDirectory = mkdtempSync(join(tmpdir(), 'prime-work-zip-'))
  try {
    run('ditto', ['-x', '-k', zip, extractionDirectory])
    const payload = await verifyApp({ ...options, app: findSingleApp(extractionDirectory, basename(zip)), artifact: zip })
    return assertArtifactSizeBudgets(payload, artifacts)
  } finally {
    rmSync(extractionDirectory, { recursive: true, force: true })
  }
}

async function verifyDmg(dmg, options, artifacts) {
  run('hdiutil', ['verify', dmg])
  const mountPoint = mkdtempSync(join(tmpdir(), 'prime-work-dmg-'))
  let mounted = false
  try {
    run('hdiutil', ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mountPoint, dmg])
    mounted = true
    const payload = await verifyApp({ ...options, app: findSingleApp(mountPoint, basename(dmg)), artifact: dmg })
    return assertArtifactSizeBudgets(payload, artifacts)
  } finally {
    // A detach failure is logged rather than thrown so it can never mask the
    // original verification error, and the mount-point cleanup always runs.
    if (mounted) {
      try {
        run('hdiutil', ['detach', mountPoint])
      } catch (detachError) {
        console.error(`hdiutil detach failed for ${mountPoint}: ${detachError instanceof Error ? detachError.message : String(detachError)}`)
      }
    }
    rmSync(mountPoint, { recursive: true, force: true })
  }
}

// Binds the packaging pipeline's requested target architecture to the
// artifacts that were actually produced. The per-artifact deep checks then
// verify the binaries against each artifact's declared name, so a requested
// arch that reaches this gate is enforced end-to-end. Universal is rejected by
// design: the release ships separate arm64 and x64 builds.
export function assertRequestedArchitecture(artifacts, arch) {
  if (arch === undefined) return
  if (arch !== 'arm64' && arch !== 'x64') throw new Error('Requested architecture must be arm64 or x64')
  for (const artifact of [artifacts.dmg, artifacts.zip]) {
    const declared = /-(arm64|x64|universal)\.(?:dmg|zip)$/.exec(artifact)?.[1]
    if (declared !== arch) {
      throw new Error(`${basename(artifact)} declares architecture ${declared ?? '<none>'}, but --arch ${arch} was requested`)
    }
  }
}

export async function verifyPackage({ mode, releaseDirectory = resolve('release'), env = process.env, arch = undefined }) {
  if (mode !== 'public' && mode !== 'qa') throw new Error('Verification mode must be public or qa')
  if (!existsSync(releaseDirectory)) throw new Error(`Release directory does not exist: ${releaseDirectory}`)
  const expectedTeam = env.RELEASE_SIGNING_TEAM_ID?.trim()
  if (mode === 'public' && !expectedTeam) throw new Error('RELEASE_SIGNING_TEAM_ID is required for public verification')

  const artifactFiles = findFiles(releaseDirectory, (path, stat) => stat.isFile() && (path.endsWith('.dmg') || path.endsWith('.zip')))
  const artifacts = requireReleaseArtifacts(artifactFiles)
  assertRequestedArchitecture(artifacts, arch)

  const appPath = findSingleApp(releaseDirectory, 'release')
  const resourcesDirectory = join(appPath, 'Contents', 'Resources')
  assertPackagedProductProfile(resourcesDirectory, basename(artifacts.dmg))

  const packageJson = JSON.parse(readFileSync(resolve('package.json'), 'utf8'))
  const optionalNames = assertPackagedModuleClosure(join(resourcesDirectory, 'app.asar'), packageJson.dependencies)
  assertPackagedBareSpecifiers(join(resourcesDirectory, 'app.asar'), join(resourcesDirectory, 'app.asar.unpacked'), optionalNames)

  const dmgMetrics = await verifyDmg(artifacts.dmg, { mode, expectedTeam }, artifacts)
  const zipMetrics = await verifyZip(artifacts.zip, { mode, expectedTeam }, artifacts)

  console.log(
    `Verified ${mode} DMG and ZIP for VClaw ${packageJson.version}: archive integrity, contained application, exact native unpack allowlist and architectures, Electron fuses, and package size budgets (DMG payload: ${describeSizeMetrics(dmgMetrics)}; ZIP payload: ${describeSizeMetrics(zipMetrics)})${mode === 'public' ? ', signatures, microphone entitlements, notarization staples, and Gatekeeper' : ''}.`,
  )
}

// Fail closed: run verification unless this module was provably imported by
// another entrypoint. A malformed or missing argv[1] must not skip the checks.
export function invokedAsScript() {
  if (!process.argv[1]) return true
  try {
    return import.meta.url === pathToFileURL(resolve(process.argv[1])).href
  } catch {
    return true
  }
}

if (invokedAsScript()) {
  const modeIndex = process.argv.indexOf('--mode')
  const mode = modeIndex >= 0 ? process.argv[modeIndex + 1] : undefined
  const releaseDirectoryIndex = process.argv.indexOf('--release-directory')
  const releaseDirectory = releaseDirectoryIndex >= 0 ? process.argv[releaseDirectoryIndex + 1] : undefined
  const archIndex = process.argv.indexOf('--arch')
  // A --arch flag with a missing value must fail closed, not skip the check.
  const arch = archIndex >= 0 ? (process.argv[archIndex + 1] ?? '') : undefined
  verifyPackage({ mode, ...(releaseDirectory ? { releaseDirectory } : {}), ...(arch !== undefined ? { arch } : {}) }).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
