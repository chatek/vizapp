import { useEffect } from 'react';

import type { SharePayload, VizManifest, VizParams } from './contract';

/** A value that survives a JSON round-trip and can reproduce a scene. */
export type VizParamValue = VizParams[string];

/**
 * The loose consent INPUT the share form collects (pre-validation). The
 * payload only ever carries the strict `Consent` union once validated.
 */
export interface ShareConsent {
  publicListing: boolean;
  adult: boolean;
  guardian: boolean;
}


/**
 * The renderer-owned half of a Viz record — defined centrally
 * (`SharePayloadSchema`); the broker adds registry-owned fields and derives
 * the poster artifacts from `poster`.
 */
export type { SharePayload };

/**
 * Client mirror of the scorer catalog in
 * `services/vizregistry/src/curator/manifests.ts`. Keep the two in sync: the
 * registry rejects unknown parameters and out-of-range values.
 */
export const VIZ_MANIFESTS: Record<string, VizManifest> = {
  'unit-circle': {
    id: 'unit-circle',
    kind: 'elucim',
    params: {
      angle: { type: 'number', min: 0, max: 2 * Math.PI },
    },
  },
  'quadratic-functions': {
    id: 'quadratic-functions',
    kind: 'elucim',
    params: {
      a: { type: 'number', min: -10, max: 10 },
      b: { type: 'number', min: -10, max: 10 },
      c: { type: 'number', min: -10, max: 10 },
    },
  },
  'linear-equation-two-vars': {
    id: 'linear-equation-two-vars',
    kind: 'elucim',
    params: {
      a: { type: 'number', min: -10, max: 10 },
      b: { type: 'number', min: -10, max: 10 },
    },
  },
  'vectors-3d': {
    id: 'vectors-3d',
    kind: 'vectorplay',
    params: {
      showSum: { type: 'boolean' },
      showDifference: { type: 'boolean' },
      showCross: { type: 'boolean' },
      showScaled: { type: 'boolean' },
    },
  },
  'solid-geometry': {
    id: 'solid-geometry',
    kind: 'three',
    params: {
      showSphere: { type: 'boolean' },
      showPlane: { type: 'boolean' },
      showSection: { type: 'boolean' },
      depth: { type: 'number', min: 0, max: 1 },
    },
  },
};

const registered = new Map<string, VizParams>();

/** Snapshot the params a mounted tutorial is currently showing. */
export function registerVizState(id: string, params: VizParams): void {
  registered.set(id, { ...params });
}

export function getVizParams(id: string): VizParams | undefined {
  const params = registered.get(id);
  return params ? { ...params } : undefined;
}

/**
 * Validate against the manifest the registry will use. Every manifest param is
 * required; unknown keys are rejected rather than silently dropped.
 */
export function validateVizParams(id: string, params: VizParams): { ok: boolean; errors: string[] } {
  const manifest = Object.hasOwn(VIZ_MANIFESTS, id) ? VIZ_MANIFESTS[id] : undefined;
  if (!manifest) return { ok: false, errors: [`Unknown visualization "${id}".`] };

  const errors: string[] = [];

  for (const [name, spec] of Object.entries(manifest.params)) {
    const value = params[name];
    if (value === undefined) {
      errors.push(`Missing parameter "${name}".`);
      continue;
    }

    switch (spec.type) {
      case 'number':
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          errors.push(`Parameter "${name}" must be a finite number.`);
        } else if (spec.min !== undefined && value < spec.min) {
          errors.push(`Parameter "${name}" must be at least ${spec.min}.`);
        } else if (spec.max !== undefined && value > spec.max) {
          errors.push(`Parameter "${name}" must be at most ${spec.max}.`);
        }
        break;
      case 'boolean':
        if (typeof value !== 'boolean') errors.push(`Parameter "${name}" must be a boolean.`);
        break;
      case 'string':
        if (typeof value !== 'string') {
          errors.push(`Parameter "${name}" must be a string.`);
        } else if (spec.values && !spec.values.includes(value)) {
          errors.push(`Parameter "${name}" must be one of ${spec.values.join(', ')}.`);
        }
        break;
    }
  }

  for (const name of Object.keys(params)) {
    if (!Object.hasOwn(manifest.params, name)) errors.push(`Unknown parameter "${name}".`);
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Publish the tutorial's current params while it is mounted. The effect is
 * keyed on the JSON form so a new object identity with identical values does
 * not re-register on every render.
 */
export function useVizShareState(id: string, params: VizParams): void {
  const key = JSON.stringify(params);

  useEffect(() => {
    registerVizState(id, JSON.parse(key) as VizParams);
    return () => {
      const current = registered.get(id);
      if (current && JSON.stringify(current) === key) registered.delete(id);
    };
  }, [id, key]);
}
