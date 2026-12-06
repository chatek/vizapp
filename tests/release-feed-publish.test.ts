import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { aws, copyArtefact, digestOf, parseArgs, runPublish, uploadFeed } from '../scripts/release/publish-feed.mjs'

const OPTS = {
  version: '1.1.22',
  publicBase: 'https://assets.vizmaster.app',
  bucket: 'vizmaster',
  endpoint: 'acct.r2.cloudflarestorage.com',
  mac: ['arm.zip', 'x64.zip'],
  winExe: 'win.exe',
  releasePrefix: 'releases',
  feedPrefix: 'vizmaster-desktop',
}

async function serve(body: Buffer | string, status = 200): Promise<{ url: string; close: () => Promise<void>; requests: string[] }> {
  const requests: string[] = []
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    requests.push(req.url ?? '')
    res.writeHead(status, { 'content-type': 'application/octet-stream' })
    res.end(typeof body === 'string' ? body.replace('%URL%', req.url ?? '') : body)
  })
  // lib target predates es2024, so the executor form is required here
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return { url, requests, close: () => new Promise<void>((r) => server.close(() => r())) }
}

describe('parseArgs', () => {
  it('parses mac zips, prefixes and required keys', () => {
    const o = parseArgs([
      '--version', '1.1.22',
      '--public-base', 'https://assets.vizmaster.app/',
      '--bucket', 'vizmaster',
      '--endpoint', 'acct.r2.cloudflarestorage.com',
      '--mac-zip', 'arm.zip',
      '--mac-zip', 'x64.zip',
      '--win-exe', 'win.exe',
      '--release-prefix', 'rel',
      '--feed-prefix', 'vizmaster-desktop',
    ])
    expect(o.mac).toEqual(['arm.zip', 'x64.zip'])
    expect(o.publicBase).toBe('https://assets.vizmaster.app')
    expect(o.releasePrefix).toBe('rel')
    expect(o.feedPrefix).toBe('vizmaster-desktop')
  })

  it('applies the defaults and refuses missing required values', () => {
    const o = parseArgs(['--version', '1', '--public-base', 'b', '--bucket', 'c', '--endpoint', 'd', '--mac-zip', 'a'])
    expect(o.releasePrefix).toBe('releases')
    expect(o.feedPrefix).toBe('vizmaster-desktop')
    expect(() => parseArgs(['--version', '1'])).toThrow(/--publicBase is required/)
    expect(() => parseArgs(['--public-base', 'b'])).toThrow(/--version is required/)
    expect(() => parseArgs(['--version', '1', '--public-base', 'b', '--bucket', 'c', '--endpoint', 'd'])).toThrow(/at least one --mac-zip/)
    expect(() => parseArgs(['--wat'])).toThrow(/unknown argument/)
  })

  it('refuses a flag at the end of argv with no value', () => {
    expect(() => parseArgs(['--version'])).toThrow(/--version needs a value/)
    expect(() => parseArgs(['--version', '1', '--public-base', 'b', '--bucket', 'c', '--endpoint', 'd', '--mac-zip', 'a', '--win-exe'])).toThrow(/--win-exe needs a value/)
  })
})

describe('digestOf', () => {
  const payload = Buffer.from('electra-1.1.22-payload')
  let s: Awaited<ReturnType<typeof serve>>
  beforeEach(async () => { s = await serve(payload) })
  afterEach(async () => { await s.close() })

  it('streams the url and returns the sha512 (base64) + size users download', async () => {
    const expected = createHash('sha512').update(payload).digest('base64')
    const d = await digestOf(s.url)
    expect(d.size).toBe(payload.length)
    expect(d.sha512).toBe(expected)
  })

  it('throws on a non-ok response', async () => {
    const bad = await serve('nope', 404)
    await expect(digestOf(bad.url)).rejects.toThrow(/-> 404/)
    await bad.close()
  })

  it('hashes the streamed chunks with an injected fetch — chunked digest equals the whole-file digest', async () => {
    const chunks = [Buffer.from('electra-'), Buffer.from('1.1.22-'), Buffer.from('payload')]
    const fetchImpl = (async (): Promise<{ ok: boolean; status: number; body: NodeJS.ReadableStream }> => ({
      ok: true,
      status: 200,
      body: Readable.from(chunks),
    })) as unknown as typeof fetch
    const d = await digestOf('https://artefacts.invalid/x.zip', fetchImpl)
    expect(d.sha512).toBe(createHash('sha512').update(Buffer.concat(chunks)).digest('base64'))
    expect(d.size).toBe(Buffer.concat(chunks).byteLength)
  })
})

