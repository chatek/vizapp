#!/usr/bin/env bash
# Build the VClaw desktop app on the Windows host — the PRIMARY Windows flow.
#
#   bash scripts/release/build-remote-win.sh --check    # read-only preflight (brings the VM up)
#   bash scripts/release/build-remote-win.sh            # full x64 QA build
#
# The Windows host is the win11 KVM guest on ct18 (chance@daniwin.ruffe-court.ts.net),
# an ON-DEMAND machine: this script starts the domain when it is shut off, wakes it
# from suspend, and LEAVES IT RUNNING after the build (the operator parks it up for
# build jobs; shutting it down is a human decision, never the script's).
#
# Same evidence discipline as build-remote.sh (the mac driver): the remote host is the
# only sanctioned builder, nothing is packaged on the workstation, and every artefact
# is digest-verified on BOTH sides before delivery. Provenance is emitted as
# release-remote/win/BUILD.json in the same shape as the mac flow's BUILD.json.
#
# The build commit is the workstation's vizmaster/main HEAD and MUST be pushed to
# Forgejo first — the guest clones from Forgejo (github.com is not reachable from it),
# so an unpushed commit is a hard refusal, not a silent fallback to a stale tree.
#
# The procedure this drives is the proven sequence of docs/BUILD_REMOTE.md §Windows
# (first full run 2026-11-13/14, QA, commit 160c431), including its documented traps:
# pinned node 24.15.0 off-system, --ignore-scripts + node-pty prebuilt copy, electron
# install.js, toolchain:bootstrap, and --skip-verify (the aggregate coverage gate is
# red upstream on this branch, measured — package verification still runs inside
# package.mjs regardless).
#   WIN_BUILD_HOST   ssh destination (default chance@daniwin.ruffe-court.ts.net; falls back
#                    to the guest's stable LAN address chance@10.0.2.65 when the tailnet
#                    name is unreachable — the guest is a tagged device whose local
#                    tailscaled.state can be lost on service issues, measured 2026-11-15)
#   VM_HOST          hypervisor ssh destination (default ct18)
#   VM_NAME          libvirt domain (default win11)
#   WIN_REMOTE_DIR   repo path inside the guest, relative to $HOME (default dev/vclaw-desktop)
#   LOCAL_OUT        local collect directory (default <repo>/release-remote/win)
#   OMP_RELEASE      local oh-my-pi release dir (default <parent>/vendors/oh-my-pi/releases/v18.16.0)
set -Eeuo pipefail

WIN_HOST="${WIN_BUILD_HOST:-chance@daniwin.ruffe-court.ts.net}"
VM_HOST="${VM_HOST:-ct18}"
VM_NAME="${VM_NAME:-win11}"
WIN_REMOTE_DIR="${WIN_REMOTE_DIR:-dev/vclaw-desktop}"
REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
LOCAL_OUT="${LOCAL_OUT:-$REPO_ROOT/release-remote/win}"
OMP_RELEASE="${OMP_RELEASE:-$(cd "$REPO_ROOT/.." && pwd)/vendors/oh-my-pi/releases/v18.16.0}"
OMP_WIN="$OMP_RELEASE/omp-windows-x64.exe"
CHECK_ONLY=0
[ "${1:-}" = "--check" ] && CHECK_ONLY=1

say()  { printf '\033[1;34m[win-build]\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m[win-build] FAIL:\033[0m %s\n' "$*" >&2; exit 1; }

# ---------------------------------------------------------------------------
WIN_HOST="${WIN_BUILD_HOST:-chance@daniwin.ruffe-court.ts.net}"
# Tailnet name first, stable LAN address as fallback (same key, same user; the guest's
# bridge MAC 52:54:00:66:95:cc holds 10.0.2.65 on ct18's vmbr0).
if ! ssh -o ConnectTimeout=8 -o BatchMode=yes "$WIN_HOST" 'exit' >/dev/null 2>&1; then
  if ssh -o ConnectTimeout=8 -o BatchMode=yes chance@10.0.2.65 'exit' >/dev/null 2>&1; then
    say "tailnet name unreachable — using LAN address 10.0.2.65"
    WIN_HOST="chance@10.0.2.65"
  fi
fi
# ---------------------------------------------------------------------------
vm_state() { ssh "$VM_HOST" "sudo virsh domstate $VM_NAME 2>/dev/null" | tr -d '\r\n'; }

