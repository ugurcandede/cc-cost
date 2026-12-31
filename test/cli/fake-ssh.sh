#!/bin/sh
# A fake ssh for test/cli/e2e.test.ts, put first on PATH as `ssh`: `ssh [options] host command` runs the command with
# sh in the folder $FAKE_SSH_SERVER, as the remote home folder. The host "…down" is a server that does not answer.
# Refused with 255, as ssh's own failures are, a command holding any of:
#   - a shell word starting with "/" (an absolute path), but the whole word /dev/null;
#   - "..";
#   - "~", "$HOME" or "${" (the home folder, or a variable that could name a path).
# Other "$" are let through: the store's commands use $f, $st, $?, $# and "$@".
host= cmd=
for arg do host=$cmd; cmd=$arg; done
case $host in
    *down) echo "ssh: connect to host ${host#*@} port 22: Connection refused" >&2; exit 255 ;;
esac
# A "/" starting a shell word, after any quotes (the command arrives quoted once more, as `sh -c '…'`)
if printf '%s' "$cmd" | sed -E "s#/dev/null([[:space:];&|)'\"]|\$)#\\1#g" |
    grep -Eq "(^|[[:space:];&|(<>=])['\"\\\\]*/|\.\.|~|\\\$HOME|\\\$\{"; then
    echo "fake ssh: refused, outside the server folder: $cmd" >&2
    exit 255
fi
cd "${FAKE_SSH_SERVER:?}" || exit 255
exec sh -c "$cmd"
