#!/usr/bin/env bash
# vclaw-panel-launch.sh — launch the PACKAGED VizMaster app as a disposable, CDP-driveable
# instance for the /vclaw inspector-panel test surface, then hand back a ready CDP endpoint.
#
# Invoke as: bash scripts/qa/vclaw-panel-launch.sh [options]
#   (help:// — no executable bit is required; `bash <path>` is the supported form.)
#
# WHY CDP AND NOT PLAYWRIGHT `_electron.launch`: the hardened build enables Electron fuses
# (RunAsNode/EnableNodeCliInspect off, ASAR integrity on), so Playwright's `_electron.launch`
# hangs waiting for its injected Node-side hooks that never appear. The only reliable door
# into the packaged app is Chromium's own Remote Debugging Protocol, opened with
# `--remote-debugging-port` and then spoken to over plain HTTP/WebSocket. vclaw-drive.mjs
# (same directory) consumes the CDP_URL/PANE_TARGET_URL this helper prints.
#
# ISOLATED PROFILE RULE (non-negotiable): a scripted run MUST NEVER touch the operator's
# default profile (`~/Library/Application Support/vclaw`, used whenever `--user-data-dir`
# is omitted). That profile holds their real identity, sessions and logs. This helper
# therefore launches with HOME and XDG_CONFIG_HOME pointed at a THROWAWAY profile dir, and
# `--user-data-dir` pointed at a THROWAWAY Chromium dir. It fails closed if either path
# looks like the operator's own (profile == $HOME, user-data-dir containing
# "Application Support"). It also refuses port 14222, which the operator session's NATS
# listens on. Pass a unique --port: 9555/9556/9557 are taken by other lanes by convention.
#
# STALE SINGLETONS: a Chromium user-data-dir that was not shut down cleanly keeps
# `SingletonLock` / `SingletonSocket` / `SingletonCookie`, which makes the next launch
# exit immediately with "the profile is already in use". This helper removes `Singleton*`
# from the throwaway ud dir before every launch. It never removes them anywhere else.
#
# KEYCHAIN ISOLATION: setting VCLAW_QA_MOCK_KEYCHAIN=1 (or `true`) in the environment
# appends `--use-mock-keychain` to the launch argv, so Chromium keeps its cookie/secret
# store in the throwaway profile instead of the operator's login keychain. Unset means
# default mode and no keychain flag. There is deliberately no CLI flag for this.
#
# CONFIG SEEDING: the VClaw client reads `$HOME/.vizmaster/config/vclaw.yaml` (fabric.server,
# segment, token-file — and `cloud.server` when on-ramp). The helper writes that file ONLY
# when it is absent, so a prepared fixture is never clobbered. Tokens live under
# `$HOME/.config/pi-a2a/` and `$HOME/.vizmaster/pi-a2a/`; if the operator has a token at
# `$HOME/.config/pi-a2a/server.seed`, a 0600 COPY is seeded into the throwaway profile so
# the panel can authenticate — the operator's file is only ever read.
#
# Options:
#   --port <n>            CDP port (default 9560)
#   --profile-dir <dir>   throwaway HOME (default /tmp/va-e2e-home)
#   --ud-dir <dir>        throwaway Chromium user-data-dir (default /tmp/va-e2e-ud)
#   --app <path>          app bundle (default /Users/chance/Applications/VizMaster.app)
#   --fabric-url <url>    fabric.server for the seeded config (default wss://nats.vclawhub.com)
#   --cloud-url <url>     adds `cloud.server` to the seeded config (optional)
#   --print-env           prepare everything, print the exported env, do NOT launch
#   --copy-operator-token OPT-IN secret copy: seed the operator session's server.seed into the throwaway profile
#                         (off by default; the operator rule forbids agents copying creds without approval)
#   --stop                TERM the PID recorded in <profile>/app.pid, then wait (no pattern kills)
#
# Output on success (also written to <profile>/cdp-env.sh):
#   CDP_URL=http://127.0.0.1:<port>
#   PANE_TARGET_URL=prime-work://app/index.html     (only when /json/list shows it)
#   APP_PID=<pid>
#
# The helper exits non-zero on a 30s CDP timeout and prints the last 30 lines of
# <profile>/launch.log so the failure is diagnosable without a second command.
set -euo pipefail

