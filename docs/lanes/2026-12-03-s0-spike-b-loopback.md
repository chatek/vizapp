# S0 Spike B — loopback UI server: threat note and curl matrix

**Date:** 2026-12-03 · **Status:** S0 evidence (sprint plan §S0 Spike B)
**Code:** `VizApp/electron/main/people/loopback-server.ts` (334 lines) ·
**Tests:** `VizApp/tests/backend/people-loopback.test.ts` (23 tests, green)

## 1 · Attack surface

The listener is on `127.0.0.1` with an ephemeral port. Reachable by:

1. **Other local processes** (same user or root) — they can enumerate ports; nothing
   prevents them from *asking* for the bootstrap URL. They cannot sign as the extension.
2. **Web pages in any browser** on the host — a page can `fetch`/`<form>` against
   `127.0.0.1:<port>`. This is the CSRF-shaped risk the origin gate exists for.
3. **DNS-rebinding pages** — a page served from `evil.example` whose A-record flips to
   `127.0.0.1`: the browser then treats requests as same-origin to `evil.example`, and the
   `Host` header carries the rebound name (the guard in row 7 of the matrix).
4. **The Browser pane's other origins** — the pane may host arbitrary web content; the app
   is one origin among them.

## 2 · Design and why

- **Token in the fragment, never the query.** Fragments are not sent in the request line,
  Referer, or any server log; queries are (proxy logs, browser history sync). The
  bootstrap page reads `location.hash`, POSTs the token once to `/auth/exchange`, and the
  server *burns* it (`token = Buffer.alloc(0)`) — matrix row 6.
- **HttpOnly, SameSite=Strict, Path=/ cookie.** Scripts in other origins cannot read an
  HttpOnly cookie; SameSite=Strict stops a cross-site page from bringing it along even if
  it somehow knows the port. `Secure` is deliberately absent (plain HTTP on loopback; a
  `Secure` cookie would never be stored).
- **Origin gate on state-changing methods.** Browsers always send `Origin` on POST, so a
  cross-site form post is rejected. A **present-but-foreign** Origin is rejected on every
  method (rows 4 and the foreign-GET test). A same-origin GET carries **no** Origin by
  spec; requiring one would 403 the app's own UI — the first test iteration proved this
  and the gate was corrected (row 5). Safe methods are therefore accepted without Origin;
  the SameSite=Strict cookie is the cross-site control there, and GETs are side-effect-free.
- **Host must match the bound address on every request.** This is the DNS-rebinding guard
  — a rebound page arrives with a foreign `Host` (row 7 → 403).
- **Encoding discipline.** Token and session secret travel as base64url text; both are
  *decoded* before `timingSafeEqual`, and the comparison hashes first so lengths are equal
  (`secretEquals`). A UTF-8-vs-raw comparison would have been a permanent 401 (and the
  first implementation had exactly that bug — caught by the matrix).
- **Bounds.** 1 MiB body cap (declared length and streamed bytes; row 8 → 413), 2 048-byte
  request-target cap (→ 414), JSON-only POSTs (row 9 → 415), `no-store` on every response,
  `nosniff`.
- **No CORS headers at all** — the app is same-origin by construction; any
  `Access-Control-*` header would widen the surface for free.
- **`close()` is idempotent** — lifecycle code may stop the server from more than one path.

## 3 · Residual risks (accepted for S0)

- A local process that learns the boot URL (e.g. by scanning `/tmp` logs or the parent
  process arguments) can exchange the token before the user's page does; single-use and
  per-boot lifetime bound the window, not the actor. Session-owner isolation is an OS
  concern.
- Cookie theft via a local attacker reading the browser profile is out of scope (same as
  any loopback app).
- No rate limiting on `/auth/exchange`; a wrong token is a constant-time reject and the
  token is 32 random bytes, so guessing is infeasible; a future sprint may add a small
  backoff.
- If the Browser pane ever loads the app under a **different** origin (e.g. a proxy), the
  exact-origin check must be revisited — deliberately strict today.

## 4 · Live curl matrix (measured 2026-12-03, this host)

Server from the module bundle (`esbuild … --outfile=/tmp/pls.mjs`), boot script printed
`bootUrl`; rows executed with curl:

| # | Request | Result |
|---|---|---|
| 1 | `GET /api/session`, own Origin, no cookie | **401** |
| 2 | `POST /auth/exchange` with the fragment token, own Origin | **204** + `Set-Cookie` |
| 3 | `GET /api/session`, cookie, own Origin | **200** |
| 4 | `GET /api/session`, cookie, `Origin: http://evil.example` | **403** |
| 5 | `GET /api/session`, cookie, no Origin (browser same-origin GET shape) | **200** |
| 6 | repeated `POST /auth/exchange` with the burnt token | **403** |
| 7 | `GET /api/session`, cookie, `Host: evil.example` | **403** |
| 8 | `POST /auth/exchange`, body > 1 MiB | **413** |
| 9 | `POST /auth/exchange`, `content-type: text/plain` | **415** |

Cookie attributes asserted in tests: `HttpOnly`, `SameSite=Strict`, `Path=/`, no `Secure`.
