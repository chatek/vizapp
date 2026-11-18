# ts-ascii — VLink text→ASCII HTTP service

Text-only HTTP door built on the `ts-ascii-engine` fork (`vendors/ts-ascii-engine`,
MIT, pin `fd27f902`). One job: turn a string into monospace ASCII art that the
VLink panel (320×172, no touch) and any agent can fetch.

**Status:** service code + tests complete (24 passing); deployed on the
`vclawhk2` incus container (ct18, the VizMaster runtime) listening on
`127.0.0.1:8099` **and** `100.106.171.112:8099` (tailnet). The former host
`vclaw-omp` still serves until the edge upstream is switched and is then
removed. Edge: **VPS nginx `/vlink` proxy at the apex**
(applied by vizmaster-lead, §9); the `vlink.vizmaster.app` tunnel route is
prepared but **deferred by the operator (2026-11-19)** until they run the
connector. Auth: none (operator decision). Rate limit: 120/min per client.

| | |
|---|---|
| Runtime | Bun ≥ 1.4 (container has 1.4.3) |
| Native dep | `@napi-rs/canvas` (prebuilt linux-x64) — rasterises text with a real font |
| Font | DejaVu Sans Bold (`fonts-dejavu-core`); override with `VLINK_ASCII_FONT_FILE` |
| Origin bind | `127.0.0.1:8099` (add the tailnet address only for a foreign-host tunnel) |
| State | none — no database, no disk writes, no NATS |

---

## 1. What is exposed, and what is not

Exposed routes are **text input only**. Image, video, canvas, colour-map and HTML
output are not routes, not query parameters, and not body fields.

| Route | Method | Purpose |
|---|---|---|
| `/healthz` · `/v1/health` | GET | liveness + version + cache size (bypasses rate limit) |
| `/v1/charsets` | GET | preset ramps and themes |
| `/v1/ascii` | GET, POST | render `text` → ASCII rows |
| `/v1/ascii/random` | GET | deterministic-or-random banner from the corpus |

Every request accepts only these fields: `text`, `charset`, `width`, `inverted`,
`fontSize`, `fontWeight`, `fontStyle`, `aspectRatio`, `trim`, `theme`, `seed`.
Anything else is refused:

| Client tries | Response |
|---|---|
| `image`, `images`, `img`, `src`, `url`, `video`, `canvas`, `file`, `fontfile`, `fontpath` | `400 UNSUPPORTED_FIELD` |
| `colored`, `colors`, `color`, `backgroundColor`, `html`, `generateColorMap` | `400 UNSUPPORTED_FIELD` |
| any other unknown field | `400 UNKNOWN_FIELD` |
| any other path (`/v1/image`, `/v1/video`, …) | `404 NOT_FOUND` |

The refusal is by field name at the boundary, and the fork has no image code at
all — two independent reasons the hidden surface stays hidden.

---

## 2. API

### `GET /v1/ascii` · `POST /v1/ascii`

```bash
# quick render, device-friendly width
curl -s 'http://127.0.0.1:8099/v1/ascii?text=VLink&width=48&charset=block'

# JSON body, inverted glyphs
curl -s -X POST http://127.0.0.1:8099/v1/ascii \
  -H 'content-type: application/json' \
  -d '{"text":"hello maker","width":40,"inverted":true,"fontSize":72}'
```

Response:

```json
{
  "v": 1,
  "text": "▒██▒  ░▓██...",
  "rows": ["▒██▒  ░▓██...", "..."],
  "width": 48,
  "height": 11,
  "charset": "██▓▒░ ",
  "processingTimeMs": 0.9,
  "cached": false
}
```

`rows` is the device contract: no client-side splitting, each row is exactly
`width` characters, blank bands already trimmed (`trim:false` keeps them).

Parameters:

| Field | Type | Default | Notes |
|---|---|---|---|
| `text` | string | — | required, 1..200 chars (`VLINK_ASCII_MAX_TEXT`), newlines/tabs collapse to spaces |
| `charset` | string | `block` | preset name (`block`, `standard`, `minimal`, `extended`) or 2..64 char ramp, dark→light |
| `width` | int | `48` | 8..200 columns |
| `height` | int | derived | 1..80 rows; overrides the aspect-ratio derivation (device profile: `width=40&height=18`) |
| `inverted` | bool | `false` | swap dark/light mapping |
| `fontSize` | int | `64` | 8..400 px |
| `fontWeight` | string | `bold` | `normal`, `bold`, `100`..`900` |
| `fontStyle` | string | `normal` | `normal`, `italic`, `oblique` |
| `aspectRatio` | number | `0.5` | cell height/width, 0.2..1.5 |
| `trim` | bool | `true` | drop blank leading/trailing rows |
| `cache` | bool | `true` | deterministic renders cached in-process |