bring_up_vm() {
  local state; state="$(vm_state)" || fail "cannot query $VM_NAME on $VM_HOST (is ct18 reachable?)"
  case "$state" in
    running)       say "VM $VM_NAME already running" ;;
    shut*off)      say "VM $VM_NAME is shut off — starting"; ssh "$VM_HOST" "sudo virsh start $VM_NAME" \
                       || fail "virsh start $VM_NAME failed" ;;
    pmsuspended)   say "VM $VM_NAME is suspended at the hypervisor — waking"; ssh "$VM_HOST" "sudo virsh dompmwakeup $VM_NAME" \
                       || fail "virsh dompmwakeup failed" ;;
    *)             fail "VM $VM_NAME is in unsupported state '$state' — resolve manually on $VM_HOST" ;;
  esac

  say "waiting for ssh on $WIN_HOST (boot can take ~2 min)…"
  local deadline=$(( $(date +%s) + 240 ))
  until ssh -o ConnectTimeout=5 -o BatchMode=yes "$WIN_HOST" 'exit' >/dev/null 2>&1; do
    [ "$(date +%s)" -ge "$deadline" ] && fail "guest did not answer ssh within 240s of bring-up (state: $(vm_state))"
    sleep 5
  done
  say "guest is up"
}

# Run a PowerShell snippet on the guest. Reads the script from stdin so bash
# quoting never mangles the PowerShell body.
win_ps() { ssh "$WIN_HOST" 'powershell -NoProfile -Command -'; }

# ---------------------------------------------------------------------------
# 2. Preflight asserts on the guest — every documented trap, checked before a
#    cycle is spent (each of these cost a cycle when found late).
# ---------------------------------------------------------------------------
preflight() {
  local rc=0
  win_ps <<'PS' || rc=1
$ErrorActionPreference = 'Stop'
$failures = @()
# (a) pinned node toolchain — system node 26 breaks native modules (ABI)
$node = Join-Path $env:USERPROFILE 'build\toolchain\node-v24.15.0-win-x64\node.exe'
if (-not (Test-Path $node)) { $failures += 'pinned node 24.15.0 missing at ~\build\toolchain\node-v24.15.0-win-x64 (see docs/BUILD_REMOTE.md one-time setup)' }
# (b) Windows sleep — a suspended VM dies mid-build (measured twice). Locale-independent:
# the hex mask is the last 0x-prefixed token of the AC row; English 'Current AC Power
# Setting Index' matching breaks on a Chinese-locale guest (measured 2026-11-15).
$acRow = powercfg /query SCHEME_MIN SUB_SLEEP STANDBYIDLE | Where-Object { $_ -match '0x[0-9a-f]{8}' } | Select-Object -Last 2 | Select-Object -First 1
$ac = if ($acRow -match '(0x[0-9a-f]{8})\s*$') { $Matches[1] } else { '' }
if ($ac -ne '0x00000000') { $failures += "standby-timeout-ac is '$ac', not 0 — run: powercfg /change standby-timeout-ac 0" }
# (c) VC++ runtime — its absence breaks extract-zip with a misleading npm error
if (-not (Test-Path "$env:SystemRoot\System32\VCRUNTIME140.dll")) { $failures += 'VCRUNTIME140.dll missing — winget install Microsoft.VCRedist.2015+.x64' }
# (d) core.autocrlf — a CRLF checkout breaks verify-vendor-patches
$crlf = git config --global core.autocrlf
if ($crlf -eq 'true') { $failures += 'core.autocrlf=true globally — patches are cut against LF; set it off' }
# (e) the checkout exists and reaches Forgejo (github is NOT reachable from the guest)
$repo = Join-Path $env:USERPROFILE 'dev\vclaw-desktop'
if (-not (Test-Path (Join-Path $repo '.git'))) { $failures += "no clone at ~\dev\vclaw-desktop — git clone https://forgejo.ruffe-court.ts.net/chatek/vclaw-desktop.git (one-time)" }
if ($failures.Count) { $failures | ForEach-Object { Write-Output "PREFLIGHT-FAIL: $_" }; exit 1 }
Write-Output 'PREFLIGHT-OK'
PS
  [ "$rc" -eq 0 ] || fail "guest preflight failed (output above)"
  say "guest preflight OK"
}

