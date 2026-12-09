import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'

const KIB = 1024
const MIB = 1024 * KIB

/**
 * Ceilings for the Electron main/preload and renderer bundles.
 *
 * Raising a budget is deliberate: record the measured new size and the
 * dependency or feature that caused the growth in the pull request, and raise
 * it only to the next multiple of 8 KiB above that measurement so unexplained
 * bundle-size creep still fails the release build.
 */
export const BUNDLE_SIZE_BUDGETS = Object.freeze({
  // 2026-12-07, main after the viz-fintech/a2ui merges (566e7566): main bundle
  // measured 863,059 B = 842.9 KiB. Next multiple of 8 KiB above: 848 KiB;
  // carrying 856 KiB leaves headroom for hash/name jitter across builds.
  mainBytes: 856 * KIB,
  preloadBytes: 16 * KIB,
  initialRendererBytes: 1280 * KIB,
  largestRendererChunkBytes: 600 * KIB,
  rendererJsCssBytes: 2320 * KIB,
})

/**
 * Ceilings for one packaged macOS build: `asarBytes` the packed app.asar,
 * `appBytes` the regular-file bytes inside VClaw.app, and `dmgBytes`/
 * `zipBytes` the compressed distributables users download (Electron runtime,
 * unpacked native addons, and the bundled agent included).
 *
 * Raising a budget is deliberate: record the measured new size and the
 * dependency or feature that caused the growth in the pull request, and raise it
 * only to the next multiple of 5 MiB above that measurement so unexplained
 * download-size creep still fails the release build.
 */
export const PACKAGE_SIZE_BUDGETS = Object.freeze({
  // release/viz-fintech-coaches, 2026-12-05 QA arm64 build (VizMaster-1.1.23):
  // measured asar 139.32 MiB (next 5 MiB step: 140), app 616.18 MiB (620),
  // dmg 260.77 MiB (265), zip 252.94 MiB (255). Growth predates the branch:
  // the generic main payload + agent/nats/aws dependency set now exceeds the
  // old 125/480/190/185 ceilings; the viz-fintech bundle adds only ~0.11 MiB.
  // x64 cut 2026-12-06: measured app 630.21 MiB (next 5 MiB step: 635); the
  // x64 runtime + x64 natives push the regular-file total past the 620 ceiling
  // that the arm64 build set.
  // 2026-12-07 QA arm64: measured asar 164.27 MiB (next 5 MiB step: 165).
  // Cause: the packaged app previously OMITTED declared production deps the
  // npm file: installs had not materialised yet (@sinclair/typebox for
  // @vizmaster/vizshow-contract, plus the @a2ui react/web_core trees), which
  // crashed the packaged app with ERR_MODULE_NOT_FOUND. The deps are now
  // installed and pruned into the package; the ceiling follows the real
  // production set rather than the earlier silently-truncated one.
  asarBytes: 165 * MIB,
  // 2026-12-07 QA arm64: measured app 641.25 MiB (next 5 MiB step: 645) after
  // the production deps above were materialised into the package.
  // 2026-12-09 x64 OMP 19.4.9: measured app 651.29 MiB (step 655), dmg 281.60 MiB
  // (step 285), zip 273.82 MiB (step 275). Cause: the official OMP 19.4.9 x64
  // harness is larger than the 19.2.1-vclaw.2 fork; arm64 remains under the old
  // ceilings. Raise only to the next 5 MiB step above the measured x64 package.
  appBytes: 655 * MIB,
  // x64 distributables: measured dmg 270.41 MiB (step 275), zip 262.61 MiB (265).
  dmgBytes: 285 * MIB,
  zipBytes: 275 * MIB,
})

const BUNDLE_LABELS = {
  mainBytes: 'main bundle',
  preloadBytes: 'preload bundle',
  initialRendererBytes: 'initial renderer entry and modulepreloads',
  largestRendererChunkBytes: 'largest renderer JS/CSS chunk',
  rendererJsCssBytes: 'total renderer JS/CSS',
}

const PACKAGE_LABELS = {
  asarBytes: 'app.asar',
  appBytes: 'application bundle',
  dmgBytes: 'DMG artifact',
  zipBytes: 'ZIP artifact',
}

function formatSize(bytes) {
  return `${bytes} bytes (${(bytes / MIB).toFixed(2)} MiB)`
}

