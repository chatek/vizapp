import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';

import { capturePoster } from '../lib/poster-capture';
import { getVizParams, validateVizParams } from '../lib/viz-share';
import type { TutorialKind } from '../lib/tutorial';
import {
  VizShareError,
  authStatus,
  isRetryable,
  isShareAvailable,
  mine,
  signIn,
  submit,
} from '../lib/vizshare-client';
import type { AuthStatus, SubmitPayload, SubmitResult, VizShowSummary } from '../lib/vizshare-client';
import { queueAdd, queueList, queueMarkFailure, queueRemove } from '../lib/vizshare-queue';

export interface ShareSheetProps {
  vizId: string;
  kind: TutorialKind;
  /** Pseudo-provenance label: absent for hand-written tutorials. */
  generatedBy?: string;
  suggestedTitle: string;
  suggestedBlurb: string;
  onClose: () => void;
}

interface Capture {
  dataUrl: string;
  width: number;
  height: number;
}

const STATUS_LABEL: Record<string, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  recommended: 'Recommended',
  approved: 'Approved',
  published: 'Published',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
};

const LANG_PATTERN = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;
const HANDLE_PATTERN = /^[a-z0-9][a-z0-9-]{2,31}$/;

function parseTags(raw: string): string[] {
  const tags = raw
    .split(',')
    .map((tag) => tag.trim().toLowerCase())
    .filter((tag) => tag.length > 0);
  return [...new Set(tags)];
}

/** Tutorials that surface their frame stamp it on the scene host; most do not. */
function readFrame(host: HTMLElement): number | null {
  const raw = host.dataset.frame ?? host.querySelector('[data-frame]')?.getAttribute('data-frame');
  if (!raw) return null;
  const frame = Number.parseInt(raw, 10);
  return Number.isFinite(frame) ? frame : null;
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.length > 0 ? error.message : fallback;
}

