#!/usr/bin/env bash
# Deploy / roll back the VLink ASCII service.
#
#   bash deploy.sh              # new release, install unit, restart, health-check
#   bash deploy.sh --status     # unit state + health + release listing
#   bash deploy.sh --rollback   # repoint current to the previous release
#
# Topology is env-driven:
#   VLINK_ASCII_SSH_CMD   default: ssh -o ConnectTimeout=10 -o BatchMode=yes
#   VLINK_ASCII_SSH       default: ts17          (user@host)
#   VLINK_ASCII_CONTAINER default: t82-vclaw-omp (incus container; "none" = the
#                                                ssh target IS the host)
#   VLINK_ASCII_APP_DIR   default: /srv/vlink-ts-ascii
#
# Examples:
#   # container on ct18, reached with Tailscale SSH
#   VLINK_ASCII_SSH_CMD="tailscale ssh" VLINK_ASCII_SSH=debian@vclaw-omp \
#   VLINK_ASCII_CONTAINER=none bash deploy/deploy.sh
#
# Layout on the host:
#   $APP_DIR/releases/<stamp>-<sha>/   source + node_modules + assets/
#   $APP_DIR/current -> releases/<...>
#   $APP_DIR/env                       0600, non-secret runtime defaults
set -euo pipefail

SRC_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
read -r -a SSH_ARGS <<< "${VLINK_ASCII_SSH_CMD:-ssh -o ConnectTimeout=10 -o BatchMode=yes}"
SSH_TARGET=${VLINK_ASCII_SSH:-ts17}
CONTAINER=${VLINK_ASCII_CONTAINER:-t82-vclaw-omp}
APP_DIR=${VLINK_ASCII_APP_DIR:-/srv/vlink-ts-ascii}
UNIT_NAME=vlink-ascii.service
UNIT_DST="/etc/systemd/system/$UNIT_NAME"

PREFIX="sudo -n"
if [ "$CONTAINER" != "none" ]; then PREFIX="sudo -n incus exec $CONTAINER --"; fi

# Every remote command that does not need stdin gets </dev/null: an ssh-fed
# heredoc would otherwise be drained by the remote process.
remote() {
  "${SSH_ARGS[@]}" "$SSH_TARGET" "${PREFIX} sh -c $(printf '%q' "$1") </dev/null"
}

remote_stdin() {
  "${SSH_ARGS[@]}" "$SSH_TARGET" "${PREFIX} sh -c $(printf '%q' "$1")"
}

health() {
  remote "curl -fsS --max-time 3 http://127.0.0.1:8099/healthz"
}

wait_healthy() {
  for _ in $(seq 1 30); do
    if health 2>/dev/null | grep -q '"ok":true'; then
      echo "health: ok"
      return 0
    fi
    sleep 0.5
  done
  echo "health: FAILED — last unit log:" >&2
  remote "journalctl -u $UNIT_NAME -n 30 --no-pager" >&2 || true
  return 1
}

current_release() {
  remote "readlink -f $APP_DIR/current 2>/dev/null | xargs -r basename" || true
}

case "${1:-}" in
  --status)
    echo "== unit"
    remote "systemctl is-active $UNIT_NAME; systemctl is-enabled $UNIT_NAME" || true
    echo "== health"
    health || true
    echo "== releases"
    remote "ls -1t $APP_DIR/releases 2>/dev/null | head -10; echo current=\$(readlink -f $APP_DIR/current 2>/dev/null)"
    exit 0
    ;;
  --rollback)
    releases=$(remote "ls -1t $APP_DIR/releases 2>/dev/null")
    current=$(current_release)
    previous=$(printf '%s\n' "$releases" | grep -v -x "$current" | head -1)
    if [ -z "$previous" ]; then
      echo "no previous release to roll back to (current=${current:-none})" >&2
      exit 1
    fi
    echo "rollback: ${current:-none} -> $previous"
    remote "ln -sfn releases/$previous $APP_DIR/current.new && mv -Tf $APP_DIR/current.new $APP_DIR/current"
    remote "systemctl restart $UNIT_NAME"
    wait_healthy
    exit 0
    ;;
  --deploy | "") ;;
  *)
    echo "usage: $0 [--status|--rollback]" >&2
    exit 2
    ;;
esac

git_sha=$(git -C "$SRC_DIR" rev-parse --short HEAD 2>/dev/null || echo nogit)
release="$(date -u +%Y%m%dT%H%M%SZ)-$git_sha"
echo "release: $release ($SSH_TARGET${CONTAINER:+, $CONTAINER})"

remote "mkdir -p $APP_DIR/releases/$release"
remote "test -x /usr/local/bin/bun || test -x \$(command -v bun 2>/dev/null) || { echo 'bun missing: install /usr/local/bin/bun (npm @oven/bun-linux-x64 tarball works when github is blocked)' >&2; exit 1; }"

echo "ensuring env file (non-secret defaults only)"
remote "test -f $APP_DIR/env || (umask 077; printf 'HOST=127.0.0.1\\nVLINK_ASCII_BASE_PATH=/vlink\\n' > $APP_DIR/env); chmod 600 $APP_DIR/env; cat $APP_DIR/env"

echo "uploading source"
tar -C "$SRC_DIR" --exclude node_modules --exclude .git -czf - . \
  | remote_stdin "tar xzf - -C $APP_DIR/releases/$release"

echo "installing dependencies"
remote "cd $APP_DIR/releases/$release && bun install --production >/dev/null && bun --version && test -f assets/fonts/IBMPlexSans-Regular.ttf && echo font: ok"

echo "swapping current"
remote "ln -sfn releases/$release $APP_DIR/current.new && mv -Tf $APP_DIR/current.new $APP_DIR/current"

echo "installing unit"
remote_stdin "cat > $UNIT_DST" < "$SRC_DIR/deploy/vlink-ascii.service"
remote "systemctl daemon-reload && systemctl enable $UNIT_NAME >/dev/null 2>&1 || true; systemctl restart $UNIT_NAME"

wait_healthy
echo "deployed $release — origin http://127.0.0.1:8099"
