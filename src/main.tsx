import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import { saveComposerDraftFromDom } from './lib/composer-draft'
import { startFabricIntentBridge, startFabricRosterBridge } from './lib/events'
import './styles.css'

// One subscription for the app's lifetime: main publishes only when
// VIZMASTER_ROSTER is on, so this is inert (fail-closed) by default.
if (window.prime?.roster) startFabricRosterBridge(window.prime.roster)
// Executor intents are dispatched only when the preload exposes the channel;
// without it the CTA intent seams stay in-process exactly as before.
if (window.prime?.fabricIntents) startFabricIntentBridge(window.prime.fabricIntents)

const root = document.getElementById('root')
if (!root) throw new Error('VizMaster root element was not found')

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary
      onCatch={saveComposerDraftFromDom}
      fallback={(
        <div className="empty-state app-error-fallback" role="alert">
          <h2>VizMaster hit an unexpected error</h2>
          <p>Reload to continue. Any message you were typing is preserved.</p>
          <div className="empty-state__action">
            <button type="button" className="button button--primary" onClick={() => window.location.reload()}>Reload VizMaster</button>
          </div>
        </div>
      )}
    >
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
