# The local VizShow shell — the cloud's chrome over a loopback build · 2026-11-30

**Operator item.** The local VizShow server (`http://127.0.0.1:47361/`) must match
vizmaster.app's chrome, or propose a better seamless local→cloud Browser-pane UX.

**Decision (short).** Option **ii — a minimal local shell**, served by the existing loopback
server around an unmodified build: the site's slim topbar (brand · show title · theme · ☰)
over the site's 280px overlay drawer, with LOCAL rows and a local profile row. The cloud
stays the same skeleton with cloud routes, so moving between them is a route change, not a
different application. Shipped in `VizApp/electron/main/vizshow/shell.ts` +
`vizshow-service.ts` (2026-11-30).

---

## 0 · Reality (what shipped before this change)

| Thing | Shipped | Evidence |
|---|---|---|
| Server | lazy loopback HTTP server, `DEFAULT_VIZSHOW_PORT = 47361`, ephemeral fallback, loopback-only, traversal-proof | `VizApp/electron/main/vizshow-service.ts:1-27,392-415` |
| `/<build-id>/` | the raw artefact: `index.html` served as-is, no chrome | `vizshow-service.ts` (`#handle` directory branch) |
| No build / unfinished | self-contained status page with a diagnostic table | `renderStatusPage`, same file |
| Pane URL | `http://127.0.0.1:<port>/<build-id>/` from `urlFor()`; IPC `vizshow:url` passes it straight to the pane | `electron/main/ipc.ts:560,598` |
| Cloud chrome | slim topbar + 280px overlay drawer, groups Browse / Create / Manage, profile pinned at the bottom; Esc/scrim/route-change close, focus return | `cloud/landing/src/components/DrawerNav.tsx`; `cloud/landing/src/styles.css:953-1345` |
| Pane theme owner | pane writes `localStorage['vm-theme-mode']` and injects a style hiding `.topbar-theme,.play-icon-btn,.play-theme,.btn-theme,.nav-theme` | `src/components/inspector/BrowserPanel.tsx:237-241` |
| Tokens | `--bg --surface --border --fg --muted --purple --green --orange --mono` | `cloud/landing/src/styles.css:1-27` |

The gap: a local show was a *bare document*. No brand, no way to reach the cloud surface, no
explanation of what you were looking at, and — because the artefact page is generated content
(`#viz-scene-host` and friends) — no place to put chrome without rewriting the build.

## 1 · Options

### (i) No shell — the pane owns the chrome; 47361 keeps serving the bare entry

The Browser pane already has a top bar, address field and annotation tools; the "session"
context lives in the app's own UI. A third chrome layer can read as duplicate navigation.

Cost: the pane's chrome is *browser* chrome (address, reload, annotations) and it is the same
for every page. It says nothing about the show (`VizShow · Demo…`) or about the product, and
there is no route from a local build to the cloud surface it will be published to. The user
sees a raw HTML page inside an app — the visual tell that this is not the real product.
The only affordance option (i) can add is an "open on vizmaster.app" link *on the status page*,
which does nothing for the 99% case: a servable build.

### (ii) Minimal local shell (RECOMMENDED)

`/<build-id>/` answers with a shell document that frames `/<build-id>/<entry>` in a
same-origin `<iframe>`. Same topbar, same drawer geometry, same tokens, same group vocabulary;
local rows; local profile row. The artefact is never touched: the shell is an outer document,
so generated scene markup stays generated.

Live rows (all real, nothing faked):

