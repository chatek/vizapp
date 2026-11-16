# Your lessons

Tutorials **you** write or generate live here. The shipped tutorials are in
`src/tutorials/`; this folder is where upgrades never reach — `git pull` or a
new tarball replaces the former and leaves this one alone.

- Files here follow the same contract as `src/tutorials/` (default export +
  `tutorial` metadata). The shell discovers both folders with one glob, so a
  lesson appears in the navigation as soon as it is saved.
- The OMP generator tools write here too (`renderFunctionPlot`,
  `renderVectorScene`, `renderUnitCircleTutorial`).
- Everything except this README is git-ignored, so experiments stay local
  unless you choose to commit them (remove the ignore rule in `.gitignore` or
  copy the file into `src/tutorials/` to make it part of the project).

Start by copying the nearest shipped tutorial, then run `npm run typecheck` and
open its route.
