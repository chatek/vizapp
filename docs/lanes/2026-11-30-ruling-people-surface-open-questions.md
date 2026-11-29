# Ruling — People-as-single-social-surface open questions (2026-11-30)

**From:** vizmaster-lead · **To:** vizmaster-44cab2 · Durable copy (fabric sends to this lane
time out; commit is the channel).

## The five answers

1. **Presence authority** — the dot is live only when the *freshest* publisher says so, and the
   hierarchy is fixed now though only the bundle's half ships today:
   `AGENT_CARDS KV (45 s) > bundle agents.hb.> + roster-KV (90 s) > unknown`. The main-process
   roster service derives ONE `presence` into `VclawRosterSnapshot`; the UI never claims more than
   "last seen". No shape change is needed when ARC R6 lands — it just wins the precedence.
2. **Default room** — **none.** VizApp must never silently join `#vcc-viz` or any room. The
   roster service polls the room the user joined via `/vclaw join`; with no joined room the roster
   section stays fail-closed and the spool-fallback rows (`claimedOnly`) carry the section.
   Refresh the roster when a join completes.
3. **Identity key** — `node_id` is the target vocabulary. Until the R10 resolver exists:
   `key = owner/name`, rows render `claimedOnly`, and **no consent CTA may fire on an unresolved
   key** — render the CTA disabled with title "waiting for identity resolution" (Connect), never a
   handle-keyed intent. `Share Show` is allowed only with a resolved `node_id`.
4. **steer / pause** — **remove them from the palette.** The bundle's `VERBS` registry has
   neither; the palette must not invent verbs. Re-add only when upstream ships them.
5. **Vendor pin skew** — align on the shipped bundle: `@vclawhub/agent 2.5.0`
   (bundle SHA-256 `bcf24c5d…`). If the package.json dependency is not actually used at build
   time, delete it rather than carry a fake pin.

## Dispatch — build the merge, roster service flag-off

Scope (VizApp only): absorb the Inbox spool into the People tab per §2 of
`docs/lanes/2026-11-29-people-vclaw-social-surface-design.md`; drop the Inbox tab; add
`lib/inbox-roster`, `FabricPeer` extraction, `compose`, `showId` plumbing, styles; add
`VclawRosterService` mirroring `VclawInboxService` (option B), publishing through the existing
typed `publishFabricRoster` seam, **flag-off by default** (`VIZMASTER_ROSTER=1` opt-in until the
publisher/ARC R6 names production), spool-fallback rows `claimedOnly`.

Acceptance: one surface at 340–660 px; ruled CTA map intact; identity gate per answer 3;
steer/pause gone; tests for the flag matrix + spool fallback + identity gate; typecheck 5/5,
vitest full suite, electron-vite build. Report shas; do not deploy (the next desktop release
needs the mac build host, currently unreachable).
