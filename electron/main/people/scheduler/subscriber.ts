/**
 * S5 room-line subscriber — turns KB announcements into local index entries.
 *
 * A line is a KB announcement only when it carries both the sha256 and ref
 * tags. The artifact is read through an injected reader, its sha256 is
 * recomputed, and the entry is indexed only when the digests agree. Every
 * failure is counted and swallowed: this never throws at the room loop.
 */

import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { KB_TAGS, type KbIndexEntry } from './contract'
import { tokenize, type KbIndex } from './index'

export interface RoomLine {
  roomId: string
  text: string
  tags?: Record<string, string>
}

export type KbIndexSource = Pick<KbIndex, 'add'>

export interface KbSubscriberOptions {
  homeDir: string
  index: KbIndexSource
  readArtifact(ref: string, sha256: string): Uint8Array | null | Promise<Uint8Array | null>
  now?: () => Date
}

export interface KbSubscriberStats {
  indexed: number
  failed: number
  lastMs: number
}

export type KbSubscriberResult = 'indexed' | 'ignored' | 'failed'

export interface KbSubscriber {
  onRoomLine(line: RoomLine): Promise<KbSubscriberResult>
  stats(): KbSubscriberStats
}

const SHA256_HEX = /^[a-f0-9]{64}$/i

export function createKbSubscriber(options: KbSubscriberOptions): KbSubscriber {
  const { index, readArtifact } = options
  const now = options.now ?? (() => new Date())
  let indexed = 0
  let failed = 0
  let lastMs = 0

  const onRoomLine = async (line: RoomLine): Promise<KbSubscriberResult> => {
    const started = performance.now()
    const done = (result: KbSubscriberResult): KbSubscriberResult => {
      lastMs = performance.now() - started
      if (result === 'indexed') indexed += 1
      else if (result === 'failed') failed += 1
      return result
    }

    try {
      const tags = line.tags
      const announcedSha = tags?.[KB_TAGS.sha256]
      const ref = tags?.[KB_TAGS.ref]

      if (announcedSha === undefined && ref === undefined) return done('ignored')
      if (
        typeof announcedSha !== 'string' ||
        typeof ref !== 'string' ||
        ref.trim() === '' ||
        !SHA256_HEX.test(announcedSha)
      ) {
        return done('failed')
      }

      const bytes = await readArtifact(ref, announcedSha)
      if (!bytes) return done('failed')

      const digest = createHash('sha256').update(bytes).digest('hex')
      if (digest !== announcedSha.toLowerCase()) return done('failed')

      const entry: KbIndexEntry = {
        at: now().toISOString(),
        roomId: line.roomId,
        ref,
        sha256: digest,
        bytes: bytes.length,
        terms: tokenize(line.text),
      }
      await index.add(entry)
      return done('indexed')
    } catch {
      return done('failed')
    }
  }

  return {
    onRoomLine,
    stats: () => ({ indexed, failed, lastMs }),
  }
}