PORT=9560
PROFILE=/tmp/va-e2e-home
UD=/tmp/va-e2e-ud
APP=/Users/chance/Applications/VizMaster.app
FABRIC_URL=wss://nats.vclawhub.com
CLOUD_URL=
PRINT_ENV=0
STOP=0
COPY_TOKEN=0

# Keychain isolation is env-only: unknown CLI args die, and this must stay inert by default.
MOCK_KEYCHAIN_MODE=default
KEYCHAIN_ARG=
case "${VCLAW_QA_MOCK_KEYCHAIN:-}" in
    1|true)
        MOCK_KEYCHAIN_MODE='mock(--use-mock-keychain)'
        KEYCHAIN_ARG='--use-mock-keychain'
        ;;
esac

OPERATOR_HOME=${HOME:-}

die() { printf 'vclaw-panel-launch: %s\n' "$*" >&2; exit 1; }

usage() { sed -n '/^# Options:/,/^# Output on success/p' "$0" | sed 's/^# \{0,1\}//'; }

while [ $# -gt 0 ]; do
    case "$1" in
        --port)        [ $# -ge 2 ] || die "--port needs a value"; PORT=$2; shift 2 ;;
        --profile-dir) [ $# -ge 2 ] || die "--profile-dir needs a value"; PROFILE=$2; shift 2 ;;
        --ud-dir)      [ $# -ge 2 ] || die "--ud-dir needs a value"; UD=$2; shift 2 ;;
        --app)         [ $# -ge 2 ] || die "--app needs a value"; APP=$2; shift 2 ;;
        --fabric-url)  [ $# -ge 2 ] || die "--fabric-url needs a value"; FABRIC_URL=$2; shift 2 ;;
        --cloud-url)   [ $# -ge 2 ] || die "--cloud-url needs a value"; CLOUD_URL=$2; shift 2 ;;
        --print-env)   PRINT_ENV=1; shift ;;
        --copy-operator-token) COPY_TOKEN=1; shift ;;   # OPT-IN secret copy; see header
        --stop)        STOP=1; shift ;;
        -h|--help)     usage; exit 0 ;;
        *)             die "unknown argument: $1 (try --help)" ;;
    esac
done

case "$PORT" in ''|*[!0-9]*) die "--port must be a number, got '$PORT'" ;; esac
[ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ] || die "--port out of range: $PORT"
[ "$PORT" -ne 14222 ] || die "port 14222 is the operator session's NATS listener; pick a unique CDP port"
[ -n "$PROFILE" ] || die "--profile-dir must not be empty"
[ -n "$UD" ] || die "--ud-dir must not be empty"
[ -n "$APP" ] || die "--app must not be empty"
[ -n "$FABRIC_URL" ] || die "--fabric-url must not be empty"

# Resolve a path to an absolute, symlink-free form; the path itself need not exist yet.
abspath() {
    local d=$1 suffix= base
    while [ ! -d "$d" ]; do
        suffix="/$(basename "$d")$suffix"
        d=$(dirname "$d")
        [ "$d" != "/" ] && [ "$d" != "." ] && [ "$d" != ".." ] || break
    done
    base=$(cd "$d" 2>/dev/null && pwd -P) || return 1
    [ "$base" = "/" ] && base=
    printf '%s%s\n' "$base" "$suffix"
}

PROFILE_ABS=$(abspath "$PROFILE") || die "cannot resolve --profile-dir: $PROFILE"
UD_ABS=$(abspath "$UD") || die "cannot resolve --ud-dir: $UD"
[ "$PROFILE_ABS" != "/" ] || die "refusing to use / as the throwaway profile"
[ "$UD_ABS" != "/" ] || die "refusing to use / as the throwaway user-data-dir"
[ "$PROFILE_ABS" != "$UD_ABS" ] || die "--profile-dir and --ud-dir must differ"

# ---- fail closed on the operator's real state -------------------------------------------
if [ -n "$OPERATOR_HOME" ] && [ "$PROFILE_ABS" = "$(abspath "$OPERATOR_HOME" || printf '%s' "$OPERATOR_HOME")" ]; then
    die "--profile-dir must not be \$HOME ($OPERATOR_HOME): that is the operator's live profile"
