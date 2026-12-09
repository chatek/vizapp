import type { MessageKey } from '@/lib/i18n'
import { useI18n } from '@/lib/i18n'

interface SignInButtonProps {
  busy: boolean
  onConnect(): void
}

/**
 * The un-linked shell affordance (operator ruling 2026-11-19): one click runs
 * the vendored CLI's flow — the human signs in first (`signin --wait`, OIDC in
 * the Browser pane), then approves the agent claim (`login`/`signup`), whose
 * link opens in that same pane — never the system browser.
 *
 * This issues the same vendored verbs as `/vclaw signin`, then `/vclaw login`
 * or `/vclaw signup` (see src/types/vclaw-auth.ts). It is not a separate
 * identity path and not a form: the desktop's agent NKey is the only identity,
 * the human only approves the binding.
 */
export function SignInButton({ busy, onConnect }: SignInButtonProps) {
  const { t } = useI18n()
  const label: MessageKey = busy ? 'identity.signin.busy' : 'identity.signin'
  return (
    <button type="button" className="button button--primary" disabled={busy} aria-label={t('identity.signin.label')} onClick={onConnect}>
      {t(label)}
    </button>
  )
}
