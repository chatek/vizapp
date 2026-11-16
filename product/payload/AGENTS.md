# AGENTS.md — working in VizMaster

VizMaster is the animated-mathematics toolchain of the VClaw `vcc` segment:
Elucim for 2D frame-driven scenes, Three.js + VectorPlay for 3D.

## Commands

```bash
npm ci --ignore-scripts   # install (scripts skipped on purpose)
npm run dev               # http://localhost:5174 (pinned; 5173 belongs to the desktop renderer)
npm run preview           # static preview of dist/ on the same port (no toolchain loop)
npm run typecheck         # MUST pass before you claim a change is done
npm run build
npm run tools:smoke       # exercises the OMP tools (needs Bun)
```

## Where things go

| Path | Owner | Notes |
| --- | --- | --- |
| `src/tutorials/` | VizMaster | shipped tutorials; do not add personal work here |
| `src/lessons/` | the user | write new tutorials here; git-ignored |
| `src/lib/` | VizMaster | `plot.ts` (layout), `theme.ts` (colors), `tutorial.ts` (contract) |
| `src/tools/` | VizMaster | the three OMP generator tools |
| `.omp/tools/` | VizMaster | discovery entry point for those tools |

## Tutorial contract

Every tutorial file exports exactly two things: a default React component and

```ts
export const tutorial: TutorialMeta = {
  id: 'my-topic',              // becomes #/my-topic
  title: 'My Topic',
  blurb: 'One sentence.',
  kind: 'elucim',              // 'elucim' | 'vectorplay' | 'three'
  order: 50,
};
```

`src/App.tsx` discovers `src/tutorials/*.tsx` and `src/lessons/*.tsx` with one
eager glob and skips modules that do not satisfy the contract.

## Rules

- Reuse `src/lib/plot.ts` / `src/lib/theme.ts`; do not invent a second palette
  or a second coordinate convention.
- Colors: Elucim props take the `var(--scene-*)` tokens from `theme.ts`;
  three.js takes the literal `PALETTE` / `ACCENT_SOLID` values.
- Never `eval` model-provided strings; the equation parser is whitelisted.
- Do not commit generated lessons or `node_modules`/`dist`.
- Do not initialize `vendors/ChinaTextbook` (43.5 GB submodule pointer).
- Run `npm run typecheck` after touching anything under `src/`.
