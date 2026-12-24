/**
 * Desktop local build → registry submission chain.
 *
 * Orchestrated by the broker on the HUMAN OIDC leg (the agent-assertion leg
 * never serves a human publication):
 *   1. create/reuse the by-build draft;
 *   2. PATCH consent + reviewed metadata (+ prompt consent);
 *   3. PUT the poster (supplied by the form or captured from the build);
 *   4. PUT the pinned build files;
 *   5. POST submit — each mutation If-Match'd from the previous revision.
 */
import type { VizBuildUploadFile, VizKind, VizLocalSubmission, VizParam, VizPoster, VizRecordPatch, VizShowDraft } from './api'
import { decodePoster } from './api'
import type { LocalBuildData } from './local-build'

/** The subset of the registry client the local submission chain needs. */
export interface LocalSubmitApi {
  createDraftOnly(draft: VizShowDraft): Promise<{ id: string; revision: number }>
  patchRecord(id: string, revision: number, patch: VizRecordPatch): Promise<{ revision: number }>
  uploadPoster(id: string, poster: VizPoster, ifMatch?: string): Promise<{ revision: number }>
  uploadBuild(id: string, files: VizBuildUploadFile[], ifMatch: string): Promise<{ revision: number; rootSha256?: string }>
  submit(id: string, ifMatch?: string, consentReceipt?: string): Promise<{ revision: number; status?: string }>
}

export interface LocalSubmitResult {
  id: string
  state: 'submitted'
  revision: number
  status: string
}

export interface LocalSubmitDeps {
  api: LocalSubmitApi
  readLocalBuild: (buildId: string) => LocalBuildData
  captureBuildPoster?: (buildId: string) => Promise<string | null>
}

/** A typed failure the broker maps straight to an HTTP error. */
export class LocalSubmitError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'LocalSubmitError'
  }
}

/** A custom tutorial id from the BUILD.json lesson stem, else the build slug. */
export function deriveTutorialId(lesson: string | undefined, buildId: string): string {
  const trimmed = (lesson ?? '').trim()
  const base = trimmed.length === 0 ? '' : (trimmed.split(/[/\\]/).pop() ?? '')
  const stem = base.replace(/\.[^.]*$/, '')
  const fromLesson = stem
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, 64)
  if (fromLesson.length > 0) return fromLesson
  const fromBuild = buildId
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, 64)
  return fromBuild.length > 0 ? fromBuild : 'local-build'
}

export async function submitLocalBuild(input: VizLocalSubmission, deps: LocalSubmitDeps): Promise<LocalSubmitResult> {
  const build = deps.readLocalBuild(input.buildId)
  const prompt = build.prompt.trim()
  const promptExcerpt = prompt.length > 0 ? prompt.slice(0, 280) : undefined
  const intentKind = build.intent?.kind
  const kind: VizKind = intentKind === 'vectorplay' || intentKind === 'three' ? intentKind : 'elucim'
  const params: Record<string, VizParam> = build.intent?.params ?? {}
  const frame = build.intent?.frame ?? (kind === 'elucim' ? 0 : undefined)

  // 1. Draft (idempotent per buildId on the server).
  const draft: VizShowDraft = {
    buildId: input.buildId,
    tutorialId: deriveTutorialId(build.lesson, build.buildId),
    kind,
    params,
    ...(frame === undefined ? {} : { frame }),
    reproducible: true,
    title: input.title,
    blurb: input.blurb,
    tags: input.tags,
    subject: input.subject,
    ...(input.grade === undefined ? {} : { grade: input.grade }),
    lang: input.lang,
    ...(input.handle === undefined ? {} : { handle: input.handle }),
    ...(promptExcerpt === undefined ? {} : { promptExcerpt }),
    ...(input.promptPublished === undefined ? {} : { promptPublished: input.promptPublished }),
  }
  const created = await deps.api.createDraftOnly(draft)

  // 2. Human consent union + reviewed metadata (+ prompt consent).
  const promptConsented = input.promptPublished === true && prompt.length > 0
  const patch: VizRecordPatch = {
    consent: input.consent,
    title: input.title,
    blurb: input.blurb,
    tags: input.tags,
    subject: input.subject,
    ...(input.grade === undefined ? {} : { grade: input.grade }),
    lang: input.lang,
    ...(promptConsented ? { prompt, promptPublished: true } : { promptPublished: false }),
  }
  let revision = (await deps.api.patchRecord(created.id, created.revision, patch)).revision

  // 3. Poster: supplied by the form or captured from the build's raw entry.
  let posterDataUrl = input.poster?.dataUrl
  if (posterDataUrl === undefined && deps.captureBuildPoster !== undefined) {
    try {
      posterDataUrl = (await deps.captureBuildPoster(input.buildId)) ?? undefined
    } catch {
      posterDataUrl = undefined
    }
  }
  if (posterDataUrl === undefined) {
    throw new LocalSubmitError(422, 'poster_unavailable', 'A poster could not be captured from this build; supply a poster and retry')
  }
  revision = (await deps.api.uploadPoster(created.id, decodePoster(posterDataUrl), `W/"${revision}"`)).revision

  // 4. Pinned build files (the registry recomputes the manifest server-side).
  const files: VizBuildUploadFile[] = build.files.map(({ path, contentType, data }) => ({ path, contentType, data }))
  revision = (await deps.api.uploadBuild(created.id, files, `W/"${revision}"`)).revision

  // 5. Submit for curator approval.
  const submitted = await deps.api.submit(created.id, `W/"${revision}"`)
  return {
    id: created.id,
    state: 'submitted',
    revision: submitted.revision,
    status: submitted.status ?? 'submitted',
  }
}
