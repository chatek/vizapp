/**
 * S5 local knowledge-base index — the deterministic, dependency-free fallback
 * behind the scheduler. Documents live in an append-only JSONL log under the
 * member profile; querying is a plain lexical read. No model runs anywhere in
 * this module.
 *
 * SAG2 (`@zleap-ai/sag`) is an adapter TARGET, not a dependency: when the flag
 * is the literal `1` we record that the target was requested and keep using
 * this lexical index. Nothing is imported or invoked for it.
 */

import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  KB_INDEX_CAPS,
  SAG2_FLAG,
  SCHEDULER_STATE,
  type KbIndexEntry,
} from './contract'

export interface KbIndexHit {
  ref: string
  roomId: string
  score: number
}

export interface KbIndex {
  add(entry: KbIndexEntry): Promise<void>
  query(terms: string[], limit?: number): Promise<KbIndexHit[]>
  documents(): Promise<number>
  lastIndexedAt(): Promise<string | undefined>
  close(): void
}

export interface KbIndexOptions {
  homeDir: string
  now?: () => Date
  /** Test seam only; production callers use KB_INDEX_CAPS. */
  caps?: { maxTermsPerDoc: number; maxDocuments: number }
}

const TERM_PATTERN = /[a-z0-9_]{2,}/g
const DEFAULT_QUERY_LIMIT = 20

/** Lowercase `[a-z0-9_]{2,}` runs, first `maxTerms` unique terms in order. */
export function tokenize(
  text: string,
  maxTerms: number = KB_INDEX_CAPS.maxTermsPerDoc,
): string[] {
  const terms: string[] = []
  if (maxTerms <= 0 || !text) return terms
  const seen = new Set<string>()
  const lower = text.toLowerCase()
  TERM_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while (true) {
    match = TERM_PATTERN.exec(lower)
    if (match === null) break
    const term = match[0]
    if (seen.has(term)) continue
    seen.add(term)
    terms.push(term)
    if (terms.length >= maxTerms) break
  }
  return terms
}

let sag2Record: { sag2: 'target' } | undefined

/** SAG2 is requested only by the literal value `1`. */
export function isSag2Requested(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env[SAG2_FLAG] === '1'
}

/** Diagnostic accessor: present only once a caller requested SAG2. */
export function sag2Diagnostic(): { sag2: 'target' } | undefined {
  return sag2Record
}

function dedupeBounded(terms: readonly string[], maxTerms: number): string[] {
  const out: string[] = []
  if (maxTerms <= 0) return out
  const seen = new Set<string>()
  for (const raw of terms) {
    if (typeof raw !== 'string' || raw.length < 2) continue
    if (seen.has(raw)) continue
    seen.add(raw)
    out.push(raw)
    if (out.length >= maxTerms) break
  }
  return out
}

function isIndexEntry(value: unknown): value is KbIndexEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Record<string, unknown>
  return (
    typeof entry.at === 'string' &&
    typeof entry.roomId === 'string' &&
    typeof entry.ref === 'string' &&
    typeof entry.sha256 === 'string' &&
    typeof entry.bytes === 'number' &&
    Array.isArray(entry.terms) &&
    entry.terms.every((term) => typeof term === 'string')
  )
}

export async function openKbIndex(options: KbIndexOptions): Promise<KbIndex> {
  const { homeDir } = options
  const caps = options.caps ?? KB_INDEX_CAPS
  const maxTerms = Math.max(0, caps.maxTermsPerDoc)
  const maxDocuments = Math.max(1, caps.maxDocuments)
  const path = join(homeDir, SCHEDULER_STATE.index)

  if (isSag2Requested()) sag2Record = { sag2: 'target' }

  await fs.mkdir(dirname(path), { recursive: true })

  let docs: KbIndexEntry[] = []
  let inverted = new Map<string, Set<number>>()
  let closed = false
  let queue: Promise<void> = Promise.resolve()

  const indexDocument = (position: number, entry: KbIndexEntry): void => {
    for (const term of entry.terms) {
      let hits = inverted.get(term)
      if (!hits) {
        hits = new Set<number>()
        inverted.set(term, hits)
      }
      hits.add(position)
    }
  }

  const rebuild = (): void => {
    inverted = new Map<string, Set<number>>()
    for (let position = 0; position < docs.length; position += 1) {
      indexDocument(position, docs[position])
    }
  }

  const rewrite = async (): Promise<void> => {
    const body = docs.map((entry) => JSON.stringify(entry)).join('\n')
    const temp = `${path}.tmp-${process.pid}-${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2)}`
    await fs.writeFile(temp, body ? `${body}\n` : '', { encoding: 'utf8', mode: 0o600 })
    await fs.rename(temp, path)
  }

  let loaded = ''
  try {
    loaded = await fs.readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  for (const line of loaded.split('\n')) {
    if (!line.trim()) continue
    try {
      const parsed: unknown = JSON.parse(line)
      if (!isIndexEntry(parsed)) continue
      docs.push({ ...parsed, terms: dedupeBounded(parsed.terms, maxTerms) })
    } catch {
      // A torn line is ignored; the log stays usable and the next add rewrites on cap.
    }
  }
  if (docs.length > maxDocuments) {
    docs = docs.slice(docs.length - maxDocuments)
    await rewrite()
  }
  rebuild()

  const addOne = async (entry: KbIndexEntry): Promise<void> => {
    if (closed) throw new Error('kb index is closed')
    const normalized: KbIndexEntry = {
      at: entry.at,
      roomId: entry.roomId,
      ref: entry.ref,
      sha256: entry.sha256,
      bytes: entry.bytes,
      terms: dedupeBounded(entry.terms, maxTerms),
    }
    await fs.appendFile(path, `${JSON.stringify(normalized)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    })
    docs.push(normalized)
    indexDocument(docs.length - 1, normalized)
    if (docs.length > maxDocuments) {
      docs = docs.slice(docs.length - maxDocuments)
      rebuild()
      await rewrite()
    }
  }

  return {
    add(entry: KbIndexEntry): Promise<void> {
      if (closed) return Promise.reject(new Error('kb index is closed'))
      const task = queue.then(() => addOne(entry))
      queue = task.catch(() => undefined)
      return task
    },
    async query(terms: string[], limit = DEFAULT_QUERY_LIMIT): Promise<KbIndexHit[]> {
      const wanted = tokenize(terms.join(' '), maxTerms)
      if (wanted.length === 0 || docs.length === 0) return []
      const scores = new Map<number, number>()
      for (const term of wanted) {
        const hits = inverted.get(term)
        if (!hits) continue
        for (const position of hits) {
          scores.set(position, (scores.get(position) ?? 0) + 1)
        }
      }
      const bounded = Math.max(0, limit)
      return [...scores.entries()]
        .sort((left, right) => right[1] - left[1] || right[0] - left[0])
        .slice(0, bounded)
        .map(([position, score]) => ({
          ref: docs[position].ref,
          roomId: docs[position].roomId,
          score,
        }))
    },
    async documents(): Promise<number> {
      return docs.length
    },
    async lastIndexedAt(): Promise<string | undefined> {
      return docs.length > 0 ? docs[docs.length - 1].at : undefined
    },
    close(): void {
      closed = true
    },
  }
}
