#!/usr/bin/env bash
# Probe template: port-listening <host> <port>
# exit 0 = TCP port accepts a connection; 1 = not listening; 2 = bad args.
set -u
if [ "$#" -ne 2 ]; then echo "usage: port-listening <host> <port>" >&2; echo "error: bad arguments"; exit 2; fi
host=$1; port=$2
case "$port" in ''|*[!0-9]*) echo "error: invalid port: $port"; exit 2;; esac
if [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then echo "error: invalid port: $port"; exit 2; fi
if command -v python3 >/dev/null 2>&1; then
  python3 - "$host" "$port" <<'PY'
import socket, sys
host, port = sys.argv[1], int(sys.argv[2])
s = socket.socket()
s.settimeout(3)
try:
    s.connect((host, port))
    print("port %s:%d is listening" % (host, port))
    sys.exit(0)
except Exception as e:
    print("port %s:%d not listening (%s)" % (host, port, e))
    sys.exit(1)
finally:
    s.close()
PY
  exit $?
fi
tmp_out=$(mktemp 2>/dev/null || mktemp "${TMPDIR:-/tmp}/portprobe.XXXXXX")
( exec 3<>"/dev/tcp/$host/$port" && echo ok ) >"$tmp_out" 2>/dev/null &
pid=$!
( sleep 3; kill -TERM "$pid" 2>/dev/null ) >/dev/null 2>&1 &
watch=$!
wait "$pid" 2>/dev/null; rc=$?
kill "$watch" 2>/dev/null
if [ "$rc" -eq 0 ] && grep -q ok "$tmp_out" 2>/dev/null; then
  rm -f "$tmp_out"; echo "port $host:$port is listening"; exit 0
fi
rm -f "$tmp_out"
echo "port $host:$port not listening"; exit 1
