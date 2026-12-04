interface MiniAppPromptHintProps {
  /** Inserts the chosen starting template into the composer. */
  onPick(text: string): void
}

/**
 * Quiet, presentational hint above the composer that offers the two
 * plain-language ways to start a project. No state, no side effects.
 */
export function MiniAppPromptHint({ onPick }: MiniAppPromptHintProps) {
  return (
    <div className="composer-miniapp-hint">
      <p className="composer-miniapp-hint__rule">
        Start with “Make a VizShow” for an interactive lesson, or “Make slides” for a presentation.
      </p>
      <div className="composer-miniapp-hint__actions" role="group" aria-label="Choose a starting prompt">
        <button
          type="button"
          className="composer-miniapp-hint__button"
          title="Start an interactive math or visual lesson"
          onClick={() => onPick('Make a VizShow about ')}
        >
          <strong>Make a VizShow about</strong>
          <span className="composer-miniapp-hint__note">interactive math or visual lesson</span>
        </button>
        <button
          type="button"
          className="composer-miniapp-hint__button"
          title="Start a slide deck or presentation"
          onClick={() => onPick('Make slides about ')}
        >
          <strong>Make slides about</strong>
          <span className="composer-miniapp-hint__note">slide deck or presentation</span>
        </button>
      </div>
    </div>
  )
}
