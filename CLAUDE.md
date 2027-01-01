# spaghetti-guard — working rules for coding agents

This repo is an agent skill: `SKILL.md`, `splitting.md`, `tests.md`, `duplicates.md`, `cleanup.md`, `layers.md`, `limits.md`, `README.md`, `CHANGELOG.md`, and the working implementation in `reference/` (dependency-cruiser checker, git hooks, measure script, tests). Read `docs/MAINTAINING.md` first: history, decisions already made, known limits and the backlog. A local-only `HANDOFF.md` may also exist on the owner's machine with private details.

## Two copies, one rule

- **Develop here** (`~/projects/spaghetti-guard`), on branches or worktrees, never on `main` directly for non-trivial work.
- **The installed copy** at `~/.claude/skills/spaghetti-guard` is what every session on this machine loads. It is a clone pinned to the latest released tag. Never edit it. After a release, move it forward: `git -C ~/.claude/skills/spaghetti-guard fetch --tags && git -C ~/.claude/skills/spaghetti-guard checkout vX.Y`.
- **Adopting repos** copy `reference/` at a tagged version and record the version in their own instructions. A fix found in an adopting repo comes here first, gets released, and is copied back. Never fix it there first.

## Releasing

1. Every behavior change has a test seen failing first (red), then passing.
2. Run the tests from this repo: `npm ci`, then `npm test` (3 to 8 minutes on two cores; one file: `npm test -- tests/arch/hooks.test.ts`; `-- --keep` leaves the temp repo in place).
3. A hostile, verify-by-running review by a fresh agent before tagging anything that changes the checker, hooks or measure script. Fix its Critical and Important findings; record what was declined and why.
4. Update `CHANGELOG.md`, tag `vX.Y`, push `main` and the tag, then move the installed copy forward.
5. Reply on GitHub issues only once the fix has shipped; close with the version that fixed it.

## Standing rules

- Commits use the GitHub no-reply address (`git config user.email` is set to it in this clone). Never commit a personal email, a local path, a key or a person's name; the repo is public.
- Write the guides for any coding agent: no tool names, no folder or file that only one agent uses without naming the others.
- Keep layers.md honest about what the gate does not stop. "Measure, then pick" comes first: the check is for every repo, the guards are optional, and the full gate is overhead in most repos.
- Thresholds and claims in the docs must come from something that was run, not from memory; say when something is unverified.
- Use the stock tools (dependency-cruiser, import-linter, ESLint) as they are; build only the protection around them that they lack.