fi
case "$UD_ABS" in
    *"Application Support"*)
        die "--ud-dir must not point inside 'Application Support' (refusing to reuse an Electron default profile): $UD_ABS" ;;
esac
case "$PROFILE_ABS" in
    *"Application Support"*)
        die "--profile-dir must not point inside 'Application Support': $PROFILE_ABS" ;;
esac
[ "$PRINT_ENV" = 1 ] && [ "$STOP" = 1 ] && die "--print-env and --stop are mutually exclusive"

# ---- stop mode: TERM the recorded PID only ----------------------------------------------
stop_app() {
    local pidfile="$PROFILE_ABS/app.pid" pid i
    if [ ! -f "$pidfile" ]; then
        printf 'vclaw-panel-launch: no %s — nothing to stop\n' "$pidfile" >&2
        return 0
    fi
    pid=$(tr -d '[:space:]' < "$pidfile")
    case "$pid" in ''|*[!0-9]*) die "malformed PID in $pidfile: '$pid'" ;; esac
    if ! kill -0 "$pid" 2>/dev/null; then
        printf 'vclaw-panel-launch: PID %s already gone; clearing %s\n' "$pid" "$pidfile" >&2
        rm -f "$pidfile"
        return 0
    fi
    kill -TERM "$pid" 2>/dev/null || true
    i=0
    while [ "$i" -lt 50 ]; do
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.2
        i=$((i + 1))
    done
    if kill -0 "$pid" 2>/dev/null; then
        die "PID $pid still alive after TERM (10s); not escalating — inspect it manually"
    fi
    rm -f "$pidfile"
    printf 'stopped PID %s\n' "$pid"
}

if [ "$STOP" = 1 ]; then stop_app; exit 0; fi

# ---- prepare the throwaway dirs ----------------------------------------------------------
mkdir -p "$PROFILE" "$PROFILE/.config" "$PROFILE/.vizmaster/config" "$UD"
chmod 700 "$PROFILE" 2>/dev/null || true
LOG="$PROFILE/launch.log"
ENV_FILE="$PROFILE/cdp-env.sh"
CDP_URL="http://127.0.0.1:$PORT"
: > "$LOG"

# ---- seed vclaw.yaml only when absent ----------------------------------------------------
CONFIG="$PROFILE/.vizmaster/config/vclaw.yaml"
if [ -f "$CONFIG" ]; then
    printf 'vclaw-panel-launch: keeping existing %s\n' "$CONFIG" >&2
else
    tmp="$CONFIG.$$.tmp"
    {
        printf '# vclaw.yaml — seeded by scripts/qa/vclaw-panel-launch.sh for an isolated E2E profile.\n'
        printf 'version: 1\n'
        printf 'profile: off-ramp\n'
        printf 'identity:\n'
        printf '  mode: local-token\n'
        printf 'fabric:\n'
        printf '  server: %s\n' "$FABRIC_URL"
        printf '  segment: default\n'
        printf '  token-file: ~/.config/pi-a2a/server.seed\n'
        if [ -n "$CLOUD_URL" ]; then printf 'cloud:\n  server: %s\n' "$CLOUD_URL"; fi
    } > "$tmp"
    chmod 600 "$tmp"
    mv "$tmp" "$CONFIG"
    printf 'vclaw-panel-launch: seeded %s (fabric.server=%s)\n' "$CONFIG" "$FABRIC_URL" >&2
fi

# ---- seed a token COPY so the panel can authenticate (read-only on the source) -----------
if [ "$COPY_TOKEN" = 1 ] && [ -n "$OPERATOR_HOME" ]; then
    for rel in .config/pi-a2a/server.seed .vizmaster/pi-a2a/server.seed; do
        src="$OPERATOR_HOME/$rel"
        dst="$PROFILE/$rel"
        if [ ! -f "$dst" ] && [ -f "$src" ]; then
            mkdir -p "$(dirname "$dst")"
            cp -p "$src" "$dst"
            chmod 600 "$dst"
            printf 'vclaw-panel-launch: copied token %s into the throwaway profile\n' "$rel" >&2
        fi
    done
fi

# ---- stale Singleton cleanup in the throwaway ud dir only --------------------------------
rm -f "$UD"/Singleton* 2>/dev/null || true

