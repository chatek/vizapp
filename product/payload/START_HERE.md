# Start here

You are looking at VizMaster, the default project of your OMP instance. It is a
small, self-contained web app that draws mathematics.

## 1. Run it

```bash
npm ci --ignore-scripts
npm run dev
```

Open **http://localhost:5174/** — use `localhost`, not `127.0.0.1`: the dev
server binds IPv6. The port is pinned with `--strictPort`, so a conflict fails
loudly instead of drifting to another port (5173 belongs to the VClaw desktop's
own renderer dev server).

Two preview paths, and the desktop uses both:

| Command | What it serves | When |
| --- | --- | --- |
| `npm run dev` | the app with HMR | while you iterate — an agent edit appears without a reload |
| `npm run preview` | the built `dist/` (run `npm run build` first; the packaged payload ships it) | showing the result with no toolchain loop |

## 2. Look around

| Route | What it teaches |
| --- | --- |
| `#/unit-circle` | a radius sweeping the unit circle, unrolled into a sine wave |
| `#/quadratic-functions` | sliders that move a parabola, its vertex, and its roots |
| `#/linear-equation-two-vars` | 两个未知数：from “6 个水果、12 枚硬币” to a line of pairs |
| `#/vectors-3d` | two vectors in space with sum, difference, cross product |
| `#/solid-geometry` | a rotating tetrahedron sliced by a plane |

Every 2D tutorial is a frame-driven Elucim scene: press `Space` to play, drag
the scrubber, or step with `←`/`→`. The 3D ones orbit with the mouse.

## 3. Build your own

Ask the agent for one. Three tools write finished tutorials for you:

- “plot `x^2 - 2x - 3` from −5 to 5” → `renderFunctionPlot`
- “show v1 = (3,1,2), v2 = (−1,3,1) with sum and cross” → `renderVectorScene`
- “a unit circle sweep from 0 to 2π with the sine wave” → `renderUnitCircleTutorial`

Generated tutorials land in `src/lessons/` — yours, and untouched by upgrades.
They appear in the navigation as soon as they are written.

Then edit by hand if you like: `src/lessons/` follows the same contract as the
shipped tutorials (`AGENTS.md` has the details). `npm run typecheck` before you
call it done.

### 3b. Show it as a VizShow

Ask the agent to **build** the lesson: the `buildVizShow` tool bundles that one
lesson into `~/.vizmaster/vizshow/<build-id>/` — a standalone page the VClaw
desktop serves and shows in its Browser pane, with no dev server running. Each
build is a new directory; earlier builds are never touched. The record format
(`BUILD.json`) and the layout are in `VIZSHOW.md`.

## 4. What runs on your machine

`npm ci --ignore-scripts` installs dependencies without running install hooks.
The project sends no telemetry; model credentials stay in your OMP harness
(`~/.omp/agent`). Opening this folder as a project auto-loads the three
generator tools from `.omp/tools/` — see `SECURITY.md` for exactly what they may
touch.
