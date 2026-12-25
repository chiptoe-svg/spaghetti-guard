# Changelog

## v1.9 (unreleased, in trial)

From issue #4, suggestions 1, 2 and 6. No change to the layer checker or its hooks.

- `reference/limits.mjs` with `hooks/limits-gate.sh` and a starter `limits.config.json`: size limits for files and functions, and package, global and `process.env` boundaries, with a list that may only shrink. Works without a layer table. ESLint's stock rules detect; its bulk suppressions were tried and not used (a listed file can keep growing, the list can be regenerated, a rename drops the entry).
- `limits.mjs --guide` writes a "Where things go" section for CLAUDE.md or AGENTS.md from the settings and the layer table; a stale section blocks the commit.
- `measure.mjs` reports the largest files and how far database packages, `fetch` and `process.env` are spread, and adds an `also:` line saying whether the limits check fits. The pick itself is unchanged.
- `docs/ROADMAP.md`: all seven suggestions with pros, cons and challenges.
- After the first two trials (issue #4):
  - Function sizes leave out lines that hold only template text. A page-rendering function of 2,222 lines would otherwise be listed forever.
  - New setting `noFunctionLimit` for files where long functions are normal, such as route registration.
  - `measure.mjs` leaves comments out, so it and `limits.mjs` give the same file count (compared with ESLint on 1,193 files: no difference). On a flat repo it judges spread by files, not folders. It lists functions over 100 lines when TypeScript is installed, and no longer says "nothing more" when there are some. It says that the `fetch` and `process.env` counts decide nothing.
- Not yet done: the independent review that a release needs, and more trials (the push hook in a real repo, commit times on a large one).

## v1.8 (2026-12-24)

The repo is self-contained. No change to the checker, the hooks or the measure script.

- `npm ci && npm test` runs all the bundled tests from this repo. `dev/test.mjs` lays `reference/` out in a temp folder as SKILL.md's setup steps do and runs vitest there; dependency-cruiser, typescript and vitest are pinned in `package.json`.
- New `reference/tests/other-table.test.ts` with `fixtures/src-app`: the gate end to end on a `src/` layout with its own table, alias and test-file pattern. It passes whatever table the adopting repo uses.
- SKILL.md corrections found by running it: keep `tests/arch/fixtures` out of the test runner too (two fixtures are named `*.test.mts`), and copy `measure.mjs` with the rest, since its tests need it.
- Tests: 172.

## v1.7 (2026-12-24)

From issue #1 and an adversarial review (accept with fixes; all fixed).

- `reference/measure.mjs`: Step 0 as a script. No table and nothing installed needed (local dependency-cruiser, else pinned npx). Reports files, top-level folders, file circles with and without type-only imports, folder loops with per-edge import and type-only counts, unresolved local imports, and the pick with its reason. Test files left out by default (`--with-tests`); `--ts-config` for aliases outside `tsconfig.json`; `--json`. Picks `undecided` instead of a false "clean" when local imports do not resolve or no row fits. Folder loops are labelled a pre-table estimate.
- Gate: module edges show "N imports, M type-only" (labels only; type-only imports still count). A loop names a file-level circle only when one crosses modules along the printed chain.
- Messages name no package manager (`node scripts/arch/check-deps.mjs --update`). `.husky/` counts as gate machinery like `.githooks/`. Hooks are safe under `sh -e`. The loop search no longer recurses.
- Known limits: `import('x').T` type expressions are not counted as type-only; lefthook and pre-commit-framework config changes give no machinery notice.
- Tests: 164 (process-spawning tests get a 30 s timeout).

## v1.6 (2026-12-24)

Docs only, from issues #1 and #3 and an adversarial review of them.

- SKILL.md "Step 0: measure, then pick": measure with a pinned npx command (nothing installed; zero modules means it did not run), then pick one of none / one rule / cycles / layers / Python. Tested: the ESLint `no-restricted-imports` rule, the dependency-cruiser `no-circular` config with its known-violations list, and an import-linter `layers` + `acyclic_siblings` config with exact `ignore_imports` (stale entries fail).
- Python: use import-linter as it is (replaces "not supported").
- The old "Small, flat repos" section folds into Step 0.
- cleanup.md: "Passing the dependency in", including searching for the bare function name; the method works without the gate.
- Corrected: pre-push checks the tip of each pushed branch (not every commit in between); four places hard-code `.githooks/`, not two.
- README: "First: is it worth it here?".
- Tested with a fresh agent on four described repos (Python service, flat TS CLI, subprocess-coupled scripts, layered Next.js app): all four picks right. Its gaps fixed: first matching row wins, Python rows placed first, hook installation for cycles and Python, source-folder placeholders, fix type-only circles before listing them, `acyclic_siblings` at the root package and single-module layers (both tested), the rule baseline's file name, what to do when the owner is away.

## v1.5 (2026-12-24)

- SKILL.md: "Other package managers and test runners" (npm/yarn, node --test or jest) and "Small, flat repos" (point them to a lighter file-level cycle check). No code change.

## v1.4 (2026-12-24)

- `pnpm lint:deps --graph [file]` writes a Mermaid graph of the modules, one group per layer (optional `names` in the table), upward edges red with their baselined count, loop edges dashed. Read-only; refuses to overwrite anything but its own output; cannot be combined with check flags.
- A blocked module loop prints the shortest chain that closes it, one example import per hop, each marked new or already baselined. Idea from @tantaman's sqlite-mvcc compiler.
- Clearer error for a malformed loop baseline.
- Recorded, with evidence, why the baseline is not delegated to dependency-cruiser's `--baseline-mode shrink-only` (it lets growth through, drops renamed entries and creates a missing baseline silently).
- README: related tools, credit, ESLint bulk suppressions for function complexity. MIT license.
- Adversarial review: accept with fixes; all fixed. Tests: 124.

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
