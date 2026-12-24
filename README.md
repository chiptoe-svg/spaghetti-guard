# spaghetti-guard

"Spaghetti code" is code where everything is tangled up with everything else. This skill guards against the tangle between files and folders: it gives the code layers, blocks new tangles at commit, merge and push, and guides the cleanup of the tangles already there. (It does not judge the complexity inside a single function; ESLint's `complexity` and `max-depth` rules cover that.)

A Claude Code skill that sets up and maintains a blocking layer check for a single-package TypeScript or JavaScript repo. Every module gets a layer, no import may point up a layer, and modules may not import each other in a loop. Today's violations go in a baseline that may only shrink.

- `SKILL.md`: what the gate stops and what it does not, setup steps, and what to do when a commit is blocked.
- `cleanup.md`: how to burn down the existing violations and loops with pure moves.
- `reference/`: the proven implementation to copy into a repo. It includes the checker (dependency-cruiser 18.9.1 plus a module-loop check), the hooks (pre-commit snippet, pre-merge-commit, pre-push) and 92 tests.

## Install

Clone into the skills folder:

```sh
git clone https://github.com/chiptoe-svg/spaghetti-guard.git ~/.claude/skills/spaghetti-guard
```

## Versions

Releases are git tags (`v1.0`, ...). A repo that adopts the gate should record the version it copied in its agent instructions (the "Layers" section of CLAUDE.md), so later fixes can be carried over. See `CHANGELOG.md`.

The tests in `reference/tests/` run inside a repo that has adopted the gate (`pnpm vitest run tests/arch/`), not in this repo.
