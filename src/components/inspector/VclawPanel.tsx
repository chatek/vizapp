import { ArrowUp } from 'lucide-react'
import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { normalizeVclawCommand, type VclawChannelEntry } from '@/lib/vclaw-channel'

const QUICK_COMMANDS = [
  { label: 'Status', command: '/vclaw status' },
  { label: 'Who', command: '/vclaw who' },
  { label: 'Doctor', command: '/vclaw doctor' },
  // Sign-in is only usable while the SDK's loopback listener is up: without
  // `--wait` it prints an authorization URL whose redirect to
  // http://localhost:41720/callback finds nothing. `--wait` is MILLISECONDS;
  // 600000 is the SDK's 10-minute cap. The extension runs it in the background.
  { label: 'Sign in', command: '/vclaw signin --wait 600000' },
] as const

const MAX_INPUT_HEIGHT = 120

type VclawPanelProps = {
  entries: VclawChannelEntry[]
  busy: boolean
  disabledReason?: string
  onRunCommand: (command: string) => void
}

/**
 * VClaw inspector tab: fixed quick commands, this channel's durable `/vclaw`
 * rows, and a dedicated console composer. Purely presentational — commands
 * leave through `onRunCommand`; this panel never dispatches intents or touches
 * IPC, and never reads the main transcript.
 */
export function VclawPanel({ entries, busy, disabledReason, onRunCommand }: VclawPanelProps) {
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const logRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const log = logRef.current
    if (log) log.scrollTop = log.scrollHeight
  }, [entries.length])

  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.style.height = 'auto'
    input.style.height = `${Math.min(input.scrollHeight, MAX_INPUT_HEIGHT)}px`
  }, [draft])

  const blocked = Boolean(disabledReason)
  const send = () => {
    const command = normalizeVclawCommand(draft)
    if (!command || blocked || busy) return
    onRunCommand(command)
    setDraft('')
    inputRef.current?.focus()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
    event.preventDefault()
    if (!event.shiftKey) {
      send()
      return
    }
    const input = event.currentTarget
    const focused = document.activeElement === input
    const start = focused ? (input.selectionStart ?? draft.length) : draft.length
    const end = focused ? (input.selectionEnd ?? start) : draft.length
    setDraft(`${draft.slice(0, start)}\n${draft.slice(end)}`)
    const caret = start + 1
    if (focused && typeof requestAnimationFrame === 'function') requestAnimationFrame(() => input.setSelectionRange(caret, caret))
  }

  return (
    <section className="inspector-vclaw" aria-label="VClaw">
      <div>
        <h2 className="inspector-vclaw__title">VClaw</h2>
        <p className="inspector-vclaw__subtitle">Fabric commands and channel output</p>
      </div>
      <div className="inspector-vclaw__actions">
        {QUICK_COMMANDS.map((entry) => (
          <button key={entry.command} type="button" className="inspector-vclaw__action" onClick={() => onRunCommand(entry.command)}>
            {entry.label}
          </button>
        ))}
      </div>
      <div className="inspector-vclaw__recent" ref={logRef}>
        {entries.length === 0 ? (
          <p className="inspector-vclaw__empty">No /vclaw output in this channel yet. Type a command below.</p>
        ) : (
          <ul className="inspector-vclaw__rows">
            {entries.map((entry) => {
              if (entry.kind === 'command') {
                return (
                  <li key={entry.id} className="inspector-vclaw__row inspector-vclaw__row--command">
                    <p className="inspector-vclaw__command">&gt; {entry.text}</p>
                  </li>
                )
              }
              if (entry.kind === 'notice') {
                return (
                  <li key={entry.id} className="inspector-vclaw__row inspector-vclaw__row--notice">
                    <p className={`inspector-vclaw__notice${entry.tone ? ` inspector-vclaw__notice--${entry.tone}` : ''}`}>{entry.text}</p>
                  </li>
                )
              }
              return (
                <li key={entry.id} className="inspector-vclaw__row inspector-vclaw__row--output">
                  <div className="inspector-vclaw__row-head">
                    <code className="inspector-vclaw__verb">/{entry.verb || 'vclaw'}</code>
                    {typeof entry.ok === 'boolean' ? (
                      <span className={`inspector-vclaw__chip inspector-vclaw__chip--${entry.ok ? 'ok' : 'failed'}`}>{entry.ok ? 'ok' : 'failed'}</span>
                    ) : null}
                  </div>
                  <p className="inspector-vclaw__body">{entry.text}</p>
                </li>
              )
            })}
          </ul>
        )}
      </div>
      <div className="inspector-vclaw__composer">
        <textarea
          ref={inputRef}
          className="inspector-vclaw__input"
          aria-label="VClaw command"
          placeholder="Type /vclaw status — Enter sends, Shift+Enter adds a line"
          rows={1}
          value={draft}
          disabled={blocked}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <button
          type="button"
          className={`inspector-vclaw__send${busy ? ' inspector-vclaw__send--busy' : ''}`}
          aria-label="Send VClaw command"
          aria-busy={busy || undefined}
          title={busy ? 'Running…' : undefined}
          disabled={blocked || busy || normalizeVclawCommand(draft) === null}
          onClick={send}
        >
          <ArrowUp size={14} aria-hidden="true" />
          {busy ? <span className="inspector-vclaw__send-busy">Running…</span> : null}
        </button>
      </div>
      {disabledReason ? <p className="inspector-vclaw__hint">{disabledReason}</p> : null}
    </section>
  )
}
