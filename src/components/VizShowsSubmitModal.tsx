import { useState } from 'react'
import type { RegistryLink, RegistryLocalSubmitInput, RegistryLocalSubmitOutcome, VizshowBuild } from '@/types/api'
import { Modal } from './ui'

export interface VizShowsSubmitModalProps {
  build: VizshowBuild
  link?: RegistryLink
  onClose(): void
  onSubmit(input: RegistryLocalSubmitInput): Promise<RegistryLocalSubmitOutcome>
}

function initialTitle(prompt: string, buildId: string): string {
  const trimmed = prompt.trim()
  const candidate = trimmed.length >= 8 ? trimmed : `VizShow ${buildId}`
  const bounded = candidate.slice(0, 80).trimEnd()
  return bounded.length >= 8 ? bounded : `VizShow ${buildId}`.slice(0, 80)
}

function initialBlurb(prompt: string): string {
  const trimmed = prompt.trim()
  if (trimmed.length >= 40) return trimmed.slice(0, 280).trimEnd()
  const fallback = `Built in the VizMaster desktop workspace. Prompt: ${trimmed}`.trimEnd()
  return fallback.length > 280 ? `${fallback.slice(0, 277)}...` : fallback
}

/** Small review dialog for submitting one ready local build for curator approval. */
export function VizShowsSubmitModal({ build, link, onClose, onSubmit }: VizShowsSubmitModalProps) {
  const prompt = build.prompt ?? ''
  const [title, setTitle] = useState(() => initialTitle(prompt, build.id))
  const [blurb, setBlurb] = useState(() => initialBlurb(prompt))
  const [tags, setTags] = useState('vizshow')
  const [subject, setSubject] = useState('general')
  const [lang, setLang] = useState('en')
  const [grade, setGrade] = useState('')
  const [publicListing, setPublicListing] = useState(false)
  const [adult, setAdult] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitted, setSubmitted] = useState(false)

  const close = () => {
    if (!submitting) onClose()
  }

  const submit = async () => {
    if (submitting || submitted || !publicListing || !adult) return
    setSubmitting(true)
    setError(null)
    const parsedTags = tags
      .split(',')
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0)
    const parsedGrade = grade.trim().length === 0 ? undefined : Number(grade)
    const input: RegistryLocalSubmitInput = {
      buildId: build.id,
      title: title.trim(),
      blurb: blurb.trim(),
      tags: parsedTags,
      subject: subject.trim(),
      ...(parsedGrade === undefined || !Number.isFinite(parsedGrade) ? {} : { grade: parsedGrade }),
      lang: lang.trim(),
      consent: { publicListing: true, adult: true, guardian: false },
    }
    try {
      const outcome = await onSubmit(input)
      if (outcome.status === 'ok') {
        setSubmitted(true)
        return
      }
      setError(outcome.error ?? (outcome.status === 'auth_required' ? 'Sign in to submit VizShows for review.' : 'Could not submit this VizShow.'))
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Could not submit this VizShow.')
    } finally {
      setSubmitting(false)
    }
  }

  const linkStatus = link === undefined ? 'Not submitted yet' : link.status
  const canSubmit = publicListing && adult && !submitting && !submitted

  return (
    <Modal
      title="Submit for review"
      onClose={close}
      footer={
        <>
          <button type="button" className="button" onClick={close} disabled={submitting}>
            {submitted ? 'Close' : 'Cancel'}
          </button>
          <button type="submit" form="vizshows-submit-form" className="button button--primary" disabled={!canSubmit}>
            {submitting ? 'Submitting…' : submitted ? 'Submitted' : 'Submit for review'}
          </button>
        </>
      }
    >
      <p className="modal-intro">
        Review the public listing details for <strong>{build.id}</strong>, then submit this build for curator approval.
      </p>
      <p className="modal-intro" role="status">
        Registry link status: <strong>{linkStatus}</strong>
      </p>
      <form
        id="vizshows-submit-form"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <label className="field">
          <span>Title</span>
          <input value={title} onChange={(event) => setTitle(event.target.value)} minLength={8} maxLength={80} disabled={submitting || submitted} />
        </label>
        <label className="field">
          <span>Blurb</span>
          <textarea value={blurb} onChange={(event) => setBlurb(event.target.value)} minLength={40} maxLength={280} rows={3} disabled={submitting || submitted} />
        </label>
        <label className="field">
          <span>
            Tags <small>(comma-separated, up to 8)</small>
          </span>
          <input value={tags} onChange={(event) => setTags(event.target.value)} disabled={submitting || submitted} />
        </label>
        <label className="field">
          <span>Subject</span>
          <input value={subject} onChange={(event) => setSubject(event.target.value)} maxLength={64} disabled={submitting || submitted} />
        </label>
        <label className="field">
          <span>Language</span>
          <input value={lang} onChange={(event) => setLang(event.target.value)} maxLength={12} disabled={submitting || submitted} />
        </label>
        <label className="field">
          <span>
            Grade <small>(optional)</small>
          </span>
          <input type="number" min={1} max={12} value={grade} onChange={(event) => setGrade(event.target.value)} disabled={submitting || submitted} />
        </label>
        <fieldset className="viz-submit-consent" disabled={submitting || submitted}>
          <legend>Publication consent</legend>
          <label>
            <input type="checkbox" checked={publicListing} onChange={(event) => setPublicListing(event.target.checked)} /> I have the right to publish this VizShow and consent to its public listing.
          </label>
          <label>
            <input type="checkbox" checked={adult} onChange={(event) => setAdult(event.target.checked)} /> I confirm I am an adult (18 or older) granting this consent myself.
          </label>
        </fieldset>
      </form>
      {error === null ? null : (
        <p className="modal-intro" role="alert">
          {error}
        </p>
      )}
      {submitted ? (
        <p className="modal-intro" role="status">
          Submitted for review — curator approval decides when it appears publicly.
        </p>
      ) : null}
    </Modal>
  )
}
