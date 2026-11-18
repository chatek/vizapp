/**
 * Character ramps, dark -> light.
 *
 * Forked from ts-ascii-engine `src/types/interfaces.ts` (CHARSET_MAP, MIT,
 * commit fd27f902). The `CUSTOM` sentinel is dropped: this fork accepts any
 * string of 2..64 characters directly, so a preset name and a custom ramp are
 * the same kind of value.
 */

export const CHARSETS = {
  block: "██▓▒░ ",
  standard: "@%#*+=-:. ",
  minimal: "@+. ",
  extended: '$@B%8&WM#*oahkbdpqwmZO0QLCJUYXzcvunxrjft/\\|()1{}[]?-_+~<>i!lI;:,"^`\'. ',
} as const;

export type CharsetName = keyof typeof CHARSETS;

export const CHARSET_NAMES = Object.keys(CHARSETS) as CharsetName[];

export const MAX_CHARSET_LENGTH = 64;

/** Resolve a preset name or a raw ramp into a usable character string. */
export function resolveCharset(value: string | undefined): string {
  if (value === undefined || value === "") return CHARSETS.block;
  const preset = (CHARSETS as Record<string, string>)[value.toLowerCase()];
  const ramp = preset ?? value;
  if (ramp.length < 2) throw new RangeError("charset must contain at least 2 characters");
  if (ramp.length > MAX_CHARSET_LENGTH) throw new RangeError(`charset exceeds ${MAX_CHARSET_LENGTH} characters`);
  return ramp;
}
