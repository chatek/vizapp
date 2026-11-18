/**
 * Render one phrase to stdout — useful for determinism checks and ops smoke tests.
 *
 *   bun run scripts/render.ts "VLink" [width] [charset]
 */

import { existsSync } from "node:fs";
import { registerFont } from "../src/engine/raster.ts";
import { renderTextToAscii } from "../src/engine/text.ts";

const FONT_CANDIDATES = [
  process.env.VLINK_ASCII_FONT_FILE,
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
  "/System/Library/Fonts/Supplemental/Arial.ttf",
].filter((path): path is string => typeof path === "string" && path.length > 0);

const fontFile = FONT_CANDIDATES.find((path) => existsSync(path));
if (!fontFile) {
  console.error("no font found; set VLINK_ASCII_FONT_FILE or install fonts-dejavu-core");
  process.exit(1);
}

const family = "RenderSans";
registerFont(fontFile, family);

const text = process.argv[2];
if (!text) {
  console.error('usage: bun run scripts/render.ts "text" [width] [charset]');
  process.exit(2);
}

const width = process.argv[3] ? Number(process.argv[3]) : 48;
const charset = process.argv[4];

const result = renderTextToAscii({ text, width, charset, fontFamily: family });
process.stdout.write(`${result.text}\n`);
console.error(JSON.stringify({ width: result.width, height: result.height, charset: result.charset }));
