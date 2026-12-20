#!/usr/bin/env bash
# Probe template: branch-contains <repo> <branch> <commit>
# exit 0 = branch contains commit; 1 = does not; 2 = bad args / git error.
set -u
usage() { echo "usage: branch-contains <repo> <branch> <commit>" >&2; echo "error: bad arguments"; exit 2; }
[ "$#" -eq 3 ] || usage
repo=$1; branch=$2; commit=$3
if [ ! -d "$repo" ]; then echo "repository not found: $repo" >&2; echo "error: repository not found: $repo"; exit 2; fi
if ! git -C "$repo" rev-parse --git-dir >/dev/null 2>&1; then echo "not a git repository: $repo" >&2; echo "error: not a git repository: $repo"; exit 2; fi
if ! git -C "$repo" rev-parse --verify --quiet "${commit}^{commit}" >/dev/null 2>&1; then
  echo "commit not found: $commit" >&2; echo "error: commit not found: $commit"; exit 2
fi
if ! git -C "$repo" rev-parse --verify --quiet "${branch}^{commit}" >/dev/null 2>&1; then
  echo "branch not found: $branch" >&2; echo "error: branch not found: $branch"; exit 2
fi
short=$(git -C "$repo" rev-parse --short "${commit}^{commit}" 2>/dev/null || printf '%s' "$commit")
git -C "$repo" merge-base --is-ancestor "${commit}^{commit}" "${branch}^{commit}" >/dev/null 2>&1
rc=$?
if [ "$rc" -eq 0 ]; then
  echo "branch $branch contains commit $short"; exit 0
elif [ "$rc" -eq 1 ]; then
  echo "branch $branch does not contain commit $short"; exit 1
else
  echo "git merge-base failed (rc=$rc)" >&2; echo "error: git merge-base failed (rc=$rc)"; exit 2
fi
