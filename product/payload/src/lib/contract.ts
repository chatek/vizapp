/**
 * The VizMaster contract types this app consumes — vendored.
 *
 * Provenance: these four shapes mirror `schema/src/api.ts` +
 * `schema/src/vizshow.ts` in the VizMaster monorepo (`@vizmaster/schema`, a
 * PRIVATE workspace package that is not published to npm). The default-project
 * payload is distributed standalone, so it cannot declare that workspace
 * dependency: `npm ci` in a fresh payload would resolve `@vizmaster/schema@*`
 * against the public registry and fail 404 — which is exactly what happened
 * before this file existed.
 *
 * Only TYPE-ONLY imports were involved (no runtime value is needed), so the
 * payload carries the shapes instead of the package. Update BOTH sides when the
 * wire contract changes; the registry remains the validating authority — these
 * declarations only type the client's own payload construction.
 */

export type VizKind = 'elucim' | 'vectorplay' | 'three';

/** A value that survives a JSON round-trip and can reproduce a scene. */
export type VizParamValue = number | boolean | string;

export type VizParams = Record<string, VizParamValue>;

/** Catalog entry the registry validates tutorial parameters against. */
export interface VizParamSpec {
  type: 'number' | 'boolean' | 'string';
  min?: number;
  max?: number;
  values?: string[];
}

export interface VizManifest {
  id: string;
  kind: VizKind;
  params: Record<string, VizParamSpec>;
}

/** Public authorship is keyed-pseudonymous (`subHmac`), never a raw subject. */
export type Provenance = { kind: 'human' } | { kind: 'agent'; tool: string; model?: string };

/** Adult publishers have `adult: true`; minors carry guardian consent. */
export type Consent =
  | { publicListing: boolean; adult: true; guardian: false }
  | { publicListing: boolean; adult: false; guardian: true };

/**
 * The renderer-owned half of a Viz submission. The desktop broker adds the
 * registry-owned fields (id/revision/author/status/timestamps) and derives the
 * poster artifacts from `poster`.
 */
export interface SharePayload {
  tutorialId: string;
  kind: VizKind;
  params: VizParams;
  frame?: number;
  reproducible: boolean;
  title: string;
  blurb: string;
  tags: string[];
  subject: string;
  grade?: number;
  lang: string;
  provenance: Provenance;
  promptExcerpt?: string;
  consent: Consent;
  /** PNG data URL produced by capturePoster. */
  poster: string;
}

/** The desktop injection contract: `window.__vizshare = { port, cap }`. */
export interface VizShareBridge {
  port: number;
  cap: string;
}
