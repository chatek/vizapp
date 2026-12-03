import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { afterEach, describe, expect, it } from 'vitest'
import {
  KB_TAGS,
  SCHEDULER_STATE,
  type KbIndexEntry,
} from '../../electron/main/people/scheduler/contract'
import { openKbIndex, type KbIndex } from '../../electron/main/people/scheduler/index'
import { createKbSubscriber, type KbSubscriber } from '../../electron/main/people/scheduler/subscriber'

const homes: string[] = []
const indexes: KbIndex[] = []

afterEach(() => {
  for (const index of indexes.splice(0)) index.close()
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

function digest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

function readEntries(home: string): KbIndexEntry[] {
  try {
    return readFileSync(join(home, SCHEDULER_STATE.index), 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as KbIndexEntry)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

async function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'viz-kb-subscriber-'))
  homes.push(home)
  const index = await openKbIndex({ homeDir: home })
  indexes.push(index)
  const artifacts = new Map<string, Uint8Array>()
  const reads: Array<{ ref: string; sha256: string }> = []
  const subscriber = createKbSubscriber({
    homeDir: home,
    index,
    readArtifact: (ref) => {
      reads.push({ ref, sha256: '' })
      return artifacts.get(ref) ?? null
    },
  })
  return { home, index, artifacts, reads, subscriber }
}

function announce(ref: string, bytes: Uint8Array, roomId = 'room-1') {
  return {
    roomId,
    text: 'Quarterly numbers and the roadmap for the room',
    tags: { [KB_TAGS.sha256]: digest(bytes), [KB_TAGS.ref]: ref },
  }
}

describe('KB subscriber', () => {
  it('indexes a valid announcement within the timing bound', async () => {
    const { home, index, artifacts, subscriber } = await fixture()
    const bytes = encode('Quarterly numbers and the roadmap for the room')
    artifacts.set('kb/one.md', bytes)

    expect(await subscriber.onRoomLine(announce('kb/one.md', bytes))).toBe('indexed')
    expect(await index.documents()).toBe(1)

    const entries = readEntries(home)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      roomId: 'room-1',
      ref: 'kb/one.md',
      sha256: digest(bytes),
      bytes: bytes.length,
    })
    expect(entries[0].terms).toEqual(
      expect.arrayContaining(['quarterly', 'numbers', 'roadmap', 'room']),
    )
    expect(await index.query(['quarterly'])).toEqual([
      { ref: 'kb/one.md', roomId: 'room-1', score: 1 },
    ])

    const stats = subscriber.stats()
    expect(stats.indexed).toBe(1)
    expect(stats.failed).toBe(0)
    expect(stats.lastMs).toBeGreaterThanOrEqual(0)
    expect(stats.lastMs).toBeLessThan(2000)
  })

  it('rejects a sha256 mismatch without indexing', async () => {
    const { home, index, artifacts, subscriber } = await fixture()
    const bytes = encode('actual artifact bytes')
    artifacts.set('kb/one.md', bytes)
    const lying = digest(encode('different bytes'))

    const line = {
      roomId: 'room-1',
      text: 'content',
      tags: { [KB_TAGS.sha256]: lying, [KB_TAGS.ref]: 'kb/one.md' },
    }
    expect(await subscriber.onRoomLine(line)).toBe('failed')
    expect(await index.documents()).toBe(0)
    expect(readEntries(home)).toEqual([])
    expect(subscriber.stats()).toMatchObject({ indexed: 0, failed: 1 })
  })

  it('rejects malformed tags without reading an artifact', async () => {
    const { index, reads, subscriber } = await fixture()

    expect(
      await subscriber.onRoomLine({
        roomId: 'room-1',
        text: 'content',
        tags: { [KB_TAGS.ref]: 'kb/one.md' },
      }),
    ).toBe('failed')
    expect(
      await subscriber.onRoomLine({
        roomId: 'room-1',
        text: 'content',
        tags: { [KB_TAGS.sha256]: 'not-a-digest', [KB_TAGS.ref]: 'kb/one.md' },
      }),
    ).toBe('failed')
    expect(
      await subscriber.onRoomLine({
        roomId: 'room-1',
        text: 'content',
        tags: { [KB_TAGS.sha256]: 'a'.repeat(64), [KB_TAGS.ref]: '' },
      }),
    ).toBe('failed')
    expect(
      await subscriber.onRoomLine({
        roomId: 'room-1',
        text: 'content',
        tags: { [KB_TAGS.sha256]: 'a'.repeat(64), [KB_TAGS.ref]: 'kb/missing.md' },
      }),
    ).toBe('failed')

    expect(reads).toHaveLength(1)
    expect(await index.documents()).toBe(0)
    expect(subscriber.stats()).toMatchObject({ indexed: 0, failed: 4 })
  })

  it('ignores lines without KB tags', async () => {
    const { index, subscriber } = await fixture()

    expect(await subscriber.onRoomLine({ roomId: 'room-1', text: 'hello' })).toBe('ignored')
    expect(await subscriber.onRoomLine({ roomId: 'room-1', text: 'hello', tags: {} })).toBe(
      'ignored',
    )
    expect(
      await subscriber.onRoomLine({
        roomId: 'room-1',
        text: 'hello',
        tags: { 'some/other-tag': 'value' },
      }),
    ).toBe('ignored')
    expect(await index.documents()).toBe(0)
    expect(subscriber.stats()).toMatchObject({ indexed: 0, failed: 0 })
  })

  it('indexes a burst of 50 announcements within the timing bound', async () => {
    const { index, artifacts, subscriber } = await fixture()
    const lines = Array.from({ length: 50 }, (_, position) => {
      const ref = `kb/burst-${position}.md`
      const bytes = encode(`burst bulletin ${position}`)
      artifacts.set(ref, bytes)
      return { ...announce(ref, bytes), text: `burst bulletin ${position}` }
    })

    const started = performance.now()
    const results = []
    for (const line of lines) results.push(await subscriber.onRoomLine(line))
    const totalMs = performance.now() - started

    expect(results.every((result) => result === 'indexed')).toBe(true)
    expect(await index.documents()).toBe(50)
    expect(subscriber.stats()).toMatchObject({ indexed: 50, failed: 0 })
    expect(subscriber.stats().lastMs).toBeLessThan(2000)
    expect(totalMs).toBeLessThan(2000)
  })
})
