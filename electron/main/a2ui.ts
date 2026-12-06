/**
 * A2UI v1.0 wire-message validation.
 *
 * Pure module: no Electron, IPC, renderer, or dependency imports.
 * Feature flag is default-off; invalid messages drop their surface as a whole.
 */

export const A2UI_CATALOG_ID = "https://vizmaster.app/a2ui/catalog/v1";

const KNOWN_KINDS = [
  "createSurface",
  "updateComponents",
  "updateDataModel",
  "deleteSurface",
] as const;

type A2uiKind = (typeof KNOWN_KINDS)[number];

export function isA2uiEnabled(): boolean {
  return process.env.VIZMASTER_A2UI === "1";
}

export interface A2uiValidationResult {
  ok: boolean;
  reason?: string;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Pure validator for a single A2UI message. Accepts only JSON objects with
 * version "1.0", the VizMaster catalog id, exactly one known kind key, and a
 * non-empty string surfaceId for every kind.
 */
export function validateA2uiMessage(value: unknown): A2uiValidationResult {
  if (!isJsonObject(value)) {
    return { ok: false, reason: "message must be a JSON object" };
  }

  if (value.version !== "1.0") {
    return { ok: false, reason: 'version must be "1.0"' };
  }

  if ("catalogId" in value) {
    if (!isHttpUrl(value.catalogId)) {
      return { ok: false, reason: "catalogId must be an http(s) URL" };
    }
    if (value.catalogId !== A2UI_CATALOG_ID) {
      return { ok: false, reason: "catalogId is not the VizMaster A2UI catalog" };
    }
  }

  const kinds = KNOWN_KINDS.filter((kind) => kind in value);
  if (kinds.length === 0) {
    return { ok: false, reason: "message has no known kind key" };
  }
  if (kinds.length > 1) {
    return { ok: false, reason: "message must contain exactly one kind key" };
  }
  const kind = kinds[0];

  const surfaceId = value.surfaceId;
  if (typeof surfaceId !== "string" || surfaceId.length === 0) {
    return { ok: false, reason: `${kind}: surfaceId must be a non-empty string` };
  }

  if (kind === "createSurface") {
    if (value.sendDataModel !== false) {
      return { ok: false, reason: "createSurface requires sendDataModel === false" };
    }
    if ("components" in value && !Array.isArray(value.components)) {
      return { ok: false, reason: "createSurface: components must be an array" };
    }
    if ("dataModel" in value && !isJsonObject(value.dataModel)) {
      return { ok: false, reason: "createSurface: dataModel must be an object" };
    }
  }

  if (kind === "updateComponents") {
    if (!Array.isArray(value.updateComponents) || value.updateComponents.length === 0) {
      return { ok: false, reason: "updateComponents: components must be a non-empty array" };
    }
  }

  return { ok: true };
}

export interface A2uiBatchResult {
  surfaces: Array<{ surfaceId: string; messages: unknown[] }>;
  rejected: Array<{ surfaceId: string | null; reason: string; value?: unknown }>;
}

function extractSurfaceId(value: unknown): string | null {
  if (!isJsonObject(value)) return null;
  const kinds = KNOWN_KINDS.filter((kind) => kind in value);
  if (kinds.length !== 1) return null;
  const surfaceId = value.surfaceId;
  return typeof surfaceId === "string" && surfaceId.length > 0 ? surfaceId : null;
}

/**
 * Validate a batch of A2UI messages grouped by surfaceId. If any message for a
 * surface is invalid, every message for that surface is dropped (the surface is
 * dropped whole). Unknown-kind or missing-surface rejections report
 * surfaceId: null and never poison a valid surface.
 */
export function validateA2uiBatch(values: unknown[]): A2uiBatchResult {
  const rejected: A2uiBatchResult["rejected"] = [];

  const grouped = new Map<string, unknown[]>();
  const invalidSurfaces = new Set<string>();

  for (const value of values) {
    const result = validateA2uiMessage(value);
    if (result.ok) {
      const surfaceId = extractSurfaceId(value) as string;
      const list = grouped.get(surfaceId);
      if (list) list.push(value);
      else grouped.set(surfaceId, [value]);
    } else {
      const surfaceId = extractSurfaceId(value);
      if (surfaceId !== null) invalidSurfaces.add(surfaceId);
      rejected.push({
        surfaceId,
        reason: result.reason ?? "invalid message",
        value,
      });
    }
  }

  const surfaces: A2uiBatchResult["surfaces"] = [];
  for (const [surfaceId, messages] of grouped) {
    if (invalidSurfaces.has(surfaceId)) continue;
    surfaces.push({ surfaceId, messages });
  }

  return { surfaces, rejected };
}
