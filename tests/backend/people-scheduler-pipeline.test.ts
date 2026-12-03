import { mkdtemp, mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { KB_TAGS, type ScheduleRule } from '../../electron/main/people/scheduler/contract'
import {
  listFiles,
  loadManifest,
  manifestDigest,
  manifestPath,
  publishRule,
  sha256File,
  type PublishFrameInput,
} from '../../electron/main/people/scheduler/pipeline'

// S5 pipeline: a real temp profile, fake sender recording frames. Each test owns
// its temp dir; the digest determinism test proves identical relative inputs give
// the same canonical-manifest digest across two different absolute roots.

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function tempHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'vm-s5-pipeline-'))
  dirs.push(dir)
  return dir
}

function rule(overrides: Partial<ScheduleRule> = {}): ScheduleRule {
  return {
    id: 'notes',
    name: 'Notes',
    globs: ['docs/**/*.md'],
    trigger: { kind: 'watch' },
    targetRoom: 'room-1',
    visibility: 'room_members',
    enabled: true,
    dryRunCompleted: true,
    ...overrides,
  }
}

interface RecordedFrame {
  roomId: string
  input: PublishFrameInput
}

function recorder(): { frames: RecordedFrame[]; send: (roomId: string, input: PublishFrameInput) => Promise<{ frameId: string }> } {
  const frames: RecordedFrame[] = []
  return {
    frames,
    send: async (roomId, input) => {
      frames.push({ roomId, input })
      return { frameId: `frame-${frames.length}` }
    },
  }
}

async function writeDoc(home: string, relPath: string, content: string): Promise<string> {
  const path = join(home, relPath)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
  return path
}

async function artifactFor(home: string, ruleId: string, source: string): Promise<string> {
  return join(home, 'kb', ruleId, `${await sha256File(source)}${extname(source)}`)
}