| Group | Row | What it actually does |
|---|---|---|
| Browse | Back to sessions | walks this pane's own history (`history.back()`), disabled with a hint when there is no previous page |
| Browse | Refresh build | `location.reload()` |
| Create | Open on vizmaster.app | navigates to `https://vizmaster.app/?embed=vizapp` (the pane's trusted-host rule keeps it in-pane) |
| Create | Publish or share | navigates to `https://vizmaster.app/app/submit?embed=vizapp` — the CLOUD submit flow; the local page cannot publish |
| Manage | Build details | `/__status/<build-id>` — the same diagnostic page the session view uses |
| Manage | Copy build id | clipboard (`127.0.0.1` is a secure context) |
| Profile | `This device · vclaw · linked / not connected` + `local · 127.0.0.1:<port>` | reads the local NKey state (`vclawIdentityState().linked`); no account, no login form |

> Superseded 2026-12-09: 'Connect your agent' now signs the human in (OIDC) before the agent claim — docs/lanes/2026-12-09-connect-agent-two-step.md.

Also (ii): the status page (`/__status/…`) wears the same topbar and drawer, so *broken*,
*unfinished* and *missing* states no longer look like a different program; only the body
differs (the diagnostic table). The status badge became the page's `<h1>`, so the chrome and
the body do not both shout "VizShow".

### Rejected variants

- **Rewrite the artefact** (inject topbar/drawer into `index.html` or a `<base>`+DOM patch):
  the build is immutable output produced by `buildVizShow`; rewriting it on the way out makes
  the bytes on disk differ from the bytes served, breaks the "one directory per prompt,
  immutable" contract, and adds an HTML-parsing step to a server that must stay boring.
- **Serve the shell at `/` and the build at `/<id>/`** (shift every artefact URL): every
  existing URL shape (pane history, `/__status/<id>`, `urlFor`) changes, and the pane's session
  result would have to learn a second URL form. No benefit.
- **Client-side `<div>` chrome injected by the pane** (`executeJavaScript`): the pane already
  owns theme/annotation injection, but chrome injected into an untrusted artefact document can
  be removed or overlaid by that document, and it would have to be re-applied on every
  navigation. The server-owned shell is a boundary the build cannot cross.

## 2 · Why this buys a seamless local→cloud switch

1. **One skeleton.** Topbar height/typography, 280px drawer, scrim, group order, focus return,
   Esc and scrim close are the cloud's, not a lookalike. The user learns the drawer once.
2. **Same vocabulary, different verbs.** Browse/Create/Manage name the same jobs; locally the
   rows are local (`Refresh build`, `Back to sessions`) and the cloud rows are cloud routes.
   Nothing is renamed when you cross over, so no re-learning.
3. **Same tokens, same storage contract.** Colours come from the landing stylesheet; the theme
   MODE lives in `vm-theme-mode`, the exact key the pane and the site already write.
4. **The crossing is a link, not a hand-off.** `Open on vizmaster.app` targets
   `https://vizmaster.app/?embed=vizapp`, a host the pane already trusts
   (`src/lib/pane-urls.ts`), so the same pane navigates; the embed hint is the site's existing
   signal that it is inside the app.

## 3 · Theme ownership (the one place the shell must defer)

The pane is the single theme owner (`BrowserPanel.tsx`: it writes `vm-theme-mode` on every
`dom-ready` and hides `.topbar-theme…, .nav-theme`). The shell therefore:

- reads `vm-theme-mode` at boot (`<script>` in `<head>`, so `data-theme` is on `<html>` before
  the first paint) and re-reads it at `DOMContentLoaded`, +400 ms and on `storage` — the pane's
  write lands just after our boot, so the late reads are what catch it;
- renders its control with class `nav-theme`, which the pane's own rule hides in-pane (the
  control stays for a standalone browser tab);
- resolves `system` with the site's local-time rule (06:00–17:59 light), OS preference as the
  unreadable-clock fallback — identical to `cloud/landing/src/theme.ts`;
- **requires `style-src 'unsafe-inline'` on the shell document**, because the pane hides the
  control by injecting a `<style>` element. Verified: with a strict `style-src 'self'` the
  injection is dropped and the shell shows a competing theme control. Inline *scripts* remain
  forbidden — the shell's own CSS/JS are the two `/_shell/` assets.

## 4 · What the local UI must NOT claim

- **No roster / presence / viewers.** There is no fabric seam behind the loopback origin. The
  profile row reports exactly one fact it can prove: this device's VClaw identity is linked or
  not. No other person, no online counts, no "shared with".
- **No download CTA.** The app is installed; the cloud's download card is meaningless here.
- **No publish/upload claim.** `Publish or share` says where it goes; after the click the cloud
  page owns the submission. The local page never shows "Published".
