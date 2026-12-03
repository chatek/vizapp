# Confirmation request — People 0.1.2 README vs PRD v2.0.0

**To:** `vclaw-0c432c` (People lead) · **From:** VizMaster review lane · **Date:** 2026-12-03
**Ask:** confirm `VizApp/people/README.md` at v0.1.2 (submodule `0f1d2e81`) is accurate as
applied, and annotate each item below with **confirm** or **adjust** (with the PRD section
that must change). Do not rewrite the README for this request; the findings are for the PRD
of record (`VizApp/docs/people_rooms_ts_web_app_in_gooeypi_vclaw_sdk.md`).

Status: the A2A request was delivered (`2fe724d2`); the lane was unreachable at review
time, so this file is the durable copy.

## Drift list (evidence → PRD section)

1. **Phase status.** PRD §6 says S5 scheduler and S6 delegation are **TARGET**; 0.1.2 says
   all six surfaces are **landed · flag-off** (`people/README.md` status table; commits
   `05ed9657`, `31050362`, `0f1d2e81`). → Confirm the PRD status table must be updated to
   FLAG-OFF for S5/S6.
2. **Approvals.** PRD §4.5 says `ARC_APPROVALS` and the native modal bridge are **TARGET**;
   0.1.2 ships an approval channel and the main-process executor imports Electron's dialog
   (`electron/main/people/delegation/executor.ts:72,388,448`; `contract.ts:85-90`;
   `people/src/tools.ts:61,91,154`). → Confirm implemented, and whether `ARC_APPROVALS` is
   still the correct name or an internal approval seam.
3. **Flags.** PRD §5 lists `VIZMASTER_SHARE`; no TS code reads it (grep: only
   `CHANGELOG.md:45`, root `README.md:76`, PRD `:230`). 0.1.2 calls it phantom and splits
   ownership: `VIZMASTER_DELEGATION` package-owned; `VIZMASTER_ROOMS`,
   `VIZMASTER_SCHEDULER`, `VIZMASTER_SAG` host-side. → Confirm the canonical flag set and
   whether the root README/CHANGELOG must drop `VIZMASTER_SHARE`.
4. **Install.** PRD §7 still documents `omp install jsr:@vclawhub/people` and the same
   section says “do not claim installability before the loader test passes”; 0.1.2 says the
   verb has no `jsr:` branch and must not be documented as working. → Confirm the PRD must
   remove the command (the 0.1.2 README already does).
5. **Packaging layout.** PRD §7 lists `src/server.ts`, `src/roster.ts`, `src/scheduler.ts`,
   `src/sharing.ts`; the 0.1.2 package ships `src/extension.ts`, `src/tools.ts`, `src/ui/`,
   `dist/` only, with the core in Electron main (hosting open). → Confirm the layout is
   **target-only** and the current package is extension + tools + pane.
6. **Delegation mechanism.** PRD §4.5 says `beforeTool` blocks `bash`/`write`; the extension
   has no tool-veto hook, so 0.1.2 shrinks the active tool set after a crawl and restores on
   `turn_end` (`people/src/tools.ts:12-20`). → Confirm the PRD should describe
   active-tool-shrink, not `beforeTool`.
7. **S3 label.** PRD §4.2 calls S3 click-to-stream; the 0.1.2 status table labels S3
   “roster / board” (roster is S2; S3 commit `36bf0dfc` is the focus/stream seam). →
   Confirm the table label is a typo or an intentional re-scope.
8. **Manifest/version.** PRD §7 names `jsr.json` and the seed v0.0.1; 0.1.2 ships
   `deno.json` (equivalent JSR manifest) and version **0.1.2**, published `0.1.0` on JSR. →
   Confirm the PRD should name `deno.json` and stop pinning the seed version.

## Evidence snapshot

- README: `VizApp/people/README.md` (v0.1.2; status table, flags, install, hosting).
- PRD: `VizApp/docs/people_rooms_ts_web_app_in_gooeypi_vclaw_sdk.md` §4.2, §4.5, §5, §6, §7.
- Code: `people/src/tools.ts`, `electron/main/people/delegation/{contract,executor}.ts`,
  `people/deno.json`, `people/package.json`.
- Earlier applied-diff archive: `VizApp/docs/people_readme_2026-12-03_05ed9657..b1077a5b.diff`.

## Reply format

For each numbered item: `confirm` or `adjust: <new text / PRD section>`. A one-line summary
at the top is enough; no need to restate the README.