describe('people scheduler publish pipeline', () => {
  it('publishes matched files once with a tagged plain-frame announce', async () => {
    const home = await tempHome()
    await writeDoc(home, 'docs/a.md', '# a')
    await writeDoc(home, 'docs/b.md', '# b')
    await writeDoc(home, 'docs/nested/c.md', '# c')
    await writeDoc(home, 'docs/.hidden.md', '# hidden')
    await writeDoc(home, 'docs/image.png', 'png')

    const sender = recorder()
    const run = await publishRule({ rule: rule(), mode: 'publish', homeDir: home, send: sender.send })

    expect(run).toMatchObject({ ruleId: 'notes', status: 'published', changed: 3, published: 3 })
    expect(run.digest).toMatch(/^[0-9a-f]{64}$/)
    expect(sender.frames).toHaveLength(1)
    expect(sender.frames[0]?.roomId).toBe('room-1')
    expect(sender.frames[0]?.input).toEqual({
      class: 'notice',
      text: `kb update · Notes · 3 file(s) · ${run.digest?.slice(0, 12)}`,
      tags: {
        [KB_TAGS.sha256]: run.digest,
        [KB_TAGS.ref]: 'kb:notes',
        [KB_TAGS.files]: '3',
      },
    })

    const manifest = await loadManifest(home)
    expect(Object.keys(manifest.files).sort()).toEqual(['docs/a.md', 'docs/b.md', 'docs/nested/c.md'])
    expect(run.digest).toBe(manifestDigest(manifest))
    expect((await stat(manifestPath(home))).mode & 0o777).toBe(0o600)

    for (const relPath of ['docs/a.md', 'docs/b.md', 'docs/nested/c.md']) {
      expect(existsSync(await artifactFor(home, 'notes', join(home, relPath)))).toBe(true)
    }
    expect(existsSync(join(home, 'kb', 'notes', `${await sha256File(join(home, 'docs/.hidden.md'))}.md`))).toBe(false)
  })

  it('second run is no-changes and sends zero frames', async () => {
    const home = await tempHome()
    await writeDoc(home, 'docs/a.md', '# a')
    await writeDoc(home, 'docs/b.md', '# b')
    const sender = recorder()
    await publishRule({ rule: rule(), mode: 'publish', homeDir: home, send: sender.send })
    const manifestBefore = await readFile(manifestPath(home), 'utf8')
    expect(sender.frames).toHaveLength(1)

    const second = await publishRule({ rule: rule(), mode: 'publish', homeDir: home, send: sender.send })

    expect(second).toMatchObject({ status: 'no-changes', changed: 0, published: 0 })
    expect(second.digest).toBeUndefined()
    expect(sender.frames).toHaveLength(1)
    expect(await readFile(manifestPath(home), 'utf8')).toBe(manifestBefore)
  })

  it('publishes only the one file whose content changed', async () => {
    const home = await tempHome()
    const a = await writeDoc(home, 'docs/a.md', '# a')
    const b = await writeDoc(home, 'docs/b.md', '# b')
    const c = await writeDoc(home, 'docs/nested/c.md', '# c')
    const sender = recorder()
    await publishRule({ rule: rule(), mode: 'publish', homeDir: home, send: sender.send })
    const artifactA = await artifactFor(home, 'notes', a)
    const artifactC = await artifactFor(home, 'notes', c)
    const contentsA = await readFile(artifactA)
    const contentsC = await readFile(artifactC)

    await writeFile(b, '# b changed')
    const second = await publishRule({ rule: rule(), mode: 'publish', homeDir: home, send: sender.send })

    expect(second).toMatchObject({ status: 'published', changed: 1, published: 1 })
    expect(sender.frames).toHaveLength(2)
    expect(sender.frames[1]?.input.tags[KB_TAGS.files]).toBe('1')
    expect(existsSync(await artifactFor(home, 'notes', b))).toBe(true)
    expect(await readFile(artifactA)).toEqual(contentsA)
    expect(await readFile(artifactC)).toEqual(contentsC)
  })

  it('treats an mtime-only touch as no content change', async () => {
    const home = await tempHome()
    const a = await writeDoc(home, 'docs/a.md', '# a')
    const sender = recorder()
    await publishRule({ rule: rule(), mode: 'publish', homeDir: home, send: sender.send })
    const manifestBefore = await readFile(manifestPath(home), 'utf8')

    const touched = new Date(Date.now() + 60_000)
    await utimes(a, touched, touched)
    const second = await publishRule({ rule: rule(), mode: 'publish', homeDir: home, send: sender.send })

    expect(second).toMatchObject({ status: 'no-changes', changed: 0 })
    expect(sender.frames).toHaveLength(1)
    expect(await readFile(manifestPath(home), 'utf8')).toBe(manifestBefore)
  })

  it('dry-run reports the diff and writes nothing', async () => {
    const home = await tempHome()
    await writeDoc(home, 'docs/a.md', '# a')
    await writeDoc(home, 'docs/b.md', '# b')
    const sender = recorder()

    const run = await publishRule({ rule: rule(), mode: 'dry-run', homeDir: home, send: sender.send })

    expect(run).toMatchObject({ status: 'dry-run', changed: 2, published: 0 })
    expect(sender.frames).toHaveLength(0)
    expect(existsSync(join(home, 'state'))).toBe(false)
    expect(existsSync(join(home, 'kb'))).toBe(false)
  })

  it('leaves the manifest unchanged when the sender fails, then retries', async () => {
    const home = await tempHome()
    const a = await writeDoc(home, 'docs/a.md', '# a')
    await writeDoc(home, 'docs/b.md', '# b')
    const good = recorder()
    await publishRule({ rule: rule(), mode: 'publish', homeDir: home, send: good.send })
    const manifestBefore = await readFile(manifestPath(home), 'utf8')

    await writeFile(a, '# a changed')
    const failing = async (): Promise<unknown> => {
      throw new Error('mesh down')
    }
    const failed = await publishRule({ rule: rule(), mode: 'publish', homeDir: home, send: failing })

    expect(failed.status).toBe('failed')
    expect(failed.error).toContain('mesh down')
    expect(await readFile(manifestPath(home), 'utf8')).toBe(manifestBefore)

    const retry = await publishRule({ rule: rule(), mode: 'publish', homeDir: home, send: good.send })
    expect(retry).toMatchObject({ status: 'published', changed: 1, published: 1 })
  })

  it('fails honestly when the glob match exceeds the file cap', async () => {
    const home = await tempHome()
    for (const name of ['a', 'b', 'c', 'd']) await writeDoc(home, `docs/${name}.md`, name)
    const sender = recorder()

    const run = await publishRule({
      rule: rule(),
      mode: 'publish',
      homeDir: home,
      send: sender.send,
      caps: { maxFilesPerRun: 3 },
    })

    expect(run.status).toBe('failed')
    expect(run.error).toContain('4')
    expect(run.error).toContain('3')
    expect(sender.frames).toHaveLength(0)
    expect(existsSync(manifestPath(home))).toBe(false)
  })

  it('skips a file over the byte cap with a recorded note', async () => {
    const home = await tempHome()
    await writeDoc(home, 'docs/small.md', 'ok')
    await writeDoc(home, 'docs/big.md', 'x'.repeat(64))
    const sender = recorder()

    const run = await publishRule({
      rule: rule(),
      mode: 'publish',
      homeDir: home,
      send: sender.send,
      caps: { maxFileBytes: 16 },
    })

    expect(run).toMatchObject({ status: 'published', changed: 1, published: 1 })
    expect(run.notes?.some((note) => note.includes('docs/big.md'))).toBe(true)
    expect(Object.keys((await loadManifest(home)).files)).toEqual(['docs/small.md'])
    expect(sender.frames[0]?.input.tags[KB_TAGS.files]).toBe('1')
  })

  it('gives identical digests for identical relative inputs', async () => {
    const firstHome = await tempHome()
    const secondHome = await tempHome()
    const fixed = new Date('2026-01-02T03:04:05.000Z')
    for (const home of [firstHome, secondHome]) {
      const a = await writeDoc(home, 'docs/a.md', '# a')
      const b = await writeDoc(home, 'docs/b.md', '# b')
      await utimes(a, fixed, fixed)
      await utimes(b, fixed, fixed)
    }

    const firstSender = recorder()
    const secondSender = recorder()
    const first = await publishRule({ rule: rule(), mode: 'publish', homeDir: firstHome, send: firstSender.send })
    const second = await publishRule({ rule: rule(), mode: 'publish', homeDir: secondHome, send: secondSender.send })

    expect(first.status).toBe('published')
    expect(second.status).toBe('published')
    expect(first.digest).toBe(second.digest)
    expect(first.digest).toBe(manifestDigest(await loadManifest(firstHome)))

    // Same inputs again from a clean state (manifest + artifacts removed).
    await rm(join(firstHome, 'state'), { recursive: true, force: true })
    await rm(join(firstHome, 'kb'), { recursive: true, force: true })
    const replay = await publishRule({ rule: rule(), mode: 'publish', homeDir: firstHome, send: recorder().send })
    expect(replay.digest).toBe(first.digest)
  })

  it('lists sorted absolute paths, skipping dotfiles and oversize files', async () => {
    const home = await tempHome()
    await writeDoc(home, 'docs/b.md', 'b')
    await writeDoc(home, 'docs/a.md', 'a')
    await writeDoc(home, 'docs/.hidden.md', 'hidden')
    await writeDoc(home, 'docs/big.md', 'x'.repeat(32))
    const notes: string[] = []

    const files = await listFiles(['docs/**/*.md'], home, { maxFileBytes: 16, notes })

    expect(files).toEqual([join(home, 'docs/a.md'), join(home, 'docs/b.md')])
    expect(notes.some((note) => note.includes('docs/big.md'))).toBe(true)
  })
})