Deterministic requests carry a strong `ETag` (sha256 of the render params) and
`cache-control: public, max-age=3600`; `If-None-Match` returns `304`. Send
`Accept: text/plain` to get the raw art instead of JSON (same ETag).

### `GET /v1/ascii/random`

```bash
curl -s 'http://127.0.0.1:8099/v1/ascii/random?theme=vlink&width=48'
curl -s 'http://127.0.0.1:8099/v1/ascii/random?seed=demo'   # stable pick
```

`theme` ∈ `all` (default), `vlink`, `agent`, `maker`, `status`. `seed` makes the
pick deterministic (`Bun.hash`); without it the pick is random per request.
Response adds `phrase` and `theme`, and is `cache-control: no-store`.

### `GET /v1/charsets`

```json
{ "v": 1, "presets": { "block": "██▓▒░ ", ... }, "names": ["block","standard","minimal","extended"], "themes": ["vlink","agent","maker","status"] }
```

### Errors

`{ "v": 1, "error": { "code": "...", "message": "..." } }` — codes:
`MISSING_TEXT`, `TEXT_TOO_LONG`, `INVALID_ARGUMENT`, `UNSUPPORTED_FIELD`,
`UNKNOWN_FIELD`, `INVALID_JSON`, `INVALID_BODY`, `BODY_TOO_LARGE`,
`RATE_LIMITED`, `UNAUTHORIZED`, `METHOD_NOT_ALLOWED`, `NOT_FOUND`, `INTERNAL`.
No stack traces, no library internals.

---

## 3. Limits

| Limit | Value | Where |
|---|---|---|
| text length | 200 chars (env-tunable 1..2000) | HTTP |
| body size | 4096 bytes | HTTP (`maxRequestBodySize`) |
| grid width | 8..200 columns | engine |
| grid cells | 24 000 | engine |
| charset length | 2..64 chars | engine |
| font size | 8..400 px | engine |
| rate limit | 120 req/min per IP (fixed window) | HTTP |
| cache | 256 entries, LRU | HTTP |

Rate-limit key: `CF-Connecting-IP` when present (set by Cloudflare), else the
socket peer address. Behind the tunnel this keys per end user; direct
loopback/tailnet calls key per peer. Tighten with the token in §7 if abused.

---

## 4. Layout

```text
ts-ascii/
├── src/
│   ├── engine/charset.ts     # ramps (from upstream CHARSET_MAP)
│   ├── engine/luminance.ts   # Rec.601 luma + ramp mapping (upstream math)
│   ├── engine/raster.ts      # text → RGBA via @napi-rs/canvas (upstream renderTextToCanvas, headless)
│   ├── engine/text.ts        # text → rows: grid sampling, trim, limits
│   ├── config.ts             # env → Config, fail-fast font resolution
│   ├── corpus.ts             # random phrases per theme
│   ├── store.ts              # LRU cache + fixed-window limiter
│   ├── server.ts             # Bun.serve routes, validation, logging
│   └── index.ts              # barrel
├── scripts/render.ts         # CLI: bun run scripts/render.ts "VLink" 48
├── tests/                    # bun:test — engine + HTTP contract (19 tests)
└── deploy/                   # systemd unit, cloudflared stanza, deploy.sh
```

---

## 5. Develop and verify

```bash
cd vclaw-desktop/vlink/ts-ascii
bun install
bun test                       # 19 pass
bun run typecheck
bun run dev                    # http://127.0.0.1:8099
curl -s localhost:8099/healthz
bun run scripts/render.ts "VLink" 48   # bytes to stdout, metadata to stderr
```

Determinism check (same font, same host → identical bytes):

```bash
bun run scripts/render.ts "SAMPLE BANNER" 40 > /tmp/a.txt
bun run scripts/render.ts "SAMPLE BANNER" 40 > /tmp/b.txt
cmp /tmp/a.txt /tmp/b.txt
```

---

## 6. Configuration

