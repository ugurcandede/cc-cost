#!/bin/sh
# A connection that breaks during a write: put first on PATH as `ssh`. Every call goes to the real ssh, except the
# one that writes (its remote command unpacks a tar): that one gets only the first half of what cc-cost sends, and
# then the connection "drops" the way ssh reports it, exit 255.
for last; do :; done
case $last in
*'tar -xzf'*)
    tmp=$(mktemp)
    cat > "$tmp"
    size=$(wc -c < "$tmp")
    head -c $((size / 2)) "$tmp" | /usr/bin/ssh "$@" >/dev/null 2>&1
    rm -f "$tmp"
    echo 'client_loop: send disconnect: Broken pipe' >&2
    exit 255
    ;;
esac
exec /usr/bin/ssh "$@"
