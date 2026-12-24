/**
 * Capture a 1280×720 poster from a local build's RAW entry (`/index.html`),
 * never from the desktop's shell page. A one-off loopback static server serves
 * the build's pinned files to a hidden, sandboxed BrowserWindow; the window is
 * destroyed and the server closed on every exit path. Returns null on any
 * failure so the caller can surface a typed `poster_unavailable` error.
 */
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { BrowserWindow } from 'electron'
import { defaultVizshowRoot } from '../registry-sync'
import { type LocalBuildData, readLocalBuild } from './local-build'

export const POSTER_WIDTH = 1280
export const POSTER_HEIGHT = 720

export interface CaptureBuildPosterOptions {
  /** `~/.vizmaster/vizshow` override; tests point this at a temp root. */
  root?: string
  /** Extra settle time after load so the first scene frame paints. */
  settleMs?: number
}

export async function captureBuildPoster(buildId: string, options: CaptureBuildPosterOptions = {}): Promise<string | null> {
  let build: LocalBuildData
  try {
    build = readLocalBuild(options.root ?? defaultVizshowRoot(), buildId)
  } catch {
    return null
  }
  const files = new Map(build.files.map((file) => [file.path, { contentType: file.contentType, bytes: Buffer.from(file.data, 'base64') }] as const))
  const server: Server = createServer((request, response) => {
    let pathname: string
    try {
      pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname)
    } catch {
      response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('bad request')
      return
    }
    const relative = pathname.replace(/^\/+/, '') || 'index.html'
    const file = files.get(relative)
    if (file === undefined) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('not found')
      return
    }
    response.writeHead(200, {
      'content-type': file.contentType,
      'content-length': String(file.bytes.length),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
    response.end(file.bytes)
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') {
    server.close()
    return null
  }

  let window: BrowserWindow | null = null
  try {
    window = new BrowserWindow({
      width: POSTER_WIDTH,
      height: POSTER_HEIGHT,
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    await window.loadURL(`http://127.0.0.1:${address.port}/index.html`)
    await delay(options.settleMs ?? 250)
    const image = await window.webContents.capturePage({ x: 0, y: 0, width: POSTER_WIDTH, height: POSTER_HEIGHT })
    // JPEG keeps the 1280×720 poster well under the registry's 512 KiB cap.
    return `data:image/jpeg;base64,${image.toJPEG(88).toString('base64')}`
  } catch {
    return null
  } finally {
    window?.destroy()
    server.closeAllConnections()
    server.close()
  }
}
