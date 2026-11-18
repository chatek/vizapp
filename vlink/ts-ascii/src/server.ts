/**
 * VLink ASCII service — HTTP door for the text-only fork of ts-ascii-engine.
 *
 * Exposed: text -> ASCII, random banner, charset list, health.
 * Not exposed anywhere: image/video input, colour maps, HTML emission.
 */

import { timingSafeEqual } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { loadConfig, type Config } from "./config.ts";
import { CHARSET_NAMES, CHARSETS } from "./engine/charset.ts";
import { registerFont, hasFont } from "./engine/raster.ts";
import { renderTextToAscii, type RenderResult } from "./engine/text.ts";
import { PHRASES, THEMES, phrasesFor, type Theme } from "./corpus.ts";
import { LruCache, RateLimiter } from "./store.ts";

export const VERSION = "0.1.0";

const ALLOWED_FIELDS: Record<string, true> = {
  text: true,
  charset: true,
  width: true,
  height: true,
  inverted: true,
  fontSize: true,
  fontWeight: true,
  fontStyle: true,
  aspectRatio: true,
  trim: true,
  theme: true,
  seed: true,
};

/** Fields a client might send to reach a surface this service deliberately hides. */
const FORBIDDEN_FIELDS: Record<string, true> = {
  image: true,
  images: true,
  img: true,
  src: true,
  url: true,
  video: true,
  canvas: true,
  file: true,
  fontfile: true,
  fontpath: true,
  colored: true,
  colors: true,
  html: true,
  generatecolormap: true,
  backgroundcolor: true,
  color: true,
};

interface ErrorBody {
  v: 1;
  error: { code: string; message: string };
}

interface AsciiBody {
  v: 1;
  text: string;
  rows: string[];
  width: number;
  height: number;
  charset: string;
  processingTimeMs: number;
  cached: boolean;
  phrase?: string;
  theme?: string;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
      ...headers,
    },
  });
}

function fail(status: number, code: string, message: string): Response {
  const body: ErrorBody = { v: 1, error: { code, message } };
  return json(body, status);
}

function readToken(path: string): string {
  const mode = statSync(path).mode & 0o777;
  if (mode & 0o077) {
    throw new Error(`${path} must not be group/world readable (mode ${mode.toString(8)})`);
  }
  const token = readFileSync(path, "utf8").trim();
  if (token.length < 16) throw new Error(`${path} must contain a token of at least 16 characters`);
  return token;
}

function authorized(request: Request, token: string): boolean {
  const header = request.headers.get("authorization") ?? "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7) : "";
  const supplied = bearer || (request.headers.get("x-vlink-token") ?? "");
  const a = Buffer.from(supplied);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

function bodyText(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new HttpError(400, "INVALID_ARGUMENT", `${name} must be a string`);
  return value;
}

function bodyInt(value: unknown, name: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max) {
    throw new HttpError(400, "INVALID_ARGUMENT", `${name} must be an integer between ${min} and ${max}`);
  }
  return n;
}

function bodyBool(value: unknown, name: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (value === true || value === "true" || value === "1") return true;
  if (value === false || value === "false" || value === "0") return false;
  throw new HttpError(400, "INVALID_ARGUMENT", `${name} must be a boolean`);
}

function bodyNumber(value: unknown, name: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n < min || n > max) {
    throw new HttpError(400, "INVALID_ARGUMENT", `${name} must be a number between ${min} and ${max}`);
  }
  return n;
}

export interface App {
  config: Config;
  fetch(request: Request, ip?: string): Promise<Response>;
}

interface RenderParams {
  text: string;
  charset?: string;
  width: number;
  height: number | undefined;
  inverted: boolean;
  fontSize?: number;
  fontWeight?: string;
  fontStyle?: string;
  aspectRatio?: number;
  trim: boolean;
  cache: boolean;
}

