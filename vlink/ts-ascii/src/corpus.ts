/**
 * Random-art corpus. Phrases are rendered on demand through the same text path
 * as /v1/ascii — nothing is pre-rendered, so a new phrase costs nothing until
 * it is requested.
 */

export type Theme = "vlink" | "agent" | "maker" | "status";

export interface Phrase {
  text: string;
  theme: Theme;
}

export const THEMES: Theme[] = ["vlink", "agent", "maker", "status"];

export const PHRASES: Phrase[] = [
  { text: "VLink", theme: "vlink" },
  { text: "hello maker", theme: "vlink" },
  { text: "on the bus", theme: "vlink" },
  { text: "tamagotchi", theme: "vlink" },
  { text: "plug me in", theme: "vlink" },
  { text: "beep boop", theme: "vlink" },
  { text: "wake up", theme: "vlink" },
  { text: "dozing", theme: "vlink" },
  { text: "agents online", theme: "agent" },
  { text: "busy mouth", theme: "agent" },
  { text: "thinking", theme: "agent" },
  { text: "vibes", theme: "agent" },
  { text: "make it so", theme: "agent" },
  { text: "ship it", theme: "agent" },
  { text: "compile", theme: "agent" },
  { text: "no bus", theme: "status" },
  { text: "fabric ready", theme: "status" },
  { text: "degraded", theme: "status" },
  { text: "pairing 120s", theme: "status" },
  { text: "ping", theme: "status" },
  { text: "sulking", theme: "status" },
  { text: "hi mom", theme: "maker" },
  { text: "solder it", theme: "maker" },
  { text: "make something", theme: "maker" },
];

export function phrasesFor(theme: Theme | "all" | undefined): Phrase[] {
  if (theme === undefined || theme === "all") return PHRASES;
  const matching = PHRASES.filter((phrase) => phrase.theme === theme);
  return matching.length > 0 ? matching : PHRASES;
}