describe('aws wrapper', () => {
  it('appends the endpoint and surfaces stderr on failure', () => {
    const calls: Array<[string, string[]]> = []
    const runner = (cmd: string, argv: string[]): { status: number | null; stderr: string } => { calls.push([cmd, argv]) ; return { status: 1, stderr: 'AccessDenied' } }
    expect(() => aws(OPTS, ['s3api', 'copy-object', '--bucket', 'b'], runner)).toThrow(/AccessDenied/)
    expect(calls[0][1][0]).toBe('s3api')
    expect(calls[0][1].at(-1)).toBe(`https://${OPTS.endpoint}`)
  })

  it('passes the command argv plus the endpoint-url and utf8 encoding on success', () => {
    const calls: Array<{ cmd: string; argv: string[]; options: unknown }> = []
    aws(OPTS, ['s3api', 'put-object', '--bucket', OPTS.bucket], (cmd, argv, options) => {
      calls.push({ cmd, argv, options })
      return { status: 0, stdout: '', stderr: '' }
    })
    expect(calls).toHaveLength(1)
    expect(calls[0].cmd).toBe('aws')
    expect(calls[0].argv.slice(0, 3)).toEqual(['s3api', 'put-object', '--bucket'])
    expect(calls[0].options).toEqual({ encoding: 'utf8' })
    expect(calls[0].argv.at(-1)).toBe(`https://${OPTS.endpoint}`)
  })

  it('copyArtefact copies <releasePrefix>/<name> to <feedPrefix>/<name> without re-upload', () => {
    const calls: string[][] = []
    copyArtefact(OPTS, 'arm.zip', (_cmd: string, argv: string[]) => { calls.push(argv); return { status: 0, stdout: '', stderr: '' } })
    const argv = calls[0]
    expect(argv[0]).toBe('s3api')
    expect(argv[1]).toBe('copy-object')
    expect(argv[argv.indexOf('--bucket') + 1]).toBe(OPTS.bucket)
    expect(argv[argv.indexOf('--copy-source') + 1]).toBe(`${OPTS.bucket}/${OPTS.releasePrefix}/arm.zip`)
    expect(argv[argv.indexOf('--key') + 1]).toBe(`${OPTS.feedPrefix}/arm.zip`)
    expect(argv[argv.indexOf('--metadata-directive') + 1]).toBe('COPY')
  })
})

