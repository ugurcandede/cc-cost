#!/usr/bin/env bash
# yarn e2e:docker: the built CLI end to end in Docker, with a real sshd, a Dropbox-like shared folder and several
# machines (scenarios.mjs). Every container, network, volume and image it makes is named cc-cost-e2e-* and labelled
# with this run's id, and removed by that label on exit, whatever happens. Nothing is written on this computer: the
# repo is mounted read-only, no port is published, and the runner reads the containers through `docker exec`.
set -euo pipefail
cd "$(dirname "$0")/../.."

docker info >/dev/null 2>&1 || { echo 'e2e: Docker is not running'; exit 1; }
node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' ||
    { echo "e2e: the runner needs Node 22.18 or newer on this computer, not $(node -v)"; exit 1; }

KEY=cc-cost-e2e.run
# The run id ends in this script's process id, which tells a run in progress from one that was killed
export CC_COST_E2E_RUN="$(date +%s)-$$"

# The run ids that label anything in Docker
runs() {
    local f="{{.Label \"$KEY\"}}" images
    images=$(docker images -q --filter "label=$KEY")
    { docker ps -a --filter "label=$KEY" --format "$f"; docker network ls --filter "label=$KEY" --format "$f"
      docker volume ls --filter "label=$KEY" --format "$f"
      [ -z "$images" ] || docker image inspect --format "{{index .Config.Labels \"$KEY\"}}" $images; } | sort -u
}

# Everything of one run: containers first (they hold the network and the volumes), then the network, the volumes and
# the image
remove() {
    local l="label=$KEY=$1" ids
    ids=$(docker ps -aq --filter "$l"); [ -z "$ids" ] || docker rm -f $ids >/dev/null 2>&1 || true
    ids=$(docker network ls -q --filter "$l"); [ -z "$ids" ] || docker network rm $ids >/dev/null 2>&1 || true
    ids=$(docker volume ls -q --filter "$l"); [ -z "$ids" ] || docker volume rm -f $ids >/dev/null 2>&1 || true
    ids=$(docker images -q --filter "$l"); [ -z "$ids" ] || docker rmi -f $ids >/dev/null 2>&1 || true
}

# The containers have fixed names, so runs cannot overlap: one in progress stops this one. What a killed run left
# is removed by its label; anything else named cc-cost-e2e-* is not this script's to remove.
for run in $(runs); do
    if kill -0 "${run##*-}" 2>/dev/null; then echo "e2e: another run ($run) is in progress; try again when it ends"; exit 1; fi
    remove "$run"
done
left=$(docker ps -aq --filter name=^cc-cost-e2e-; docker network ls -q --filter name=^cc-cost-e2e-; docker volume ls -q --filter name=^cc-cost-e2e-)
[ -z "$left" ] || { echo 'e2e: Docker holds objects named cc-cost-e2e-* that no run labelled; remove them first'; exit 1; }

# The runner first, so it makes nothing more while its objects go
node scripts/e2e/scenarios.mjs &
runner=$!
trap 'kill $runner 2>/dev/null || true; wait $runner 2>/dev/null || true; remove "$CC_COST_E2E_RUN"' EXIT
trap 'exit 130' INT TERM HUP
wait $runner
