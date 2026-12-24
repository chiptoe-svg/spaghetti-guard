# >>> layer-gate (BLOCKING; shared with pre-merge-commit) >>>
# Placed before the nags because the STATE.md nag exits early when STATE.md is fresh.
layer_gate="$(dirname "$0")/layer-gate.sh"
[ -f "$layer_gate" ] || { printf '\n\033[31mLayer check could not run: %s is missing — commit blocked\033[0m\n' "$layer_gate" >&2; exit 1; }
. "$layer_gate"
# <<< layer-gate <<<
