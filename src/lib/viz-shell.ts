/**
 * Local entry point for the shared Viz shell contract.
 *
 * The desktop shelf defaults to local builds; the hosted surface defaults to
 * the public catalog. Sprint 1 publishes the contract only — the VizShows
 * surface adoption lands with the local shell work.
 */
import {
  cardsFromLocalShelf,
  parseVizShelfState,
  serializeVizShelfState,
} from '@vizmaster/viz-shell-contract';
import type { VizCard, VizShelfState } from '@vizmaster/viz-shell-contract';

export const LOCAL_SHELF_DEFAULTS = { source: 'local' } as const;

export function parseLocalShelfState(input: string | URLSearchParams): VizShelfState {
  return parseVizShelfState(input, LOCAL_SHELF_DEFAULTS);
}

export function serializeLocalShelfState(state: VizShelfState): string {
  return serializeVizShelfState(state, LOCAL_SHELF_DEFAULTS);
}

export { cardsFromLocalShelf };
export type { VizCard };
