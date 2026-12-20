import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_VIZSHOW_PORT,
  VizshowService,
  isBuildId,
  mimeTypeFor,
  parseBuildManifest,
  vizshowRoot,
} from '../../electron/main/vizshow-service'

const dirs: string[] = []
function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vclaw-vizshow-'))
  dirs.push(dir)
  return dir
}

function writeBuild(root: string, id: string, manifest: Record<string, unknown>, files: Record<string, string> = {}): string {
  const directory = join(root, id)
  mkdirSync(join(directory, 'assets'), { recursive: true })
  writeFileSync(join(directory, 'BUILD.json'), JSON.stringify(manifest))
  writeFileSync(join(directory, 'index.html'), '<!doctype html><title>show</title>')
  for (const [name, contents] of Object.entries(files)) writeFileSync(join(directory, name), contents)
  return directory
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('build manifests', () => {
  it('accepts only ids that are safe directory names', () => {
    for (const id of ['2026-11-07T12-04-31-quadratic-9f2c', 'a', 'build_1.2']) expect(isBuildId(id), id).toBe(true)
    for (const id of ['', '..', '../escape', 'a/b', '.hidden', 'x'.repeat(129), 'id with space']) expect(isBuildId(id), id).toBe(false)
  })

  it('reads the manifest fields it can prove and drops the rest', () => {
    expect(parseBuildManifest({ id: 'b1', status: 'Done', prompt: '  solve it  ', createdAt: '2026-11-07T00:00:00Z' }, 'b1')).toEqual({
      id: 'b1', status: 'done', entry: 'index.html', prompt: 'solve it', createdAt: '2026-11-07T00:00:00Z',
    })
    expect(parseBuildManifest({ status: 'done', entry: 'app/index.html' }, 'fallback')).toEqual({ id: 'fallback', status: 'done', entry: 'app/index.html' })
    expect(parseBuildManifest({ status: 'done', id: '../escape' }, 'dir-name')).toEqual({ id: 'dir-name', status: 'done', entry: 'index.html' })
    expect(parseBuildManifest({ id: 'b1' }, 'b1')).toBeNull()
    expect(parseBuildManifest([], 'b1')).toBeNull()
    expect(parseBuildManifest('done', 'b1')).toBeNull()
  })

  it('maps the extensions a build actually ships', () => {
    expect(mimeTypeFor('index.html')).toContain('text/html')
    expect(mimeTypeFor('assets/app.js')).toContain('text/javascript')
    expect(mimeTypeFor('assets/app.css')).toContain('text/css')
    expect(mimeTypeFor('data/scene.glb')).toBe('model/gltf-binary')
    expect(mimeTypeFor('fonts/x.woff2')).toBe('font/woff2')
    expect(mimeTypeFor('weird.bin')).toBe('application/octet-stream')
  })

  it('resolves the output root from the shared layout, overridable by env', () => {
    expect(vizshowRoot({ VIZMASTER_HOME: '/tmp/vm' })).toBe('/tmp/vm/vizshow')
    expect(vizshowRoot({ VIZMASTER_VIZSHOW_DIR: '/tmp/shows' })).toBe('/tmp/shows')
  })
})

describe('build watch', () => {
  it('offers only finished builds and reports the newest one', () => {
    const root = tempRoot()
    writeBuild(root, 'a-older', { id: 'a-older', status: 'done', createdAt: '2026-11-07T00:00:00Z' })
    writeBuild(root, 'b-newer', { id: 'b-newer', status: 'done', createdAt: '2026-11-07T01:00:00Z' })
    writeBuild(root, 'c-pending', { id: 'c-pending', status: 'running', createdAt: '2026-11-07T02:00:00Z' })
    mkdirSync(join(root, 'd-no-manifest'), { recursive: true })

    const service = new VizshowService({ root })
    service.start()
    try {
      expect(service.snapshot()).toEqual({ latest: expect.objectContaining({ id: 'b-newer' }), builds: expect.arrayContaining([expect.objectContaining({ id: 'a-older' }), expect.objectContaining({ id: 'b-newer' })]), trash: [], port: null, baseUrl: null })
      expect(service.builds.map((build) => build.id).sort()).toEqual(['a-older', 'b-newer'])
    } finally { void service.stop() }
  })

  it('announces a new build to listeners exactly once per change', () => {
    const root = tempRoot()
    writeBuild(root, 'first', { id: 'first', status: 'done', createdAt: '2026-11-07T00:00:00Z' })
    const seen: Array<string | null> = []
    const service = new VizshowService({ root })
    service.onChanged((snapshot) => seen.push(snapshot.latest?.id ?? null))
    service.start()
    try {
      expect(seen).toEqual(['first'])
    } finally { void service.stop() }
  })
})

describe('loopback server', () => {
  it('binds lazily on the first URL request and serves the build', async () => {
    const root = tempRoot()
    writeBuild(root, 'show-1', { id: 'show-1', status: 'done' }, { 'assets/app.js': 'console.log(1)' })
    const service = new VizshowService({ root, port: 0 })

    expect(service.port).toBeNull()
    const resolved = await service.urlFor()
    expect(resolved.ok).toBe(true)
    if (!resolved.ok) return
    expect(resolved.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/show-1\/$/)

    const shell = await fetch(resolved.url)
    expect(shell.status).toBe(200)
    expect(shell.headers.get('content-type')).toContain('text/html')
    const shellHtml = await shell.text()
    // The show is framed at its RAW entry path, so `base: './'` assets keep resolving.
    expect(shellHtml).toContain('src="/show-1/index.html"')
    expect(shellHtml).toContain('class="nav-topbar"')

    const scene = await fetch(`${resolved.url}index.html`)
    expect(scene.status).toBe(200)
    expect(scene.headers.get('content-security-policy')).toContain("frame-ancestors 'self'")
    expect(await scene.text()).toContain('<title>show</title>')

    const asset = await fetch(`${resolved.url}assets/app.js`)
    expect(asset.headers.get('content-type')).toContain('text/javascript')

    const head = await fetch(`${resolved.url}assets/app.js`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    await service.stop()
  })

  it('refuses traversal, encoded traversal and symlinks out of the root', async () => {
    const root = tempRoot()
    writeBuild(root, 'show-1', { id: 'show-1', status: 'done' })
    const secret = join(tempRoot(), 'secret.txt')
    writeFileSync(secret, 'TOP-SECRET')
    symlinkSync(secret, join(root, 'show-1', 'leak.txt'))

    const service = new VizshowService({ root, port: 0 })
    const resolved = await service.urlFor('show-1')
    if (!resolved.ok) throw new Error(resolved.error)
    const base = resolved.url.replace(/show-1\/$/, '')

    for (const path of ['../secret.txt', 'show-1/%2e%2e/%2e%2e/secret.txt', 'show-1/../../../etc/passwd', 'show-1/leak.txt']) {
      const response = await fetch(`${base}${path}`)
      const body = await response.text()
      expect(response.status, path).toBeGreaterThanOrEqual(400)
      expect(body, path).not.toContain('TOP-SECRET')
      expect(body, path).not.toContain('root:')
    }

    const post = await fetch(resolved.url, { method: 'POST' })
    expect(post.status).toBe(405)
    await service.stop()
  })

  it('answers unknown builds and unknown ids without inventing a URL', async () => {
    const root = tempRoot()
    const service = new VizshowService({ root, port: 0 })
    await expect(service.urlFor()).resolves.toEqual({ ok: false, error: 'no_build' })
    await expect(service.urlFor('missing')).resolves.toEqual({ ok: false, error: 'unknown_build' })
    await service.stop()
  })

  it('falls back to an ephemeral port when the preferred one is held', async () => {
    const root = tempRoot()
    writeBuild(root, 'show-1', { id: 'show-1', status: 'done' })
    const squatter = new VizshowService({ root, port: DEFAULT_VIZSHOW_PORT })
    const squatterUrl = await squatter.urlFor('show-1')
    if (!squatterUrl.ok) throw new Error('squatter failed to bind')

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const service = new VizshowService({ root, port: DEFAULT_VIZSHOW_PORT })
    const resolved = await service.urlFor('show-1')
    expect(resolved.ok).toBe(true)
    if (resolved.ok) expect(resolved.url).not.toBe(squatterUrl.url)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('preferred port'))
    warn.mockRestore()

    await Promise.all([service.stop(), squatter.stop()])
  })
})

describe('hub page', () => {
  it('lists local builds and the hosted gallery in the shared shell', async () => {
    const root = tempRoot()
    writeBuild(root, 'older-show', { id: 'older-show', status: 'done', prompt: 'Older show', createdAt: '2026-11-01T00:00:00Z' })
    writeBuild(root, 'show-1', { id: 'show-1', status: 'done', prompt: 'Graph the parabola', createdAt: '2026-11-02T00:00:00Z' })
    const service = new VizshowService({ root, port: 0 })
    try {
      const resolved = await service.urlFor('show-1')
      if (!resolved.ok) throw new Error(resolved.error)
      const base = resolved.url.replace(/show-1\/$/, '')

      const response = await fetch(base)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toContain('text/html')
      const csp = response.headers.get('content-security-policy') ?? ''
      // The hub is a shell document now: same policy as a build scene.
      expect(csp).toContain("style-src 'self' 'unsafe-inline'")
      expect(csp).toContain("script-src 'self'")
      expect(csp).toContain("default-src 'none'")

      const html = await response.text()
      expect(html).toContain('<title>VizShows</title>')
      // The shared topbar/drawer chrome, not a standalone page.
      expect(html).toContain('class="nav-topbar"')
      expect(html).toContain('href="/_shell/shell.css"')
      expect(html).toContain('<a class="nav-item is-active" href="/" aria-current="page">')
      expect(html).toContain('href="/miniapps/"')
      expect(html).not.toContain('hub-tabs')
      // A segmented Local/Public switch, as links.
      expect(html).toContain('class="segmented-item is-active" href="#local"')
      expect(html).toContain('class="segmented-item" href="#public"')
      // A servable build is a card linking to its shell by id, with the prompt as its title.
      expect(html).toContain('class="card-grid"')
      expect(html).toContain('href="/show-1/"')
      expect(html).toContain('Graph the parabola')
      // Newest first.
      expect(html.indexOf('href="/show-1/"')).toBeLessThan(html.indexOf('href="/older-show/"'))
      // Public section points at the hosted catalogue.
      expect(html).toContain('href="https://vizmaster.app/play/"')
      expect(html).toContain('Open public gallery on vizmaster.app')

      const head = await fetch(base, { method: 'HEAD' })
      expect(head.status).toBe(200)
      expect(head.headers.get('content-type')).toContain('text/html')
      expect(await head.text()).toBe('')
    } finally {
      await service.stop()
    }
  })

  it('shows an empty state when nothing is servable', async () => {
    const root = tempRoot()
    const service = new VizshowService({ root, port: 0 })
    try {
      const status = await service.statusUrl()
      if (!status.ok) throw new Error(status.error)
      const base = status.url.replace(/__status\/?$/, '')
      const response = await fetch(base)
      expect(response.status).toBe(200)
      const html = await response.text()
      expect(html).toContain('No local VizShows yet')
      expect(html).toContain('href="https://vizmaster.app/play/"')
    } finally {
      await service.stop()
    }
  })
})

describe('mini app index', () => {
  const listings = [
    { name: 'viz-math', scope: 'bundled' as const, kind: 'math', title: 'Viz Math' },
    { name: 'deck-kit', scope: 'user' as const, kind: null, title: null },
  ]

  it('renders installed packages as shell cards and keeps a JSON variant', async () => {
    const root = tempRoot()
    const service = new VizshowService({ root, port: 0, miniApps: async () => listings })
    try {
      const status = await service.statusUrl()
      if (!status.ok) throw new Error(status.error)
      const base = status.url.replace(/__status\/?$/, '')

      const response = await fetch(`${base}miniapps/`)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toContain('text/html')
      expect(response.headers.get('content-security-policy')).toContain("script-src 'self'")
      const html = await response.text()
      expect(html).toContain('class="nav-topbar"')
      expect(html).toContain('<a class="nav-item is-active" href="/miniapps/" aria-current="page">')
      expect(html).toContain('class="card-grid"')
      expect(html).toContain('href="/miniapps/viz-math/"')
      expect(html).toContain('Viz Math')
      expect(html).toContain('class="chip">math<')
      // A package with no title or kind falls back to its name and scope.
      expect(html).toContain('href="/miniapps/deck-kit/"')
      expect(html).toContain('deck-kit')
      expect(html).toContain('class="chip">user<')

      const json = await fetch(`${base}miniapps.json`)
      expect(json.status).toBe(200)
      expect(json.headers.get('content-type')).toContain('application/json')
      expect(await json.json()).toEqual({ miniapps: listings })

      // Existing routes keep their shapes: the bare name redirects and the slash
      // route still redirects to the package directory.
      const redirect = await fetch(`${base}miniapps`, { redirect: 'manual' })
      expect(redirect.status).toBe(301)
      expect(redirect.headers.get('location')).toBe('/miniapps/')
      const packageRedirect = await fetch(`${base}miniapps/viz-math`, { redirect: 'manual' })
      expect(packageRedirect.status).toBe(301)
      expect(packageRedirect.headers.get('location')).toBe('/miniapps/viz-math/')

      const head = await fetch(`${base}miniapps/`, { method: 'HEAD' })
      expect(head.status).toBe(200)
      expect(await head.text()).toBe('')
    } finally {
      await service.stop()
    }
  })

  it('shows an empty state when no package is installed', async () => {
    const root = tempRoot()
    const service = new VizshowService({ root, port: 0, miniApps: async () => [] })
    try {
      const status = await service.statusUrl()
      if (!status.ok) throw new Error(status.error)
      const base = status.url.replace(/__status\/?$/, '')
      const html = await (await fetch(`${base}miniapps/`)).text()
      expect(html).toContain('No mini apps installed')
      expect(html).not.toContain('class="card-grid"')
    } finally {
      await service.stop()
    }
  })
})

describe('local shell', () => {
  it('wraps the build without touching a byte of it', async () => {
    const root = tempRoot()
    const directory = writeBuild(root, 'show-1', { id: 'show-1', status: 'done', prompt: 'Graph the parabola' }, { 'assets/app.js': 'console.log(1)' })
    const before = {
      html: readFileSync(join(directory, 'index.html')),
      manifest: readFileSync(join(directory, 'BUILD.json')),
      asset: readFileSync(join(directory, 'assets/app.js')),
      mtimeMs: statSync(join(directory, 'index.html')).mtimeMs,
    }
    const service = new VizshowService({ root, port: 0, identity: () => ({ linked: true }) })
    try {
      const resolved = await service.urlFor('show-1')
      if (!resolved.ok) throw new Error(resolved.error)

      const shell = await (await fetch(resolved.url)).text()
      expect(shell).toContain('src="/show-1/index.html"')
      expect(shell).toContain('Graph the parabola')
      expect(shell).toContain('data-shell="menu"')
      expect(shell).toContain('Back to sessions')
      expect(shell).toContain('https://vizmaster.app/?embed=vizapp')
      expect(shell).toContain('vclaw · linked')
      expect(shell).toContain('data-build-id="show-1"')
      expect(shell).not.toContain('status-table')

      // Both the framed entry and a sibling asset were requested in between.
      expect(await (await fetch(`${resolved.url}index.html`)).text()).toBe(before.html.toString('utf8'))
      await fetch(`${resolved.url}assets/app.js`)

      expect(readFileSync(join(directory, 'index.html'))).toEqual(before.html)
      expect(readFileSync(join(directory, 'BUILD.json'))).toEqual(before.manifest)
      expect(readFileSync(join(directory, 'assets/app.js'))).toEqual(before.asset)
      expect(statSync(join(directory, 'index.html')).mtimeMs).toBe(before.mtimeMs)
    } finally {
      await service.stop()
    }
  })

  it('scopes the inline-style exception to the shell document', async () => {
    const root = tempRoot()
    writeBuild(root, 'show-1', { id: 'show-1', status: 'done' })
    const service = new VizshowService({ root, port: 0 })
    try {
      const resolved = await service.urlFor('show-1')
      if (!resolved.ok) throw new Error(resolved.error)

      // Ruling 2026-11-30, flag 1: the pane injects a <style> that hides `.nav-theme`,
      // so the shell document — and only the shell document — admits inline styles.
      const shellCsp = (await fetch(resolved.url)).headers.get('content-security-policy') ?? ''
      expect(shellCsp).toContain("style-src 'self' 'unsafe-inline'")
      expect(shellCsp).toContain("script-src 'self'")
      expect(shellCsp).toContain("frame-ancestors 'none'")

      // The framed artefact is the build's own content. Slidev/Mermaid needs inline
      // SVG styles; scripts and network reach stay strict.
      const artefactCsp = (await fetch(`${resolved.url}index.html`)).headers.get('content-security-policy') ?? ''
      expect(artefactCsp).toContain("style-src 'self' 'unsafe-inline'")
      expect(artefactCsp).not.toContain("script-src 'unsafe-inline'")
      expect(artefactCsp).toContain("frame-ancestors 'self'")

      // The status page wears the same chrome but does not widen the exception.
      const status = await service.statusUrl()
      if (!status.ok) throw new Error(status.error)
      const statusCsp = (await fetch(status.url)).headers.get('content-security-policy') ?? ''
      expect(statusCsp).toContain("style-src 'self'")
      expect(statusCsp).not.toContain("'unsafe-inline'")
    } finally {
      await service.stop()
    }
  })

  it('serves its assets under the reserved prefix, which can never name a build', async () => {
    const root = tempRoot()
    writeBuild(root, 'show-1', { id: 'show-1', status: 'done' })
    const service = new VizshowService({ root, port: 0 })
    try {
      const resolved = await service.urlFor('show-1')
      if (!resolved.ok) throw new Error(resolved.error)
      const base = resolved.url.replace(/show-1\/$/, '')

      const css = await fetch(`${base}_shell/shell.css`)
      expect(css.status).toBe(200)
      expect(css.headers.get('content-type')).toContain('text/css')
      expect(css.headers.get('cache-control')).toBe('no-store')
      expect(await css.text()).toContain('--purple: #6c5ce7')

      const js = await fetch(`${base}_shell/shell.js`)
      expect(js.status).toBe(200)
      expect(js.headers.get('content-type')).toContain('text/javascript')
      expect(await js.text()).toContain('vm-theme-mode')

      expect((await fetch(`${base}_shell/shell.html`)).status).toBe(404)
      expect((await fetch(`${base}_shell/%2e%2e/BUILD.json`)).status).toBeGreaterThanOrEqual(400)

      // HEAD answers headers only, on both the document and the reserved asset.
      const headShell = await fetch(resolved.url, { method: 'HEAD' })
      expect(headShell.status).toBe(200)
      expect(await headShell.text()).toBe('')
      expect((await fetch(`${base}_shell/shell.css`, { method: 'HEAD' })).status).toBe(200)

      // Reserved prefixes are outside the build-id alphabet (ids start alphanumeric),
      // so neither can ever address a directory — and neither serves one.
      expect(isBuildId('_shell')).toBe(false)
      expect(isBuildId('__status')).toBe(false)
      expect((await fetch(`${base}_shell`)).status).toBe(404)
      expect((await fetch(`${base}nope/`)).status).toBe(404)
    } finally {
      await service.stop()
    }
  })

  it('wears the same chrome on a status page', async () => {
    const root = tempRoot()
    const id = 'show-broken'
    mkdirSync(join(root, id))
    writeFileSync(join(root, id, 'BUILD.json'), '{ not json')
    const service = new VizshowService({ root, port: 0, identity: () => ({ linked: false }) })
    try {
      const status = await service.statusUrl(id)
      if (!status.ok) throw new Error(status.error)
      const response = await fetch(status.url)
      expect(response.status).toBe(200)
      const html = await response.text()
      expect(html).toContain('class="nav-topbar"')
      expect(html).toContain('href="/_shell/shell.css"')
      expect(html).toContain('data-shell="menu"')
      expect(html).toContain('Build is broken')
      expect(html).toContain('status-table')
      expect(html).toContain('Build details')
      expect(html).toContain('vclaw · not connected')
    } finally {
      await service.stop()
    }
  })

  it('explains an unfinished build instead of framing it', async () => {
    const root = tempRoot()
    writeBuild(root, 'half', { id: 'half', status: 'running' })
    const service = new VizshowService({ root, port: 0 })
    try {
      await expect(service.urlFor('half')).resolves.toEqual({ ok: false, error: 'unknown_build' })
      const status = await service.statusUrl()
      if (!status.ok) throw new Error(status.error)
      const base = status.url.replace(/__status\/?$/, '')

      const page = await fetch(`${base}half/`)
      expect(page.status).toBe(200)
      const html = await page.text()
      expect(html).toContain('Not finished yet')
      expect(html).toContain('class="nav-topbar"')
      expect(html).not.toContain('shell-frame')
    } finally {
      await service.stop()
    }
  })
})

describe('soft delete', () => {
  it('hides a build from builds/latest and lists it in trash with deletedAt', () => {
    const root = tempRoot()
    writeBuild(root, 'show-1', { id: 'show-1', status: 'done', prompt: 'First', createdAt: '2026-11-07T00:00:00Z' })
    writeBuild(root, 'show-2', { id: 'show-2', status: 'done', createdAt: '2026-11-07T01:00:00Z' })
    const service = new VizshowService({ root })
    service.start()
    try {
      service.softDelete('show-1')
      const snapshot = service.snapshot()
      expect(snapshot.builds.map((build) => build.id)).toEqual(['show-2'])
      expect(snapshot.latest?.id).toBe('show-2')
      expect(snapshot.trash.map((build) => build.id)).toEqual(['show-1'])
      expect(snapshot.trash[0]?.deletedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
      expect(snapshot.trash[0]).toMatchObject({ id: 'show-1', status: 'done', prompt: 'First' })
      // The marker on disk is the pinned registry shape: pretty JSON with the id and delete time.
      const markerText = readFileSync(join(root, '.trash', 'show-1.json'), 'utf8')
      expect(markerText.endsWith('\n')).toBe(true)
      expect(JSON.parse(markerText)).toEqual({ id: 'show-1', deletedAt: snapshot.trash[0]?.deletedAt })
      // Deleting an already-marked build is a no-op, not an error.
      service.softDelete('show-1')
      expect(service.snapshot().trash.map((build) => build.id)).toEqual(['show-1'])
    } finally { void service.stop() }
  })

  it('restore returns a trashed build to the listing', () => {
    const root = tempRoot()
    writeBuild(root, 'show-1', { id: 'show-1', status: 'done', createdAt: '2026-11-07T00:00:00Z' })
    writeBuild(root, 'show-2', { id: 'show-2', status: 'done', createdAt: '2026-11-07T01:00:00Z' })
    const service = new VizshowService({ root })
    service.start()
    try {
      service.softDelete('show-1')
      service.restore('show-1')
      const snapshot = service.snapshot()
      expect(snapshot.builds.map((build) => build.id)).toEqual(['show-2', 'show-1'])
      expect(snapshot.latest?.id).toBe('show-2')
      expect(snapshot.trash).toEqual([])
      expect(existsSync(join(root, '.trash', 'show-1.json'))).toBe(false)
      expect(existsSync(join(root, 'show-1'))).toBe(true)
      // Restoring a live build with no marker is not an error; nothing changes.
      service.restore('show-1')
      expect(service.builds.map((build) => build.id)).toEqual(['show-2', 'show-1'])
    } finally { void service.stop() }
  })

  it('purge removes the directory and the marker', () => {
    const root = tempRoot()
    writeBuild(root, 'show-1', { id: 'show-1', status: 'done' })
    const service = new VizshowService({ root })
    service.start()
    try {
      service.softDelete('show-1')
      service.purge('show-1')
      expect(existsSync(join(root, 'show-1'))).toBe(false)
      expect(existsSync(join(root, '.trash', 'show-1.json'))).toBe(false)
      expect(service.snapshot().builds).toEqual([])
      expect(service.snapshot().trash).toEqual([])
      // Purging again is allowed (marker and directory are already gone).
      service.purge('show-1')
    } finally { void service.stop() }
  })

  it('purge without a marker errors for a live build', () => {
    const root = tempRoot()
    writeBuild(root, 'show-1', { id: 'show-1', status: 'done' })
    const service = new VizshowService({ root })
    service.start()
    try {
      expect(() => service.purge('show-1')).toThrow(/not trashed/)
      expect(existsSync(join(root, 'show-1'))).toBe(true)
      expect(service.builds.map((build) => build.id)).toEqual(['show-1'])
    } finally { void service.stop() }
  })

  it('errors on unknown or invalid ids', () => {
    const root = tempRoot()
    const service = new VizshowService({ root })
    service.start()
    try {
      expect(() => service.softDelete('missing')).toThrow(/unknown build/)
      expect(() => service.restore('missing')).toThrow(/unknown build/)
      for (const bad of ['../escape', '.trash', '']) expect(() => service.softDelete(bad)).toThrow(/invalid build id/)
    } finally { void service.stop() }
  })

  it('a trashed id resolves as not-found via urlFor and the hub', async () => {
    const root = tempRoot()
    writeBuild(root, 'show-1', { id: 'show-1', status: 'done' })
    const service = new VizshowService({ root, port: 0 })
    const live = await service.urlFor('show-1')
    if (!live.ok) throw new Error(live.error)
    service.softDelete('show-1')
    try {
      await expect(service.urlFor('show-1')).resolves.toEqual({ ok: false, error: 'unknown_build' })
      // Same as a missing directory over HTTP: shell and artefact routes both 404.
      const base = live.url.replace(/show-1\/$/, '')
      expect((await fetch(`${base}show-1/`)).status).toBe(404)
      expect((await fetch(`${base}show-1/index.html`)).status).toBe(404)
    } finally {
      await service.stop()
    }
  })

  it('never surfaces dot directories as builds, including .trash', () => {
    const root = tempRoot()
    writeBuild(root, 'show-1', { id: 'show-1', status: 'done' })
    mkdirSync(join(root, '.trash'), { recursive: true })
    mkdirSync(join(root, '.hidden-junk'), { recursive: true })
    writeFileSync(join(root, '.hidden-junk', 'BUILD.json'), JSON.stringify({ id: '.hidden-junk', status: 'done' }))
    writeFileSync(join(root, '.DS_Store'), 'junk')
    const service = new VizshowService({ root })
    service.start()
    try {
      expect(service.builds.map((build) => build.id)).toEqual(['show-1'])
      expect(service.snapshot().trash).toEqual([])
      // The per-session scan skips dot entries too: no broken build for `.hidden-junk`.
      expect(service.scanAll().map((entry) => entry.id)).toEqual(['show-1'])
    } finally { void service.stop() }
  })

  it('a fresh instance reads the marker registry on start', () => {
    const root = tempRoot()
    writeBuild(root, 'show-1', { id: 'show-1', status: 'done', prompt: 'Kept' })
    // A previous session's delete: marker on disk, directory still present.
    mkdirSync(join(root, '.trash'), { recursive: true })
    writeFileSync(join(root, '.trash', 'show-1.json'), `${JSON.stringify({ id: 'show-1', deletedAt: '2026-12-21T00:00:00.000Z' }, null, '\t')}\n`)
    const service = new VizshowService({ root })
    service.start()
    try {
      const snapshot = service.snapshot()
      expect(snapshot.builds).toEqual([])
      expect(snapshot.latest).toBeNull()
      expect(snapshot.trash).toEqual([expect.objectContaining({ id: 'show-1', deletedAt: '2026-12-21T00:00:00.000Z' })])
      // The registry is live: restore works on a fresh instance.
      service.restore('show-1')
      expect(service.builds.map((build) => build.id)).toEqual(['show-1'])
    } finally { void service.stop() }
  })
})
