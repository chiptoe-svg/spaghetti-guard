#!/bin/sh
# Size limits and package boundaries, blocking. Called by the git hooks:
#   limits-gate.sh commit     pre-commit and pre-merge-commit: checks the index
#   limits-gate.sh push       pre-push, with git's ref lines on stdin: checks each pushed tip and
#                             refuses a list that grew since the remote
# The checker is taken from the index or the pushed commit, never from the working tree.
# Not stopped: --no-verify, core.hooksPath overrides, an unstaged edit to this file.
script=scripts/arch/limits.mjs
stop() {
  printf '\n\033[31m%s\033[0m\n' "$1" >&2
  [ -z "$2" ] || echo "$2" >&2
  exit 1
}
command -v node >/dev/null 2>&1 || stop 'Limits check could not run: node not found on PATH'
dir=""
trap 'rm -rf "$dir"' EXIT
trap 'rm -rf "$dir"; exit 130' INT TERM HUP
dir=$(mktemp -d "${TMPDIR:-/tmp}/limits-gate-XXXXXX") || stop 'Limits check could not run: mktemp failed'

run() { # <what> <args...>: run the copied checker; exit 0 alone is not enough
  what=$1; shift
  rc=0
  out=$(node "$dir/limits.mjs" "$@" 2>&1 </dev/null) || rc=$?
  [ "$rc" -eq 0 ] || stop "Limits check failed: $what blocked" "$out"
  echo "$out" | grep -q '^limits ok' || stop 'Limits check did not report a result' "$out"
  echo "$out" | grep '^!!!' >&2 || true
}

case "$1" in
  commit)
    git show ":$script" >"$dir/limits.mjs" 2>/dev/null || stop "Limits check could not run: $script is not in the index"
    run commit --staged
    ;;
  push)
    while read -r local_ref local_sha remote_ref remote_sha; do
      case "$local_sha" in *[!0]*) ;; *) continue ;; esac # branch deletion
      commit=$(git rev-parse -q --verify "$local_sha^{commit}" </dev/null) || continue
      base=""
      case "$remote_sha" in *[!0]*) git cat-file -e "$remote_sha^{commit}" 2>/dev/null </dev/null && base=$remote_sha ;; esac
      [ -n "$base" ] || { git rev-parse -q --verify 'origin/main^{commit}' >/dev/null </dev/null && base=origin/main; } || true
      if [ -n "$base" ]; then git merge-base "$base" "$commit" >/dev/null 2>&1 </dev/null || base=""; fi
      if ! git show "$commit:$script" >"$dir/limits.mjs" 2>/dev/null </dev/null; then
        # Fine only if the check never existed on this branch's side.
        [ -z "$(git log -1 --format=%H "$commit" -- "$script" </dev/null)" ] || stop "Limits check could not run: $local_ref deleted $script"
        echo "limits check: $local_ref predates the check; not checked" >&2
        continue
      fi
      if [ -n "$base" ]; then run push --commit "$commit" --base "$base"
      else
        echo "limits check: nothing on the remote to compare $local_ref with; its list was not compared" >&2
        run push --commit "$commit"
      fi
    done
    ;;
  *) stop "limits-gate.sh: say commit or push" ;;
esac
