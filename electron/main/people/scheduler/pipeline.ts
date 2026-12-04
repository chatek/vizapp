/**
 * S5 publish pipeline — content-addressed artifacts + one unsigned plain-frame
 * announce. Deterministic, dependency-free: the manifest is the only state, the
 * artifact store is `<homeDir>/kb/<ruleId>/<sha256>.<ext>`.
 *
 * Two rules the tests pin down:
 *  - A dry run writes NOTHING (no manifest, no artifact, no frame) but reports
 *    the exact diff it would publish.
 *  - The manifest is advanced only after the announce succeeds, so a sender
 *    failure leaves the same diff pending for the next run.
 */

import { createHash, randomUUID } from 'node:crypto'
import { constants, type Dirent } from 'node:fs'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join, relative, sep } from 'node:path'
import { isRecord } from '../../validation'
import {
  KB_TAGS,
  SCHEDULER_CAPS,
  SCHEDULER_STATE,
  type PublishManifest,
  type RuleRunResult,
  type ScheduleRule,
  type SchedulerCaps,
} from './contract'

export type PublishMode = 'dry-run' | 'publish'

/** The minimal rooms seam the pipeline needs (plain fields only, no prompt). */
export interface PublishFrameInput {
  class: 'notice'
  text: string
  tags: Record<string, string>
}

export type PublishSender = (roomId: string, input: PublishFrameInput) => Promise<unknown>

export interface PublishRunOptions {
  rule: ScheduleRule
  mode: PublishMode
  homeDir: string
  send: PublishSender
  /** Clock seam; defaults to the wall clock. */
  now?: () => Date
  /** Test/engine override; contract caps otherwise. */
  caps?: Partial<Pick<SchedulerCaps, 'maxFilesPerRun' | 'maxFileBytes'>>
}

export interface PublishRunResult extends RuleRunResult {
  /** Honest, path-only notes (e.g. files skipped for exceeding the byte cap). */
  notes?: string[]
}

interface ManifestEntry {
  sha256: string
  size: number
  mtimeMs: number
}

interface ScannedFile {
  path: string
  /** Manifest key: home-relative POSIX path (absolute when outside home). */
  key: string
  size: number
  mtimeMs: number
}

interface ScanOptions {
  maxFilesPerRun: number
  maxFileBytes: number
  notes: string[]
}

interface CompiledGlob {
  regex: RegExp
  absolute: boolean
  base: string
}

/** Matched more files than the cap; never silently truncate. */
export class PublishCapError extends Error {
  constructor(
    readonly matched: number,
    readonly cap: number,
  ) {
    super(`globs matched ${matched} files, above the ${cap}-file cap (${matched - cap} over)`)
    this.name = 'PublishCapError'
  }
}

const ARTIFACTS_DIR = 'kb'
const STATE_DIR = 'state'

export function manifestPath(homeDir: string): string {
  return join(homeDir, SCHEDULER_STATE.manifest)
}

/** `*` never crosses `/`; `**` (optionally followed by `/`) matches any dirs. */
export function globToRegExp(glob: string): RegExp {
  const pattern = glob.replace(/\\/g, '/').replace(/^\.\//, '')
  let source = ''
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        index += 1
        if (pattern[index + 1] === '/') {
          index += 1
          source += '(?:.*/)?'
        } else {
          source += '.*'
        }
      } else {
        source += '[^/]*'
      }
    } else if (char === '?') {
      source += '[^/]'
    } else {
      source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`^${source}$`)
}

/** Directory the walk may start from for a glob; `root` when it starts wild. */
function staticBase(glob: string): string {
  const pattern = glob.replace(/\\/g, '/')
  const wildcard = pattern.search(/[*?]/)
  if (wildcard === -1) return dirname(pattern)
  if (wildcard === 0) return ''
  let prefix = pattern.slice(0, wildcard)
  if (prefix.endsWith('/')) prefix = prefix.slice(0, -1)
  else prefix = dirname(prefix)
  return prefix === '.' ? '' : prefix
}

function compileGlob(glob: string, root: string): CompiledGlob {
  const normalized = glob.replace(/\\/g, '/')
  const absolute = isAbsolute(normalized)
  const pattern = absolute ? normalized : normalized.replace(/^\.\//, '')
  const prefix = staticBase(pattern)
  const base = prefix ? (isAbsolute(prefix) ? prefix : join(root, prefix)) : root
  return { regex: globToRegExp(pattern), absolute, base }
}

function normalizeKey(path: string): string {
  return path.split(sep).join('/')
}

function manifestKey(path: string, root: string): string {
  const rel = relative(root, path)
  if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)) return normalizeKey(rel)
  return normalizeKey(path)
}

