#!/usr/bin/env bash
# WO-1357 (SDD-182): puts the Rust gateway in front of Node with PRDM_GATEWAY_AUTH=1 and
# PRDM_GATEWAY_STATIC=1, or takes it away. How to use it: docs/model/gateway-deploy.md.
#
#   cutover.sh check      changes nothing: says whether the cutover would work
#   cutover.sh cutover    check, switch, verify; rolls back by itself if the verification fails
#   cutover.sh rollback   Node takes its port back
#
# The unit names, unit directory and ports below can be overridden, which is how it is rehearsed.
set -euo pipefail

SERVER_UNIT=${PRDM_SERVER_UNIT:-prdm-server.service}
GATEWAY_UNIT=${PRDM_GATEWAY_UNIT:-prdm-gateway.service}
UNIT_DIR=${PRDM_UNIT_DIR:-$HOME/.config/systemd/user}
PUBLIC_PORT=${PRDM_CUTOVER_PUBLIC_PORT:-4601}
NODE_PORT=${PRDM_CUTOVER_NODE_PORT:-4610}
WAIT_SECONDS=${PRDM_CUTOVER_WAIT:-60}
DEPLOY_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
DROP_IN=$UNIT_DIR/$SERVER_UNIT.d/gateway.conf
NEEDED='DATABASE_URL BETTER_AUTH_SECRET PRDM_PUBLIC_URL FALKORDB_PASSWORD SMTP_HOST SMTP_PORT SMTP_FROM'
# What the gateway reads from `.env`: set only in Node's unit, the two processes would differ.
SHARED="$NEEDED NODE_ENV TZ PRDM_TRUSTED_ORIGINS BETTER_AUTH_TRUSTED_ORIGINS PRDM_PREVIEW_URL SMTP_USER SMTP_PASS SMTP_SECURE FALKORDB_HOST PRDM_FALKORDB_PORT FALKORDB_GRAPH_NAMESPACE DEEPSEEK_API_KEY"

