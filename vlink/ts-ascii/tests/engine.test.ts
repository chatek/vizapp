import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { CHARSETS, resolveCharset } from "../src/engine/charset.ts";
import { charForLuminance } from "../src/engine/luminance.ts";
import { registerFont } from "../src/engine/raster.ts";
import { renderTextToAscii } from "../src/engine/text.ts";

const FONT_CANDIDATES = [
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
  "/System/Library/Fonts/Supplemental/Arial.ttf",
];
const fontFile: string = FONT_CANDIDATES.find((path) => existsSync(path)) ?? "";
if (!fontFile) throw new Error("no test font found; install fonts-dejavu-core");
registerFont(fontFile, "Test Sans");
const fontFamily = "Test Sans";

describe("charset + luminance", () => {
  test("preset lookup is case-insensitive and custom ramps pass through", () => {
    expect(resolveCharset("BLOCK")).toBe(CHARSETS.block);
    expect(resolveCharset("standard")).toBe(CHARSETS.standard);
    expect(resolveCharset("@#.")).toBe("@#.");
  });

  test("ramps shorter than 2 characters are refused", () => {
    expect(() => resolveCharset("x")).toThrow(/at least 2 characters/);
  });

  test("luminance extremes map to the ramp ends", () => {
    expect(charForLuminance(0, "@%#.", false)).toBe("@");
    expect(charForLuminance(255, "@%#.", false)).toBe(".");
    expect(charForLuminance(0, "@%#.", true)).toBe(".");
    expect(charForLuminance(255, "@%#.", true)).toBe("@");
  });
});

describe("renderTextToAscii", () => {
  test("renders a non-empty grid of the requested width", () => {
    const result = renderTextToAscii({ text: "VLink", width: 48, fontFamily });
    expect(result.width).toBe(48);
    expect(result.height).toBeGreaterThan(0);
    expect(result.rows).toHaveLength(result.height);
    for (const row of result.rows) expect(row).toHaveLength(48);
    expect(result.text).toBe(result.rows.join("\n"));
    expect(result.text.trim().length).toBeGreaterThan(0);
  });

  test("is deterministic", () => {
    const a = renderTextToAscii({ text: "hello maker", width: 40, fontFamily });
    const b = renderTextToAscii({ text: "hello maker", width: 40, fontFamily });
    expect(a.text).toBe(b.text);
  });

  test("trim removes blank bands that trim:false keeps", () => {
    const trimmed = renderTextToAscii({ text: "VLink", width: 48, fontFamily });
    const untrimmed = renderTextToAscii({ text: "VLink", width: 48, trim: false, fontFamily });
    expect(untrimmed.height).toBeGreaterThanOrEqual(trimmed.height);
    expect(untrimmed.text).toContain(trimmed.text);
  });

  test("refuses empty text, short width and long text", () => {
    expect(() => renderTextToAscii({ text: "   ", fontFamily })).toThrow(/must not be empty/);
    expect(() => renderTextToAscii({ text: "x", width: 7, fontFamily })).toThrow(/width must be/);
    expect(() => renderTextToAscii({ text: "x".repeat(2001), fontFamily })).toThrow(/exceeds 2000/);
  });
});
