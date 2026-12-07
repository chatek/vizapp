# VClaw dedicated channel - packaged probes (2026-12-07)

Source: VizApp `9fd7eb7` (VClaw tab composer now owns a second OMP runtime; main OMP conversation/composer remain on the left). Installed QA 1.1.24 from this commit; `verify-package` passed (`Local QA mac/arm64 package pipeline passed`); harness sha `83eac6bb...` (v19.2.1-vclaw.2).

## Automated probes (Playwright over CDP, isolated user data, port 9725)
- Tab strip: People, VizShows, VClaw, Files, Summary; Browser absent.
- Channel runtime: a second `omp --mode rpc --cwd ~/.vizmaster/default --no-extensions --extension ...` process is spawned for the tab; main UI runtime untouched.
- Typed bare `who` in the VClaw composer and sent:
  - channel panel shows `> /vclaw who`, a notice (`error: identity not ready ...`), and a `/who failed` output row;
  - the main `.conversation-column` text was **byte-identical before/after** (`mainTranscriptChanged=false`);
  - main transcript contains no `/who`;
  - composer notices stayed empty before and after.
- Restart: relaunched the packaged app with the same user data; the VClaw channel log reloaded the same command/notice/output entries (bounded localStorage per cwd).

## Boundary
- Commands typed in the **main** composer still execute on the main OMP runtime (unchanged); the dedicated channel applies to inputs from the VClaw tab composer.
- Channel entries persist per cwd (last 100) in renderer localStorage, not the main session transcript.
