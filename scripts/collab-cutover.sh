#!/usr/bin/env bash
# PRD-050 (WO-1349): moves the collaborative documents to the Rust process, and back.
#   scripts/collab-cutover.sh rust   # cutover
#   scripts/collab-cutover.sh node   # rollback; safe from any step the cutover stopped at
#   scripts/collab-cutover.sh livedoc  # after `rust`: the gateway serves the routes of the live document
# A person runs it in the live checkout; the runbook is docs/model/collab-cutover.md. It stops the Node server
# for the seconds of the switch, so that no document stays in the memory of the server that stops owning it.
set -euo pipefail

target=${1:-}
if [[ $# -ne 1 || ($target != rust && $target != node && $target != livedoc) ]]; then
  echo "usage: $0 rust|node|livedoc" >&2
  exit 2
fi

root=$(cd "$(dirname "$0")/.." && pwd)
systemctl=${SYSTEMCTL:-systemctl --user}
owner=${COLLAB_OWNER_CMD:-npm run --silent collab:owner --}
curl=${CURL:-curl}
units=${UNIT_DIR:-$HOME/.config/systemd/user}
env_file=${ENV_FILE:-$root/.env}
dropin="$units/prdm-gateway.service.d/collab.conf"
# The same switch for both: the gateway serves those routes, and Node knows it does (PRDM_NODE_OFF).
livedoc=("$units/prdm-gateway.service.d/livedoc.conf" "$units/prdm-server.service.d/livedoc.conf")
public=http://127.0.0.1:4612
internal=http://127.0.0.1:4613

step() { echo "collab-cutover: $*"; }

trap 'echo "collab-cutover: FAILED. Read the message above; \"$0 node\" goes back to Node from any step." >&2' ERR
cd "$root"

if [[ $target == livedoc ]]; then
  [[ -f $dropin ]] || { echo "collab-cutover: run \"$0 rust\" first" >&2; exit 1; }
  step "restarting prdm-collab, which must be of the same build as the gateway"
  $systemctl restart prdm-collab.service
  for file in "${livedoc[@]}"; do
    mkdir -p "$(dirname "$file")"
    printf '[Service]\nEnvironment=PRDM_GATEWAY_LIVEDOC=1\n' >"$file"
  done
  $systemctl daemon-reload
  $systemctl restart prdm-gateway.service
  $systemctl restart prdm-server.service
  exit 0
fi

if [[ $target == rust ]]; then
  grep -q '^PRDM_COLLAB_INTERNAL_SECRET=.\{32,\}' "$env_file" ||
    { echo "collab-cutover: set PRDM_COLLAB_INTERNAL_SECRET (32 characters or more) in $env_file" >&2; exit 1; }
  $systemctl is-active --quiet prdm-gateway.service ||
    { echo "collab-cutover: the gateway is not running; it is what takes /collab to Rust" >&2; exit 1; }

  step "starting prdm-collab (it writes nothing while Node owns the collaboration)"
  $systemctl restart prdm-collab.service
  code=000
  for _ in $(seq 50); do
    code=$($curl -s -o /dev/null -w '%{http_code}' -X POST "$internal/internal/read" || true)
    [[ $code == 401 ]] && break
    sleep 0.2
  done
  [[ $code == 401 ]] || { echo "collab-cutover: the internal API of prdm-collab does not answer at $internal" >&2; exit 1; }

  step "stopping the Node server, which stores its open documents"
  $systemctl stop prdm-server.service
  step "switching the owner to rust"
  $owner rust
  step "pointing the gateway at prdm-collab"
  mkdir -p "$(dirname "$dropin")"
  printf '[Service]\nEnvironment=PRDM_GATEWAY_COLLAB_UPSTREAM=%s\nEnvironment=PRDM_GATEWAY_COLLAB_INTERNAL_URL=%s\n' "$public" "$internal" >"$dropin"
  $systemctl enable prdm-collab.service
else
  step "stopping the Node server"
  $systemctl stop prdm-server.service
  step "stopping prdm-collab, which stores its open documents"
  # A cutover that failed for lack of the unit leaves nothing to disable; Node must still come back.
  if ! $systemctl disable --now prdm-collab.service && $systemctl is-active --quiet prdm-collab.service; then
    echo "collab-cutover: prdm-collab did not stop" >&2
    exit 1
  fi
  step "switching the owner to node"
  $owner node
  step "taking /collab back from the gateway"
  rm -f "$dropin" "${livedoc[@]}"
fi

$systemctl daemon-reload
$systemctl restart prdm-gateway.service
step "starting the Node server, which reads the owner as it starts"
$systemctl start prdm-server.service
$owner status
