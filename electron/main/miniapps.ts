import { readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** A package name must be a safe, lowercase directory segment. */
export const MINIAPP_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/

/** The manifest standard this host understands. */
const MINIAPP_STANDARD = 'vizapp-miniapp/1'

export interface MiniAppRoot {
  scope: 'user' | 'bundled'
  root: string
}

export interface MiniAppRecord {
  name: string
  scope: 'user' | 'bundled'
  root: string
  manifest: Record<string, unknown>
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function readManifest(root: MiniAppRoot, name: string): Record<string, unknown> | null {
  if (!MINIAPP_NAME.test(name)) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(join(root.root, name, 'miniapp.json'), 'utf8'))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const manifest = parsed as Record<string, unknown>
  if (manifest.standard !== MINIAPP_STANDARD || manifest.name !== name) return null
  return manifest
}

/**
 * The roots installed packages are read from, highest precedence first: the user's own
 * directory, then the copy shipped with the app (when that directory exists).
 *
 * The user root is `VIZMASTER_MINIAPP_DIR` when set (trimmed), else the shared layout's
 * `~/.vizmaster/miniapps`. `options.home` only supplies the fallback home directory, and
 * `options.env` defaults to `process.env` so tests can isolate the override.
 */
export function miniappRoots(options: { home?: string; bundled?: string; env?: NodeJS.ProcessEnv } = {}): MiniAppRoot[] {
  const roots: MiniAppRoot[] = []
  const configured = (options.env ?? process.env).VIZMASTER_MINIAPP_DIR?.trim()
  const userRoot = configured ? configured : join(options.home ?? homedir(), '.vizmaster', 'miniapps')
  if (isDirectory(userRoot)) roots.push({ scope: 'user', root: userRoot })
  if (options.bundled !== undefined && isDirectory(options.bundled)) {
    roots.push({ scope: 'bundled', root: options.bundled })
  }
  return roots
}

/** The first root holding a valid manifest for `name`, or null. */
export function resolveMiniApp(name: string, roots: MiniAppRoot[]): MiniAppRecord | null {
  if (!MINIAPP_NAME.test(name)) return null
  for (const root of roots) {
    const manifest = readManifest(root, name)
    if (manifest !== null) return { name, scope: root.scope, root: root.root, manifest }
  }
  return null
}

/** Every installed package, one row per name; a user install shadows a bundled one. */
export function listMiniApps(roots: MiniAppRoot[]): Array<Omit<MiniAppRecord, 'root' | 'manifest'> & { kind: string | null; title: string | null }> {
  const rows: Array<Omit<MiniAppRecord, 'root' | 'manifest'> & { kind: string | null; title: string | null }> = []
  const seen = new Set<string>()
  for (const root of roots) {
    let names: string[]
    try {
      names = readdirSync(root.root)
    } catch {
      continue
    }
    for (const name of names) {
      if (seen.has(name)) continue
      const manifest = readManifest(root, name)
      if (manifest === null) continue
      seen.add(name)
      rows.push({
        name,
        scope: root.scope,
        kind: typeof manifest.kind === 'string' ? manifest.kind : null,
        title: typeof manifest.title === 'string' ? manifest.title : null,
      })
    }
  }
  return rows
}