export function renderParams(input: Record<string, unknown>, config: Config): RenderParams {
  const known = new Set<string>();
  for (const key of Object.keys(input)) {
    const lowered = key.toLowerCase();
    if (FORBIDDEN_FIELDS[lowered]) {
      throw new HttpError(400, "UNSUPPORTED_FIELD", `${key} is not available on this service (text input only)`);
    }
    if (!ALLOWED_FIELDS[key]) throw new HttpError(400, "UNKNOWN_FIELD", `${key} is not a recognised field`);
    known.add(key);
  }

  const text = bodyText(input.text, "text");
  if (text === undefined) throw new HttpError(400, "MISSING_TEXT", "text is required");
  if (text.length > config.maxTextLength) {
    throw new HttpError(400, "TEXT_TOO_LONG", `text exceeds ${config.maxTextLength} characters`);
  }

  return {
    text,
    charset: bodyText(input.charset, "charset"),
    width: bodyInt(input.width, "width", 8, 200) ?? config.defaultWidth,
    height: bodyInt(input.height, "height", 1, 80),
    inverted: bodyBool(input.inverted, "inverted") ?? false,
    fontSize: bodyInt(input.fontSize, "fontSize", 8, 400),
    fontWeight: bodyText(input.fontWeight, "fontWeight"),
    fontStyle: bodyText(input.fontStyle, "fontStyle"),
    aspectRatio: bodyNumber(input.aspectRatio, "aspectRatio", 0.2, 1.5),
    trim: bodyBool(input.trim, "trim") ?? true,
    cache: bodyBool(input.cache, "cache") ?? true,
  };
}

function asciiBody(result: RenderResult, cached: boolean, phrase?: string, theme?: string): AsciiBody {
  return {
    v: 1,
    text: result.text,
    rows: result.rows,
    width: result.width,
    height: result.height,
    charset: result.charset,
    processingTimeMs: result.processingTimeMs,
    cached,
    ...(phrase === undefined ? {} : { phrase }),
    ...(theme === undefined ? {} : { theme }),
  };
}

