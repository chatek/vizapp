# Critical review — `VizApp/people/README.md` against the People & Rooms PRD

**Date:** 2026-12-03 · **Reviewed:** `VizApp/people/README.md` (47 lines) at working tree
HEAD `b33bc480` + in-flight changes. **Authority:** `docs/people_rooms_ts_web_app_in_gooeypi_vclaw_sdk.md`
(PRD v2.0.0), sprint plan, rulings notes.
**Verdict:** the README is a faithful **S0 seed** README and a poor description of the
package that now exists. It understates what ships, overstates the install path, and omits
the architecture, security and status facts a user or maintainer needs. It is not
publishable-quality yet.

Measured tree at review time: `people/src/extension.ts` carries S3 (focus socket,
`custom_message` projection, Ask wrapper); `people/src/ui` + `dist/ui` carry S2–S5 UI
(rooms, roster, spool, sharing, scheduler); the S5 backend
(`electron/main/people/scheduler/*`) and tests are **uncommitted in-flight**; the S1–S4
backend lives in `electron/main/people` FLAG-OFF.

---

## 1 · P0 — must fix before the README is used to install or publish

### 1.1 The install command is not supported

README line 28: `omp install jsr:@vclawhub/people   # once the omp install verb is confirmed`.

- `omp install` exists, but its classifier routes only **local path / marketplace / npm**
  (`vendors/oh-my-pi/packages/coding-agent/src/commands/install.ts`,
  `src/cli/classify-install-target.ts`; docs `docs/cli-reference.md:295`). There is **no
  `jsr:` branch** — grep finds zero `jsr` references in `vendors/oh-my-pi/docs` or
  `packages/coding-agent/src`.
- `https://jsr.io/@vclawhub/people/meta.json` returns **200** (v0.0.1), so the package is
  published; the **install route is missing**, not the package.

Corroborated 2026-12-03: a peer-lane attempt printed `✘ Failed to install
jsr:@vclawhub/people: Error: Invalid package name: jsr:@vclawhub/people`.

**Action:** remove the `jsr:` command as the primary install; document the verified local
path (`omp --extension ./dist/pi-extension/index.bundled.js`) and mark JSR install as
**blocked on an upstream `omp install` feature** (S0-C is not just "unconfirmed" — it has
failed for `jsr:`). If an npm mirror is the intended route, say so and test it.

### 1.2 The SDK/JSR statement is misleading

README line 22: “No `@vclawhub/agent` import: SDK 2.5.0 is not published on JSR, so a JSR
package cannot depend on it yet.”

- `@vclawhub/agent` **is on JSR** (meta 200; latest **3.0.5**; versions include 3.0.2–3.0.5).
  **2.5.0** is absent.
- Therefore "a JSR package cannot depend on it yet" is false: it can depend on 3.0.5. The
  real decision is **pin compatibility** (does the 3.x contract match the vendored 2.5.0
  behaviour and the People seam?), not availability.

**Action:** say “the pinned 2.5.0 has no JSR release; 3.0.5 exists and is a compatibility
decision” and link the `sig2`/ARC contract question. This changes the packaging roadmap.

### 1.3 The status is stale

README lines 3–23 describe an S0-only seed: “No roster, rooms, consent, spool, scheduler or
delegation logic”, “no loopback UI server”, “moves here in S2”.

Current tree:

| Surface | Reality | Evidence |
|---|---|---|
| Extension | S3 focus socket, `custom_message` append, Ask wrapper, bounded peer context | `people/src/extension.ts:1-35,222-256,361-393` |
| UI bundle | rooms tree, roster, spool, sharing preview, scheduler view | `people/src/ui/app.ts:2-32,70-110,631-657`; `dist/ui` |
| Sharing | sig2 fail-closed; pointer-only when `promptShares=false`; 8 KiB counter; non-revocable copy | `app.ts:620-657,1109-1129` |
| Scheduler UI | pause / dry-run / run / `/api/scheduler` | `app.ts:74-77,183`; `dist/ui/app.js` contains the route |
| Scheduler backend | **in-flight, untracked**; engine/routes/subscriber/index + tests | `git status`: `electron/main/people/scheduler/`, `tests/backend/people-scheduler-*` |
| S1–S4 backend | FLAG-OFF in Electron main | `electron/main/people/*` |

**Action:** replace the S0-only prose with a **status matrix** (extension / UI / backend /
flag / location) and state that the package is not self-contained until the hosting
migration lands.

### 1.4 “Moves here in S2” is false

README lines 19–21: the hardened server “proven in S0 Spike B; it moves here in S2”.

