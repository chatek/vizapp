import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as FsPromises from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionService } from '../../electron/main/sessions'
import { JsonStateStore } from '../../electron/main/store'

/**
 * Record every destructive filesystem verb so the delete path can be proven to
 * issue none of them for the session file or the show artefacts it produced.
 * The wrappers call through to the real implementations, so the state store's
 * own atomic temp-file writes keep working.
 */
const destructive = vi.hoisted(() => ({ unlink: vi.fn(), rm: vi.fn(), rename: vi.fn() }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    unlink: async (...args: Parameters<typeof actual.unlink>) => { destructive.unlink(...args); return actual.unlink(...args) },
    rm: async (...args: Parameters<typeof actual.rm>) => { destructive.rm(...args); return actual.rm(...args) },
    rename: async (...args: Parameters<typeof actual.rename>) => { destructive.rename(...args); return actual.rename(...args) },
  }
})

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) })

describe('listing-only session delete', () => {
  it('never unlinks, removes or renames the session file or its vizshow entry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'prime-work-remove-fs-')); dirs.push(dir)
    const sessionRoot = join(dir, 'sessions'); mkdirSync(sessionRoot)
    const project = join(dir, 'default'); mkdirSync(project)
    // `default/.vizshow/<session_data>`: the project's own show staging entry.
    const vizshowEntry = join(project, '.vizshow', 'session-data'); mkdirSync(vizshowEntry, { recursive: true })
    const showFile = join(vizshowEntry, 'entry.tsx')
    writeFileSync(showFile, 'export {}\n')
    const sessionFile = join(sessionRoot, 'remove-me.jsonl')
    writeFileSync(sessionFile, [
      JSON.stringify({ type: 'session', id: 'remove-me', cwd: project, timestamp: '2025-01-01T00:00:00.000Z' }),
      '',
    ].join('\n'))

    const store = new JsonStateStore(join(dir, 'state.json'))
    const service = new SessionService(store, null)
    Object.defineProperty(service, 'sessionRoot', { value: sessionRoot })
    for (const spy of Object.values(destructive)) spy.mockClear()

    await expect(service.remove(sessionFile)).resolves.toBe(true)
    expect(store.snapshot().removedSessions).toHaveLength(1)
    // Restore is the same listing-only path in reverse.
    await expect(service.remove(sessionFile, false)).resolves.toBe(true)

    const touched = [
      ...destructive.unlink.mock.calls,
      ...destructive.rm.mock.calls,
      ...destructive.rename.mock.calls,
    ].map((call) => String(call[0]))
    expect(touched).not.toContain(sessionFile)
    expect(touched).not.toContain(showFile)
    expect(touched.some((path) => path === vizshowEntry || path.startsWith(`${vizshowEntry}/`) || path.startsWith(`${vizshowEntry}\\`))).toBe(false)

    expect(existsSync(sessionFile)).toBe(true)
    expect(existsSync(showFile)).toBe(true)
    expect(store.snapshot().removedSessions).toEqual([])
  })
})
