#!/bin/sh
# Work-tree snapshot hook for Claude Code's Stop event (base kit).
#
# After each turn, records the uncommitted tracked and staged changes of the
# repo Claude is working in as a stash-style commit under
# refs/snapshots/<UTC timestamp>, so work lost to a command the blocker missed
# can be recovered with `git stash apply --index refs/snapshots/<timestamp>`.
#
# It never writes working files or the index, does nothing on a clean tree or
# outside a repo, and never fails the turn: it always exits 0 with no output,
# and errors go to the log below.

KEEP=50
LOG="${XDG_STATE_HOME:-$HOME/.local/state}/agent-sandboxes/snapshot-work-tree.log"

# The Stop payload is one line of JSON; its "cwd" is the session's directory.
# A cwd with JSON escapes isn't parsed, and the hook's own directory is used.
payload=$(cat)
cwd=$(printf '%s\n' "$payload" | sed -n 's/.*"cwd"[[:space:]]*:[[:space:]]*"\([^"\\]*\)".*/\1/p' | head -n 1)

snapshot() {
  # Nothing to do outside a work tree, or before the first commit.
  [ "$(git rev-parse --is-inside-work-tree 2>/dev/null)" = true ] || return 0
  git rev-parse --verify --quiet HEAD >/dev/null || return 0

  # `git stash create` refreshes and rewrites the index it reads, so it gets a
  # private copy and the real index is never written.
  index=$(git rev-parse --path-format=absolute --git-path index) || return 1
  tmp=$(mktemp -d) || return 1
  [ ! -f "$index" ] || cp "$index" "$tmp/index" || { rm -rf "$tmp"; return 1; }
  sha=$(GIT_INDEX_FILE="$tmp/index" git stash create "snapshot")
  status=$?
  rm -rf "$tmp"
  [ "$status" -eq 0 ] || return 1
  [ -n "$sha" ] || return 0 # clean tree

  # The empty old value makes update-ref refuse to overwrite an existing ref,
  # so two snapshots in the same second get distinct names.
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  ref="refs/snapshots/$stamp"
  n=1
  while ! git update-ref -m "snapshot" "$ref" "$sha" "" 2>/dev/null; do
    n=$((n + 1))
    [ "$n" -le 9 ] || { git update-ref -m "snapshot" "$ref" "$sha" ""; return 1; }
    ref="refs/snapshots/$stamp-$n"
  done

  # Timestamped names sort oldest first, so all but the newest KEEP go.
  git for-each-ref --sort=-refname --format='delete %(refname)' refs/snapshots/ \
    | tail -n +$((KEEP + 1)) \
    | git update-ref --stdin
}

dir=${cwd:-$PWD}
out=$( { cd "$dir" && snapshot; } 2>&1 )
if [ $? -ne 0 ]; then
  mkdir -p "$(dirname "$LOG")" 2>/dev/null
  printf '%s snapshot of %s failed: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$dir" "$out" >>"$LOG" 2>/dev/null
fi
exit 0
