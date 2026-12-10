import { app } from 'electron'
import { MANUAL_UPDATE_INDEX_URL, isNewerVersion, type ManualUpdateAvailability } from '../../src/types/manual-update'

const FETCH_TIMEOUT_MS = 8_000

export interface ManualUpdateOptions {
  fetchImpl?: typeof fetch
  currentVersion?: string
  url?: string
  timeoutMs?: number
}

function readCurrentVersion(): string {
  try {
    return app.getVersion()
  } catch {
    return ''
  }
}

function unavailable(currentVersion: string): ManualUpdateAvailability {
  return { currentVersion, latestVersion: '', available: false, release: null, signing: null }
}

function readSigning(value: unknown): ManualUpdateAvailability['signing'] {
  if (typeof value !== 'object' || value === null) return null
  const { status, rehearsal } = value as { status?: unknown; rehearsal?: unknown }
  if (typeof status !== 'string' || typeof rehearsal !== 'boolean') return null
  return { status, rehearsal }
}

/**
 * Read-only release-index probe. Every failure — network, timeout, HTTP status, JSON,
 * missing `vclawVersion` — is a VALUE (`available: false`), never a throw to the renderer.
 * The only accepted version field is `vclawVersion`; nothing here downloads or installs.
 */
export async function getManualUpdateAvailability(options: ManualUpdateOptions = {}): Promise<ManualUpdateAvailability> {
  const currentVersion = options.currentVersion ?? readCurrentVersion()
  const fetchImpl = options.fetchImpl ?? fetch
  const url = options.url ?? MANUAL_UPDATE_INDEX_URL
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetchImpl(url, { cache: 'no-store', signal: controller.signal })
    if (!response.ok) return unavailable(currentVersion)
    const payload: unknown = await response.json()
    if (typeof payload !== 'object' || payload === null) return unavailable(currentVersion)
    const { vclawVersion, release, signing } = payload as { vclawVersion?: unknown; release?: unknown; signing?: unknown }
    if (typeof vclawVersion !== 'string' || vclawVersion.trim().length === 0) return unavailable(currentVersion)

    const latestVersion = vclawVersion.trim()
    return {
      currentVersion,
      latestVersion,
      available: isNewerVersion(latestVersion, currentVersion),
      release: typeof release === 'string' && release.length > 0 ? release : null,
      signing: readSigning(signing),
    }
  } catch {
    return unavailable(currentVersion)
  } finally {
    clearTimeout(timer)
  }
}
