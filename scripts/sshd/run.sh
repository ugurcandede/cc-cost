#!/usr/bin/env bash
# Runs test/store-ssh against a throwaway sshd in Docker on 127.0.0.1:2222: a fresh key pair, the image built
# and started, `yarn test:ssh`; then the container, the image and the keys are removed, whatever happens.
set -euo pipefail
cd "$(dirname "$0")/../.."

name=cc-cost-sshd
tmp=$(mktemp -d)
cleanup() {
    docker rm -f "$name" >/dev/null 2>&1 || true
    docker rmi "$name" >/dev/null 2>&1 || true
    rm -rf "$tmp"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

ssh-keygen -t ed25519 -N '' -q -C cc-cost-test -f "$tmp/key"
docker rm -f "$name" >/dev/null 2>&1 || true # left by a run killed before its cleanup
docker build -q -t "$name" scripts/sshd >/dev/null
docker run -d --name "$name" -p 127.0.0.1:2222:22 -e KEY="$(cat "$tmp/key.pub")" "$name" >/dev/null
# Docker's port accepts connections before sshd listens behind it. The log is captured first: grep -q quitting
# early would break docker's pipe, which pipefail counts as a failure.
for _ in $(seq 100); do
    log=$(docker logs "$name" 2>&1)
    grep -q 'Server listening' <<<"$log" && break
    sleep 0.1
done
grep -q 'Server listening' <<<"$log" || { printf '%s\n' "$log"; exit 1; }

CC_COST_SSH_TEST=ssh://cc@127.0.0.1:2222/data CC_COST_SSH_KEY="$tmp/key" yarn test:ssh
