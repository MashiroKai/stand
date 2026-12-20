#!/usr/bin/env bash
# Probe template: process-alive <pid> | process-alive --name <pattern>
# exit 0 = process alive; 1 = not running; 2 = bad args.
set -u
if [ "$#" -eq 1 ]; then
  pid=$1
  case "$pid" in ''|*[!0-9]*) echo "usage: process-alive <pid> | --name <pattern>" >&2; echo "error: bad arguments"; exit 2 ;; esac
  case "$(uname -s 2>/dev/null)" in
    MINGW*|MSYS*|CYGWIN*)
      winpid="$pid"
      if [ -r "/proc/$pid/winpid" ]; then winpid=$(cat "/proc/$pid/winpid" 2>/dev/null || printf '%s' "$pid"); fi
      out=$(tasklist //FI "PID eq $winpid" 2>/dev/null || true)
      if printf '%s' "$out" | grep -q "$winpid"; then echo "process $pid alive (winpid $winpid)"; exit 0
      else echo "process $pid not running"; exit 1; fi ;;
    *)
      if kill -0 "$pid" 2>/dev/null; then echo "process $pid alive"; exit 0
      else echo "process $pid not running"; exit 1; fi ;;
  esac
elif [ "$#" -eq 2 ] && [ "$1" = "--name" ]; then
  pat=$2
  if [ -z "$pat" ]; then echo "error: empty process pattern"; exit 2; fi
  case "$(uname -s 2>/dev/null)" in
    MINGW*|MSYS*|CYGWIN*)
      if tasklist //FI "IMAGENAME eq $pat" 2>/dev/null | grep -qi "$pat"; then echo "process matching $pat alive"; exit 0
      else echo "no process matching $pat"; exit 1; fi ;;
    *)
      if ps -ax -o pid=,command= 2>/dev/null | grep -v grep | grep -F "$pat" >/dev/null 2>&1; then
        echo "process matching $pat alive"; exit 0
      else echo "no process matching $pat"; exit 1; fi ;;
  esac
else
  echo "usage: process-alive <pid> | --name <pattern>" >&2; echo "error: bad arguments"; exit 2
fi