function isInside(path: string, dir: string): boolean {
  return path === dir || path.startsWith(`${dir}${sep}`)
}

function matches(path: string, globs: CompiledGlob[], root: string): boolean {
  const relPath = normalizeKey(relative(root, path))
  return globs.some((glob) => glob.regex.test(glob.absolute ? normalizeKey(path) : relPath))
}

async function scanFiles(globs: readonly string[], root: string, options: ScanOptions): Promise<ScannedFile[]> {
  const compiled = globs.map((glob) => compileGlob(glob, root))
  const bases = [...new Set(compiled.map((glob) => glob.base))]
  const stateDir = join(root, STATE_DIR)
  const artifactsDir = join(root, ARTIFACTS_DIR)
  const seen = new Set<string>()
  const noted = new Set<string>()
  const found: ScannedFile[] = []

  const visit = async (dir: string): Promise<void> => {
    let entries: Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const path = join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (isInside(path, stateDir) || isInside(path, artifactsDir)) continue
        await visit(path)
        continue
      }
      if (!entry.isFile()) continue
      if (seen.has(path)) continue
      if (!matches(path, compiled, root)) continue
      seen.add(path)
      const info = await stat(path)
      if (info.size > options.maxFileBytes) {
        const key = manifestKey(path, root)
        if (!noted.has(key)) {
          noted.add(key)
          options.notes.push(`skipped ${key}: ${info.size} bytes exceeds the ${options.maxFileBytes}-byte file cap`)
        }
        continue
      }
      found.push({ path, key: manifestKey(path, root), size: info.size, mtimeMs: info.mtimeMs })
    }
  }

  for (const base of bases) await visit(base)

  if (found.length > options.maxFilesPerRun) throw new PublishCapError(found.length, options.maxFilesPerRun)

  found.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
  return found
}

export interface ListFilesOptions {
  maxFilesPerRun?: number
  maxFileBytes?: number
  /** Receives one note per file skipped for exceeding `maxFileBytes`. */
  notes?: string[]
}

/** Matched absolute paths, sorted; dotfiles, symlinks and oversize files omitted. */
export async function listFiles(
  globs: readonly string[],
  root: string,
  options: ListFilesOptions = {},
): Promise<string[]> {
  const notes = options.notes ?? []
  const files = await scanFiles(globs, root, {
    maxFilesPerRun: options.maxFilesPerRun ?? SCHEDULER_CAPS.maxFilesPerRun,
    maxFileBytes: options.maxFileBytes ?? SCHEDULER_CAPS.maxFileBytes,
    notes,
  })
  return files.map((file) => file.path)
}

/** Streaming SHA-256 of a file's bytes, lowercase hex. */
export function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

function parseManifest(raw: string): PublishManifest {
  const parsed: unknown = JSON.parse(raw)
  if (!isRecord(parsed) || !isRecord(parsed.files)) throw new Error('publish manifest is not a supported document')
  const files: Record<string, ManifestEntry> = {}
  for (const [key, value] of Object.entries(parsed.files)) {
    if (!isRecord(value)) continue
    if (typeof value.sha256 !== 'string' || typeof value.size !== 'number' || typeof value.mtimeMs !== 'number') continue
    files[key] = { sha256: value.sha256, size: value.size, mtimeMs: value.mtimeMs }
  }
  return { version: 1, files }
}

export async function loadManifest(homeDir: string): Promise<PublishManifest> {
  let raw: string
  try {
    raw = await readFile(manifestPath(homeDir), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, files: {} }
    throw error
  }
  return parseManifest(raw)
}