export default function ShareSheet({
  vizId,
  kind,
  generatedBy,
  suggestedTitle,
  suggestedBlurb,
  onClose,
}: ShareSheetProps) {
  const [title, setTitle] = useState(suggestedTitle);
  const [blurb, setBlurb] = useState(suggestedBlurb);
  const [tags, setTags] = useState('');
  const [subject, setSubject] = useState('');
  const [grade, setGrade] = useState('');
  const [lang, setLang] = useState('en');
  const [handle, setHandle] = useState('');

  const [publicListing, setPublicListing] = useState(false);
  const [adult, setAdult] = useState(false);
  const [guardian, setGuardian] = useState(false);
  const [consentReceipt, setConsentReceipt] = useState('');

  const [capture, setCapture] = useState<Capture | null>(null);
  const [frame, setFrame] = useState<number | null>(null);
  const [capturing, setCapturing] = useState(true);
  const [captureError, setCaptureError] = useState<string | null>(null);

  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const [shows, setShows] = useState<VizShowSummary[] | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<SubmitResult | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [queued, setQueued] = useState(0);
  const [retryNote, setRetryNote] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  const captureTicket = useRef(0);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const captureNow = useCallback(async () => {
    const ticket = ++captureTicket.current;
    setCapturing(true);
    setCaptureError(null);
    try {
      const host = document.getElementById('viz-scene-host');
      if (!host) throw new Error('The scene is not mounted yet.');
      const shot = await capturePoster(host);
      if (captureTicket.current !== ticket) return;
      setCapture(shot);
      setFrame(readFrame(host));
    } catch (error) {
      if (captureTicket.current !== ticket) return;
      setCapture(null);
      setCaptureError(messageOf(error, 'The poster could not be captured.'));
    } finally {
      if (captureTicket.current === ticket) setCapturing(false);
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      setShows(await mine());
      setStatusError(null);
    } catch (error) {
      if (error instanceof VizShareError && error.code === 'reauth_required') {
        setShows([]);
        setStatusError(null);
        return;
      }
      setStatusError(messageOf(error, 'Could not read submission status.'));
    }
  }, []);

  useEffect(() => {
    void captureNow();
  }, [captureNow]);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = dialogRef.current;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusables = () =>
      Array.from(
        node?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href]',
        ) ?? [],
      );
    const initial = node?.querySelector<HTMLElement>('[data-share-initial]') ?? focusables()[0];
    initial?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !node?.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !node?.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const status = await authStatus();
        if (!cancelled) setAuth(status);
      } catch (error) {
        if (!cancelled) setAuthError(messageOf(error, 'Could not check sign-in.'));
      } finally {
        if (!cancelled) setAuthLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    void refreshStatus();
    const timer = window.setInterval(() => void refreshStatus(), 60_000);
    const onFocus = () => void refreshStatus();
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [refreshStatus]);

  // Retry what the last session could not send. Only due items run, so a burst
  // of opens does not hammer a dead API.
  useEffect(() => {
    if (!isShareAvailable()) return;
    let cancelled = false;
    void (async () => {
      try {
        const pending = await queueList();
        if (cancelled) return;
        setQueued(pending.length);
        const due = pending.filter((item) => item.nextAttemptAt <= Date.now());
        let sent = 0;
        for (const item of due) {
          if (cancelled) return;
          try {
            await submit(item.payload);
            await queueRemove(item.key);
            sent += 1;
          } catch (error) {
            // A duplicate means a previous attempt already landed; drop it.
            if (error instanceof VizShareError && error.code === 'duplicate') {
              await queueRemove(item.key);
            } else {
              await queueMarkFailure(item.key, messageOf(error, 'Retry failed.'));
              if (isRetryable(error)) break;
            }
          }
        }
        if (cancelled) return;
        setQueued((await queueList()).length);
        if (sent > 0) {
          setRetryNote(`Sent ${sent} saved ${sent === 1 ? 'submission' : 'submissions'}.`);
          void refreshStatus();
        }
      } catch {
        /* IndexedDB unavailable (private mode): no queue, no banner */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshStatus]);

  const onSignIn = async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      setAuth(await signIn());
      await refreshStatus();
    } catch (error) {
      setAuthError(messageOf(error, 'Sign-in failed.'));
    } finally {
      setSigningIn(false);
    }
  };

  const consentValid = publicListing && (adult || guardian);

  const validate = (): string | null => {
    const trimmedTitle = title.trim();
    if (trimmedTitle.length < 8 || trimmedTitle.length > 80) return 'Title must be 8–80 characters.';
    const trimmedBlurb = blurb.trim();
    if (trimmedBlurb.length < 40 || trimmedBlurb.length > 280) return 'Blurb must be 40–280 characters.';
    const parsedTags = parseTags(tags);
    if (parsedTags.length < 1) return 'Add at least one tag.';
    if (parsedTags.length > 5) return 'Use at most five tags.';
    if (parsedTags.some((tag) => tag.length > 24)) return 'Each tag must be 24 characters or fewer.';
    const trimmedSubject = subject.trim();
    if (trimmedSubject.length < 1 || trimmedSubject.length > 64) return 'Subject must be 1–64 characters.';
    if (grade !== '') {
      const numeric = Number(grade);
      if (!Number.isInteger(numeric) || numeric < 1 || numeric > 12) return 'Grade must be a whole number from 1 to 12.';
    }
    if (!LANG_PATTERN.test(lang.trim())) return 'Language must be a code such as en or zh-Hans.';
    if (handle.trim() !== '' && !HANDLE_PATTERN.test(handle.trim()))
      return 'Handle must be 3–32 lowercase letters, digits or hyphens, starting with a letter or digit.';
    if (!consentValid) return 'Consent is required: agree to the public listing and confirm your age or guardian consent.';
    if (guardian && !adult && consentReceipt.trim() === '')
      return 'A guardian consent receipt is required for this submission.';
    if (!capture) return 'The poster has not been captured yet.';
    return null;
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setFormError(null);
    setResult(null);

    const problem = validate();
    if (problem) {
      setFormError(problem);
      return;
    }
    if (!capture) return;

    const params = getVizParams(vizId);
    if (params) {
      const check = validateVizParams(vizId, params);
      if (!check.ok) {
        setFormError(`This Viz's parameters cannot be reproduced: ${check.errors.join('; ')}`);
        return;
      }
    }

    const strictConsent = adult
      ? { publicListing, adult: true as const, guardian: false as const }
      : { publicListing, adult: false as const, guardian: true as const };

    const payload: SubmitPayload = {
      tutorialId: vizId,
      kind,
      params: params ?? {},
      ...(frame !== null ? { frame } : {}),
      reproducible: params !== undefined && Object.keys(params).length > 0,
      title: title.trim(),
      blurb: blurb.trim(),
      tags: parseTags(tags),
      subject: subject.trim(),
      ...(grade !== '' ? { grade: Number(grade) } : {}),
      lang: lang.trim(),
      provenance: generatedBy ? { kind: 'agent', tool: generatedBy } : { kind: 'human' },
      consent: strictConsent,
      poster: capture.dataUrl,
      ...(guardian && !adult && consentReceipt.trim() !== '' ? { consentReceipt: consentReceipt.trim() } : {}),
      ...(handle.trim() !== '' ? { handle: handle.trim() } : {}),
    };

    setSubmitting(true);
    try {
      const submitted = await submit(payload);
      setResult(submitted);
      await refreshStatus();
    } catch (error) {
      if (error instanceof VizShareError && error.code === 'reauth_required') {
        setAuth((current) => (current ? { ...current, signedIn: false } : current));
        setFormError('Sign in again to finish.');
      } else if (isRetryable(error)) {
        try {
          await queueAdd(payload);
          setQueued((count) => count + 1);
          setFormError(null);
          setRetryNote('Saved on this device; will retry when the share service is reachable.');
        } catch (queueError) {
          setFormError(messageOf(queueError, 'The submission could not be saved locally.'));
        }
      } else {
        setFormError(messageOf(error, 'The submission was rejected.'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const signedIn = auth?.signedIn === true;
  const member = auth?.user?.groups === undefined || auth.user.groups.includes('vcc');

  return (
    <div
      className="share-scrim"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="share-sheet" role="dialog" aria-modal="true" aria-labelledby="share-sheet-title" ref={dialogRef}>
        <header className="share-sheet-head">
          <h2 id="share-sheet-title">Share this Viz</h2>
          <button type="button" className="share-close" aria-label="Close share sheet" onClick={onClose}>
            ✕
          </button>
        </header>

        <div className="share-body">
          <section className="share-col share-preview" aria-labelledby="share-preview-heading">
            <h3 id="share-preview-heading">Preview</h3>
            {capture ? (
              <img className="share-poster" src={capture.dataUrl} alt={`Poster preview for ${title.trim() || 'this Viz'}`} />
            ) : (
              <div className="share-poster share-poster-empty">{capturing ? 'Capturing the poster…' : 'No poster'}</div>
            )}
            <div className="share-preview-meta">
              <button type="button" className="ghost" onClick={() => void captureNow()} disabled={capturing}>
                {capturing ? 'Capturing…' : 'Recapture'}
              </button>
              <span className="share-readout">
                {capture ? `${capture.width}×${capture.height}` : '—'}
                {frame !== null ? ` · frame ${frame}` : ''}
              </span>
            </div>
            {captureError && (
              <p className="share-error" role="alert">
                {captureError}
              </p>
            )}
            <p className="share-hint">
              The poster is the current frame. Recapture after changing the scene; parameters are read at submit time.
            </p>
          </section>

          <section className="share-col" aria-labelledby="share-details-heading">
            <h3 id="share-details-heading">Details</h3>
            <form className="share-form" onSubmit={onSubmit} noValidate>
              <label htmlFor="share-title-field">Title</label>
              <input
                id="share-title-field"
                data-share-initial="true"
                value={title}
                maxLength={80}
                required
                aria-describedby="share-title-count"
                onChange={(event) => setTitle(event.target.value)}
              />
              <span className="share-count" id="share-title-count">
                {title.trim().length}/80 · 8 minimum
              </span>

              <label htmlFor="share-blurb-field">Blurb</label>
              <textarea
                id="share-blurb-field"
                value={blurb}
                rows={3}
                maxLength={280}
                required
                aria-describedby="share-blurb-count"
                onChange={(event) => setBlurb(event.target.value)}
              />
              <span className="share-count" id="share-blurb-count">
                {blurb.trim().length}/280 · 40 minimum
              </span>

              <label htmlFor="share-tags-field">Tags</label>
              <input
                id="share-tags-field"
                value={tags}
                placeholder="circles, radians, trigonometry"
                aria-describedby="share-tags-hint"
                onChange={(event) => setTags(event.target.value)}
              />
              <span className="share-count" id="share-tags-hint">
                Comma-separated, up to five.
              </span>

              <div className="share-row">
                <div>
                  <label htmlFor="share-subject-field">Subject</label>
                  <input
                    id="share-subject-field"
                    value={subject}
                    maxLength={64}
                    placeholder="Mathematics"
                    required
                    onChange={(event) => setSubject(event.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="share-grade-field">Grade (optional)</label>
                  <input
                    id="share-grade-field"
                    type="number"
                    min={1}
                    max={12}
                    step={1}
                    value={grade}
                    onChange={(event) => setGrade(event.target.value)}
                  />
                </div>
              </div>

              <div className="share-row">
                <div>
                  <label htmlFor="share-lang-field">Language</label>
                  <input
                    id="share-lang-field"
                    value={lang}
                    maxLength={12}
                    placeholder="en"
                    aria-describedby="share-lang-hint"
                    onChange={(event) => setLang(event.target.value)}
                  />
                  <span className="share-count" id="share-lang-hint">
                    e.g. en, es, zh-Hans
                  </span>
                </div>
                <div>
                  <label htmlFor="share-handle-field">Display handle (optional)</label>
                  <input
                    id="share-handle-field"
                    value={handle}
                    maxLength={32}
                    placeholder="river-stone"
                    aria-describedby="share-handle-hint"
                    onChange={(event) => setHandle(event.target.value)}
                  />
                  <span className="share-count" id="share-handle-hint">
                    The published handle is assigned by your VClaw account.
                  </span>
                </div>
              </div>

              <fieldset className="share-consent">
                <legend>Consent</legend>
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={publicListing}
                    onChange={(event) => setPublicListing(event.target.checked)}
                  />
                  <span>I agree to publish this Viz in the public listing if a curator approves it.</span>
                </label>
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={adult}
                    onChange={(event) => {
                      setAdult(event.target.checked);
                      if (event.target.checked) {
                        setGuardian(false);
                        setConsentReceipt('');
                      }
                    }}
                  />
                  <span>I am 18 or older.</span>
                </label>
                {!adult && (
                  <label className="toggle">
                    <input
                      type="checkbox"
                      checked={guardian}
                      onChange={(event) => setGuardian(event.target.checked)}
                    />
                    <span>A parent or guardian has consented to this submission.</span>
                  </label>
                )}
                {!adult && guardian && (
                  <>
                    <label htmlFor="share-consent-receipt-field">Guardian consent receipt</label>
                    <textarea
                      id="share-consent-receipt-field"
                      value={consentReceipt}
                      rows={3}
                      aria-describedby="share-consent-receipt-hint"
                      onChange={(event) => setConsentReceipt(event.target.value)}
                    />
                    <span className="share-count" id="share-consent-receipt-hint">
                      Paste the signed receipt from the guardian-consent service. It is sent only to the submit endpoint.
                    </span>
                  </>
                )}
                <p className="share-hint">
                  Only the pseudonymous handle is published. No real name, school, location or account id is sent.
                </p>
              </fieldset>

              {formError && (
                <p className="share-error" role="alert">
                  {formError}
                </p>
              )}
              {result && (
                <p className="share-ok" role="status">
                  Submitted — {STATUS_LABEL[result.state] ?? result.state}.{' '}
                  {result.url && (
                    <a href={result.url} target="_blank" rel="noreferrer">
                      View record
                    </a>
                  )}
                </p>
              )}
              {retryNote && (
                <p className="share-ok" role="status">
                  {retryNote}
                </p>
              )}
              {queued > 0 && !retryNote && (
                <p className="share-warn" role="status">
                  {queued} saved submission{queued === 1 ? '' : 's'} waiting to retry.
                </p>
              )}

              <div className="share-actions">
                <button type="submit" className="share-submit" disabled={submitting}>
                  {submitting ? 'Submitting…' : 'Submit for review'}
                </button>
                <button type="button" className="ghost" onClick={onClose}>
                  Cancel
                </button>
              </div>
            </form>
          </section>

          <section className="share-col share-status" aria-labelledby="share-status-heading">
            <h3 id="share-status-heading">Status</h3>

            <div className="share-auth" aria-live="polite">
              {authLoading && <p className="share-hint">Checking sign-in…</p>}
              {!authLoading && authError && (
                <p className="share-error" role="alert">
                  {authError}
                </p>
              )}
              {!authLoading && !authError && !signedIn && (
                <>
                  <p className="share-hint">Sign in to submit and to see review status.</p>
                  <button type="button" className="ghost" onClick={() => void onSignIn()} disabled={signingIn}>
                    {signingIn ? 'Waiting for the browser…' : 'Sign in'}
                  </button>
                </>
              )}
              {!authLoading && signedIn && (
                <p className="share-hint">
                  Signed in as {auth?.user?.name ?? auth?.user?.email ?? 'a VCC member'}.
                  {!member && ' This account is not in the vcc segment, so submissions will be refused.'}
                </p>
              )}
            </div>

            {statusError && (
              <p className="share-error" role="alert">
                {statusError}{' '}
                <button type="button" className="link" onClick={() => void refreshStatus()}>
                  Retry
                </button>
              </p>
            )}
            {signedIn && !statusError && shows === null && <p className="share-hint">Loading submissions…</p>}
            {signedIn && !statusError && shows !== null && shows.length === 0 && (
              <p className="share-hint">No submissions yet.</p>
            )}
            {signedIn && shows !== null && shows.length > 0 && (
              <ul className="share-shows">
                {shows.map((show) => (
                  <li key={show.id}>
                    <span className="share-show-title">{show.title}</span>
                    <span className={`share-status-chip share-status-${show.status}`}>
                      {STATUS_LABEL[show.status] ?? show.status}
                    </span>
                    {show.updatedAt && <time dateTime={show.updatedAt}>{new Date(show.updatedAt).toLocaleDateString()}</time>}
                    {show.note && <span className="share-show-note">{show.note}</span>}
                  </li>
                ))}
              </ul>
            )}
            <p className="share-hint">Withdrawing a submission arrives in a later release.</p>
          </section>
        </div>
      </div>
    </div>
  );
}
