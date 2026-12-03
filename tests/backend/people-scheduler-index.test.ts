import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  KB_INDEX_CAPS,
  SAG2_FLAG,
  SCHEDULER_STATE,
  type KbIndexEntry,
} from '../../electron/main/people/scheduler/contract'
import {
  isSag2Requested,
  openKbIndex,
  sag2Diagnostic,
  tokenize,
  type KbIndex,
} from '../../electron/main/people/scheduler/index'

const homes: string[] = []
const indexes: KbIndex[] = []

afterEach(() => {
  for (const index of indexes.splice(0)) index.close()
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'viz-kb-index-'))
  homes.push(home)
  return home
}

async function open(home: string, caps?: { maxTermsPerDoc: number; maxDocuments: number }) {
  const index = await openKbIndex({ homeDir: home, caps })
  indexes.push(index)
  return index
}

function entry(ref: string, terms: string[], roomId = 'room-1', at = '2026-12-03T00:00:00.000Z'): KbIndexEntry {
  return { at, roomId, ref, sha256: 'a'.repeat(64), bytes: 10, terms }
}

describe('local KB index', () => {
  it('indexes documents and ranks by matched query terms', async () => {
    const index = await open(tempHome())
    await index.add(entry('kb/one.md', ['alpha', 'beta'], 'room-a'))
    await index.add(entry('kb/two.md', ['alpha', 'gamma'], 'room-b'))

    expect(await index.documents()).toBe(2)
    expect(await index.lastIndexedAt()).toBe('2026-12-03T00:00:00.000Z')

    const alpha = await index.query(['alpha'])
    expect(alpha).toEqual([
      { ref: 'kb/two.md', roomId: 'room-b', score: 1 },
      { ref: 'kb/one.md', roomId: 'room-a', score: 1 },
    ])

    const both = await index.query(['alpha', 'beta'])
    expect(both).toEqual([
      { ref: 'kb/one.md', roomId: 'room-a', score: 2 },
      { ref: 'kb/two.md', roomId: 'room-b', score: 1 },
    ])

    expect(await index.query(['missing'])).toEqual([])
    expect(await index.query(['alpha'], 1)).toHaveLength(1)
  })

  it('reopens the append-only log with entries intact', async () => {
    const home = tempHome()
    const first = await open(home)
    await first.add(entry('kb/one.md', ['durable', 'entry']))
    first.close()

    const reopened = await open(home)
    expect(await reopened.documents()).toBe(1)
    expect(await reopened.query(['durable'])).toEqual([
      { ref: 'kb/one.md', roomId: 'room-1', score: 1 },
    ])
  })

  it('tokenizes lowercase terms, dedupes, and caps at maxTermsPerDoc', () => {
    expect(tokenize('Alpha ALPHA beta _x 9 ab a c3 z9_')).toEqual([
      'alpha',
      'beta',
      '_x',
      'ab',
      'c3',
      'z9_',
    ])
    expect(tokenize('a b c')).toEqual([])

    const many = Array.from({ length: 450 }, (_, position) => `term${position}`).join(' ')
    expect(tokenize(many)).toHaveLength(KB_INDEX_CAPS.maxTermsPerDoc)
    expect(tokenize(many).at(-1)).toBe(`term${KB_INDEX_CAPS.maxTermsPerDoc - 1}`)
  })

  it('rewrites the bounded log when 1500 documents are exceeded, staying parseable', async () => {
    const home = tempHome()
    const index = await open(home, { maxTermsPerDoc: KB_INDEX_CAPS.maxTermsPerDoc, maxDocuments: 1500 })

    const total = 1501
    for (let position = 0; position < total; position += 1) {
      await index.add(entry(`kb/${position}.md`, ['shared', `unique${position}`], 'room-1'))
    }

    expect(await index.documents()).toBe(1500)
    expect(await index.lastIndexedAt()).toBe('2026-12-03T00:00:00.000Z')

    const lines = readFileSync(join(home, SCHEDULER_STATE.index), 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
    expect(lines).toHaveLength(1500)
    const parsed = lines.map((line) => JSON.parse(line) as KbIndexEntry)
    expect(parsed[0].ref).toBe('kb/1.md')
    expect(parsed[1499].ref).toBe('kb/1500.md')

    expect(await index.query(['unique0'])).toEqual([])
    expect(await index.query(['unique1500'])).toEqual([
      { ref: 'kb/1500.md', roomId: 'room-1', score: 1 },
    ])
    expect(await index.query(['shared'], 5)).toHaveLength(5)
  })

  it('treats SAG2 as a recorded target with no behavioural effect', async () => {
    const original = process.env[SAG2_FLAG]
    try {
      delete process.env[SAG2_FLAG]
      expect(isSag2Requested({})).toBe(false)
      expect(isSag2Requested({ [SAG2_FLAG]: '0' })).toBe(false)
      expect(isSag2Requested({ [SAG2_FLAG]: 'true' })).toBe(false)
      expect(isSag2Requested({ [SAG2_FLAG]: '1' })).toBe(true)

      const lexical = await open(tempHome())
      expect(sag2Diagnostic()).toBeUndefined()
      await lexical.add(entry('kb/lexical.md', ['lexical', 'only']))
      expect(await lexical.query(['lexical'])).toHaveLength(1)
      lexical.close()

      process.env[SAG2_FLAG] = '1'
      const requested = await open(tempHome())
      expect(sag2Diagnostic()).toEqual({ sag2: 'target' })
      await requested.add(entry('kb/requested.md', ['still', 'lexical']))
      expect(await requested.query(['lexical'])).toEqual([
        { ref: 'kb/requested.md', roomId: 'room-1', score: 1 },
      ])
    } finally {
      if (original === undefined) delete process.env[SAG2_FLAG]
      else process.env[SAG2_FLAG] = original
    }
  })
})
