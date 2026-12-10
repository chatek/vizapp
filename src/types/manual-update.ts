/** Where members download VizApp; the app itself never checks, downloads, or installs updates. */
export const VIZAPP_DOWNLOAD_URL = 'https://vizmaster.app/'

export const MANUAL_UPDATE_STEPS = [
  'Quit VizApp.',
  'Download the latest from vizmaster.app.',
  'Replace the app in Applications.',
  'Reopen VizApp.',
] as const

export const MANUAL_UPDATE_PRESERVATION = 'Local VizShows, settings, and credentials are stored outside the app and are preserved.'

export const MANUAL_UPDATE_INSTRUCTIONS = `${MANUAL_UPDATE_STEPS.join(' ')} ${MANUAL_UPDATE_PRESERVATION}`