export function createApp(config: Config): App {
  if (!registerFont(config.fontFile, config.fontFamily) && !hasFont(config.fontFamily)) {
    throw new Error(`could not register font ${config.fontFile} as "${config.fontFamily}"`);
  }

  const token = config.tokenFile ? readToken(config.tokenFile) : undefined;
  const cache = new LruCache<AsciiBody>(config.cacheEntries);
  const limiter = new RateLimiter(config.rateLimitPerMinute);

  function render(params: RenderParams): AsciiBody {
    const key = JSON.stringify(params);
    if (params.cache) {
      const hit = cache.get(key);
      if (hit) return { ...hit, cached: true };
    }
    const result = renderTextToAscii({
      text: params.text,
      charset: params.charset,
      width: params.width,
      height: params.height,
      inverted: params.inverted,
      fontSize: params.fontSize,
      fontWeight: params.fontWeight,
      fontStyle: params.fontStyle,
      aspectRatio: params.aspectRatio,
      trim: params.trim,
      fontFamily: config.fontFamily,
    });
    const body = asciiBody(result, false);
    if (params.cache) cache.set(key, body);
    return body;
  }

  async function parsePost(request: Request): Promise<Record<string, unknown>> {
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > config.maxBodyBytes) throw new HttpError(413, "BODY_TOO_LARGE", `body exceeds ${config.maxBodyBytes} bytes`);
    const raw = await request.text();
    if (Buffer.byteLength(raw) > config.maxBodyBytes) {
      throw new HttpError(413, "BODY_TOO_LARGE", `body exceeds ${config.maxBodyBytes} bytes`);
    }
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("application/x-www-form-urlencoded")) {
      return Object.fromEntries(new URLSearchParams(raw)) as Record<string, unknown>;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new HttpError(400, "INVALID_JSON", "body must be valid JSON");
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new HttpError(400, "INVALID_BODY", "body must be a JSON object");
    }
    return parsed as Record<string, unknown>;
  }

  async function route(request: Request, ip: string): Promise<Response> {
    const isHead = request.method === "HEAD";
    const method = isHead ? "GET" : request.method;
    const url = new URL(request.url);
    let path = url.pathname;
    // Accept both the edge-prefixed form (/vlink/v1/...) and the origin form
    // (/v1/...), so the service works whether or not the tunnel strips.
    if (config.basePath && (path === config.basePath || path.startsWith(`${config.basePath}/`))) {
      path = path.slice(config.basePath.length) || "/";
    }
    if (path.length > 1 && path.endsWith("/")) path = path.replace(/\/+$/, "");

    if (method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "content-type, authorization, x-vlink-token",
          "access-control-max-age": "86400",
        },
      });
    }

    if (path === "/healthz" || path === "/v1/health") {
      return json({
        v: 1,
        ok: true,
        version: VERSION,
        uptimeSeconds: Math.round(process.uptime()),
        font: config.fontFamily,
        cacheEntries: cache.size,
      });
    }

    if (!limiter.take(ip)) throw new HttpError(429, "RATE_LIMITED", `more than ${config.rateLimitPerMinute} requests this minute`);

    if (token && !authorized(request, token)) {
      throw new HttpError(401, "UNAUTHORIZED", "missing or invalid bearer token");
    }

    if (path === "/v1/charsets" && method === "GET") {
      return json({ v: 1, presets: CHARSETS, names: CHARSET_NAMES, themes: THEMES });
    }

    if (path === "/v1/ascii") {
      const renderResponse = (params: RenderParams): Response => {
        const body = render(params);
        const etag = `"${new Bun.CryptoHasher("sha256").update(JSON.stringify(params)).digest("hex").slice(0, 32)}"`;
        if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { etag } });
        const headers = { "cache-control": "public, max-age=3600", etag };
        if ((request.headers.get("accept") ?? "").includes("text/plain")) {
          return new Response(body.text, {
            status: 200,
            headers: { "content-type": "text/plain; charset=utf-8", ...headers },
          });
        }
        return json(body, 200, headers);
      };
      if (method === "GET") return renderResponse(renderParams(Object.fromEntries(url.searchParams), config));
      if (method === "POST") return renderResponse(renderParams(await parsePost(request), config));
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "use GET or POST");
    }

    if (path === "/v1/ascii/random" && method === "GET") {
      const themeParam = url.searchParams.get("theme") ?? "all";
      if (themeParam !== "all" && !(THEMES as string[]).includes(themeParam)) {
        throw new HttpError(400, "INVALID_ARGUMENT", `theme must be one of all, ${THEMES.join(", ")}`);
      }
      const pool = phrasesFor(themeParam as Theme | "all");
      const seed = url.searchParams.get("seed");
      const pick = seed === null
        ? Math.floor(Math.random() * pool.length)
        : Number(Bun.hash(`${seed}:${themeParam}`) % BigInt(pool.length));
      const phrase = pool[pick] as (typeof PHRASES)[number];

      const input = Object.fromEntries(url.searchParams) as Record<string, unknown>;
      delete input.theme;
      delete input.seed;
      const params = renderParams({ ...input, text: phrase.text }, config);
      const result = renderTextToAscii({
        text: params.text,
        charset: params.charset,
        width: params.width,
        inverted: params.inverted,
        fontSize: params.fontSize,
        fontWeight: params.fontWeight,
        fontStyle: params.fontStyle,
        aspectRatio: params.aspectRatio,
        trim: params.trim,
        fontFamily: config.fontFamily,
      });
      return json(asciiBody(result, false, phrase.text, phrase.theme), 200, { "cache-control": "no-store" });
    }

    throw new HttpError(404, "NOT_FOUND", "not found");
  }

  return {
    config,
    async fetch(request: Request, ip = "127.0.0.1"): Promise<Response> {
      const started = performance.now();
      // Rate-limit key: the real client behind a trusted proxy, else the peer.
      const forwarded = request.headers.get("x-forwarded-for");
      const clientIp =
        request.headers.get("cf-connecting-ip") ??
        (config.trustedProxies.includes(ip) && forwarded
          ? forwarded.split(",")[0]?.trim() || ip
          : ip);
      let response: Response;
      try {
        response = await route(request, clientIp);
      } catch (error) {
        if (error instanceof HttpError) {
          response = fail(error.status, error.code, error.message);
        } else {
          const message = error instanceof Error ? error.message : String(error);
          console.error(JSON.stringify({ level: "error", message, path: new URL(request.url).pathname }));
          response = fail(500, "INTERNAL", "internal error");
        }
      }
      if (request.method === "HEAD") {
        // HEAD carries the GET headers and no body.
        response = new Response(null, { status: response.status, headers: response.headers });
      }
      console.log(
        JSON.stringify({
          level: "info",
          method: request.method,
          path: new URL(request.url).pathname,
          status: response.status,
          ms: Number((performance.now() - started).toFixed(2)),
          ip,
          clientIp,
        }),
      );
      return response;
    },
  };
}

if (import.meta.main) {
  const config = loadConfig();
  const app = createApp(config);
  for (const hostname of config.hosts) {
    let server: ReturnType<typeof Bun.serve>;
    server = Bun.serve({
      hostname,
      port: config.port,
      maxRequestBodySize: config.maxBodyBytes,
      idleTimeout: 30,
      fetch(request): Promise<Response> {
        const ip = request.headers.get("cf-connecting-ip") ?? server.requestIP(request)?.address ?? "127.0.0.1";
        return app.fetch(request, ip);
      },
    });
    console.log(
      JSON.stringify({
        level: "info",
        event: "listening",
        url: `http://${server.hostname}:${server.port}${config.basePath}`,
        font: config.fontFamily,
        fontFile: config.fontFile,
        auth: config.tokenFile ? "bearer" : "none",
        version: VERSION,
      }),
    );
  }
}
