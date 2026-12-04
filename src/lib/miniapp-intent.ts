/**
 * Mini-app routing for the first phrase of a user prompt.
 *
 * Only the opening phrase counts: an ordinary mention of "presentation" or "vizshow" later in a
 * sentence must not change where the prompt goes. Pure text in, text out — no UI, no state.
 */

export type MiniappIntent = 'viz-math' | 'viz-slidev'

export const MINIAPP_ROUTING_BEGIN = '===== BEGIN VIZMASTER APP ROUTING ====='
export const MINIAPP_ROUTING_END = '===== END VIZMASTER APP ROUTING ====='

// Anchored phrase: verb, optional "me", optional "a". The trailing `\s+` keeps "makeover" out.
const VERB_PREFIX = String.raw`^\s*(?:make|create|generate|build)\s+(?:me\s+)?(?:a\s+)?`
const VIZSHOW_PATTERN = new RegExp(`${VERB_PREFIX}vizshow\\b`, 'i')
const SLIDES_PATTERN = new RegExp(`${VERB_PREFIX}(?:slides|slide\\s+deck|presentation)\\b`, 'i')

/**
 * Which mini-app the prompt's opening phrase asks for, or `null` when it opens with anything else.
 * VizShow wins when a phrase could read as either ("make a vizshow slide deck").
 */
export function detectMiniappIntent(prompt: string): MiniappIntent | null {
  if (VIZSHOW_PATTERN.test(prompt)) return 'viz-math'
  if (SLIDES_PATTERN.test(prompt)) return 'viz-slidev'
  return null
}

const ROUTING_BLOCK: Record<MiniappIntent, string> = {
  'viz-math': [
    MINIAPP_ROUTING_BEGIN,
    'App: viz-math',
    'The user explicitly requested an interactive math/visual VizShow. Use the `buildVizShow` tool from the active project `.omp/tools/build-vizshow.ts`; do not build a slide deck; do not ask which app.',
    MINIAPP_ROUTING_END,
  ].join('\n'),
  'viz-slidev': [
    MINIAPP_ROUTING_BEGIN,
    'App: viz-slidev',
    'The user explicitly requested a slide deck. Use `viz_slidev_build` when available; otherwise read `MiniApp/viz-slidev/AGENTS.md` from the VizMaster repo and author `slides.md`. If neither is available, say the viz-slidev extension must be installed; do not substitute a VizShow; do not ask which app.',
    MINIAPP_ROUTING_END,
  ].join('\n'),
}

/**
 * Append the routing block for `intent` after the visible prompt, which is left byte-for-byte
 * intact. A prompt that already carries the block (or has no intent) is returned unchanged.
 */
export function appendMiniappRoutingBlock(prompt: string, intent: MiniappIntent | null): string {
  if (!intent || prompt.includes(MINIAPP_ROUTING_BEGIN)) return prompt
  return `${prompt}\n\n${ROUTING_BLOCK[intent]}`
}
