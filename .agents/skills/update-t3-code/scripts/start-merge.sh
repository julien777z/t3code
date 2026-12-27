#!/usr/bin/env bash
# Starts a branch that merges the newest upstream T3 Code into this fork. Stops on conflicts, for
# the caller to resolve. Run it from anywhere in a clean checkout of the fork.
# Usage: start-merge.sh [upstream commit], for one before the newest.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
record=.agents/skills/update-t3-code/upstream-commit
upstream=https://github.com/pingdotgg/t3code.git

[[ -z "$(git status --porcelain)" ]] || { echo "Commit or stash your changes first." >&2; exit 1; }
git remote get-url upstream >/dev/null 2>&1 || git remote add upstream "$upstream"
git fetch --quiet origin main
git fetch --quiet upstream main

last="$(git show "origin/main:$record")"
next="$(git rev-parse --verify "${1:-upstream/main}^{commit}")"
git merge-base --is-ancestor "$next" upstream/main || {
  echo "$next is not on upstream's main." >&2
  exit 1
}
git merge-base --is-ancestor "$last" "$next" || {
  echo "$next does not contain $last, the last commit merged. Find out why first." >&2
  exit 1
}
if [[ "$last" == "$next" ]]; then
  echo "Already up to date with upstream $next."
  exit 0
fi

git switch --no-track --create "update-t3-code-${next:0:10}" origin/main
# Squash merges drop upstream's history from main, though main holds the content of $last. This
# records that, so conflicts settled in earlier updates do not come back.
if ! git merge-base --is-ancestor "$last" HEAD; then
  git merge --quiet --strategy ours --message "Record upstream T3 Code $last as merged" "$last"
fi

echo "$(git rev-list --count "$last..$next") upstream commits: $last..$next"
echo "Changed on both sides:"
comm -12 <(git diff --name-only "$last" HEAD | sort) <(git diff --name-only "$last" "$next" | sort)
if ! git merge --no-commit --no-ff "$next"; then
  git rev-parse --quiet --verify MERGE_HEAD >/dev/null || { echo "The merge did not start. Delete the branch $(git branch --show-current) before trying again." >&2; exit 1; }
  echo "Resolve the conflicts above."
fi
echo "$next" >"$record"
git add "$record"
