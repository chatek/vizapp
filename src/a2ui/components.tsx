/**
 * VizMaster's A2UI component catalog pieces for the VizApp renderer: React
 * implementations for the six pinned VizMaster component APIs, plus a safe
 * Markdown component. The component APIs themselves are owned by the MiniApp
 * contract package (`@vizmaster/a2ui/components`) and only consumed here.
 */
import { Fragment } from 'react'
import { createComponentImplementation, type MarkdownComponentProps } from '@a2ui/react'
import {
  CalloutApi,
  FollowUpApi,
  HeadingApi,
  PersonCardApi,
  PRESENCE,
  PromptTipApi,
  VIZSHOW_KIND,
  VIZSHOW_STATUS,
  VIZMASTER_CATALOG_ID,
  VizShowCardApi,
} from '@vizmaster/a2ui/components'

export { VIZMASTER_CATALOG_ID }

export const VIZMASTER_CATALOG_VERSION = '1.0'

export const Heading = createComponentImplementation(HeadingApi, ({ props }) => (
  <header className="vz-heading">
    {props.eyebrow ? <div className="vz-heading__eyebrow">{props.eyebrow}</div> : null}
    <h2 className="vz-heading__text">{props.text}</h2>
  </header>
))

const STATUS_LABEL = {
  queued: 'Queued',
  building: 'Building',
  done: 'Done',
  failed: 'Failed',
} as const

const KIND_LABEL = {
  'viz-math': 'Viz Math',
  'viz-slidev': 'Slidev',
  other: 'Other',
} as const

export const VizShowCard = createComponentImplementation(
  VizShowCardApi,
  ({ props }) => (
    <article className="vz-show-card">
      <div className="vz-show-card__top">
        <h3 className="vz-show-card__title">{props.title}</h3>
        <span className="vz-pill" data-status={props.status}>
          {STATUS_LABEL[props.status]}
        </span>
      </div>
      <div className="vz-show-card__meta">
        <span className="vz-tag">{KIND_LABEL[props.kind]}</span>
        <span className="vz-mono">{props.showId}</span>
        {props.buildId ? <span className="vz-mono">build {props.buildId}</span> : null}
      </div>
      <button
        type="button"
        className="vz-btn vz-btn--accent"
        onClick={() => void props.action()}
      >
        Open show
      </button>
    </article>
  ),
)

export const PersonCard = createComponentImplementation(
  PersonCardApi,
  ({ props }) => {
    const presence = props.presence
    return (
      <div className="vz-person">
        <div className="vz-person__avatar" aria-hidden="true">
          {props.name.slice(0, 1).toUpperCase()}
        </div>
        <div className="vz-person__body">
          <div className="vz-person__name">
            {props.name}
            {presence ? (
              <span className="vz-presence" data-presence={presence}>
                <span className="vz-sr-only">{presence}</span>
              </span>
            ) : null}
          </div>
          <div className="vz-person__handle">{props.handle}</div>
          {props.role ? <div className="vz-person__role">{props.role}</div> : null}
          {props.topics ? <div className="vz-person__topics">{props.topics}</div> : null}
        </div>
      </div>
    )
  },
)

export const PromptTip = createComponentImplementation(
  PromptTipApi,
  ({ props }) => (
    <div className="vz-prompt">
      <div className="vz-prompt__text">{props.text}</div>
      <code className="vz-prompt__code">{props.prompt}</code>
      <button type="button" className="vz-btn" onClick={() => void props.action()}>
        {props.ctaLabel}
      </button>
    </div>
  ),
)

export const Callout = createComponentImplementation(CalloutApi, ({ props }) => {
  const tone = props.tone ?? 'info'
  return (
    <div
      className="vz-callout"
      data-tone={tone}
      role={tone === 'error' ? 'alert' : 'note'}
    >
      {props.title ? <div className="vz-callout__title">{props.title}</div> : null}
      <div className="vz-callout__body">{props.body}</div>
    </div>
  )
})

export const FollowUp = createComponentImplementation(
  FollowUpApi,
  ({ props, buildChild }) => (
    <div className="vz-followup">
      {(props.children ?? []).map((child) => {
        const id = typeof child === 'string' ? child : child.id
        const basePath = typeof child === 'string' ? undefined : child.basePath
        return (
          <Fragment key={`${id}:${basePath ?? ''}`}>
            {buildChild(id, basePath)}
          </Fragment>
        )
      })}
    </div>
  ),
)

/**
 * Safe Markdown: renders the string as escaped React text, never HTML. No
 * sanitizer dependency and no injection surface.
 */
export function SafeMarkdown({ markdown }: MarkdownComponentProps) {
  return <span className="vz-markdown" style={{ whiteSpace: 'pre-wrap' }}>{markdown}</span>
}