S2 landed in **`electron/main/people/ui-server.ts`**; the migration is an **open decision**
(PRD §8.5). The package has no server and cannot stand alone. The README must say:
“the loopback server currently lives in Electron main; this package ships the UI assets and
the extension; the hosting move is undecided (B3 target).”

### 1.5 Packaging is not JSR-viable as written

- `people/src/ui/app.ts` has **value imports** into `../../../electron/main/people/*`
  (scheduler routes/contracts, focus contract) and type imports into `../../../src/types`.
  `jsr.json` publish include is `README, jsr.json, package.json, src, dist, LICENSE` —
  **the published `src` is unresolvable**.
- `tsconfig.json` includes `../electron/main/people/*`; typecheck works only in-repo.
- `package.json` is `"private": true`; there are no `scripts`, no dependencies, and
  `scripts/build-*.mjs` import `esbuild` without declaring it.
- Version is duplicated in `package.json:3`, `jsr.json:3`, `src/index.ts:10`,
  `src/extension.ts:18`.

**Action:** either move the shared contracts into the package (or make all UI imports
type-only and duplicate the constants with a sync test), or change the publish contract to
“prebuilt `dist/ui` only; `src` not published”. Document the build and the single version
source.

### 1.6 Manifest key

README line 9 and `package.json` use `pi.extensions`. `omp` supports it as **legacy**;
the native key is **`omp.extensions`** (`vendors/oh-my-pi/docs/extension-loading.md:231`,
`:59`). The PRD already uses `omp`.

**Action:** prefer `omp.extensions` (keeping `pi` only if legacy omp versions must load the
package) and state the compatibility claim.

---

## 2 · P1 — valuable sections the README is missing

1. **Architecture/ownership.** One short diagram + invariants: SDK is the only mesh socket;
   the extension is the only logic owner; Electron is chrome + native dialogs. Then the
   honest “today” line: backend FLAG-OFF in main; package = extension + UI bundle.
2. **Security/trust boundary.** Bind 127.0.0.1; fragment→`HttpOnly` cookie bound to
   `Origin` + per-boot nonce; no bearer in the URL; renderer holds no token/NKey; no
   `runInPage`; selection-only DOM capture; untrusted-context wrappers; 8192 B prompt /
   16384 B annotation caps; prompt frames are member-readable, replayable, non-revocable
   (PRD §5).
3. **Sharing gate.** `sig2` is required for prompt-bearing frames; pinned 2.5.0 lacks it;
   the seam refuses `prompt_requires_sig2`; show-reference shares are plain frames with a
   `+arc.tikoly.com/ref` tag; verdicts split `frameVerified`/`annotationVerified`; room-only
   v1, DM deferred (PRD §4.3).
4. **Install and verify.** Expected `session_start` log line; what `vclaw-people` prints;
   how to prove the extension loaded; how to disable/uninstall; where omp logs the load
   failure. The current README gives a command but no verification.
5. **Compatibility.** Supported omp version/extension API; whether `dist` is prebuilt for
   Node 20; JSR/npm/local matrix; the fact that the package expects the Electron app's
   focus socket env and loopback server to be useful.
6. **Data/privacy.** The seed stores nothing and opens no network; the real spool lives
   under the member profile; the UI never fabricates LIVE; retention line; what is
   in-memory only.
7. **Build/dev.** `node people/scripts/build-extension.mjs` and `build-ui.mjs`;
   `tests/frontend/people-*.test.ts`; no package-local test script; no lint/typecheck gate
   in the package.
8. **Roadmap and open decisions.** Phase table (S0–S7) with the five open decisions:
   delegation default `Off`, JSR route, `sig2` encoding, DM slice, hosting migration.
9. **Links.** Boards/mockups (`vizapp-people-rooms`, `vizapp-room-stream`,
   `vizapp-scheduler`, `vizapp-delegation`, `vizapp-share-flow`), the PRD review, the
   rulings, the sprint plan — the README links only three of these.
10. **`describe()` contract.** The README says it exports typed facts but not the fields
    (`name`, `version`, `sprint`, `importsSdk`, `hasUiServer`); callers need the shape.
11. **Layout.** The list omits `src/ui`, `dist/ui`, `scripts/`, `LICENSE`.
12. **Failure modes.** No SDK import is fine for the seed, but the extension's Ask path
    depends on a socket env; what happens without it, and what the user should do. The
    bundled `vclaw-people` command text is also stale (“UI server ships in S2”,
    `extension.ts:390`) and should be corrected with the README.

---

## 3 · Accuracy table (claim → evidence → action)

