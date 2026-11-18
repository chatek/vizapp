/**
 * Text -> ASCII rows.
 *
 * Forked from ts-ascii-engine (`AsciiGenerator.convertText` +
 * `utils/canvas-helpers` sampling, MIT, commit fd27f902). Image/video input,
 * colour maps and HTML emission are intentionally absent: this fork's only
 * input is a string.
 */

import { resolveCharset } from "./charset.ts";
import { charForLuminance, luminance } from "./luminance.ts";
import { rasterizeText, type Raster } from "./raster.ts";

export const MAX_TEXT_LENGTH = 2000;
export const MAX_CELLS = 24000;

export interface RenderOptions {
  text: string;
  /** Preset name (`block`, `standard`, `minimal`, `extended`) or a custom ramp. */
  charset?: string;
  /** Grid width in characters. Height follows the rendered aspect ratio. */
  width?: number;
  /** Explicit grid height; overrides the aspect-ratio derivation. */
  height?: number;
  /** Threshold inversion: light glyphs become dense characters. */
  inverted?: boolean;
  fontSize?: number;
  fontWeight?: string;
  fontStyle?: string;
  /** Character cell height / width, used to correct for non-square cells. */
  aspectRatio?: number;
  /** Drop fully blank leading/trailing rows (background colour rows). */
  trim?: boolean;
  /** Font family that has been registered with @napi-rs/canvas. */
  fontFamily: string;
}

export interface RenderResult {
  rows: string[];
  text: string;
  width: number;
  height: number;
  charset: string;
  processingTimeMs: number;
}

function assertRange(name: string, value: number, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function sampleCell(raster: Raster, x0: number, y0: number, x1: number, y1: number): number {
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    const rowOffset = y * raster.width;
    for (let x = x0; x < x1; x++) {
      const i = (rowOffset + x) * 4;
      const alpha = (raster.data[i + 3] ?? 255) / 255;
      const r = (raster.data[i] ?? 0) * alpha;
      const g = (raster.data[i + 1] ?? 0) * alpha;
      const b = (raster.data[i + 2] ?? 0) * alpha;
      sum += luminance(r, g, b);
      count++;
    }
  }
  return count === 0 ? 0 : sum / count;
}

export function renderTextToAscii(options: RenderOptions): RenderResult {
  const started = performance.now();

  const raw = options.text;
  if (typeof raw !== "string") throw new TypeError("text must be a string");
  const text = raw.replace(/[\r\n\t]+/g, " ").trim();
  if (text.length === 0) throw new RangeError("text must not be empty");
  if (text.length > MAX_TEXT_LENGTH) throw new RangeError(`text exceeds ${MAX_TEXT_LENGTH} characters`);

  const charset = resolveCharset(options.charset);
  const width = assertRange("width", options.width ?? 48, 8, 200);
  const aspectRatio = options.aspectRatio ?? 0.5;
  if (!(aspectRatio >= 0.2 && aspectRatio <= 1.5)) throw new RangeError("aspectRatio must be between 0.2 and 1.5");
  const inverted = options.inverted ?? false;
  const fontFamily = options.fontFamily;

  const raster = rasterizeText(text, fontFamily, {
    fontSize: options.fontSize,
    fontWeight: options.fontWeight,
    fontStyle: options.fontStyle,
  });

  const height = options.height === undefined
    ? Math.max(1, Math.floor((raster.height / raster.width) * width * aspectRatio))
    : assertRange("height", options.height, 1, 80);
  if (width * height > MAX_CELLS) throw new RangeError(`grid exceeds ${MAX_CELLS} cells (${width}x${height})`);

  const cellWidth = raster.width / width;
  const cellHeight = raster.height / height;
  const rows: string[] = [];
  for (let gy = 0; gy < height; gy++) {
    let row = "";
    const y0 = Math.floor(gy * cellHeight);
    const y1 = Math.max(y0 + 1, Math.floor((gy + 1) * cellHeight));
    for (let gx = 0; gx < width; gx++) {
      const x0 = Math.floor(gx * cellWidth);
      const x1 = Math.max(x0 + 1, Math.floor((gx + 1) * cellWidth));
      const value = sampleCell(raster, x0, y0, Math.min(x1, raster.width), Math.min(y1, raster.height));
      row += charForLuminance(value, charset, inverted);
    }
    rows.push(row);
  }

  const trimmed = options.trim === false ? rows : trimBlankRows(rows, charset, inverted);

  return {
    rows: trimmed,
    text: trimmed.join("\n"),
    width,
    height: trimmed.length,
    charset,
    processingTimeMs: Number((performance.now() - started).toFixed(3)),
  };
}

/** Blank = the ramp end that maps to the canvas background. */
function trimBlankRows(rows: string[], charset: string, inverted: boolean): string[] {
  const blank = inverted ? charset[0] : charset[charset.length - 1];
  if (blank === undefined) return rows;
  let start = 0;
  let end = rows.length;
  while (start < end && isBlank(rows[start], blank)) start++;
  while (end > start && isBlank(rows[end - 1], blank)) end--;
  return rows.slice(start, end);
}

function isBlank(row: string | undefined, blank: string): boolean {
  if (row === undefined) return true;
  for (const char of row) if (char !== blank) return false;
  return true;
}
