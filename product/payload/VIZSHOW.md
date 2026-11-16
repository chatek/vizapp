# VizShow builds — the artefact contract

A **VizShow** is one tutorial rendered standalone: a self-contained directory the
VClaw desktop can serve and show in its Browser pane. This file is the contract
both sides read; the desktop's preview server and the `buildVizShow` tool must
agree on it.

## Layout

```
~/.vizmaster/vizshow/
└── <build-id>/
    ├── BUILD.json      # this contract's record
    ├── index.html      # standalone render (relative asset URLs)
    └── assets/         # hashed JS/CSS
```

`<build-id>` = `<UTC stamp>-<slug>-<4 hex>` — e.g.
`20261107T101530-quadratic-functions-9f3a`.

- **UTC stamp** `YYYYMMDDTHHmmssZ`: builds sort lexically and read as time.
- **slug**: the prompt's ASCII words (max 24 chars), else the lesson id — so a
  listing is recognisable without opening anything.
- **4 hex**: collision insurance. Two prompts in the same second still get
  distinct directories.

## BUILD.json

```json
{
  "id": "20261107T101530-quadratic-functions-9f3a",
  "prompt": "一元二次方程的解法",
  "createdAt": "2026-11-07T10:15:30.000Z",
  "toolsUsed": ["renderFunctionPlot"],
  "entry": "index.html",
  "lesson": "src/lessons/quadratic-9f3a.tsx",
  "status": "done"
}
```

| Field | Meaning |
| --- | --- |
| `id` | The directory name, verbatim |
| `prompt` | The user prompt this VizShow answers, verbatim |
| `createdAt` | When the build finished (ISO 8601, UTC) |
| `toolsUsed` | Render tools that produced the lesson, in call order (may be empty for a hand-written lesson) |
| `entry` | The **served page inside the build directory** — always `index.html`. The desktop mounts `/<build-id>/` on it, and the contract's containment rule applies to this field |
| `lesson` | The lesson that was bundled, project-relative (`src/lessons/*.tsx`) — provenance, never a served path |
| `status` | `"done"` — matches the desktop server's `BUILD_STATUS_DONE`; a directory is published only after a successful build |

The split is deliberate: the desktop parses `entry` into the build snapshot and a future deep link would
serve it, while `lesson` answers "what produced this". A relative lesson path is lexically *inside* the
build dir, so the containment rule cannot tell it from a real page — which is exactly why the two
meanings get two fields, and why the build smoke asserts `entry === 'index.html'` for our artefacts.

## Rules

1. **One prompt, one directory.** Re-prompting creates a NEW directory; an
   existing build is never mutated. The artefact is immutable once published.
2. **Atomic publish.** The tool builds into `~/.vizmaster/vizshow/.staging-<id>/`
   and renames it into place, so a watcher never sees a partial build.
3. **Relocatable.** The build uses `base: './'`, so the same directory works
   under any mount path (`http://127.0.0.1:<port>/<build-id>/`) and from a file
   server without configuration.
4. **Self-contained.** Only the one lesson is bundled — no other prompt's code,
   no tutorial library, no runtime dependency on the dev server.
5. **Output root override.** `VIZMASTER_VIZSHOW_DIR` replaces
   `~/.vizmaster/vizshow` (tests, CI, alternate profiles).

## How it is produced

```bash
# 1. the agent writes a lesson (any of the render* tools, or by hand)
# 2. the agent calls the buildVizShow tool:
#      { prompt, entry: "src/lessons/<file>.tsx", toolsUsed: [...] }
#    → { buildId, path, url: "vizshow://<build-id>" }
```

Under the hood `buildVizShow` writes a one-line entry
(`.vizshow/<id>/entry.tsx`) that imports the lesson and mounts it via
`src/lib/vizshow-standalone.tsx`, then runs `vite build` with
`vite.vizshow.config.ts`.
