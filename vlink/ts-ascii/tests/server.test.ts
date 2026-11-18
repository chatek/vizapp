import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { createApp, type App } from "../src/server.ts";
import type { Config } from "../src/config.ts";

const FONT_CANDIDATES = [
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
  "/System/Library/Fonts/Supplemental/Arial.ttf",
];
const fontFile: string = FONT_CANDIDATES.find((path) => existsSync(path)) ?? "";
if (!fontFile) throw new Error("no test font found; install fonts-dejavu-core");

function makeApp(overrides: Partial<Config> = {}): App {
  const config: Config = {
    port: 0,
    hosts: ["127.0.0.1"],
    basePath: "",
    fontFile,
    fontFamily: "Test Sans",
    defaultWidth: 48,
    maxTextLength: 200,
    maxBodyBytes: 4096,
    rateLimitPerMinute: 1000,
    cacheEntries: 16,
    tokenFile: undefined,
    trustedProxies: [],
    ...overrides,
  };
  return createApp(config);
}

const get = (app: App, path: string) =>
  app.fetch(new Request(`http://localhost${path}`), "10.0.0.1");

const post = (app: App, path: string, body: unknown) =>
  app.fetch(
    new Request(`http://localhost${path}`, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    }),
    "10.0.0.1",
  );

describe("routes", () => {
  test("healthz reports ok", async () => {
    const app = makeApp();
    const res = await get(app, "/healthz");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; version: string };
    expect(body.ok).toBe(true);
    expect(body.version).toBe("0.1.0");
  });

  test("GET /v1/ascii renders rows", async () => {
    const res = await get(makeApp(), "/v1/ascii?text=VLink&width=32");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { rows: string[]; width: number; charset: string };
    expect(body.width).toBe(32);
    expect(body.rows.length).toBeGreaterThan(0);
    expect(body.rows[0]).toHaveLength(32);
    expect(body.charset.length).toBeGreaterThan(1);
  });

  test("POST /v1/ascii accepts JSON and caches repeats", async () => {
    const app = makeApp();
    const first = (await (await post(app, "/v1/ascii", { text: "VLink", width: 24 })).json()) as { cached: boolean };
    const second = (await (await post(app, "/v1/ascii", { text: "VLink", width: 24 })).json()) as { cached: boolean };
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
  });

  test("random banners are seed-stable", async () => {
    const app = makeApp();
    const a = (await (await get(app, "/v1/ascii/random?seed=42&width=32")).json()) as { phrase: string; text: string };
    const b = (await (await get(app, "/v1/ascii/random?seed=42&width=32")).json()) as { phrase: string; text: string };
    expect(a.phrase).toBe(b.phrase);
    expect(a.text).toBe(b.text);
  });

  test("explicit height pins the grid; Accept text/plain returns raw art", async () => {
    const res = await get(makeApp(), "/v1/ascii?text=VLink&width=24&height=6");
    const body = (await res.json()) as { height: number; rows: string[] };
    expect(body.height).toBeLessThanOrEqual(6);
    const plain = await get(makeApp(), "/v1/ascii?text=VLink&width=24");
    const text = await plain.clone().text();
    expect(text.length).toBeGreaterThan(0);
    const accept = await makeApp().fetch(
      new Request("http://localhost/v1/ascii?text=VLink&width=24", { headers: { accept: "text/plain" } }),
      "10.0.0.1",
    );
    expect(accept.headers.get("content-type")).toContain("text/plain");
    expect(accept.headers.get("etag")).not.toBeNull();
  });

  test("ETag round-trips to 304", async () => {
    const app = makeApp();
    const first = await get(app, "/v1/ascii?text=VLink&width=24");
    const etag = first.headers.get("etag");
    expect(etag).not.toBeNull();
    const second = await app.fetch(
      new Request("http://localhost/v1/ascii?text=VLink&width=24", { headers: { "if-none-match": etag ?? "" } }),
      "10.0.0.1",
    );
    expect(second.status).toBe(304);
  });

  test("HEAD mirrors GET without a body", async () => {
    const app = makeApp();
    const res = await app.fetch(new Request("http://localhost/v1/charsets", { method: "HEAD" }), "10.0.0.1");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.text()).toBe("");
  });

  test("charset presets are listed", async () => {
    const res = await get(makeApp(), "/v1/charsets");
    const body = (await res.json()) as { names: string[]; presets: Record<string, string> };
    expect(body.names).toContain("block");
    expect(body.presets.block).toBe("██▓▒░ ");
  });
});

describe("refusals", () => {
  test("hidden image surface is refused by field name", async () => {
    const res = await post(makeApp(), "/v1/ascii", { text: "x", image: "https://example.com/a.png" });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("UNSUPPORTED_FIELD");
  });

  test("colour and html fields are refused", async () => {
    for (const field of ["colored", "colors", "html", "url", "video"]) {
      const res = await post(makeApp(), "/v1/ascii", { text: "x", [field]: true });
      expect(res.status).toBe(400);
    }
  });

  test("unknown route is 404 and never leaks internals", async () => {
    const res = await get(makeApp(), "/v1/image");
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("NOT_FOUND");
    expect(body.error.message).not.toContain("at ");
  });

  test("over-long text is refused at the service boundary", async () => {
    const res = await get(makeApp(), `/v1/ascii?text=${"a".repeat(201)}`);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("TEXT_TOO_LONG");
  });

  test("rate limiter closes the window", async () => {
    const app = makeApp({ rateLimitPerMinute: 2 });
    await get(app, "/v1/ascii?text=a");
    await get(app, "/v1/ascii?text=b");
    const third = await get(app, "/v1/ascii?text=c");
    expect(third.status).toBe(429);
  });

  test("base path is stripped when configured, and origin paths still work", async () => {
    const app = makeApp({ basePath: "/vlink" });
    expect((await get(app, "/vlink/v1/charsets")).status).toBe(200);
    expect((await get(app, "/v1/charsets")).status).toBe(200);
  });

  test("trusted proxy sets the rate-limit key from X-Forwarded-For", async () => {
    const app = makeApp({ rateLimitPerMinute: 1, trustedProxies: ["100.90.13.44"] });
    const call = (forwarded: string) =>
      app.fetch(
        new Request("http://localhost/v1/ascii?text=a", { headers: { "x-forwarded-for": forwarded } }),
        "100.90.13.44",
      );
    expect((await call("203.0.113.7")).status).toBe(200);
    expect((await call("203.0.113.8")).status).toBe(200); // different client, own bucket
    expect((await call("203.0.113.7")).status).toBe(429);
  });

  test("untrusted peer cannot spoof X-Forwarded-For past the limiter", async () => {
    const app = makeApp({ rateLimitPerMinute: 1 });
    const call = () =>
      app.fetch(
        new Request("http://localhost/v1/ascii?text=a", { headers: { "x-forwarded-for": "198.51.100.9" } }),
        "10.9.9.9",
      );
    await call();
    expect((await call()).status).toBe(429);
  });

  test("malformed JSON is a 400, not a crash", async () => {
    const app = makeApp();
    const res = await app.fetch(
      new Request("http://localhost/v1/ascii", {
        method: "POST",
        body: "{not json",
        headers: { "content-type": "application/json" },
      }),
      "10.0.0.1",
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("INVALID_JSON");
  });
});