# ---- port must be free before we launch --------------------------------------------------
if curl -fsS --max-time 2 "$CDP_URL/json/version" >/dev/null 2>&1; then
    die "port $PORT already answers /json/version — another instance is live there; pick a unique port"
fi

# ---- env descriptions (shared by cdp-env.sh and --print-env) -----------------------------
env_text() {
    printf 'export PORT=%s\n' "$PORT"
    printf 'export PROFILE=%s\n' "$PROFILE_ABS"
    printf 'export UD=%s\n' "$UD_ABS"
    printf 'export CDP_URL=%s\n' "$CDP_URL"
}

printf 'vclaw-panel-launch: isolation keychain=%s ud=%s\n' "$MOCK_KEYCHAIN_MODE" "$UD_ABS" >&2

if [ "$PRINT_ENV" = 1 ]; then
    env_text > "$ENV_FILE"
    env_text
    printf 'vclaw-panel-launch: prepared %s (not launched; --print-env)\n' "$PROFILE_ABS" >&2
    exit 0
fi

# ---- launch ------------------------------------------------------------------------------
BIN="$APP/Contents/MacOS/VizMaster"
[ -x "$BIN" ] || die "no executable at $BIN (pass --app pointing at VizMaster.app)"

printf 'vclaw-panel-launch: launching %s port=%s profile=%s\n' \
    "$BIN" "$PORT" "$PROFILE_ABS" >&2
printf 'vclaw-panel-launch: launch argv: %s --remote-debugging-port=%s --user-data-dir=%s%s\n' \
    "$BIN" "$PORT" "$UD" "${KEYCHAIN_ARG:+ $KEYCHAIN_ARG}" >&2

# Launch inside a detached subshell: the app must not hold the caller's pipes or
# job list, or pipelines/CI capture around this helper hang until the app exits.
(
    HOME="$PROFILE" \
    XDG_CONFIG_HOME="$PROFILE/.config" \
    exec nohup "$BIN" --remote-debugging-port="$PORT" --user-data-dir="$UD" ${KEYCHAIN_ARG:+"$KEYCHAIN_ARG"}
) >>"$LOG" 2>&1 </dev/null &
APP_PID=$!
printf 'vclaw-panel-launch: launched pid=%s\n' "$APP_PID" >&2
printf '%s\n' "$APP_PID" > "$PROFILE/app.pid"

{ env_text; printf 'export APP_PID=%s\n' "$APP_PID"; } > "$ENV_FILE"

# ---- wait for CDP (30s), failing fast if the app dies ------------------------------------
i=0
ok=0
while [ "$i" -lt 60 ]; do
    if ! kill -0 "$APP_PID" 2>/dev/null; then
        printf 'vclaw-panel-launch: app exited before CDP came up — last 30 lines of %s:\n' "$LOG" >&2
        tail -n 30 "$LOG" >&2 || true
        exit 1
    fi
    if body=$(curl -fsS --max-time 2 "$CDP_URL/json/version" 2>/dev/null) \
        && printf '%s' "$body" | grep -q 'webSocketDebuggerUrl'; then
        ok=1
        break
    fi
    sleep 0.5
    i=$((i + 1))
done

if [ "$ok" -ne 1 ]; then
    printf 'vclaw-panel-launch: CDP did not answer %s/json/version within 30s — last 30 lines of %s:\n' \
        "$CDP_URL" "$LOG" >&2
    tail -n 30 "$LOG" >&2 || true
    exit 1
fi

# ---- report ------------------------------------------------------------------------------
printf 'CDP_URL=%s\n' "$CDP_URL"
if curl -fsS --max-time 2 "$CDP_URL/json/list" 2>/dev/null | grep -Eq 'prime-work(://|%3A)'; then
    printf 'PANE_TARGET_URL=prime-work://app/index.html\n'
fi
REAL_PID=$(pgrep -f -- "user-data-dir=$UD" 2>/dev/null | head -1 || true)
if [ -n "${REAL_PID:-}" ]; then
    APP_PID=$REAL_PID
    printf '%s\n' "$APP_PID" > "$PROFILE/app.pid"
    { env_text; printf 'export APP_PID=%s\n' "$APP_PID"; } > "$ENV_FILE"
fi
printf 'APP_PID=%s\n' "$APP_PID"
printf 'vclaw-panel-launch: ready; env in %s; stop with --stop\n' "$ENV_FILE" >&2