say() { printf '%s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
ctl() { systemctl --user "$@"; }

# The value of a variable of `.env`, without its quotes. Never printed.
env_value() {
  sed -n "s/^$1=//p" "$LIVE/.env" | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}

find_checkout() {
  LIVE=$(ctl show -p WorkingDirectory --value "$SERVER_UNIT")
  [ -n "$LIVE" ] && [ -f "$LIVE/.env" ] || die "$SERVER_UNIT has no working directory with a .env"
  PUBLIC_URL=$(env_value PRDM_PUBLIC_URL)
  PUBLIC_URL=${PUBLIC_URL%/}
  PUBLIC_HOST=${PUBLIC_URL#*://}
  PUBLIC_HOST=${PUBLIC_HOST%%/*}
}

# The status of GET $1, asked as the public host: `/api/auth/*` answers 404 to any other.
status_of() { curl -s -o /dev/null -m 5 -w '%{http_code}' -H "Host: $PUBLIC_HOST" "$1" || true; }

# Waits until every path answers 200 on the public port.
wait_for() {
  local deadline=$((SECONDS + WAIT_SECONDS)) path failed
  while :; do
    failed=
    for path in "$@"; do
      [ "$(status_of "http://127.0.0.1:$PUBLIC_PORT$path")" = 200 ] || { failed=$path; break; }
    done
    [ -z "$failed" ] && return 0
    [ "$SECONDS" -lt "$deadline" ] || { say "no 200 from $failed after ${WAIT_SECONDS}s" >&2; return 1; }
    sleep 1
  done
}

# Whether the URL people use (tailscale serve) answers: 200 or not.
public_answers() { [ "$(curl -s -o /dev/null -m 10 -w '%{http_code}' "$PUBLIC_URL/api/health" || true)" = 200 ]; }

check() {
  find_checkout
  ctl is-active --quiet "$SERVER_UNIT" || die "$SERVER_UNIT is not running"
  local name value
  for name in $NEEDED; do
    [ -n "$(env_value "$name")" ] || die "$name is missing or empty in $LIVE/.env"
  done
  ! grep -qE '^[[:space:]]*export ' "$LIVE/.env" || die ".env has 'export' lines, which systemd does not read"
  ! grep -qE "^[A-Za-z_]+=[^\"']*[[:space:]]#" "$LIVE/.env" || die ".env has comments after a value, which systemd takes as part of it"
  ! grep -qE '^PRDM_GATEWAY_' "$LIVE/.env" || die ".env sets PRDM_GATEWAY_*: it would win over the unit; remove it"
  value=" $(ctl show -p Environment --value "$SERVER_UNIT")"
  for name in $SHARED; do
    case $value in
      *" $name="*) die "$name is set in $SERVER_UNIT and not through .env: the gateway would not see it" ;;
    esac
  done
  [ -x "$LIVE/target/release/prdm-server" ] || die "build it first: cargo build --release -p prdm-server"
  [ -f "$LIVE/packages/app/dist/index.html" ] || die "build the app first: npm run build --workspace=@prdm/app"
  if [ ! -f "$DROP_IN" ] && ss -ltnH "sport = :$NODE_PORT" | grep -q .; then
    die "port $NODE_PORT is taken"
  fi
  # The same parsing of `.env` as the unit will do. A binary without `check-config` would serve, and is cut off.
  systemd-run --user --quiet --collect --pipe --wait -p "WorkingDirectory=$LIVE" -p "EnvironmentFile=$LIVE/.env" \
    -p RuntimeMaxSec=15 -E PRDM_GATEWAY_AUTH=1 -E PRDM_GATEWAY_STATIC=1 -E PRDM_GATEWAY_LISTEN=127.0.0.1:0 \
    "$LIVE/target/release/prdm-server" check-config \
    || die "the gateway refuses this configuration (rebuild the release binary if it says nothing)"
  say "check ok: $LIVE, public URL $PUBLIC_URL"
}

write_units() {
  mkdir -p "$(dirname "$DROP_IN")"
  sed -e "s#REPO_ROOT#$LIVE#g" -e "s#prdm-server\.service#$SERVER_UNIT#g" \
    -e "s#127\.0\.0\.1:4601#127.0.0.1:$PUBLIC_PORT#g" -e "s#127\.0\.0\.1:4610#127.0.0.1:$NODE_PORT#g" \
    -e '/^Environment=PRDM_GATEWAY_TRUST_PROXY=1$/a Environment=PRDM_GATEWAY_AUTH=1\nEnvironment=PRDM_GATEWAY_STATIC=1' \
    "$DEPLOY_DIR/prdm-gateway.service.template" > "$UNIT_DIR/$GATEWAY_UNIT"
  sed "s#^Environment=PRDM_SERVER_PORT=4610\$#Environment=PRDM_SERVER_PORT=$NODE_PORT#" \
    "$DEPLOY_DIR/prdm-server-behind-gateway.conf.template" > "$DROP_IN"
}

rollback() {
  find_checkout
  if [ -f "$UNIT_DIR/$GATEWAY_UNIT" ]; then
    ctl disable --quiet --now "$GATEWAY_UNIT"
  fi
  rm -f "$DROP_IN"
  ctl daemon-reload
  ctl restart "$SERVER_UNIT"
  wait_for /api/health || die "Node did not come back on $PUBLIC_PORT: journalctl --user -u $SERVER_UNIT"
  say "rolled back: Node serves $PUBLIC_PORT"
}

switch() {
  write_units &&
    ctl daemon-reload &&
    ctl restart "$SERVER_UNIT" &&
    ctl enable --quiet "$GATEWAY_UNIT" &&
    ctl restart "$GATEWAY_UNIT" &&
    wait_for /_gateway/health /api/health / /api/auth/get-session &&
    ctl is-active --quiet "$GATEWAY_UNIT"
}

cutover() {
  check
  local public=no
  public_answers && public=yes
  if ! switch || { [ "$public" = yes ] && ! public_answers; }; then
    say "the cutover failed, rolling back; why: journalctl --user -u $GATEWAY_UNIT" >&2
    rollback
    exit 1
  fi
  [ "$public" = yes ] || say "warning: $PUBLIC_URL did not answer from this machine before the cutover: check it by hand"
  say "done: the gateway serves $PUBLIC_PORT (accounts and static files), Node is on $NODE_PORT"
}

case ${1:-} in
  check) check ;;
  cutover) cutover ;;
  rollback) rollback ;;
  *) die "usage: $0 check|cutover|rollback" ;;
esac