/** Atomic 0600 replace; parent `state/` dir is created 0700 on demand. */
export async function saveManifest(homeDir: string, manifest: PublishManifest): Promise<void> {
  const target = manifestPath(homeDir)
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  const temp = `${target}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, `${JSON.stringify(manifest, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await rename(temp, target)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}

/** Sorted keys, no whitespace — the digest input. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  if (isRecord(value)) {
    const entries = Object.entries(value).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

export function manifestDigest(manifest: PublishManifest): string {
  return createHash('sha256').update(canonicalJson(manifest), 'utf8').digest('hex')
}

function safeRuleDir(ruleId: string): string {
  return ruleId.replace(/[^A-Za-z0-9._-]/g, '_')
}

function artifactExtension(source: string): string {
  return extname(source).replace(/[^A-Za-z0-9.]/g, '')
}

/** Copy into the content-addressed store; an existing artifact is reused as-is. */
async function storeArtifact(homeDir: string, ruleId: string, file: ScannedFile, sha256: string): Promise<void> {
  const dir = join(homeDir, ARTIFACTS_DIR, safeRuleDir(ruleId))
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const target = join(dir, `${sha256}${artifactExtension(file.path)}`)
  try {
    await copyFile(file.path, target, constants.COPYFILE_EXCL)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Run one rule: scan, diff against the manifest, and either report (dry run) or
 * copy + announce + persist. The announce is the commit point — a sender
 * failure never advances the manifest.
 */
export async function publishRule(options: PublishRunOptions): Promise<PublishRunResult> {
  const { rule, mode, homeDir, send } = options
  const at = (options.now?.() ?? new Date()).toISOString()
  const caps = { ...SCHEDULER_CAPS, ...options.caps }
  const notes: string[] = []
  const base = { ruleId: rule.id, at, changed: 0, published: 0 }

  let scanned: ScannedFile[]
  try {
    scanned = await scanFiles(rule.globs, homeDir, {
      maxFilesPerRun: caps.maxFilesPerRun,
      maxFileBytes: caps.maxFileBytes,
      notes,
    })
  } catch (error) {
    return { ...base, status: 'failed', error: errorMessage(error), ...(notes.length ? { notes } : {}) }
  }

  let previous: PublishManifest
  try {
    previous = await loadManifest(homeDir)
  } catch (error) {
    return { ...base, status: 'failed', error: errorMessage(error), ...(notes.length ? { notes } : {}) }
  }

  const nextFiles: Record<string, ManifestEntry> = { ...previous.files }
  const changed: Array<{ file: ScannedFile; sha256: string }> = []
  for (const file of scanned) {
    const existing = previous.files[file.key]
    let sha256 = existing?.sha256
    let isChanged = true
    if (existing && sha256 && existing.size === file.size && existing.mtimeMs === file.mtimeMs) {
      // Metadata unchanged: the cached hash stands, no bytes re-read.
      isChanged = false
    } else {
      sha256 = await sha256File(file.path)
      isChanged = !existing || existing.sha256 !== sha256
    }
    if (isChanged) changed.push({ file, sha256 })
    nextFiles[file.key] = { sha256, size: file.size, mtimeMs: file.mtimeMs }
  }

  if (mode === 'dry-run') {
    return { ...base, status: 'dry-run', changed: changed.length, ...(notes.length ? { notes } : {}) }
  }
  if (changed.length === 0) {
    return { ...base, status: 'no-changes', ...(notes.length ? { notes } : {}) }
  }

  let published = 0
  try {
    for (const entry of changed) {
      await storeArtifact(homeDir, rule.id, entry.file, entry.sha256)
      published += 1
    }
  } catch (error) {
    return { ...base, status: 'failed', changed: changed.length, published, error: errorMessage(error), ...(notes.length ? { notes } : {}) }
  }

  const manifest: PublishManifest = { version: 1, files: nextFiles }
  const digest = manifestDigest(manifest)
  try {
    await send(rule.targetRoom, {
      class: 'notice',
      text: `kb update · ${rule.name} · ${changed.length} file(s) · ${digest.slice(0, 12)}`,
      tags: {
        [KB_TAGS.sha256]: digest,
        [KB_TAGS.ref]: `kb:${rule.id}`,
        [KB_TAGS.files]: String(changed.length),
      },
    })
  } catch (error) {
    return { ...base, status: 'failed', changed: changed.length, published, error: errorMessage(error), ...(notes.length ? { notes } : {}) }
  }

  try {
    await saveManifest(homeDir, manifest)
  } catch (error) {
    return { ...base, status: 'failed', changed: changed.length, published, digest, error: errorMessage(error), ...(notes.length ? { notes } : {}) }
  }

  return { ...base, status: 'published', changed: changed.length, published, digest, ...(notes.length ? { notes } : {}) }
}
