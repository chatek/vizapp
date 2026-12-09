import type { MessageKey } from '@/lib/i18n'
import { useI18n } from '@/lib/i18n'

interface ConnectAgentButtonProps {
  busy: boolean
  onConnect(): void
}

/**
 * The un-linked shell affordance (operator ruling 2026-11-19): one click runs
 * the vendored CLI's flow — the human signs in first (`signin --wait`, OIDC in
 * the Browser pane), then approves the agent claim (`login`/`signup`), whose
 * link opens in that same pane — never the system browser, and deliberately
 * NOT a sign-in form: the agent NKey is the desktop's only identity, the human
 * only approves the binding.
 */
export function ConnectAgentButton({ busy, onConnect }: ConnectAgentButtonProps) {
  const { t } = useI18n()
  const label: MessageKey = busy ? 'identity.connect.busy' : 'identity.connect'
  return (
    <button type="button" className="button button--primary" disabled={busy} aria-label={t('identity.connect.label')} onClick={onConnect}>
      {t(label)}
    </button>
  )
}
