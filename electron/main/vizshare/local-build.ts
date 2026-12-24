/**
 * Read one local VizShow build for the registry submission chain.
 *
 * The build directory (`~/.vizmaster/vizshow/<build-id>/`) is desktop-produced
 * but still untrusted input at this boundary: BUILD.json must satisfy the build
 * contract, symlinks are skipped, and every file path is normalised to a POSIX
 * build-relative path inside the pinned manifest allowlist. BUILD.json and any
 * dotfile/dot-directory are never uploaded. Only suffixes with a pinned content
 * type are included; other build artefacts (source maps, notes) stay local.
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BuildContentType, BuildFileMeta, PinnedBuildManifest } from '@vizmaster/schema'
import { entryResolvesInside, isBuildId, isServableBuild, manifestIdMatchesDir, parseBuildManifest } from '@vizmaster/vizshow-contract'
import type { VizshowBuildIntent } from '../../../src/types/api'
import { readIntent } from '../registry-sync'
import { isRecord } from '../validation'

/** File cap from the schema's `BuildFileMetaSchema`. */
export const BUILD_FILE_MAX_BYTES = 8 * 1024 * 1024
/** Manifest caps from `PinnedBuildManifestSchema`. */
export const BUILD_MAX_FILES = 200
export const BUILD_MAX_BYTES = 32 * 1024 * 1024
/** Longest path `BuildFileMetaSchema` accepts. */
const BUILD_PATH_MAX = 128

/** Suffix → pinned content type. Anything else is not part of a pinned build. */
export const BUILD_SUFFIX_TYPES: Readonly<Record<string, BuildContentType>> = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json',
}

export interface LocalBuildFile {
  /** POSIX path relative to the build root. */
  path: string
  contentType: BuildContentType
  /** Base64 of the exact file bytes; the registry recomputes hashes server-side. */
  data: string
  sha256: string
  bytes: number
}

export interface LocalBuildData {
  buildId: string
  manifest: PinnedBuildManifest
  files: LocalBuildFile[]
  intent: VizshowBuildIntent | null
  prompt: string
  lesson?: string
  entry: string
}

/** A typed failure the broker maps straight to an HTTP error. */
export class LocalBuildError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'LocalBuildError'
  }
}

/** True for a POSIX build-relative path the pinned manifest allows. */
export function buildPathAllowed(path: string): boolean {
  if (path.length === 0 || path.length > BUILD_PATH_MAX) return false
  if (path.startsWith('/') || path.includes('\\')) return false
  const segments = path.split('/')
  return segments.every((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
}

/** Canonical integrity anchor: sorted {bytes,path,sha256} triples, JSON, UTF-8. */
export function buildRootSha256(files: ReadonlyArray<Pick<BuildFileMeta, 'path' | 'sha256' | 'bytes'>>): string {
  const canonical = files.map((file) => ({ bytes: file.bytes, path: file.path, sha256: file.sha256 })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex')
}

function contentTypeFor(path: string): BuildContentType | null {
  const dot = path.lastIndexOf('.')
  if (dot <= path.lastIndexOf('/')) return null
  return BUILD_SUFFIX_TYPES[path.slice(dot).toLowerCase()] ?? null
}

function walk(directory: string, prefix: string, out: { path: string; absolute: string }[]): void {
  const entries = readdirSync(directory, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'BUILD.json') continue
    // Symlinks could escape the build root; a pinned build is a plain file tree.
    if (entry.isSymbolicLink()) continue
    const absolute = join(directory, entry.name)
    const relative = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) {
      walk(absolute, relative, out)
      continue
    }
    if (entry.isFile()) out.push({ path: relative, absolute })
  }
}

/**
 * Load `root/<buildId>/`. Throws `LocalBuildError` when the build is missing,
 * not a finished contract-valid build, or exceeds the manifest caps.
 */
export function readLocalBuild(root: string, buildId: string): LocalBuildData {
  if (!isBuildId(buildId)) {
    throw new LocalBuildError(400, 'invalid_build_id', 'buildId is not a valid local build id')
  }
  const directory = join(root, buildId)
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(join(directory, 'BUILD.json'), 'utf8')) as unknown
  } catch {
    throw new LocalBuildError(404, 'build_not_found', 'This local build could not be read')
  }
  const manifest = parseBuildManifest(raw, buildId)
  if (!isServableBuild(manifest) || !manifestIdMatchesDir(manifest, buildId)) {
    throw new LocalBuildError(422, 'invalid_build', 'This local build is not a finished VizShow build')
  }
  if (!entryResolvesInside(directory, manifest.entry)) {
    throw new LocalBuildError(422, 'invalid_build', 'The build entry does not resolve inside the build directory')
  }

  const discovered: { path: string; absolute: string }[] = []
  try {
    walk(directory, '', discovered)
  } catch {
    throw new LocalBuildError(422, 'invalid_build', 'The local build directory could not be read')
  }

  const files: LocalBuildFile[] = []
  let totalBytes = 0
  for (const entry of discovered) {
    if (!buildPathAllowed(entry.path)) continue
    const contentType = contentTypeFor(entry.path)
    if (contentType === null) continue
    let bytes: Buffer
    try {
      bytes = readFileSync(entry.absolute)
    } catch {
      continue
    }
    if (bytes.length === 0) continue
    if (bytes.length > BUILD_FILE_MAX_BYTES) {
      throw new LocalBuildError(413, 'build_too_large', `Build file ${entry.path} exceeds the per-file limit`)
    }
    totalBytes += bytes.length
    if (totalBytes > BUILD_MAX_BYTES) {
      throw new LocalBuildError(413, 'build_too_large', 'The build exceeds the 32 MiB upload limit')
    }
    if (files.length >= BUILD_MAX_FILES) {
      throw new LocalBuildError(413, 'build_too_large', 'The build has too many files to upload')
    }
    files.push({
      path: entry.path,
      contentType,
      data: bytes.toString('base64'),
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
    })
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  if (!files.some((file) => file.path === 'index.html')) {
    throw new LocalBuildError(422, 'invalid_build', 'The build has no index.html at its root')
  }

  const meta: BuildFileMeta[] = files.map(({ path, sha256, bytes, contentType }) => ({ path, sha256, bytes, contentType }))
  const intent = isRecord(raw) ? readIntent(raw['intent']) : null
  return {
    buildId,
    manifest: { rootSha256: buildRootSha256(meta), files: meta, bytes: totalBytes },
    files,
    intent,
    prompt: manifest.prompt ?? '',
    ...(manifest.lesson === undefined ? {} : { lesson: manifest.lesson }),
    entry: manifest.entry,
  }
}