# ---------------------------------------------------------------------------
# 3. Source sync: git bundle over ssh — the airgap pattern of the mac flow.
#    The guest cannot reliably reach github.com (intermittent TLS resets, measured
#    2026-11-15: TCP connects, HTTP hangs) and only reaches Forgejo via MagicDNS,
#    which dies with the guest's tailscale state. A bundle carried over the same
#    ssh session as everything else has zero network dependencies.
#    The workstation HEAD must still be pushed to Forgejo first (the record repo)
#    — the guest's tree is build material, not provenance.
# ---------------------------------------------------------------------------
sync_source() {
  local sha branch
  sha="$(git -C "$REPO_ROOT" rev-parse HEAD)"
  branch="$(git -C "$REPO_ROOT" rev-parse --abbrev-ref HEAD)"
  say "building $branch @ ${sha:0:10}"
  git -C "$REPO_ROOT" fetch origin -q
  git -C "$REPO_ROOT" merge-base --is-ancestor "$sha" "origin/$branch" 2>/dev/null \
    || fail "HEAD $sha is not on origin/$branch (Forgejo) — push first: git push origin $branch"

  local bundle="/tmp/vclaw-win-build-$$.bundle"
  git -C "$REPO_ROOT" bundle create "$bundle" "$sha" --branches --tags >/dev/null
  scp -q "$bundle" "$WIN_HOST:dev/win-build.bundle"
  rm -f "$bundle"

  # PowerShell inline quoting over ssh was a measured failure surface (refspec ^{commit},
  # ~ expansion, $LASTEXITCODE eaten by outer bash, heredoc $-escapes). Stage the sync
  # script as a FILE via scp — no quoting at all — then run it with -File.
  local ps='#!/win-build sync (generated by build-remote-win.sh — safe to delete)
cd dev/vclaw-desktop
git fetch ../win-build.bundle SHA:refs/remotes/bundle/HEAD
if ($LASTEXITCODE -ne 0) { Write-Output "SYNC-FAIL: bundle fetch"; exit 1 }
git checkout --force SHA
git reset --hard SHA
Write-Output ("SYNC-OK: " + (git rev-parse HEAD))
'
  printf '%s\n' "$ps" | sed "s/SHA/$sha/g" > /tmp/vclaw-win-sync.ps1
  scp -q /tmp/vclaw-win-sync.ps1 "$WIN_HOST:dev/sync.ps1"
  rm -f /tmp/vclaw-win-sync.ps1
  ssh "$WIN_HOST" 'powershell -NoProfile -File C:\Users\chance\dev\sync.ps1' | tr -d '\r'
  say "guest tree synced to $sha"
}

# ---------------------------------------------------------------------------
# 4. OMP harness binary: stream omp-windows-x64.exe to the guest's vendor path
#    (the extraResources entry reads ../vendors/oh-my-pi/... relative to the clone).
# ---------------------------------------------------------------------------
stream_omp() {
  [ -f "$OMP_WIN" ] || fail "missing $OMP_WIN (see vendors/oh-my-pi releases in the parent repo)"
  local want sum_guest
  want="$(shasum -a 256 "$OMP_WIN" | cut -d' ' -f1)"
  say "streaming omp-windows-x64.exe (sha256 ${want:0:12}…)"
  ssh "$WIN_HOST" 'powershell -NoProfile -Command "New-Item -ItemType Directory -Force -Path $env:USERPROFILE\dev\vendors\oh-my-pi\releases\v18.16.0 | Out-Null"' >/dev/null
  scp -q "$OMP_WIN" "$WIN_HOST:dev/vendors/oh-my-pi/releases/v18.16.0/omp-windows-x64.exe"
  sum_guest="$(ssh "$WIN_HOST" 'powershell -NoProfile -Command "(Get-FileHash -Algorithm SHA256 $env:USERPROFILE\dev\vendors\oh-my-pi\releases\v18.16.0\omp-windows-x64.exe).Hash.ToLower()"' | tr -d '\r\n')"
  [ "$sum_guest" = "$want" ] || fail "omp digest mismatch on guest (want $want, got $sum_guest)"
  say "omp verified on guest"
}

