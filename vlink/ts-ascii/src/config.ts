/**
 * Runtime configuration. Every value has a safe default; nothing secret is
 * read unless VLINK_ASCII_TOKEN_FILE points at a 0600 file.
 */

import { existsSync } from "node:fs";

export interface Config {
  port: number;
  /** One or more bind addresses, comma-separated in HOST. */
  hosts: string[];
  /** Optional path prefix the edge forwards (e.g. "/vlink"). */
  basePath: string;
  fontFile: string;
  fontFamily: string;
  defaultWidth: number;
  maxTextLength: number;
  maxBodyBytes: number;
  rateLimitPerMinute: number;
  cacheEntries: number;
  tokenFile: string | undefined;
  /** Reverse proxies whose X-Forwarded-For may set the rate-limit key. */
  trustedProxies: string[];
}

const BUNDLED_FONT = "assets/fonts/IBMPlexSans-Regular.ttf";
const SYSTEM_FONTS = [
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
];

function int(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function fontFile(): string {
  const explicit = process.env.VLINK_ASCII_FONT_FILE;
  if (explicit) {
    if (!existsSync(explicit)) throw new Error(`VLINK_ASCII_FONT_FILE not found: ${explicit}`);
    return explicit;
  }
  const candidates = [BUNDLED_FONT, ...SYSTEM_FONTS];
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  throw new Error(`no usable font found (looked for ${candidates.join(", ")}); set VLINK_ASCII_FONT_FILE`);
}

function basePath(): string {
  const raw = process.env.VLINK_ASCII_BASE_PATH ?? "";
  if (raw === "" || raw === "/") return "";
  const normalized = raw.startsWith("/") ? raw : `/${raw}`;
  return normalized.replace(/\/+$/, "");
}

export function loadConfig(): Config {
  return {
    port: int("PORT", 8099, 1, 65535),
    hosts: (process.env.HOST ?? "127.0.0.1").split(",").map((h) => h.trim()).filter((h) => h.length > 0),
    basePath: basePath(),
    fontFile: fontFile(),
    fontFamily: process.env.VLINK_ASCII_FONT_FAMILY ?? "VLINK Sans",
    defaultWidth: int("VLINK_ASCII_DEFAULT_WIDTH", 48, 8, 200),
    maxTextLength: int("VLINK_ASCII_MAX_TEXT", 200, 1, 2000),
    maxBodyBytes: int("VLINK_ASCII_MAX_BODY", 4096, 256, 65536),
    rateLimitPerMinute: int("VLINK_ASCII_RATE_LIMIT", 120, 1, 100000),
    cacheEntries: int("VLINK_ASCII_CACHE_ENTRIES", 256, 0, 4096),
    tokenFile: process.env.VLINK_ASCII_TOKEN_FILE || undefined,
    trustedProxies: (process.env.VLINK_ASCII_TRUSTED_PROXIES ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
  };
}
