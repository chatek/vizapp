import type { TranscriptMessage } from '@/types/api'

const QUICK_COMMANDS = [
  { label: 'Status', command: '/vclaw status' },
  { label: 'Who', command: '/vclaw who' },
  { label: 'Doctor', command: '/vclaw doctor' },
  { label: 'Sign in', command: '/vclaw signin' },
] as const

/**
 * VClaw inspector tab: fixed quick commands plus the session's durable `/vclaw`
 * output rows (newest first). Purely presentational — commands leave through
 * `onRunCommand`; this panel never dispatches intents or touches IPC.
 */
export function VclawPanel({ messages, onRunCommand }: { messages: TranscriptMessage[]; onRunCommand: (command: string) => void }) {
  const recent = messages.filter((message) => message.kind === 'vclaw_cmd').slice(-8).reverse()

  return (
    <section className="inspector-vclaw" aria-label="VClaw">
      <div>
        <h2 className="inspector-vclaw__title">VClaw</h2>
        <p className="inspector-vclaw__subtitle">Fabric commands and recent output</p>
      </div>
      <div className="inspector-vclaw__actions">
        {QUICK_COMMANDS.map((entry) => (
          <button key={entry.command} type="button" className="inspector-vclaw__action" onClick={() => onRunCommand(entry.command)}>
            {entry.label}
          </button>
        ))}
      </div>
      <div className="inspector-vclaw__recent">
        <h3 className="inspector-vclaw__recent-title">Recent output</h3>
        {recent.length === 0 ? (
          <p className="inspector-vclaw__empty">No /vclaw output in this session yet. Run a command above or type /vclaw in the composer.</p>
        ) : (
          <ul className="inspector-vclaw__rows">
            {recent.map((message) => (
              <li key={message.id} className="inspector-vclaw__row">
                <div className="inspector-vclaw__row-head">
                  <code className="inspector-vclaw__verb">/{message.command?.verb || 'vclaw'}</code>
                  {typeof message.command?.ok === 'boolean' ? (
                    <span className={`inspector-vclaw__chip inspector-vclaw__chip--${message.command.ok ? 'ok' : 'failed'}`}>
                      {message.command.ok ? 'ok' : 'failed'}
                    </span>
                  ) : null}
                </div>
                <p className="inspector-vclaw__body">{message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n')}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