function assertSizeMetrics(metrics, budgets, labels) {
  for (const [name, budget] of Object.entries(budgets)) {
    const size = metrics[name]
    if (!Number.isSafeInteger(size) || size < 0) throw new Error(`${labels[name]} size is invalid: ${size}`)
    if (size > budget) throw new Error(`${labels[name]} exceeds its size budget: ${formatSize(size)} > ${formatSize(budget)}`)
  }
}

export function assertBundleSizeBudgets(metrics, budgets = BUNDLE_SIZE_BUDGETS) {
  assertSizeMetrics(metrics, budgets, BUNDLE_LABELS)
}

export function assertPackageSizeBudgets(metrics, budgets = PACKAGE_SIZE_BUDGETS) {
  assertSizeMetrics(metrics, budgets, PACKAGE_LABELS)
}

function requireFile(path, label) {
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`Missing ${label}: ${path}`)
  return statSync(path).size
}

function parseAttributes(tag) {
  const attributes = new Map()
  for (const match of tag.matchAll(/([:\w-]+)(?:\s*=\s*["']([^"']*)["'])?/g)) attributes.set(match[1].toLowerCase(), match[2] ?? '')
  return attributes
}

function initialRendererReferences(html) {
  const references = []
  for (const match of html.matchAll(/<script\b[^>]*>/gi)) {
    const attributes = parseAttributes(match[0])
    if (attributes.get('type') === 'module' && attributes.has('src')) references.push(attributes.get('src'))
  }
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const attributes = parseAttributes(match[0])
    if (attributes.get('rel')?.split(/\s+/).includes('modulepreload') && attributes.has('href')) references.push(attributes.get('href'))
  }
  if (!references.length) throw new Error('Renderer index has no module entry or modulepreload assets')
  return [...new Set(references)]
}

function resolveRendererAsset(rendererDirectory, reference) {
  if (!reference || reference.includes('?') || reference.includes('#') || /^[a-z][a-z+.-]*:/i.test(reference)) {
    throw new Error(`Renderer index contains an invalid initial asset reference: ${reference}`)
  }
  const path = resolve(rendererDirectory, reference)
  const withinRenderer = relative(rendererDirectory, path)
  if (!withinRenderer || withinRenderer.startsWith('..') || isAbsolute(withinRenderer)) {
    throw new Error(`Renderer index initial asset escapes the renderer output: ${reference}`)
  }
  return path
}

function findRendererChunks(directory, found = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) findRendererChunks(path, found)
    else if (entry.isFile() && (entry.name.endsWith('.js') || entry.name.endsWith('.css'))) found.push(path)
    else if (!entry.isFile()) throw new Error(`Renderer output contains a forbidden non-file entry: ${path}`)
  }
  return found
}

export function collectBundleSizeMetrics(outDirectory = resolve('out')) {
  const rendererDirectory = join(outDirectory, 'renderer')
  const indexPath = join(rendererDirectory, 'index.html')
  const mainBytes = requireFile(join(outDirectory, 'main', 'index.js'), 'main bundle')
  const preloadBytes = requireFile(join(outDirectory, 'preload', 'index.js'), 'preload bundle')
  requireFile(indexPath, 'renderer index')
  const html = readFileSync(indexPath, 'utf8')
  const initialPaths = initialRendererReferences(html).map((reference) => resolveRendererAsset(rendererDirectory, reference))
  const initialRendererBytes = initialPaths.reduce((total, path) => total + requireFile(path, 'initial renderer asset'), 0)
  const chunkSizes = findRendererChunks(rendererDirectory).map((path) => statSync(path).size)
  if (!chunkSizes.length) throw new Error('Renderer output contains no JS/CSS chunks')
  return {
    mainBytes,
    preloadBytes,
    initialRendererBytes,
    largestRendererChunkBytes: Math.max(...chunkSizes),
    rendererJsCssBytes: chunkSizes.reduce((total, size) => total + size, 0),
  }
}

export function directoryFileSize(directory) {
  let size = 0
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) size += directoryFileSize(path)
    else if (entry.isFile()) size += statSync(path).size
  }
  return size
}

export function collectPackageSizeMetrics({ asar, app, dmg, zip }) {
  return {
    asarBytes: requireFile(asar, 'app.asar'),
    appBytes: directoryFileSize(app),
    dmgBytes: requireFile(dmg, 'DMG artifact'),
    zipBytes: requireFile(zip, 'ZIP artifact'),
  }
}

export function describeSizeMetrics(metrics) {
  return Object.entries(metrics)
    .map(([name, bytes]) => `${name}=${formatSize(bytes)}`)
    .join(', ')
}
