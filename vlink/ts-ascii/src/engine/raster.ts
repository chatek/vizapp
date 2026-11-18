/**
 * Text rasterisation behind a minimal canvas dependency.
 *
 * Forked from ts-ascii-engine `src/utils/canvas-helpers.ts`
 * (renderTextToCanvas, MIT, commit fd27f902). The upstream version reaches for
 * `document.createElement('canvas')`; this fork calls @napi-rs/canvas directly
 * so the same code runs on a headless Bun server.
 */

import { createCanvas, GlobalFonts } from "@napi-rs/canvas";

export const MAX_FONT_SIZE = 400;
export const MIN_FONT_SIZE = 8;
export const ALLOWED_FONT_WEIGHTS = ["normal", "bold", "100", "200", "300", "400", "500", "600", "700", "800", "900"] as const;
export const ALLOWED_FONT_STYLES = ["normal", "italic", "oblique"] as const;

export interface RasterOptions {
  fontSize?: number;
  fontWeight?: string;
  fontStyle?: string;
  /** CSS colour used for the glyphs. */
  color?: string;
  /** CSS colour used for the canvas background. */
  backgroundColor?: string;
  padding?: number;
}

export interface Raster {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

const CSS_COLOR = /^(#[0-9a-fA-F]{3,8}|rgba?\([0-9.,\s%]+\)|[a-zA-Z]{3,20})$/;

/** Register a font file once per process. Safe to call repeatedly. */
export function registerFont(path: string, family: string): boolean {
  try {
    return GlobalFonts.registerFromPath(path, family) !== null;
  } catch {
    return false;
  }
}

export function hasFont(family: string): boolean {
  return Boolean(GlobalFonts.has(family));
}

function validate(options: RasterOptions): Required<Omit<RasterOptions, never>> {
  const fontSize = options.fontSize ?? 64;
  const fontWeight = options.fontWeight ?? "bold";
  const fontStyle = options.fontStyle ?? "normal";
  const color = options.color ?? "#000000";
  const backgroundColor = options.backgroundColor ?? "#ffffff";
  const padding = options.padding ?? 10;

  if (!Number.isInteger(fontSize) || fontSize < MIN_FONT_SIZE || fontSize > MAX_FONT_SIZE) {
    throw new RangeError(`fontSize must be an integer between ${MIN_FONT_SIZE} and ${MAX_FONT_SIZE}`);
  }
  if (!(ALLOWED_FONT_WEIGHTS as readonly string[]).includes(String(fontWeight))) {
    throw new RangeError(`fontWeight must be one of ${ALLOWED_FONT_WEIGHTS.join(", ")}`);
  }
  if (!(ALLOWED_FONT_STYLES as readonly string[]).includes(fontStyle)) {
    throw new RangeError(`fontStyle must be one of ${ALLOWED_FONT_STYLES.join(", ")}`);
  }
  if (!CSS_COLOR.test(color) || !CSS_COLOR.test(backgroundColor)) {
    throw new RangeError("color and backgroundColor must be CSS colour values");
  }
  if (!Number.isInteger(padding) || padding < 0 || padding > 200) {
    throw new RangeError("padding must be an integer between 0 and 200");
  }
  return { fontSize, fontWeight, fontStyle, color, backgroundColor, padding };
}

/**
 * Render one line of text onto an off-screen canvas and return raw RGBA pixels.
 * `family` is a font family already known to @napi-rs/canvas (system or registered).
 */
export function rasterizeText(text: string, family: string, options: RasterOptions = {}): Raster {
  const { fontSize, fontWeight, fontStyle, color, backgroundColor, padding } = validate(options);
  const safeFamily = family.replace(/["'`<>;{}]/g, "");
  const font = `${fontStyle} ${fontWeight} ${fontSize}px "${safeFamily}"`;

  const probe = createCanvas(1, 1).getContext("2d");
  probe.font = font;
  const metrics = probe.measureText(text);
  const width = Math.max(1, Math.ceil(metrics.width + padding * 2));
  const height = Math.max(1, Math.ceil(fontSize * 1.5 + padding * 2));

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas 2D context unavailable");

  // Canvas state resets on resize/creation; set everything after we have the context.
  ctx.font = font;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillStyle = backgroundColor;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = color;
  ctx.fillText(text, padding, padding);

  const image = ctx.getImageData(0, 0, width, height);
  return { data: image.data, width: image.width, height: image.height };
}
