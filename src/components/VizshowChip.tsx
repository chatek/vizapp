import { Layers, Users } from 'lucide-react'
import { useI18n } from '@/lib/i18n'

interface VizshowChipProps {
  /** Navigates the Browser inspector to the local VizShow server's root hub. */
  onOpenVizShow(): void
  /** Opens the inspector's People tab (revealing the inspector when hidden). */
  onOpenPeople(): void
}

/**
 * Two always-visible entry points, deliberately not merged:
 *   · VizShow — the local VizShow server's hub (`http://127.0.0.1:<port>/`), never a build.
 *   · People  — the inspector's People surface (roster, inbox), no preview spawn.
 * Clicking either works regardless of build state; neither opens a new window.
 */
export function VizshowChip({ onOpenVizShow, onOpenPeople }: VizshowChipProps) {
  const { t } = useI18n()

  return (
    <div className="vizshow-chip-row">
      <button
        type="button"
        className="vizshow-chip vizshow-chip--build"
        aria-label={t('vizshow.open')}
        onClick={onOpenVizShow}
      >
        <Layers size={12} aria-hidden="true" />
        <span className="vizshow-chip__label">{t('vizshow.latest')}</span>
      </button>
      <button
        type="button"
        className="vizshow-chip vizshow-chip--preview"
        aria-label={t('vizshow.previewLabel')}
        onClick={onOpenPeople}
      >
        <Users size={11} aria-hidden="true" />
        <span className="vizshow-chip__label">{t('vizshow.preview')}</span>
      </button>
    </div>
  )
}