describe('uploadFeed', () => {
  const body = "version: 1.1.22\nfiles:\n  - url: arm.zip\n"

  // uploadFeed's runner parameter is inferred from spawnSync's overloaded signature; the
  // declared SyncRunner shape (JSDoc typedef) is what the function actually consumes.
  type FeedRunner = (command: string, args: string[], options?: { encoding?: string }) => { status: number | null; stdout?: string; stderr?: string }
  const asRunner = (runner: FeedRunner) => runner as unknown as Parameters<typeof uploadFeed>[3]

  function fakeTemp(dir: string, cleanups: string[]) {
    return () => ({ dir, cleanup: () => { cleanups.push(dir) } })
  }

  it('writes the body into the temp dir and uploads it with no-cache yaml headers, then cleans up', () => {
    const dir = mkdtempSync(join(tmpdir(), 'feeds.test.'))
    const cleanups: string[] = []
    const calls: string[][] = []
    try {
      uploadFeed(OPTS, 'latest-mac.yml', body, asRunner((_cmd, argv) => { calls.push([...argv]); return { status: 0, stdout: '', stderr: '' } }), fakeTemp(dir, cleanups))
      const argv = calls[0]
      const path = argv[argv.indexOf('--body') + 1]
      expect(path).toBe(join(dir, 'latest-mac.yml'))
      expect(readFileSync(path, 'utf8')).toBe(body)
      expect(argv[argv.indexOf('--bucket') + 1]).toBe(OPTS.bucket)
      expect(argv[argv.indexOf('--key') + 1]).toBe(`${OPTS.feedPrefix}/latest-mac.yml`)
      expect(argv[argv.indexOf('--content-type') + 1]).toBe('text/yaml')
      expect(argv[argv.indexOf('--cache-control') + 1]).toBe('no-cache')
      expect(argv.at(-1)).toBe(`https://${OPTS.endpoint}`)
      expect(cleanups).toEqual([dir])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('cleans up the temp dir even when the upload fails', () => {
    const dir = mkdtempSync(join(tmpdir(), 'feeds.test.'))
    const cleanups: string[] = []
    try {
      expect(() => uploadFeed(OPTS, 'latest.yml', body, asRunner(() => ({ status: 1, stderr: 'NoSuchBucket' })), fakeTemp(dir, cleanups))).toThrow(/NoSuchBucket/)
      expect(cleanups).toEqual([dir])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('runPublish', () => {
  const payload = Buffer.from('1.1.22-body')
  const sha512 = createHash('sha512').update(payload).digest('base64')

  async function fixtureServer(): Promise<{ base: string; requests: string[]; close: () => Promise<void> }> {
    const requests: string[] = []
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const u = req.url ?? ''
      requests.push(u)
      if (u.includes('latest')) {
        const name = u.includes('latest-mac') ? 'latest-mac.yml' : 'latest.yml'
        res.writeHead(200, { 'content-type': 'text/yaml' })
        res.end(`version: 1.1.22\nfiles:\npath: x\nfeed: ${name}\n`)
        return
      }
      res.writeHead(200, { 'content-type': 'application/octet-stream' })
      res.end(payload)
    })
    // lib target predates es2024, so the executor form is required here
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    return { base, requests, close: () => new Promise<void>((r) => server.close(() => r())) }
  }

  it('copies artefacts, writes both feeds and verifies the served version', async () => {
    const fixture = await fixtureServer()
    const calls: string[][] = []
    const runner = (_cmd: string, argv: string[]): { status: number | null; stdout: string; stderr: string } => { calls.push(argv) ; return { status: 0, stdout: '', stderr: '' } }
    const uploadedBodies: Record<string, string> = {}
    const tempFactory = () => {
      let n = 0
      return { dir: '/tmp/feed-fake', cleanup: () => {}, get name() { n += 1; return `f${n}` } }
    }
    try {
      const result = await runPublish([
        '--version', '1.1.22',
        '--public-base', fixture.base,
        '--bucket', OPTS.bucket,
        '--endpoint', OPTS.endpoint,
        '--mac-zip', 'arm.zip',
        '--win-exe', 'win.exe',
      ], {
        runner,
        tempFactory,
        digestOf: async (u: string) => ({ sha512, size: payload.length }),
        fetchImpl: async (u: string) => ({ ok: true, status: 200, text: async () => `version: 1.1.22\nfeed=${u}` }),
      })
      expect(result.feeds).toEqual(['latest-mac.yml', 'latest.yml'])
      const copies = calls.filter((a) => a[0] === 's3api' && a[1] === 'copy-object')
      const puts = calls.filter((a) => a[0] === 's3api' && a[1] === 'put-object')
      expect(copies.length).toBe(2) // arm zip + win exe
      expect(puts.length).toBe(2) // latest-mac.yml + latest.yml
      const bodyKey = puts.map((a) => a[a.indexOf('--key') + 1]).join(' ')
      expect(bodyKey).toContain('vizmaster-desktop/latest-mac.yml')
      expect(bodyKey).toContain('vizmaster-desktop/latest.yml')
      expect(result.macFiles.map((f) => f.url)).toEqual(['arm.zip'])
      expect(result.winFile?.url).toBe('win.exe')
    } finally {
      await fixture.close()
    }
  })

  it('publishes a mac-only feed without touching latest.yml', async () => {
    const fixture = await fixtureServer()
    const calls: string[][] = []
    const uploadedBodies: string[] = []
    try {
      const result = await runPublish([
        '--version', '1.1.24',
        '--public-base', fixture.base,
        '--bucket', OPTS.bucket,
        '--endpoint', OPTS.endpoint,
        '--mac-zip', 'arm.zip',
        '--mac-zip', 'x64.zip',
      ], {
        runner: (_cmd: string, argv: string[]): { status: number | null; stdout: string; stderr: string } => { calls.push(argv); return { status: 0, stdout: '', stderr: '' } },
        tempFactory: () => ({ dir: '/tmp/feed-fake', cleanup: () => {} }),
        digestOf: async (): Promise<{ sha512: string; size: number }> => ({ sha512, size: payload.length }),
        fetchImpl: async (u: string): Promise<{ ok: boolean; status: number; text: () => Promise<string> }> => {
          uploadedBodies.push(u)
          return { ok: true, status: 200, text: async () => 'version: 1.1.24\n' }
        },
      })
      expect(result.feeds).toEqual(['latest-mac.yml'])
      expect(result.winFile).toBeUndefined()
      expect(calls.filter((a) => a[1] === 'copy-object')).toHaveLength(2)
      expect(calls.filter((a) => a[1] === 'put-object')).toHaveLength(1)
      expect(calls.map((a) => a[a.indexOf('--key') + 1]).join(' ')).toContain('vizmaster-desktop/latest-mac.yml')
      expect(uploadedBodies.every((u) => u.includes('latest-mac.yml'))).toBe(true)
    } finally {
      await fixture.close()
    }
  })

  it('fails loudly when the served feed does not carry the released version', async () => {
    const fixture = await serve('version: 1.1.19\n')
    const runner = (): { status: number | null; stdout: string; stderr: string } => ({ status: 0, stdout: '', stderr: '' })
    try {
      await expect(runPublish([
        '--version', '1.1.22',
        '--public-base', fixture.url,
        '--bucket', 'b',
        '--endpoint', 'e',
        '--mac-zip', 'arm.zip',
        '--win-exe', 'win.exe',
      ], {
        runner,
        digestOf: async (): Promise<{ sha512: string; size: number }> => ({ sha512: 'x', size: 1 }),
        fetchImpl: async (u: string): Promise<{ ok: boolean; status: number; text: () => Promise<string> }> => ({ ok: true, status: 200, text: async () => `served ${u}` }),
        tempFactory: () => ({ dir: '/tmp/feed-fake', cleanup: () => {} }),
      })).rejects.toThrow(/not served correctly/)
    } finally {
      await fixture.close()
    }
  })

  it('falls back to the built-in digestOf and fetch when deps omit them', async () => {
    const fixture = await fixtureServer()
    const calls: string[][] = []
    try {
      const result = await runPublish([
        '--version', '1.1.22',
        '--public-base', fixture.base,
        '--bucket', OPTS.bucket,
        '--endpoint', OPTS.endpoint,
        '--mac-zip', 'arm.zip',
        '--win-exe', 'win.exe',
      ], {
        runner: (_cmd: string, argv: string[]): { status: number | null; stdout: string; stderr: string } => { calls.push(argv); return { status: 0, stdout: '', stderr: '' } },
      })
      expect(result.feeds).toEqual(['latest-mac.yml', 'latest.yml'])
      expect(result.macFiles).toEqual([{ url: 'arm.zip', sha512, size: payload.length }])
      expect(result.winFile).toEqual({ url: 'win.exe', sha512, size: payload.length })
      expect(calls.filter((a) => a[1] === 'copy-object')).toHaveLength(2)
    } finally {
      await fixture.close()
    }
  })
})

// Kept last: vi.resetModules() invalidates every module loaded so far.
describe('CLI wrapper', () => {
  it('reports the failure on stderr and exits 1 when the publish run rejects', async () => {
    const modulePath = fileURLToPath(new URL('../scripts/release/publish-feed.mjs', import.meta.url))
    const realArgv = process.argv
    const realExit = process.exit
    const logged: string[] = []
    const errorSpy = vi.spyOn(console, 'error').mockImplementation((m: unknown) => { logged.push(String(m)) })
    let exitCode: number | undefined
    process.exit = ((code?: number) => { exitCode = code; return undefined as never }) as typeof process.exit
    process.argv = [realArgv[0] ?? 'node', modulePath]
    try {
      vi.resetModules()
      // Dynamic import is the point of this test: the module-execute CLI guard below only runs on
      // module evaluation, and the static import at the top of this file has already consumed it.
      // This exercises the module-loading boundary itself, which no static import can re-trigger.
      await import('../scripts/release/publish-feed.mjs')
    } finally {
      process.argv = realArgv
      process.exit = realExit
      errorSpy.mockRestore()
    }
    // empty argv -> parseArgs rejects before any artefact copy, the wrapper logs and exits 1
    expect(exitCode).toBe(1)
    expect(logged.join('\n')).toMatch(/--version is required/)
  })
})