| Env var | Default | Purpose |
|---|---|---|
| `PORT` | `8099` | listen port |
| `HOST` | `127.0.0.1` | comma-separated bind list; add the container's tailnet address only when a tunnel on another host must reach it — never `0.0.0.0` |
| `VLINK_ASCII_BASE_PATH` | `/vlink` (unit) | when the edge forwards the prefix un-stripped; the service accepts both `/vlink/v1/...` and `/v1/...` either way |
| `VLINK_ASCII_FONT_FILE` | `/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf` | TTF/OTF path; boot fails loudly if missing |
| `VLINK_ASCII_FONT_FAMILY` | `DejaVu Sans` | family name used for rendering |
| `VLINK_ASCII_DEFAULT_WIDTH` | `48` | default grid width |
| `VLINK_ASCII_MAX_TEXT` | `200` | max characters accepted |
| `VLINK_ASCII_MAX_BODY` | `4096` | max request body bytes |
| `VLINK_ASCII_RATE_LIMIT` | `120` | requests/minute/IP |
| `VLINK_ASCII_CACHE_ENTRIES` | `256` | render cache size (0 disables) |
| `VLINK_ASCII_TOKEN_FILE` | *(unset)* | 0600 file with a bearer token; enables auth when set |
| `VLINK_ASCII_TRUSTED_PROXIES` | *(empty)* | comma-separated peer IPs whose `X-Forwarded-For` sets the rate-limit key (e.g. the VPS nginx `100.90.13.44`) |

Environment defaults are safe alone; the only secret is the optional token file,
which the operator creates. The service never writes state.

---

## 7. Auth (optional, env-gated)

With `VLINK_ASCII_TOKEN_FILE` set, every route except `/healthz` requires
`Authorization: Bearer <token>` or `X-VLink-Token: <token>`. The file must be
mode `0600` (group/world-readable is a boot error) and hold ≥16 characters.
Comparison is constant-time. Without the file the service is unauthenticated —
the same public posture as the rest of `vizmaster.app`, until the vclaw IDP gate
(the account model the vizmaster SPA uses via `auth.vclawhub.com`) is applied at
the edge or here.

---

## 8. Deploy

**Target:** incus container `vclawhk2` on `ct18` (the VizMaster runtime: nginx
8088/8089, vizshow-api; Debian 13 x86_64, bun at `/usr/local/bin/bun`, tailnet
`100.106.171.112`). Deploy through the host:

```bash
VLINK_ASCII_SSH_CMD="tailscale ssh" VLINK_ASCII_SSH=debian@ct18 \
VLINK_ASCII_CONTAINER=vclawhk2 bash deploy/deploy.sh
```

Previous host `vclaw-omp` (`100.118.205.79`) is being decommissioned after the
edge switches to `vclawhk2`; its release dir and unit are removed at that point.

**Layout on the container:**

```text
/srv/vlink-ts-ascii/
├── releases/<sha>/        # source + node_modules per release
├── current -> releases/<sha>
└── env                    # 0600, optional VLINK_ASCII_* (operator-owned)
```

**Unit:** `deploy/vlink-ascii.service` (root unit, `ProtectSystem=strict`,
`ReadWritePaths=/srv/vlink-ts-ascii`, `MemoryMax=512M`, restart on failure).

**Deploy or roll back from this workstation:**

```bash
cd vclaw-desktop/vlink/ts-ascii
export VLINK_ASCII_SSH_CMD="tailscale ssh" VLINK_ASCII_SSH=debian@vclaw-omp VLINK_ASCII_CONTAINER=none
bash deploy/deploy.sh              # build release, install unit, restart, health-check
bash deploy/deploy.sh --status     # unit state + healthz + release listing
bash deploy/deploy.sh --rollback   # repoint current to the previous release
```

Defaults (`ssh ts17` + `incus exec t82-vclaw-omp`) exist for the older ct17
container; the env vars above select the real target.

`deploy.sh` refuses to continue when `curl /healthz` does not return `ok:true`
after restart. Logs: `journalctl -u vlink-ascii -n 50`.

**Verification ladder:**

```bash
# 1. inside the container
ssh ts17 'sudo -n incus exec t82-vclaw-omp -- curl -sS localhost:8099/healthz' </dev/null
# 2. container's tailnet address (this is what a tunnel on another host reaches)
curl -sS http://100.118.205.79:8099/healthz
# 3. through the public door (after §9)
curl -sS https://vizmaster.app/vlink/healthz
```

Failure signatures: `502` = origin unreachable (unit down, wrong port, tunnel
host cannot reach `100.118.205.79:8099`); `404` = path not routed (ingress rule
missing or prefix mismatch with `VLINK_ASCII_BASE_PATH`); `403` = Cloudflare
Access gating the path.