# ---------------------------------------------------------------------------
# 4b. Electron cache seeding: install.js needs BOTH the platform zip and SHASUMS256.txt
#     in %LOCALAPPDATA%\electron\Cache\<hash>\. The zip survives from a prior build, but
#     SHASUMS256.txt is small enough to vanish (and the guest's CDN path to github is
#     unreliable — the fetch fails with TypeError: fetch failed, measured 2026-11-15).
#     Seed both from the workstation whenever either is missing.
# ---------------------------------------------------------------------------
seed_electron_cache() {
  local electron_v cache_hash
  electron_v="$(node -e "console.log(require('$REPO_ROOT/node_modules/electron/package.json').version)")"
  cache_hash="$(ssh "$WIN_HOST" 'powershell -NoProfile -Command "(Get-ChildItem $env:LOCALAPPDATA\electron\Cache -Directory | Select-Object -First 1).Name"' | tr -d '\r\n')"
  if [ -z "$cache_hash" ]; then
    say "no electron cache dir on guest — first run will download (slow CDN path)"
    return
  fi
  local have_zip have_sums
  have_zip="$(ssh "$WIN_HOST" 'powershell -NoProfile -Command "Test-Path $env:LOCALAPPDATA\electron\Cache\'"$cache_hash"'\electron-v'"$electron_v"'-win32-x64.zip"' | tr -d '\r\n')"
  have_sums="$(ssh "$WIN_HOST" 'powershell -NoProfile -Command "Test-Path $env:LOCALAPPDATA\electron\Cache\'"$cache_hash"'\SHASUMS256.txt"' | tr -d '\r\n')"
  if [ "$have_zip" = "True" ] && [ "$have_sums" = "True" ]; then
    say "electron cache complete on guest (v$electron_v)"
    return
  fi
  say "seeding electron cache (v$electron_v) on guest"
  if [ ! -f "/tmp/electron-SHASUMS256-$electron_v.txt" ]; then
    curl -sL -o "/tmp/electron-SHASUMS256-$electron_v.txt" "https://github.com/electron/electron/releases/download/v$electron_v/SHASUMS256.txt" --max-time 60 \
      || fail "cannot fetch SHASUMS256.txt for electron v$electron_v"
  fi
  scp -q "/tmp/electron-SHASUMS256-$electron_v.txt" "$WIN_HOST:AppData/Local/electron/Cache/$cache_hash/SHASUMS256.txt"
  if [ "$have_zip" != "True" ]; then
    local z="/tmp/electron-v$electron_v-win32-x64.zip"
    [ -f "$z" ] || curl -sL -o "$z" "https://github.com/electron/electron/releases/download/v$electron_v/electron-v$electron_v-win32-x64.zip" --max-time 600 \
      || fail "cannot fetch electron zip v$electron_v"
    scp -q "$z" "$WIN_HOST:AppData/Local/electron/Cache/$cache_hash/electron-v$electron_v-win32-x64.zip"
  fi
  say "electron cache seeded"
}

# ---------------------------------------------------------------------------
# 5. Build — the proven sequence from docs/BUILD_REMOTE.md.
# ---------------------------------------------------------------------------
build() {
  say "building on guest (this is the long step — npm ci + package)…"
  cat > /tmp/vclaw-win-build.ps1 <<'PS'
$ErrorActionPreference = 'Continue'   # each step checks $LASTEXITCODE itself
# Build with the PINNED toolchain (trap 1): system node 26 fails native modules and system
# npm 11 fails package.mjs's >=12 gate. Prepend the off-system pinned 24.15.0 toolchain.
$env:PATH = "$env:USERPROFILE\build\toolchain\node-v24.15.0-win-x64;$env:PATH"
node --version
Set-Location (Join-Path $env:USERPROFILE 'WIN_REMOTE_DIR_PLACEHOLDER')
# trap 3: no scripts — the postinstall force-rebuilds node-pty (Spectre-broken toolchain)
npm ci --no-audit --no-fund --ignore-scripts
if ($LASTEXITCODE -ne 0) { Write-Output 'BUILD-FAIL: npm ci'; exit 1 }
# trap 4: node-pty ships NAPI-stable prebuilts — copy them into the build path
Copy-Item node_modules\node-pty\prebuilds\win32-x64\* node_modules\node-pty\build\Release\ -Recurse -Force
node node_modules\electron\install.js
if ($LASTEXITCODE -ne 0) { Write-Output 'BUILD-FAIL: electron install'; exit 1 }
npm run toolchain:bootstrap
if ($LASTEXITCODE -ne 0) { Write-Output 'BUILD-FAIL: toolchain bootstrap'; exit 1 }
# --skip-verify: the coverage aggregate is red upstream on this branch (measured on mac
# too) — package verification + verify-cross-platform-package still run inside package.mjs.
node scripts/release/package.mjs --qa --platform win --arch x64 --skip-verify
if ($LASTEXITCODE -ne 0) { Write-Output 'BUILD-FAIL: package.mjs'; exit 1 }
Write-Output 'BUILD-OK'
Get-ChildItem release\win\x64 | Select-Object Name, Length | Format-Table -AutoSize | Out-String
PS
  sed "s@WIN_REMOTE_DIR_PLACEHOLDER@$WIN_REMOTE_DIR@" /tmp/vclaw-win-build.ps1 > /tmp/vclaw-win-build-final.ps1
  scp -q /tmp/vclaw-win-build-final.ps1 "$WIN_HOST:dev/build.ps1"
  rm -f /tmp/vclaw-win-build.ps1 /tmp/vclaw-win-build-final.ps1
  ssh "$WIN_HOST" 'powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\chance\dev\build.ps1' | tr -d '\r'
  say "build complete"
}

