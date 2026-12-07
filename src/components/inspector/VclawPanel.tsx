import { ArrowUp } from 'lucide-react'
import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import type { TranscriptMessage } from '@/types/api'

const QUICK_COMMANDS = [
  { label: 'Status', command: '/vclaw status' },
  { label: 'Who', command: '/vclaw who' },
  { label: 'Doctor', command: '/vclaw doctor' },
  { label: 'Sign in', command: '/vclaw signin' },
] as const

const MAX_INPUT_HEIGHT = 120

/**
 * VClaw inspector tab: fixed quick commands, the session's durable `/vclaw`
 * output rows, and a dedicated console composer. Purely presentational —
 * commands leave through `onRunCommand`; this panel never dispatches intents
 * or touches IPC.
 */
export function VclawPanel({ messages, onRunCommand }: { messages: TranscriptMessage[]; onRunCommand: (command: string) => void }) {
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const logRef = useRef<HTMLDivElement>(null)
  const rows = messages.filter((message) => message.kind === 'vclaw_cmd').slice(-50)

  useEffect(() => {
    const log = logRef.current
    if (log) log.scrollTop = log.scrollHeight
  }, [rows.length])

  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.style.height = 'auto'
    input.style.height = `${Math.min(input.scrollHeight, MAX_INPUT_HEIGHT)}px`
  }, [draft])

  const send = () => {
    const trimmed = draft.trim()
    if (!trimmed) return
    const command = /^\/vclaw\b/.test(trimmed) || trimmed.startsWith('/') ? trimmed : `/vclaw ${trimmed}`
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
        <p className="inspector-vclaw__subtitle">Fabric commands and recent output</p>
      </div>
      <div className="inspector-vclaw__actions">
        {QUICK_COMMANDS.map((entry) => (
          <button key={entry.command} type="button" className="inspector-vclaw__action" onClick={() => onRunCommand(entry.command)}>
            {entry.label}
          </button>
        ))}
      </div>
      <div className="inspector-vclaw__recent" ref={logRef}>
        {rows.length === 0 ? (
          <p className="inspector-vclaw__empty">No /vclaw output in this session yet. Type a command below.</p>
        ) : (
          <ul className="inspector-vclaw__rows">
            {rows.map((message) => (
              <li key={message.id} className="inspector-vclaw__row">
                <div className="inspector-vclaw__row-head">
                  <code className="inspector-vclaw__verb">/{message.command?.verb || 'vclaw'}</code>
                  {typeof message.command?.ok === 'boolean' ? (
                    <span className={`inspector-vclaw__chip inspector-vclaw__chip--${message.command.ok ? 'ok' : 'failed'}`}>{message.command.ok ? 'ok' : 'failed'}</span>
                  ) : null}
                </div>
                <p className="inspector-vclaw__body">{message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n')}</p>
              </li>
            ))}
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
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <button type="button" className="inspector-vclaw__send" aria-label="Send VClaw command" disabled={draft.trim().length === 0} onClick={send}>
          <ArrowUp size={14} aria-hidden="true" />
        </button>
      </div>
    </section>
  )
}
