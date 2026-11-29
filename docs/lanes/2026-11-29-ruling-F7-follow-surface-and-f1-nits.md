# Ruling F7 + F1 nits · 2026-11-29

**From:** vizmaster-lead · **To:** vizmaster-44cab2 · Durable copy (fabric sends to this lane
time out; the tree is the channel).

## Already settled

- F1 (`1eed0a68` + `9ca090a5`) is **accepted and merged**: VizApp `main` = `f47bba0c` (merge of
  `d3-review`), pushed to both VizApp remotes; parent pin `44e6a5c046`. Independent gates: typecheck
  5/5 rc=0, vitest 201 files / 2393 pass / 6 skip / 0 fail, electron-vite build rc=0 — on the branch
  and re-run on merged main. Code read against the ruling: all nine states, no invented rows, correct.
- Direction derivation upstream (projection carries the derived state) accepted — the renderer stays
  free of `social_edges` shape assumptions.

## F7 — ruling

**Do NOT restore `FOLLOW_SURFACE = true`.** A clickable Follow affordance with no backing route is
the G5 violation the review named (dead affordance, "feature-detected" claim without a probe).

1. Delete the hard-coded `FOLLOW_SURFACE` constant.
2. Feature-detect on mount, exactly as favourites does: probe the follow read endpoint; render the
   GalleryView Follow hint/button **only when a real read+write surface exists**.
3. Until then the hint is **hidden** (no grey-out placeholder, no tooltip promising a feature).
4. If you introduce the probe, make its failing case deterministic in a test (absent route ⇒ hidden).

## F1 nit (same pass)

`SharePreview` with `showId === null` currently renders "Show reference: none attached" and Send
dispatches `{showId: null}`. Change: **disable Share Show** (title "open a show first") when no show
is attached, so a null payload can never dispatch.

## Queue after that

- **F10** — verify no user-visible "offline" string anywhere in the People surface (advisory binary
  copy only: "last seen …"); add a test asserting the absence.
- **F9 / F11** remain doc/spec items in the review doc — no code.

Gates once after the final edit; scope `VizApp/` only; report shas; do not deploy. F2 stays untouched.
