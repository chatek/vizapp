import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join, normalize, posix, resolve, sep } from 'node:path'
import type { HarnessId, ProductProfileSummary } from '../../src/types/api'

/**
 * Mirrors HARNESS_IDS in src/types/api.ts.
 *
 * Local rather than imported because the release scripts load THIS module under plain Node to
 * validate a profile before packaging, and Node's ESM resolution cannot follow an extensionless
 * import of a runtime value from a .ts file (type-only imports are stripped, which is why the
 * existing extension-manifest precedent works). tests/product-profile.test.ts asserts the two
 * lists are identical, so the mirror cannot drift silently.
 */
export const PRODUCT_HARNESS_IDS = ['omp', 'prime', 'pi'] as const
const HARNESS_VOCABULARY: readonly string[] = PRODUCT_HARNESS_IDS

/**
 * A product profile is the ONLY place a build differs from the generic app.
 *
 * It exists because variant behaviour used to be delivered by anchored text edits
 * (`member-seams.mjs` rewrites `reconcileActiveHarness`, wraps the project list, appends
 * `ensureDefaultProject`). Those edits are untestable in this repo, invisible to the seam
 * verifier, and re-bet on every upstream merge. A product decision belongs in data that a
 * build carries and a user can read — not in a patch that a member repo replays.
 *
 * Invariants (checked in validateProductProfile, refused rather than repaired):
 *   - `harnesses` is the PRODUCT's set and REPLACES visibility: `settings.enabledHarnesses`
 *     stays the USER's preference but is INERT for what this build shows. No code intersects
 *     the two, and that is deliberate — silently overriding a user preference to satisfy a
 *     comment is the worse defect. Consumers that could resurrect an unoffered harness if
 *     anyone ever reads them for visibility: `electron/main/store.ts:229`,
 *     `electron/main/settings-schedules.ts:76`, `src/lib/data.ts:37`. If a settings page
 *     ever renders toggles from `enabledHarnesses`, add the intersection HERE first.
 *   - `defaultProject.from` names a directory shipped next to the app; it is resolved at
 *     run time against Resources and may never escape it.
 *   - `defaultProject.to` is a user-visible path (`~/Name`), never a bare home or a root —
 *     `ProjectService.grantProjectFolder` refuses broad roots, so a bad value would fail at
 *     seeding time rather than at build time, which is the wrong place to find out.
 *     `..` segments are refused outright: `~/..` resolves to the home's PARENT, which
 *     isBroadProjectRoot does NOT refuse (exact-equality against root/home only).
 */

export interface ProductIdentity {
  readonly productName: string
  readonly appId: string
}

export interface DefaultProjectSpec {
  /** Display name for the seeded project (also the sidebar label). */
  readonly name: string
  /** Payload directory, relative to Resources (packaged) or the repo root (development). */
  readonly from: string
  /** Destination as the user sees it: `~/Name`. Expanded at run time, never baked absolute. */
  readonly to: string
  /** Release stamp written into the payload's BUILD.json; drives upgrade decisions. */
  readonly version: string
}

export type ProductProjectsMode = 'single' | 'multiple'

export interface ProductProfile {
  readonly profileVersion: 1
  readonly id: string
  readonly identity?: ProductIdentity
  readonly harnesses: readonly HarnessId[]
  /** 'single' = this product presents ONE project (the seeded default) and no other. */
  readonly projects?: ProductProjectsMode
  readonly defaultProject?: DefaultProjectSpec
  /** Where this profile came from — surfaced so a packaging mistake is visible, not silent. */
  readonly source: 'packaged' | 'development' | 'built-in'
  readonly path?: string
}

export interface ProductProfileContext {
  readonly isPackaged: boolean
  readonly resourcesPath: string
  readonly appPath: string
}

export class ProductProfileError extends Error {
  // Field assigned in the body rather than declared as a constructor parameter property:
  // the release scripts import this module under plain Node, whose TypeScript support strips
  // types but cannot transform parameter properties (ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX).
  readonly reason: string

  constructor(reason: string, detail: string) {
    super(`Invalid product profile (${reason}): ${detail}`)
    this.reason = reason
    this.name = 'ProductProfileError'
  }
}

/** The generic product: every harness, no seeded project. Never narrowed by accident. */
export const BUILT_IN_PROFILE: ProductProfile = Object.freeze({
  profileVersion: 1,
  id: 'vclaw',
  harnesses: [...PRODUCT_HARNESS_IDS],
  source: 'built-in',
})

export function productProfilePath(context: ProductProfileContext): string {
  return context.isPackaged
    ? join(context.resourcesPath, 'product.json')
    : process.env.VCLAW_PROFILE
      ? resolve(context.appPath, process.env.VCLAW_PROFILE)
      : join(context.appPath, 'product', 'profile.json')
}

