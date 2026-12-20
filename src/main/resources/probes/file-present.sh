#!/usr/bin/env bash
# Probe template: file-present <path> [--changed]
# Without --changed: exit 0 when path exists. With --changed: exit 0 when the file
# appeared or changed since the saved cursor (cursor lives in the probe cursor dir).
set -u
if [ "$#" -lt 1 ]; then
  echo "usage: file-present <path> [--changed]" >&2; echo "error: bad arguments"; exit 2
fi
target=$1; shift
changed=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --changed) changed=1; shift ;;
    *) echo "error: unknown argument: $1"; exit 2 ;;
  esac
done
if [ ! -e "$target" ]; then echo "file not found: $target"; exit 1; fi
if [ "$changed" -eq 0 ]; then echo "file present: $target"; exit 0; fi
if [ ! -f "$target" ]; then echo "error: not a regular file: $target"; exit 2; fi
cursor_dir="${STAND_PROBE_CURSOR_DIR:-${STAND_DATA_ROOT:-$HOME/.stand}/event-tasks/probe-cursors}"
if ! mkdir -p "$cursor_dir" 2>/dev/null; then
  echo "error: cursor dir not writable: $cursor_dir"; exit 2
fi
key=$(printf '%s' "$target" | cksum | awk '{print "file-" $1}')
cursor_file="$cursor_dir/$key.cursor"
size=$(wc -c < "$target" 2>/dev/null | tr -d ' ')
mtime=$(stat -c '%Y' "$target" 2>/dev/null || stat -f '%m' "$target" 2>/dev/null || echo 0)
sig="${size}:${mtime}:$(head -c 64 "$target" 2>/dev/null | cksum | awk '{print $1}')"
prev=""
if [ -f "$cursor_file" ]; then prev=$(sed -n '1p' "$cursor_file"); fi
if ! printf '%s\n' "$sig" > "$cursor_file" 2>/dev/null; then
  echo "error: cannot write cursor: $cursor_file"; exit 2
fi
if [ -z "$prev" ]; then echo "file appeared: $target ($sig)"; exit 0; fi
if [ "$prev" != "$sig" ]; then echo "file changed: $target ($prev -> $sig)"; exit 0; fi
echo "file unchanged: $target ($sig)"; exit 1
