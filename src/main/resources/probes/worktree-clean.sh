#!/usr/bin/env bash
# Probe template: worktree-clean <repo>
# exit 0 = working tree clean; 1 = dirty; 2 = bad args / git error.
set -u
[ "$#" -eq 1 ] || { echo "usage: worktree-clean <repo>" >&2; echo "error: bad arguments"; exit 2; }
repo=$1
if [ ! -d "$repo" ]; then echo "repository not found: $repo" >&2; echo "error: repository not found: $repo"; exit 2; fi
if ! out=$(git -C "$repo" status --porcelain 2>&1); then
  echo "git status failed: $out" >&2; echo "error: git status failed"; exit 2
fi
if [ -z "$out" ]; then
  echo "worktree clean: $repo"; exit 0
else
  n=$(printf '%s\n' "$out" | grep -c .)
  echo "worktree dirty: $n change(s) in $repo"; exit 1
fi