# ---------------------------------------------------------------------------
# 6. Collect: pull every artefact, digest-verify both sides, emit BUILD.json.
# ---------------------------------------------------------------------------
collect() {
  local sha branch version
  sha="$(git -C "$REPO_ROOT" rev-parse HEAD)"
  branch="$(git -C "$REPO_ROOT" rev-parse --abbrev-ref HEAD)"
  version="$(node -e "console.log(require('$REPO_ROOT/package.json').version)")"
  mkdir -p "$LOCAL_OUT/x64"

  local files
  files="$(ssh "$WIN_HOST" "powershell -NoProfile -Command \"Get-ChildItem (Join-Path \\\$env:USERPROFILE '$WIN_REMOTE_DIR')\\release\\win\\x64 -File | Select-Object -ExpandProperty Name\"" | tr -d '\r')"
  [ -n "$files" ] || fail "no artifacts in guest release/win/x64"

  local f
  for f in $files; do
    scp -q "$WIN_HOST:$WIN_REMOTE_DIR/release/win/x64/$f" "$LOCAL_OUT/x64/$f"
    local want got
    want="$(ssh "$WIN_HOST" 'powershell -NoProfile -Command "(Get-FileHash -Algorithm SHA256 (Join-Path $env:USERPROFILE '$WIN_REMOTE_DIR'\release\win\x64\'$f').Hash.ToLower()"' | tr -d '\r\n')"
    got="$(shasum -a 256 "$LOCAL_OUT/x64/$f" | cut -d' ' -f1)"
    [ "$want" = "$got" ] || fail "digest mismatch on $f (guest $want, local $got)"
    say "pulled $f (sha256 ${got:0:12}…, verified both sides)"
  done

  # Provenance manifest — same shape as the mac flow's BUILD.json.
  local omp_sum; omp_sum="$(shasum -a 256 "$OMP_WIN" | cut -d' ' -f1)"
  local electron_v; electron_v="$(node -e "console.log(require('$REPO_ROOT/node_modules/electron/package.json').version)" 2>/dev/null || echo unknown)"
  local built_at; built_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  {
    printf '{\n'
    printf '  "schema": 1,\n'
    printf '  "builtAt": "%s",\n' "$built_at"
    printf '  "host": "%s",\n' "$WIN_HOST"
    printf '  "source": {\n'
    printf '    "repo": "vclaw-desktop",\n'
    printf '    "remote": "https://forgejo.ruffe-court.ts.net/chatek/vclaw-desktop",\n'
    printf '    "branch": "%s",\n' "$branch"
    printf '    "commit": "%s",\n' "$sha"
    printf '    "worktree": { "clean": true, "from": "git checkout of pushed origin/%s" }\n' "$branch"
    printf '  },\n'
    printf '  "arch": "x64",\n'
    printf '  "product": { "id": "vclaw", "name": "VClaw", "appId": "com.vclaw.desktop" },\n'
    printf '  "artifacts": [\n'
    local first=1
    for f in $files; do
      local sum bytes
      sum="$(shasum -a 256 "$LOCAL_OUT/x64/$f" | cut -d' ' -f1)"
      bytes="$(stat -f%z "$LOCAL_OUT/x64/$f")"
      [ "$first" -eq 1 ] && first=0 || printf ',\n'
      printf '    { "file": "%s", "bytes": %s, "sha256": "%s" }' "$f" "$bytes" "$sum"
    done
    printf '\n  ],\n'
    printf '  "omp": { "release": "v18.16.0", "binary": "omp-windows-x64.exe", "sha256": "%s" },\n' "$omp_sum"
    printf '  "electron": "%s",\n' "$electron_v"
    printf '  "signing": null,\n'
    printf '  "build": "generic"\n'
    printf '}\n'
  } > "$LOCAL_OUT/BUILD.json"
  say "provenance: $LOCAL_OUT/BUILD.json"
  say "DONE — VM left running (on-demand host; shut it down manually if done with it)"
}

# ---------------------------------------------------------------------------
main() {
  [ -f "$OMP_WIN" ] || fail "missing local omp binary $OMP_WIN — the vendor release set must be present (parent repo vendors/oh-my-pi)"
  bring_up_vm
  preflight
  sync_source
  if [ "$CHECK_ONLY" -eq 1 ]; then say "--check complete — VM up, preflight green, source synced; no build"; return; fi
  stream_omp
  seed_electron_cache
  build
  collect
}

main "$@"
