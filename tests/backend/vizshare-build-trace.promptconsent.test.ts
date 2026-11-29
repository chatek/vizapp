import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PROMPT_EXCERPT_MAX, PROMPT_MAX, latestBuildTrace } from '../../electron/main/vizshare/build-trace'

const ENV = 'VIZMASTER_VIZSHOW_DIR'

let previousEnv: string | undefined
let root: string | null = null

async function withRoot(builds: Array<{ dir: string; record: Record<string, unknown> }>): Promise<void> {
  previousEnv = process.env[ENV]
  root = await mkdtemp(join(tmpdir(), 'vizshare-trace-'))
  process.env[ENV] = root
  for (const { dir, record } of builds) {
    await mkdir(join(root, dir), { recursive: true })
    await writeFile(join(root, dir, 'BUILD.json'), `${JSON.stringify(record)}\n`, 'utf8')
  }
}

afterEach(async () => {
  if (previousEnv === undefined) delete process.env[ENV]
  else process.env[ENV] = previousEnv
  if (root !== null) await rm(root, { recursive: true, force: true })
  root = null
})

function buildRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '20260101T000000Z-unit-circle-ab12',
    prompt: 'Show me the unit circle',
    createdAt: '2026-01-01T00:00:00.000Z',
    toolsUsed: ['renderUnitCircleTutorial', 'buildVizShow'],
    lesson: 'src/lessons/unit-circle.tsx',
    entry: 'index.html',
    status: 'done',
    ...overrides,
  }
}

describe('latestBuildTrace prompt carry', () => {
  it('joins on the lesson stem and returns the latest done build with the verbatim prompt', async () => {
    await withRoot([
      { dir: '20260101T000000Z-unit-circle-ab12', record: buildRecord() },
      {
        dir: '20260102T000000Z-unit-circle-cd34',
        record: buildRecord({
          id: '20260102T000000Z-unit-circle-cd34',
          createdAt: '2026-01-02T00:00:00.000Z',
          prompt: 'Rebuild the unit circle with a wave trace',
        }),
      },
      // Different lesson: never a candidate for the unit-circle join.
      {
        dir: '20260103T000000Z-quadratic-ef56',
        record: buildRecord({
          id: '20260103T000000Z-quadratic-ef56',
          createdAt: '2026-01-03T00:00:00.000Z',
          lesson: 'src/lessons/quadratic-functions.tsx',
        }),
      },
    ])

    const trace = await latestBuildTrace('unit-circle')
    expect(trace).toEqual({
      buildId: '20260102T000000Z-unit-circle-cd34',
      promptExcerpt: 'Rebuild the unit circle with a wave trace',
      prompt: 'Rebuild the unit circle with a wave trace',
      toolsUsed: ['renderUnitCircleTutorial', 'buildVizShow'],
    })
  })

  it('truncates the prompt to the record schema cap', async () => {
    await withRoot([
      {
        dir: '20260101T000000Z-long-prompt-ab12',
        record: buildRecord({
          id: '20260101T000000Z-long-prompt-ab12',
          prompt: 'x'.repeat(5000),
          lesson: 'src/lessons/unit-circle.tsx',
        }),
      },
    ])

    const trace = await latestBuildTrace('unit-circle')
    expect(trace?.promptExcerpt.length).toBe(PROMPT_EXCERPT_MAX)
    expect(trace?.prompt).toBe('x'.repeat(PROMPT_MAX))
  })
})
