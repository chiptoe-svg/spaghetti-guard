#!/bin/sh
# Size limits and package boundaries. Called by the git hooks:
#   limits-gate.sh commit            pre-commit and pre-merge-commit: checks the index
#   limits-gate.sh push "$1"         pre-push ($1 is the remote), with git's ref lines on stdin:
#                                    checks each pushed tip and refuses a list that grew
# The checker is taken from the index or the pushed commit, never from the working tree. That
# means a commit that changes the checker is judged by the changed one, so it gets a notice.
# Not stopped: --no-verify, core.hooksPath overrides, an unstaged edit to this file.
script=scripts/arch/limits.mjs
stop() {
  printf '\n\033[31m%s\033[0m\n' "$1" >&2
  [ -z "$2" ] || printf '%s\n' "$2" >&2 # not echo: some shells read a backslash in it
  exit 1
}
command -v node >/dev/null 2>&1 || stop 'Limits check could not run: node not found on PATH'
dir=""
helper=scripts/arch/measure_python.py # reads Python files; limits.mjs says so when it needs it and it is not there
trap 'rm -rf "$dir"' EXIT
trap 'rm -rf "$dir"; exit 130' INT TERM HUP
dir=$(mktemp -d "${TMPDIR:-/tmp}/limits-gate-XXXXXX") || stop 'Limits check could not run: mktemp failed'

run() { # <what> <args...>: run the copied checker; exit 0 alone is not enough
  what=$1; shift
  rc=0
  out=$(node "$dir/limits.mjs" "$@" 2>&1 </dev/null) || rc=$?
  [ "$rc" -eq 0 ] || stop "Limits check failed: $what blocked" "$out"
  printf '%s\n' "$out" | grep -q '^limits ok' || stop 'Limits check did not report a result' "$out"
  printf '%s\n' "$out" | grep -E '^(!!!|warning:)' >&2 || true
}

notice() { # file names on stdin: say so when the check itself or its settings are among them
  changed=$(grep -E '(^|/)(limits\.mjs|measure_python\.py|limits-gate\.sh|limits\.config\.json)$' | tr '\n' ' ')
  [ -z "$changed" ] || printf '!!! %schanged in this %s: the owner must approve this\n' "$changed" "$1" >&2
}

case "$1" in
  commit)
    git show ":$script" >"$dir/limits.mjs" 2>/dev/null || stop "Limits check could not run: $script is not in the index"
    git show ":$helper" >"$dir/measure_python.py" 2>/dev/null || rm -f "$dir/measure_python.py"
    git diff --cached --name-only | notice commit
    run commit --staged
    ;;
  push)
    while read -r local_ref local_sha remote_ref remote_sha; do
      case "$local_sha" in *[!0]*) ;; *) continue ;; esac # branch deletion
      commit=$(git rev-parse -q --verify "$local_sha^{commit}" </dev/null) || continue
      # Compare with what the remote has of this branch, and with where it left everything else that is
      # on a remote. limits.mjs keeps the newest of a line, so a main branch that lags behind does not count.
      set --
      case "$remote_sha" in *[!0]*) git merge-base "$remote_sha" "$commit" >/dev/null 2>&1 </dev/null && set -- --base "$remote_sha" ;; esac
      fresh=$(git rev-list -n 1 "$commit" --not --remotes 2>&1 </dev/null) ||
        stop 'Limits check could not run: git cannot read the remote branches of this clone' "$fresh"
      if [ -z "$fresh" ]; then
        set -- "$@" --base "$commit" # all of it is on a remote already, under another name
      fi
      for sha in $(git rev-list --boundary "$commit" --not --remotes 2>/dev/null </dev/null | sed -n 's/^-//p' | head -n 100); do
        set -- "$@" --base "$sha"
      done
      if ! git show "$commit:$script" >"$dir/limits.mjs" 2>/dev/null </dev/null; then
        # Fine only if the check never existed on this branch's side.
        [ -z "$(git log -1 --format=%H "$commit" -- "$script" </dev/null)" ] || stop "Limits check could not run: $local_ref deleted $script"
        echo "limits check: $local_ref predates the check; not checked" >&2
        continue
      fi
      git show "$commit:$helper" >"$dir/measure_python.py" 2>/dev/null </dev/null || rm -f "$dir/measure_python.py"
      [ -z "$2" ] || git diff --name-only "$2...$commit" </dev/null | notice push
      run push --commit "$commit" "$@"
    done
    ;;
  *) stop "limits-gate.sh: say commit or push" ;;
esac
