/** Where members download VizApp; the app itself never checks, downloads, or installs updates. */
export const VIZAPP_DOWNLOAD_URL = 'https://vizmaster.app/'

/** The signed release index the desktop compares itself against. */
export const MANUAL_UPDATE_INDEX_URL = 'https://vizmaster.app/app-release.json'

export const MANUAL_UPDATE_STEPS = [
  'Quit VizApp.',
  'Download the latest from vizmaster.app.',
  'Replace the app in Applications.',
  'Reopen VizApp.',
] as const

export const MANUAL_UPDATE_PRESERVATION = 'Local VizShows, settings, and credentials are stored outside the app and are preserved.'

export const MANUAL_UPDATE_INSTRUCTIONS = `${MANUAL_UPDATE_STEPS.join(' ')} ${MANUAL_UPDATE_PRESERVATION}`

/** What the read-only `manualUpdate.latest()` bridge answers. It never downloads or installs. */
export interface ManualUpdateAvailability {
  currentVersion: string
  latestVersion: string
  available: boolean
  release: string | null
  signing: { status: string; rehearsal: boolean } | null
}

/**
 * Numeric dotted comparison (`1.2.10` is newer than `1.2.9`). Non-numeric suffixes are
 * ignored, so a malformed version never advertises an update.
 */
export function isNewerVersion(latest: string, current: string): boolean {
  const segments = (value: string) => value.split(/[^0-9]+/).filter(Boolean).map(Number)
  const next = segments(latest)
  const installed = segments(current)
  if (!next.length || !installed.length) return false
  const length = Math.max(next.length, installed.length)
  for (let index = 0; index < length; index += 1) {
    const difference = (next[index] ?? 0) - (installed[index] ?? 0)
    if (difference !== 0) return difference > 0
  }
  return false
}
