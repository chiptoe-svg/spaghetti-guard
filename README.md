# layered-architecture skill

A Claude Code skill that sets up and maintains a blocking layer check for a single-package TypeScript or JavaScript repo. Every module gets a layer, no import may point up a layer, and modules may not import each other in a loop. Today's violations go in a baseline that may only shrink.

- `SKILL.md`: what the gate stops and what it does not, setup steps, and what to do when a commit is blocked.
- `cleanup.md`: how to burn down the existing violations and loops with pure moves.
- `reference/`: the proven implementation to copy into a repo. It includes the checker (dependency-cruiser 18.9.1 plus a module-loop check), the hooks (pre-commit snippet, pre-merge-commit, pre-push) and 92 tests.

## Install

Clone into the skills folder:

```sh
git clone https://github.com/chiptoe-svg/layered-architecture-skill.git ~/.claude/skills/layered-architecture
```

## Versions

Releases are git tags (`v1.0`, ...). A repo that adopts the gate should record the version it copied in its agent instructions (the "Layers" section of CLAUDE.md), so later fixes can be carried over. See `CHANGELOG.md`.

The tests in `reference/tests/` run inside a repo that has adopted the gate (`pnpm vitest run tests/arch/`), not in this repo.
