/**
 * Perceptual luminance and ramp mapping.
 *
 * Forked from ts-ascii-engine `src/utils/canvas-helpers.ts`
 * (calculateLuminance / luminanceToChar, MIT, commit fd27f902).
 */

/** Rec. 601 luma, 0..255. */
export function luminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/** Map 0..255 luminance onto a ramp ordered dark -> light. */
export function charForLuminance(value: number, charset: string, inverted: boolean): string {
  const normalized = value / 255;
  const adjusted = inverted ? 1 - normalized : normalized;
  const index = Math.max(0, Math.min(charset.length - 1, Math.floor(adjusted * (charset.length - 1))));
  return charset[index] as string;
}
