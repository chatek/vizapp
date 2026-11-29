# Assignment F1 — People tab (fail-closed-only) · 2026-11-29

**From:** vizmaster-lead · **To:** vizmaster-44cab2

## State already settled (do not redo)

- Your P1 chain is **accepted and merged**: VizApp `main` = `da4bf2ef` (merge of `d3-review`:
  `90e53c23` review → `852728d3` ruling → `f87d38b6` P1-a/b/c → `d8011570` P1-d → `9e4ba03f` P1-e),
  pushed to both VizApp remotes. Parent pin `fbddb4cf6c`.
- Independent gates (isolated worktree, by lead): typecheck 5/5 rc=0; vitest 2388 pass / 6 skip / 0 fail;
  electron-vite build rc=0. The diverged main doc commits (`4c36a5c4`, `3d8debae`, `e9dd43e9`) are
  preserved in the merge.
- Checkout is `main`; keep it there (a sibling lane had left it on `d3-review`). Branch clean.

## F1 — the assignment

Build the **People tab** in the right inspector (VizApp surface, `src/components/`), scoped
**fail-closed-only** until a consent read API exists.

1. **Tab strip entry** `People` in the right inspector alongside Browser / Summary / Files / Inbox.
2. **States rendered exactly as ruled** (the D-1 table is the contract):

   | verdict / edges | state | CTA |
   |---|---|---|
   | `allowed` | mutual | Share Show |
   | `mutual-required` + my FOLLOW | pending_outgoing | Requested (disabled) |
   | `mutual-required` + their FOLLOW | pending_incoming | Accept |
   | `mutual-required`, no edge | none | Connect |
   | `blocked` | blocked | none — "Blocked by this peer" |
   | `curated-required` | pending_curated | Request (disabled, "needs curator") |
   | `closed` | closed | none — "not accepting requests" |
   | `absent` | row hidden | — |
   | `unavailable` | fail-closed | all CTAs disabled + banner "Roster unavailable — connect /vclaw" |

3. **Direction** derives from `social_edges` orientation (`src_id`/`dst_id`); no new DDL.
4. **No read API yet** ⇒ feature detection renders `unavailable` (fail-closed). No fake states, no
   hard-coded sample rows — the board is design evidence, not data.
5. **Presence**: consume `fabric:presence` seam only; seam absent ⇒ no presence dots at all.
   `away` is derived; `stale` = post-TTL last-seen. Never invent a broker message.
6. **Tests** per state + feature-detection + direction derivation.
7. **Gates once after the final edit**: typecheck (5 tsconfigs), `vitest run`, `electron-vite build`.
   Scope: `VizApp/` only — do not touch `UI_mockup/`, `cloud/`, `product/`, `release/overlay/`.

Report commit shas + gate output. Do **not** deploy.

## Reference

- Ruling + contract: `docs/lanes/2026-11-29-ruling-D1-consent-vocabulary-and-p1-authorization.md`
- Review with evidence: `docs/lanes/2026-11-29-vizapp-frontend-social-drawer-review.md`
- Drawn board: `UI_mockup/src/screens/vizapp/people-inspector.tsx`
- UI style guide: `docs/UI_STYLE_GUIDE.md`; skill: `.agents/skills/vizmaster-ui/SKILL.md`
