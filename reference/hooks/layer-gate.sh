# Layer check — BLOCKING (owner decision 2026-12-22). Sourced by .githooks/pre-commit and
# .githooks/pre-merge-commit with $staged_all set; exits 1 to refuse the commit or merge.
# The checker runs from a temp copy of scripts/arch taken from the INDEX, never from the
# working tree, and judges a snapshot of the whole index: unstaged edits neither block nor
# rescue a commit. The checker decides whether anything staged can change the import graph
# (the roots in scripts/arch/layers.cjs, package.json, tsconfig*.json, pnpm-workspace.yaml,
# symlinks, the gate's own files).
# Safe under `sh -e` (husky): a grep that matches nothing must not end the hook.
# Not stopped: --no-verify, core.hooksPath overrides, an unstaged edit to these hook files;
# the pre-push hook re-checks the tip of each pushed branch in full.
unset ARCH_ROOT ARCH_TARGETS ARCH_CONFIG ARCH_DEPCRUISE_BIN VITEST
layer_machinery=$(echo "$staged_all" | grep -E '^(scripts/arch/|\.dependency-cruiser\.cjs$|\.githooks/|\.husky/)' || true)
if git diff --cached -U0 -- package.json | grep -qE '^[-+].*"lint:deps"'; then
  layer_machinery="$layer_machinery package.json (lint:deps)"
fi
if [ -n "$layer_machinery" ]; then
  printf '\n\033[1;33m!!! layer-gate machinery changed in this commit: %s — the owner must approve this\033[0m\n\n' "$(echo $layer_machinery)" >&2
fi
layer_block() {
  printf '\n\033[31m%s — commit blocked\033[0m\n' "$1" >&2
  [ -n "$2" ] && echo "$2" >&2
  exit 1
}
command -v node >/dev/null 2>&1 || layer_block 'Layer check could not run: node not found on PATH'
layer_dir=""
trap 'rm -rf "$layer_dir"' EXIT
trap 'rm -rf "$layer_dir"; exit 130' INT TERM HUP
layer_dir=$(mktemp -d "${TMPDIR:-/tmp}/layer-gate-XXXXXX") || layer_block 'Layer check could not run: mktemp failed'
git checkout-index --prefix="$layer_dir/" -- scripts/arch/check-deps.mjs scripts/arch/module-graph.mjs scripts/arch/layers.cjs ||
  layer_block 'Layer check could not run: scripts/arch is not in the index'
# `|| layer_rc=$?` keeps a failing check from aborting a hook run under `sh -e` before it prints.
layer_rc=0
layer_out=$(node "$layer_dir/scripts/arch/check-deps.mjs" --staged 2>&1) || layer_rc=$?
rm -rf "$layer_dir"
layer_dir=""
trap - EXIT INT TERM HUP
[ "$layer_rc" -eq 0 ] || layer_block 'Layer check failed' "$layer_out"
# A checker that exits 0 without saying so did not run.
echo "$layer_out" | grep -q '^lint:deps ok' || layer_block 'Layer check did not report a result' "$layer_out"