const PROFILE_ID = /^[a-z0-9][a-z0-9-]{0,31}$/
const APP_ID = /^[a-z0-9][a-z0-9.-]{2,127}$/

function requireObject(value: unknown, reason: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProductProfileError(reason, 'expected an object')
  }
  return value as Record<string, unknown>
}

function requireString(value: unknown, reason: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ProductProfileError(reason, 'expected a non-empty string')
  }
  return value
}

function validateHarnesses(value: unknown): HarnessId[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ProductProfileError('harnesses', 'expected a non-empty array')
  }
  const seen = new Set<string>()
  return value.map((entry) => {
    if (typeof entry !== 'string' || !HARNESS_VOCABULARY.includes(entry)) {
      throw new ProductProfileError('harnesses', `unknown harness ${JSON.stringify(entry)}; allowed: ${HARNESS_VOCABULARY.join(', ')}`)
    }
    if (seen.has(entry)) throw new ProductProfileError('harnesses', `duplicate harness ${entry}`)
    seen.add(entry)
    return entry as HarnessId
  })
}

function validateDefaultProject(value: unknown, harnesses: readonly HarnessId[]): DefaultProjectSpec {
  const spec = requireObject(value, 'defaultProject')
  const name = requireString(spec.name, 'defaultProject.name')
  const from = requireString(spec.from, 'defaultProject.from')
  const to = requireString(spec.to, 'defaultProject.to')
  const version = requireString(spec.version, 'defaultProject.version')

  // `from` is a Resources-relative directory: absolute paths and `..` would let a profile
  // name anything on disk, which is a build defect (or worse) rather than a variant.
  if (isAbsolute(from)) throw new ProductProfileError('defaultProject.from', `must be relative to Resources, got ${from}`)
  // Normalize with BOTH separators accepted but ALWAYS return the canonical forward-slash
  // form: on win32, normalize() would rewrite 'product/payload' to 'product\payload',
  // silently mutating the profile so every later equality check against the v2 convention
  // ('product/payload') fails on Windows while passing on mac/linux (measured 2026-11-15 —
  // the first proven Windows run predates the v2 payload check). posix.normalize keeps
  // forward slashes on every platform, and `..` detection splits on both separators below.
  const normalized = posix.normalize(from)
  if (normalized === '.' || normalized.startsWith('..') || normalized.split('/').includes('..') || normalized.split('\\').includes('..')) {
    throw new ProductProfileError('defaultProject.from', `must stay inside Resources, got ${from}`)
  }

  // `to` must be a home-relative path with a real subdirectory: ProjectService refuses
  // $HOME and volume roots (isBroadProjectRoot), so `~` alone would fail at seeding.
  // `..` segments would escape $HOME entirely (`~/..` -> the home's parent) and land in a
  // directory isBroadProjectRoot does NOT refuse — so the escape is refused here, where the
  // profile is the thing being trusted, rather than at seeding time.
  if (!to.startsWith('~/') || to === '~/' || to.slice(2).trim() === '') {
    throw new ProductProfileError('defaultProject.to', `expected "~/<name>", got ${to}`)
  }
  // Split on BOTH separators: `expandDefaultProjectTarget` uses `join()`, which treats `\`
  // as a separator on win32, so splitting on '/' alone let `~/..\..` validate and escape home
  // in the Windows build. Measured by the lead on 9b8770f.
  const targetSegments = to.slice(2).split(/[\\/]+/)
  if (targetSegments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new ProductProfileError('defaultProject.to', `must stay inside the home directory, got ${to}`)
  }

  if (spec.harness !== undefined) {
    const harness = requireString(spec.harness, 'defaultProject.harness')
    if (!(harnesses as readonly string[]).includes(harness)) {
      throw new ProductProfileError('defaultProject.harness', `${harness} is not offered by this profile`)
    }
  }

  return Object.freeze({ name, from: normalized, to, version })
}

function validateIdentity(value: unknown): ProductIdentity {
  const identity = requireObject(value, 'identity')
  const productName = requireString(identity.productName, 'identity.productName')
  const appId = requireString(identity.appId, 'identity.appId')
  if (!APP_ID.test(appId)) throw new ProductProfileError('identity.appId', `not a reverse-DNS identifier: ${appId}`)
  return Object.freeze({ productName, appId })
}

/**
 * Validates parsed JSON. Exported so the build can run the SAME check at packaging time:
 * a profile that cannot start the app must not become an artefact.
 */
