import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ack,
  deriveIndex,
  enqueue,
  fail,
  listDue,
  opId,
  readLink,
  readState,
  registryRoot,
  statePath,
  updateState,
  writeLink,
  type LinkRecord,
  type OutboxOp,
  type RegistryBuild,
} from '../../electron/main/dataset'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vizmaster-registry-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function link(overrides: Partial<LinkRecord> = {}): LinkRecord {
  return {
    schemaVersion: 1,
    buildId: 'build-a',
    ulid: 'ulid-a',
    revision: 1,
    status: 'draft',
    paramsHash: 'params-a',
    updatedAt: '2026-12-01T00:00:00.000Z',
    lastSyncedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

const noTempFiles = (dir: string): void => {
  expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([])
}

const build = (buildId: string, createdAt: string, source = { type: 'miniapp', name: 'Alpha' }): RegistryBuild => ({
  buildId,
  prompt: `prompt ${buildId}`,
  createdAt,
  source,
})

function op(id: string, kind: OutboxOp['kind'], nextAttemptAt: number, buildId = 'build-a'): OutboxOp {
  return { id, kind, buildId, payload: { buildId }, attempts: 0, nextAttemptAt }
}

describe('registryRoot', () => {
  it('honours the environment override and otherwise uses the member profile', () => {
    expect(registryRoot({ VIZMASTER_REGISTRY_DIR: '/tmp/custom-registry' })).toBe(resolve('/tmp/custom-registry'))
    expect(registryRoot({ VIZMASTER_REGISTRY_DIR: '   ' })).toBe(join(homedir(), '.vizmaster', 'registry'))
    expect(registryRoot({})).toBe(join(homedir(), '.vizmaster', 'registry'))
  })
})

describe('link records', () => {
  it('round-trips atomically and leaves no temp file behind', () => {
    const root = tempDir()
    const written = writeLink(link(), root)
    expect(readLink('build-a', root)).toEqual(written)

    const raw = readFileSync(join(root, 'links', 'build-a.json'), 'utf8')
    expect(raw).toBe(`${JSON.stringify(written, null, 2)}\n`)
    noTempFiles(join(root, 'links'))

    const updated = writeLink(link({ revision: 2, status: 'published', etag: 'etag-2' }), root)
    expect(readLink('build-a', root)).toEqual(updated)
    expect(readLink('build-a', root)?.etag).toBe('etag-2')
  })

  it('retains an unresolved conflict unless the writer clears it with null', () => {
    const root = tempDir()
    const conflict = { localRevision: 1, remoteRevision: 2, detectedAt: '2026-12-02T00:00:00.000Z', remoteUlid: 'remote-ulid' }
    writeLink(link({ conflict }), root)

    const withoutConflict = link({ revision: 2, status: 'submitted' })
    delete withoutConflict.conflict
    const retained = writeLink(withoutConflict, root)
    expect(retained.conflict).toEqual(conflict)
    expect(readLink('build-a', root)?.conflict).toEqual(conflict)

    const cleared = writeLink({ ...withoutConflict, revision: 3, conflict: null }, root)
    expect(cleared.conflict).toBeUndefined()
    expect(readLink('build-a', root)?.conflict).toBeUndefined()
  })

  it('treats missing, malformed, foreign, and unsafe ids as absent', () => {
    const root = tempDir()
    expect(readLink('missing', root)).toBeNull()
    mkdirSync(join(root, 'links'), { recursive: true })
    writeFileSync(join(root, 'links', 'broken.json'), 'not json')
    writeFileSync(join(root, 'links', 'foreign.json'), JSON.stringify({ schemaVersion: 1, buildId: 'another' }))
    expect(readLink('broken', root)).toBeNull()
    expect(readLink('foreign', root)).toBeNull()
    expect(() => readLink('../escape', root)).toThrow(TypeError)
  })
})

describe('outbox', () => {
  it('derives stable, kind-and-params-sensitive operation ids', () => {
    expect(opId('upsert', 'build-a', 'params-a')).toBe(opId('upsert', 'build-a', 'params-a'))
    expect(opId('upsert', 'build-a', 'params-a')).not.toBe(opId('upsert', 'build-a', 'params-b'))
    expect(opId('upsert', 'build-a', 'params-a')).not.toBe(opId('submit', 'build-a', 'params-a'))
    expect(opId('upsert', 'build-a', 'params-a')).toMatch(/^[a-f0-9]{32}$/)
  })

  it('lists only due operations, earliest retry first, and writes atomically', () => {
    const root = tempDir()
    const early = opId('upsert', 'build-a', 'p1')
    const late = opId('poster', 'build-a', 'p1')
    enqueue(op(early, 'upsert', 1_000), root)
    enqueue(op(late, 'poster', 5_000), root)
    noTempFiles(join(root, 'outbox'))

    expect(listDue(500, root)).toEqual([])
    expect(listDue(2_000, root).map((entry) => entry.id)).toEqual([early])
    expect(listDue(6_000, root).map((entry) => entry.id)).toEqual([early, late])
  })

  it('acks completed work and records failures with a new retry time', () => {
    const root = tempDir()
    const id = opId('submit', 'build-a', 'p1')
    enqueue(op(id, 'submit', 1_000), root)

    expect(ack(id, root)).toBe(true)
    expect(ack(id, root)).toBe(false)
    expect(listDue(10_000, root)).toEqual([])

    const retryId = opId('upsert', 'build-a', 'p2')
    enqueue(op(retryId, 'upsert', 1_000), root)
    const failed = fail(retryId, new Error('registry down'), 9_000, root)
    expect(failed).toMatchObject({ attempts: 1, nextAttemptAt: 9_000, lastError: 'registry down' })
    expect(listDue(6_000, root)).toEqual([])
    expect(listDue(9_000, root).map((entry) => entry.id)).toEqual([retryId])
    expect(fail('unknown', 'nope', 0, root)).toBeNull()
  })
})

describe('pull state', () => {
  it('starts empty, merges updates atomically, and recovers from corrupt files', () => {
    const root = tempDir()
    expect(readState(root)).toEqual({ schemaVersion: 1, lastPulledAt: null, cursor: null })

    const first = updateState({ lastPulledAt: '2026-12-03T00:00:00.000Z', cursor: 'cursor-1' }, root)
    expect(readState(root)).toEqual(first)
    const second = updateState({ cursor: 'cursor-2' }, root)
    expect(second).toEqual({ schemaVersion: 1, lastPulledAt: '2026-12-03T00:00:00.000Z', cursor: 'cursor-2' })
    expect(readState(root)).toEqual(second)
    noTempFiles(root)

    writeFileSync(statePath(root), '{')
    expect(readState(root)).toEqual({ schemaVersion: 1, lastPulledAt: null, cursor: null })
  })
})

describe('deriveIndex', () => {
  it('joins builds, miniapp intent, and links; newest first', () => {
    const rows = deriveIndex({
      builds: [
        build('a', '2026-12-01T00:00:00.000Z'),
        build('d', '2026-12-04T00:00:00.000Z'),
        build('deck', '2026-12-03T00:00:00.000Z', { type: 'deck', name: 'Deck' }),
        build('design', '2026-12-02T00:00:00.000Z', { type: 'design', name: 'Design' }),
        build('conflicted', '2026-12-05T00:00:00.000Z'),
      ],
      miniapps: [
        { buildId: 'a', kind: 'interactive' },
        { buildId: 'd', kind: 'story' },
      ],
      links: [
        link({ buildId: 'a', status: 'draft', ulid: 'ulid-a' }),
        link({ buildId: 'd', status: 'published', ulid: 'ulid-d' }),
        link({
          buildId: 'conflicted',
          status: 'submitted',
          ulid: 'ulid-c',
          conflict: { localRevision: 1, remoteRevision: 2, detectedAt: '2026-12-05T00:00:00.000Z' },
        }),
        link({ buildId: 'deck', status: 'published', ulid: 'stale' }),
        link({ buildId: 'not-a-build', status: 'published' }),
      ],
    })

    expect(rows.map((row) => row.buildId)).toEqual(['conflicted', 'd', 'deck', 'design', 'a'])
    expect(rows.map((row) => row.kind)).toEqual(['unknown', 'story', 'unknown', 'unknown', 'interactive'])

    expect(rows[0]?.sync).toEqual({ state: 'conflict', ulid: 'ulid-c', status: 'submitted' })
    expect(rows[1]?.sync).toEqual({ state: 'published', ulid: 'ulid-d', status: 'published' })
    // deck/design are local-only: legacy links never project a registry state.
    expect(rows[2]?.sync).toEqual({ state: 'local' })
    expect(rows[3]?.sync).toEqual({ state: 'local' })
    expect(rows[4]?.sync).toEqual({ state: 'draft', ulid: 'ulid-a', status: 'draft' })
    expect(rows[0]?.source).toEqual({ type: 'miniapp', name: 'Alpha' })
    expect(rows[0]?.prompt).toBe('prompt conflicted')
  })

  it('marks unlinked builds local and breaks createdAt ties by buildId', () => {
    const rows = deriveIndex({
      builds: [
        build('b', '2026-12-01T00:00:00.000Z'),
        build('a', '2026-12-01T00:00:00.000Z'),
        build('c', '2026-12-01T00:00:00.000Z', { type: 'design', name: 'Design' }),
      ],
    })
    expect(rows.map((row) => row.buildId)).toEqual(['a', 'b', 'c'])
    for (const row of rows) expect(row.sync).toEqual({ state: 'local' })
  })
})