- **No cloud library.** `My Viz`, `Streams`, `Dashboard` have no local equivalent data set; the
  local surface does not render them as if it did.
- **No session deep-link claim.** `Back to sessions` only walks pane history; the loopback
  origin cannot steer desktop UI. The row is disabled (with a hint) when there is no history.
- **No account/signed-in identity.** The site's profile/avatar of a signed-in user is not
  reproduced; `vm-auth-profile` is the *site* origin's mirror and is not readable here.

## 5 · Shipped surface

Files:

| File | Change |
|---|---|
| `VizApp/electron/main/vizshow/shell.ts` | NEW. `renderShellPage`, `SHELL_ASSETS` (CSS + JS strings), `SHELL_ASSET_PREFIX`, `escapeShell`; brand mark + row icons inlined; tokens copied from the landing stylesheet |
| `VizApp/electron/main/vizshow-service.ts` | shell routes (`/_shell/…`, `/<build-id>/`), `#servableBuild`, `#renderBuildShell`, `#sendShellDocument`; `renderStatusPage` now renders the shell chrome; artefact CSP `frame-ancestors 'none'` → `'self'`; `identity` option |
| `VizApp/tests/backend/vizshow-service.test.ts` | new `local shell` suite + the lazy-bind test now asserts shell-then-scene |

Routes (all loopback):

```
GET  /<build-id>/            → shell document (topbar + drawer + iframe)
GET  /<build-id>/<entry>     → the artefact, byte-identical (default entry `index.html`)
GET  /<build-id>/<rest>      → the artefact's own files (assets, data) — unchanged
GET  /_shell/shell.css       → shell stylesheet      (reserved; cannot be a build id)
GET  /_shell/shell.js        → shell behaviour       (reserved)
GET  /__status/<build-id>?   → diagnostic page wearing the same chrome
```

The pane keeps loading `http://127.0.0.1:<port>/<build-id>/` (shape unchanged, so `urlFor`,
the `vizshow:url` IPC and the renderer need no edit). `_shell`/`__status` are outside the
canonical build-id alphabet (`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`), so the reserved prefixes
cannot collide with a build directory by construction.

Security notes: the shell is same-origin with the build it frames (nothing new is exposed — the
build was already same-origin with every other build on the port); the shell document itself
carries no secrets, and the site's `vm-auth-profile`/tokens live on the cloud origin, not in
`localStorage` here. The shell's CSP allows exactly its two assets, a same-origin frame, and
inline styles (pane theme seam); artefact responses keep `default-src 'self'` and only relax
`frame-ancestors` to `'self'` so the shell can frame them. Top-frame navigation away from the
build is still intercepted by the pane's trusted-host rule (`onWillNavigate` → external open).

### Known interaction with the annotation picker (inspector lane)

The Browser pane injects its element picker, marker overlay and theme seam into the guest's TOP
document (`src/lib/annotation-picker.ts`, `BrowserPanel.tsx`). With the scene framed, a click
landing inside the scene reaches the frame, not the top document, so picking an element inside
a VizShow now selects the `<iframe>` container instead of the scene node. That is the one
behaviour the shell cannot preserve from its side (the alternative — merging the artefact into
the shell document — would rewrite the build, and was rejected in §1). Follow-up, owned by the
inspector lane, not this change: have `annotationPickerScript`/`annotationMarkersScript` walk
same-origin `iframe.contentDocument`s (the pane already injects with `executeJavaScript`, and
the frame is same-origin by construction). The theme seam is unaffected: it is injected into
the top document, which is the shell.

Tests (`npx vitest run tests/backend/vizshow-service.test.ts tests/backend/vizshow-session.test.ts`,
23 passing) cover: shell at `/<build-id>/` referencing the entry; build files byte- and
mtime-identical after shelling (content read from disk, not from the response); `/_shell/`
served with the right types and traversal/404 behaviour; the status page carrying the shell
header; `/_shell`, `__status` not being build ids; an unfinished directory explaining itself
instead of being framed; HEAD answering headers only.
