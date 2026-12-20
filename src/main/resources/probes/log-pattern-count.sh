#!/usr/bin/env bash
# Probe template: log-pattern-count <logfile> <pattern> [--min N] [--cursor KEY]
# Counts new matching lines since the saved cursor; handles log rotation.
set -u
if [ "$#" -lt 2 ]; then
  echo "usage: log-pattern-count <logfile> <pattern> [--min N] [--cursor KEY]" >&2
  echo "error: bad arguments"; exit 2
fi
logfile=$1; pattern=$2; shift 2
min=1; cursor_key=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --min) [ "$#" -ge 2 ] || { echo "error: --min needs value"; exit 2; }; min=$2; shift 2 ;;
    --cursor) [ "$#" -ge 2 ] || { echo "error: --cursor needs value"; exit 2; }; cursor_key=$2; shift 2 ;;
    *) echo "error: unknown argument: $1"; exit 2 ;;
  esac
done
case "$min" in ''|*[!0-9]*) echo "error: invalid --min $min"; exit 2 ;; esac
cursor_dir="${STAND_PROBE_CURSOR_DIR:-${STAND_DATA_ROOT:-$HOME/.stand}/event-tasks/probe-cursors}"
if [ -z "$cursor_key" ]; then
  cursor_key=$(printf '%s|%s' "$logfile" "$pattern" | cksum | awk '{print "log-" $1}')
fi
safe_key=$(printf '%s' "$cursor_key" | sed 's/[^A-Za-z0-9._-]/_/g')
if ! mkdir -p "$cursor_dir" 2>/dev/null; then
  echo "error: cursor dir not writable: $cursor_dir"; exit 2
fi
cursor_file="$cursor_dir/$safe_key.cursor"
if [ ! -f "$logfile" ]; then echo "log file not found: $logfile"; exit 1; fi
size=$(wc -c < "$logfile" 2>/dev/null | tr -d ' ')
if [ -z "$size" ]; then echo "error: cannot stat log file: $logfile"; exit 2; fi
inode=$(stat -c '%i' "$logfile" 2>/dev/null || stat -f '%i' "$logfile" 2>/dev/null || echo unknown)
sig="${inode}:$(head -c 64 "$logfile" 2>/dev/null | cksum | awk '{print $1}')"
offset=0; old_sig=""
if [ -f "$cursor_file" ]; then
  old_sig=$(sed -n '1p' "$cursor_file")
  offset=$(sed -n '2p' "$cursor_file")
  case "$offset" in ''|*[!0-9]*) offset=0 ;; esac
fi
if [ -n "$old_sig" ] && [ "$old_sig" != "$sig" ]; then offset=0; fi
if [ "$size" -lt "$offset" ]; then offset=0; fi
count=0
if [ "$size" -gt "$offset" ]; then
  count=$(tail -c "+$((offset + 1))" "$logfile" 2>/dev/null | grep -c -E -- "$pattern" 2>/dev/null || true)
  case "$count" in ''|*[!0-9]*) count=0 ;; esac
fi
printf '%s\n%s\n' "$sig" "$size" > "$cursor_file" 2>/dev/null || {
  echo "error: cannot write cursor: $cursor_file"; exit 2
}
if [ "$count" -ge "$min" ]; then
  echo "matched $count new line(s) /$pattern/ in $logfile (min $min)"; exit 0
else
  echo "matched $count new line(s) /$pattern/ in $logfile (min $min)"; exit 1
fi
