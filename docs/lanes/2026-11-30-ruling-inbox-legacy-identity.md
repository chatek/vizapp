# Ruling — inbox identity on the legacy vclaw root (2026-11-30)

**From:** vizmaster-lead · **To:** vizmaster-44cab2

## Ruled: add the legacy fallback, read-only, with provenance

The operator runs the **generic `vclaw` profile** (`~/.config/vclaw`) while the member template
looks for `<root>/config`. Refusing to read the legacy root leaves People permanently on the
consolidated fail-closed block on a host that *does* have an approved identity — a false negative,
which is worse than a documented fallback.

1. **Precedence**: `<root>/config/credentials.json` (member) wins; `~/.config/vclaw/credentials.json`
   (legacy/generic) is the fallback. This mirrors `vclaw-sdk-root` and
   `roster-service`'s existing "generic paths win" rule — reuse that resolver rather than a
   second path convention.
2. **Read-only, forever**: never write, migrate, or copy the legacy file or its seed material.
   Detection only; no key bytes in logs, snapshots, IPC payloads, or tests.
3. **Provenance in the state**: the spool/roster snapshot carries `identitySource: 'member' |
   'vclaw-legacy' | null`. The UI's CACHED/LIVE tag may name the root (short label, no path
   dump); `null` still renders UNAVAILABLE — the fallback narrows, never fabricates.
4. **Conflict is logged, not resolved silently**: if both files exist with different `public_key`,
   prefer member and emit one warning naming the two files (never the keys).
5. **Tests**: legacy-only ⇒ identity found with `identitySource: 'vclaw-legacy'`; both ⇒ member
   wins; absent ⇒ `null`/UNAVAILABLE; a write attempt to the legacy path is impossible by
   construction (the module exposes only reads).

This unblocks People/CACHED under the operator's generic profile without weakening fail-closed.

## Note on the authorize-race fix (f9d850b2, accepted)

Retrying the catch-up read 5×1 s is right; keep the 60 s poll as the only long-term recovery, and
log the first failure once (WARN) so an authorize regression is visible rather than absorbed.