| README claim | Reality | Action |
|---|---|---|
| “S0 packaging seed” (title/status) | S2–S4 landed; S5 in-flight | status matrix |
| “logs one line on session_start” | logs load line, then focus-socket connect/failure lines (`extension.ts:361-366`) | say two states |
| “no loopback server in this seed” | true in-package; server lives in Electron main and serves `dist/ui` | say where it lives |
| “no roster/rooms/consent/spool/scheduler/delegation logic” | UI has roster/spool/consent/scheduler/share; extension has focus/Ask; delegation absent everywhere | scope the claim per surface |
| “server moves here in S2” | false; S2 in main; migration open | correct |
| “SDK 2.5.0 not on JSR ⇒ cannot depend” | 2.5.0 absent; 3.0.5 present | correct + pin decision |
| `omp install jsr:@…` | no `jsr:` route | remove/mark blocked |
| Layout list | omits ui/dist/scripts/LICENSE | complete it |
| “pi.extensions” | legacy; `omp.extensions` native | prefer native |
| `vclaw-people` command text | prints “the UI server ships in S2” (`extension.ts:390`), but S2 landed in main | fix the command copy with the README |

---

## 4 · What the README already does well

- Honest about the seed's limits and the absence of SDK import.
- Names the local `--extension` path (the only verified route).
- Links the sprint plan, rulings and PRD.
- Keeps the package small and testable; the extension API usage (`sendMessage`,
  `registerCommand`, `on("session_start")`, `ctx.hasUI`, `ctx.ui.notify`) is backed by omp
  docs, not invented.

---

## 5 · Proposed README structure (concise)

1. **What this is** — 2 lines; package name; current phase; “not self-contained yet”.
2. **Status** — matrix: extension / UI / backend / flags / where.
3. **Architecture** — SDK socket, extension logic, Electron chrome; today vs target.
4. **Install & verify** — local `--extension` (verified); JSR blocked; expected log;
   `vclaw-people` output; uninstall.
5. **Security & data** — loopback cookie, no secrets, no `runInPage`, caps, storage,
   irreversibility.
6. **Sharing gate** — sig2, pointer-only, room-only.
7. **Build & test** — scripts, test locations, version source.
8. **Compatibility** — omp version/API, Node, manifest key.
9. **Roadmap & open decisions** — S0–S7, five decisions.
10. **Links** — PRD, sprint plan, rulings, boards, review.
11. **Layout** — complete tree.

### Paste-ready status block

```md
**Status (2026-12-03):** the package is not self-contained yet. The extension (S3 focus +
Ask) and the prebuilt People & Rooms UI (S2 pane, S4 sharing, S5 scheduler view) are in
this tree. The S1–S4 backend is FLAG-OFF in Electron main (`VIZMASTER_ROOMS`), and S5's
scheduler engine is in flight. S6 delegation is TARGET. The loopback server still lives in
Electron main; moving it here is an open decision (PRD §8.5). Prompt shares are refused
until the SDK ships `sig2`; show-reference shares ship pointer-only.
```

### Paste-ready install block

```md
## Install (verified)
omp --extension ./dist/pi-extension/index.bundled.js

## JSR install (blocked)
There is no `jsr:` route in `omp install` today; the package is published at
`@vclawhub/people` but cannot be installed by that verb. Use the local bundle until the
installer or an npm mirror lands.
```
A 50-line README can carry all of this; the current 47 lines spend most of their space on
what the package does *not* do, which is now the least interesting fact about it.

---

## 6 · Evidence and limits

- Reviewed at `b33bc480` with the lead's in-flight changes visible (`git status`:
  `people/src/ui/*`, `people/dist/ui/*`, `electron/main/people/scheduler/*`,
  `tests/backend/people-scheduler-*`). The scheduler backend was untracked at review time;
  re-check before quoting it as shipped.
- JSR facts measured 2026-12-03T10:11Z: `@vclawhub/agent` 200 (latest 3.0.5, no 2.5.0);
  `@vclawhub/people` 200 (0.0.1). A peer-lane `omp install jsr:@vclawhub/people` attempt
  failed with `Invalid package name` (2026-12-03).
- omp facts: `omp install` classifier and docs; `--extension` parser; extension-loading
  manifest key. Paths as cited.
- Not verified: an end-to-end JSR fetch→`--extension` install; runtime behaviour of the
  in-flight scheduler; whether SDK 3.0.5 is contract-compatible with the 2.5.0 pin.
- Team lead `vclaw-0c432c` was unreachable on the status endpoint at review time; this
  report is the durable handoff.
