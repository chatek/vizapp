import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listMiniApps, miniappRoots, resolveMiniApp } from '../../electron/main/miniapps'

const STANDARD = 'vizapp-miniapp/1'
const tempDirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vizapp-miniapps-test-'))
  tempDirs.push(dir)
  return dir
}

function writeMiniApp(root: string, folder: string, manifest: Record<string, unknown>): string {
  const appDir = join(root, folder)
  mkdirSync(appDir, { recursive: true })
  writeFileSync(join(appDir, 'miniapp.json'), JSON.stringify(manifest))
  return appDir
}

function userRoot(home: string): string {
  return join(home, '.vizmaster', 'miniapps')
}

function manifest(name: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { standard: STANDARD, name, ...overrides }
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('resolveMiniApp name validation', () => {
  it('rejects invalid names before touching the filesystem', () => {
    const root = tempDir()
    const roots = [{ scope: 'user' as const, root }]

    for (const name of ['..', 'a/b', 'A', '-x', 'a'.repeat(65)]) {
      expect(resolveMiniApp(name, roots)).toBeNull()
    }
  })
})

describe('resolveMiniApp manifest validation', () => {
  it('accepts a valid manifest and rejects standard, folder-name, and malformed manifest mismatches', () => {
    const root = tempDir()
    const roots = [{ scope: 'user' as const, root }]
    writeMiniApp(root, 'alpha', manifest('alpha', { title: 'Alpha' }))

    const record = resolveMiniApp('alpha', roots)
    expect(record).toEqual({
      name: 'alpha',
      scope: 'user',
      root,
      manifest: manifest('alpha', { title: 'Alpha' }),
    })

    writeMiniApp(root, 'beta', manifest('gamma'))
    writeMiniApp(root, 'delta', manifest('delta', { standard: 'vizapp-miniapp/2' }))
    mkdirSync(join(root, 'epsilon'), { recursive: true })
    writeFileSync(join(root, 'epsilon', 'miniapp.json'), 'not json')
    writeMiniApp(root, 'zeta', manifest('zeta', { standard: 1 }))

    for (const name of ['beta', 'delta', 'epsilon', 'zeta']) {
      expect(resolveMiniApp(name, roots)).toBeNull()
    }
  })
})

describe('miniapp shadowing', () => {
  it('prefers the user root over bundled for resolveMiniApp and listMiniApps', () => {
    const home = tempDir()
    const bundled = tempDir()
    const user = userRoot(home)
    mkdirSync(user, { recursive: true })

    writeMiniApp(bundled, 'people', manifest('people', { title: 'Bundled People', kind: 'app' }))
    writeMiniApp(user, 'people', manifest('people', { title: 'User People', kind: 'app' }))
    const roots = miniappRoots({ home, bundled })

    const record = resolveMiniApp('people', roots)
    expect(record).toMatchObject({ name: 'people', scope: 'user', root: user })

    const rows = listMiniApps(roots)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ name: 'people', scope: 'user', title: 'User People', kind: 'app' })
  })
})

describe('miniappRoots', () => {
  it('returns only existing directories with user before bundled', () => {
    const home = tempDir()
    const bundled = tempDir()
    const user = userRoot(home)

    expect(miniappRoots({ home, bundled })).toEqual([{ scope: 'bundled', root: bundled }])

    mkdirSync(user, { recursive: true })
    expect(miniappRoots({ home, bundled })).toEqual([
      { scope: 'user', root: user },
      { scope: 'bundled', root: bundled },
    ])

    const missingBundled = join(tempDir(), 'absent')
    expect(miniappRoots({ home, bundled: missingBundled })).toEqual([{ scope: 'user', root: user }])
  })
})

describe('miniappRoots user override', () => {
  it('uses VIZMASTER_MINIAPP_DIR in place of the home layout, and the home layout when it is blank', () => {
    const home = tempDir()
    const configured = tempDir()
    writeMiniApp(configured, 'configured', manifest('configured'))

    const overridden = miniappRoots({ home, env: { VIZMASTER_MINIAPP_DIR: ` ${configured} ` } })
    expect(overridden).toEqual([{ scope: 'user', root: configured }])
    expect(resolveMiniApp('configured', overridden)).toMatchObject({ name: 'configured', scope: 'user', root: configured })

    mkdirSync(userRoot(home), { recursive: true })
    expect(miniappRoots({ home, env: { VIZMASTER_MINIAPP_DIR: '   ' } })).toEqual([{ scope: 'user', root: userRoot(home) }])
  })
})

describe('listMiniApps metadata', () => {
  it('exposes kind and title only when they are strings', () => {
    const root = tempDir()
    const roots = [{ scope: 'user' as const, root }]

    writeMiniApp(root, 'with-meta', manifest('with-meta', { kind: 'design', title: 'Design Tools' }))
    writeMiniApp(root, 'without-meta', manifest('without-meta'))
    writeMiniApp(root, 'bad-meta', manifest('bad-meta', { kind: 7, title: { text: 'nope' } }))

    const rows = listMiniApps(roots)
    expect(rows).toHaveLength(3)

    const byName = new Map(rows.map((row) => [row.name, row]))
    expect(byName.get('with-meta')).toEqual({ name: 'with-meta', scope: 'user', kind: 'design', title: 'Design Tools' })
    expect(byName.get('without-meta')).toEqual({ name: 'without-meta', scope: 'user', kind: null, title: null })
    expect(byName.get('bad-meta')).toEqual({ name: 'bad-meta', scope: 'user', kind: null, title: null })
  })
})