export function validateProductProfile(raw: unknown, source: ProductProfile['source'], path?: string): ProductProfile {
  const parsed = requireObject(raw, 'root')
  if (parsed.profileVersion !== 1) {
    throw new ProductProfileError('profileVersion', `expected 1, got ${JSON.stringify(parsed.profileVersion)}`)
  }
  const id = requireString(parsed.id, 'id')
  if (!PROFILE_ID.test(id)) throw new ProductProfileError('id', `must match ${PROFILE_ID}, got ${id}`)
  const harnesses = validateHarnesses(parsed.harnesses)
  const identity = parsed.identity === undefined ? undefined : validateIdentity(parsed.identity)
  if (parsed.projects !== undefined && parsed.projects !== 'single' && parsed.projects !== 'multiple') {
    throw new ProductProfileError('projects', `expected "single" or "multiple", got ${JSON.stringify(parsed.projects)}`)
  }
  // A single-project product with nothing to seed would present an empty app forever.
  if (parsed.projects === 'single' && parsed.defaultProject === undefined) {
    throw new ProductProfileError('projects', '"single" requires a defaultProject')
  }
  const defaultProject = parsed.defaultProject === undefined ? undefined : validateDefaultProject(parsed.defaultProject, harnesses)

  // A seeded project in a product that offers no harness for it would be created and then
  // never shown (records are harness-scoped), so it is a contradiction, not a warning.
  if (defaultProject && harnesses.length === 0) {
    throw new ProductProfileError('defaultProject', 'requires at least one harness')
  }

  return Object.freeze({
    profileVersion: 1 as const,
    id,
    ...(identity ? { identity } : {}),
    harnesses,
    ...(parsed.projects ? { projects: parsed.projects as ProductProjectsMode } : {}),
    ...(defaultProject ? { defaultProject } : {}),
    source,
    ...(path ? { path } : {}),
  })
}

/**
 * Loads the profile a build carries. Absent is legitimate (generic development checkout);
 * malformed is not — it throws so a broken build fails at startup with a named reason
 * instead of quietly behaving like the generic app.
 */
export function loadProductProfile(context: ProductProfileContext, readFile = readFileSync): ProductProfile {
  const path = productProfilePath(context)
  if (!existsSync(path)) return BUILT_IN_PROFILE
  let parsed: unknown
  try {
    parsed = JSON.parse(readFile(path, 'utf8'))
  } catch (error) {
    throw new ProductProfileError('json', `${path}: ${error instanceof Error ? error.message : String(error)}`)
  }
  return validateProductProfile(parsed, context.isPackaged ? 'packaged' : 'development', path)
}

/** Resources-resolved payload directory for the seeded project, or null when unsupported. */
export function defaultProjectPayloadPath(profile: ProductProfile, context: ProductProfileContext): string | null {
  if (!profile.defaultProject) return null
  const root = context.isPackaged ? context.resourcesPath : context.appPath
  return join(root, profile.defaultProject.from)
}

/** `~/Name` → absolute path, using the platform's real home directory. */
export function expandDefaultProjectTarget(profile: ProductProfile, homeDir: string): string | null {
  if (!profile.defaultProject) return null
  return join(homeDir, profile.defaultProject.to.slice(2))
}

/** Renderer-facing view: what to call this product, and what it seeds. No policy, no paths. */
export function describeProductProfile(profile: ProductProfile): ProductProfileSummary {
  return {
    id: profile.id,
    source: profile.source,
    harnesses: [...profile.harnesses],
    ...(profile.defaultProject
      ? { defaultProject: { name: profile.defaultProject.name, version: profile.defaultProject.version } }
      : {}),
  }
}

/**
 * True for a build whose packaged resources carry the member payload — the last v1-era
 * packaging fact this tree still reads. The profile names the payload now, but a v1-seeded
 * install keeps the id `vizmaster-default`, so the project filter below must still recognise it.
 */
const DEFAULT_PROJECT_ID = 'vizmaster-default'

/** Electron adds `process.resourcesPath`; @types/node does not declare it. */
const electronProcess = process as NodeJS.Process & { resourcesPath?: string }

export function isBundledVizMaster(resourcesPath: string = electronProcess.resourcesPath ?? ''): boolean {
  return resourcesPath.length > 0 && existsSync(join(resourcesPath, 'vizmaster', 'package.json'))
}

/**
 * Single-project mode. `ProjectService.list()` merges persisted records with
 * inferred session roots, so an "only one project" build has to filter the
 * result rather than just seed one row.
 */
export function singleProjectFilter<T extends { id: string }>(records: T[]): T[] {
  if (!isBundledVizMaster()) return records
  const only = records.filter((record) => record.id === DEFAULT_PROJECT_ID)
  return only.length > 0 ? only : records
}