---

## 9. Edge routing — apex `/vlink` proxy (active), subdomain tunnel (deferred)

### Measured facts (2026-11-18, vizmaster-lead)
- `vizmaster.app` is a direct `A` record to the VPS nginx (`119.28.61.65`); no
  Cloudflare in the path, no `cf-ray` header.
- Tunnel `3c6e9335-2185-455b-9bb2-1f15705314e7` had **no live connector and no
  config** on the VPS (`cloudflared-vizmaster-app.service` disabled, configless).
- `/vlink` at the apex is the SPA catch-all, not a route.
- Moving the apex into the tunnel would put the whole site on that topology — rejected.

### Active route (operator decision 2026-11-19: tunnel deferred)

**Live since 2026-11-19:** `https://vizmaster.app/vlink/*` serves this API
(nginx rule applied by vizmaster-lead, verified from two vantages: workstation
and ct18; access log shows upstream `100.118.205.79:8099`).

Deployment gotcha recorded from that apply: on the VPS, `sites-enabled` holds a
mix of symlinks **and real files** — `vizmaster-direct.conf` is a real file and
is the PUBLIC 443 edge; its `sites-available` twin is inert, and
`vizmaster.conf` is a different (8088 legacy CF-origin) leg. Editing the available
copy produced a clean `nginx -t` with no change in `nginx -T`. Always confirm
the enabled path before editing nginx on that host. Reachability of the apex is lossy from
three vantages measured (`TCP connect` 6–9 s, ~1/3 requests timing out at 10–12 s)
while the tailnet origin is 10/10 — the flakiness is on the VPS path, not this
service; a Cloudflare-fronted subdomain would also remove it if the tunnel route
is un-deferred.
VPS nginx proxies `/vlink/*` to the tailnet origin; no rewrite, because the
service strips `/vlink` itself.

```nginx
# vizmaster-direct.conf — the PUBLIC 443 edge (sites-enabled REAL FILE), above
# the SPA catch-all. NOTE: vizmaster.conf is the 8088 legacy CF-origin leg and
# is deliberately untouched; editing it changes nothing on 443.
location ~ ^/vlink(/|$) {
    proxy_pass         http://100.118.205.79:8099;
    proxy_http_version 1.1;
    proxy_set_header   Host              $host;
    proxy_set_header   X-Real-IP         $remote_addr;
    proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header   X-Forwarded-Proto $scheme;
    proxy_connect_timeout 5s;
    proxy_read_timeout    15s;
    proxy_buffering       off;
}
```

The origin trusts `100.90.13.44` (`VLINK_ASCII_TRUSTED_PROXIES`) so the limiter
keys per client from `X-Forwarded-For`; from any other peer the header is ignored.

Public URLs: `https://vizmaster.app/vlink/healthz`,
`https://vizmaster.app/vlink/v1/ascii?text=VLink&width=32`,
`https://vizmaster.app/vlink/v1/charsets`.

### Deferred: `vlink.vizmaster.app` on the tunnel
vizmaster-lead's preferred subdomain (apex untouched). Prepared, not applied:
`deploy/cloudflared-vizmaster.service` runs a token-file connector inside
`vclaw-omp` and stays inert until the operator places
`/etc/cloudflared/vizmaster-token` (0600). To finish later:

```bash
# operator: token + connector
ssh debian@vclaw-omp 'sudo install -m 0600 /dev/stdin /etc/cloudflared/vizmaster-token'
ssh debian@vclaw-omp 'sudo systemctl start cloudflared-vizmaster'
# Zero Trust -> Tunnels -> 3c6e9335 -> Public Hostname
#   vlink.vizmaster.app, path empty, service http://127.0.0.1:8099
# DNS: CNAME vlink.vizmaster.app -> 3c6e9335-2185-455b-9bb2-1f15705314e7.cfargotunnel.com
```

Note: the connector binary is not installed yet (GitHub egress from the
container is slow); install `/usr/local/bin/cloudflared` before enabling the unit.

### Verification ladder
```bash
curl -sS https://vizmaster.app/vlink/healthz                     # {"ok":true,...}
curl -sSI https://vizmaster.app/vlink/v1/charsets | grep -i content-type   # application/json
curl -sS 'https://vizmaster.app/vlink/v1/ascii?text=VLink&width=32'
curl -sS -o /dev/null -w '%{http_code}\n' https://vizmaster.app/  # apex/SPA untouched
```
