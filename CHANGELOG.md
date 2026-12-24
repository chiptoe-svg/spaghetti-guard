# Changelog

## v1.3 (2026-12-24)

- README adds a "Cleaning up an existing mess" section that outlines cleanup.md. No change to the code or the skill instructions.

## v1.2 (2026-12-24)

- README explains the two kinds of spaghetti (between files, inside a function), what this skill does about the first, and which ESLint rules handle the second. No change to the code or the skill instructions.

## v1.1 (2026-12-24)

- Renamed from `layered-architecture` to `spaghetti-guard` (skill name, repo, folder). No change to the code or the instructions. The description now mentions "spaghetti code" so the skill is found by that phrase.

## v1.0 (2026-12-24)

First versioned release, after two adversarial reviews and a setup test on a `src/` layout.

- One data-driven layer table (`TABLE` in `layers.cjs`): roots, splits, layers, test paths, asset extensions, tsconfig.
- Blocks imports that route around the check: outside the scanned roots, into test files, or unresolvable. Also blocks top-level files and folders that are missing from the table.
- The pre-commit check judges a snapshot of the whole index, using the checker copied out of the index.
- Shrink-only baselines are compared entry by entry. A rename carries its entries only in the commit that makes it, and only after `--update` is run. `--base <ref>` compares against the merge base.
- pre-merge-commit checks the result of a merge. pre-push runs the full check on every pushed commit and compares the baselines with the remote. Branches that predate the gate pass with a note.
- `ARCH_*` overrides take effect only under tests.
- Fails closed with a readable reason, including when typescript is missing.
- Not supported: monorepos with workspace packages (the hook fails closed), and Python.
