# Changelog

## v1.14 (2027-01-01)

**"Full checkup"** in `SKILL.md`: one request that runs the measuring step and the trend, names at most three things worth fixing after reading the code behind them, and offers the duplicate search and the test audit only when something points to them. Docs only; nothing to copy again.

## v1.13.2 (2027-01-01)

**For any coding agent, not only Claude Code.** Docs only; nothing to copy again. The commands in `SKILL.md` no longer name Claude's folder, the README says how to install for Codex and Cursor, and the guides name `AGENTS.md` and `GEMINI.md` next to `CLAUDE.md`. The scripts never depended on Claude. So far the skill has only been tried with Claude; reports from other agents are welcome.

## v1.13.1 (2027-01-01)

Docs only; nothing to copy again. `layers.md`: the copied `tests/arch/` belongs in the ESLint ignores too, not only `scripts/arch/` (#28).

## v1.13 (2027-01-01)

**What got better or worse** (#4, suggestion 7; #15):
- **New: `reference/trend.mjs`.** `--since "1 month ago"`, or a tag, commit or date, compares that commit with today's files: long files and functions, import loops, copied functions, files only tests import. Same script for both, nothing saved in the repo, never blocks. "Again, later" in `SKILL.md` says how to read it.
- **Copies that drifted apart** come first in it: one was changed, the other was not.
- `measure.mjs`: new option `--sizes`, which puts every file and function in `--json`. `trend.mjs` uses it; nothing else changed.

Also: `SKILL.md`, the README and the roadmap say more about duplicate functions, and that reading TypeScript and JavaScript functions needs the `typescript` package.

Nothing to copy again. The guards did not change.

An independent review in two rounds found no way in which it changes a repo's files, but several wrong lines in the report: new loops in a workspace where nothing had changed, and copies called new or drifted when they were moved, merged or changed alike. It also refreshed the repo's git index. All fixed, each with a test.

## v1.12 (2027-01-01)

**Finding the same function written more than once** (#4, suggestion 3):
- **`measure.mjs` lists copied functions,** in TypeScript, JavaScript and Python, whatever their formatting, comments, types and own variable names. A plain JavaScript repo can use the `typescript` in the skill's own folder (`npm ci` there). In `--json`: `duplicates`. It changes neither the pick nor the `also:` line.
- **It points at what to read first:** the exported copy, a file that imports the other copy already, and names that each file seems to define in its own way. Functions shared by the same files are one line, generated files are counted apart, and the report says "not checked" when `typescript` cannot be used.
- **New: `duplicates.md`,** for the ones written differently, and for when a copy should stay a copy.
- **New option: `--functions`** lists named functions, one per line, with arguments and length.

Eight repos tried an early version before the release (#19 to #26). The hints and much of the guide come from their reports.

Nothing to copy again unless you run the bundled tests (`measure.mjs`, `measure_python.py` and `tests/measure.test.ts` belong together). The guards did not change.

Fixed: a line in `tests/measure.test.ts` that failed the type check in Next.js repos (#27). Copy that file again if the repo type-checks `tests/arch`.

An independent review in three rounds found that the first version took some functions for copies that behave differently (a `return;` before a call, an outside name that an inner function also uses, decorators, HTML tags, brackets around a cast), and that a large Python table could stop the script. Fixed, each with a test.

## v1.11.2 (2027-01-01)

Docs only; nothing to copy again. The README and `SKILL.md` said this is "a check, not a gate you install". That was wrong: there are guards to install, and they now say which, for what repo, and how. The advice has not changed: check first, and install a guard only where the check points to one. Also brought up to date: the list of what is in the box, the history in `docs/MAINTAINING.md`, and the roadmap.

## v1.11.1 (2026-12-27)

From the first copy of v1.11 into a repo that runs the layer gate (#18):
- **`measure.mjs src tests`** left the pick `undecided` in a repo with the gate, because of the gate's own broken test examples. `tests/arch/fixtures` is now left out, and a line says so. Other folders called `fixtures` still count: many hold real test helpers.
- **The bundled tests** copied the repo's whole hook folder, so they failed wherever a hook also runs something else (a linter, for example). They now take only the gate's marked block from each hook, and say so when a block is missing, when `staged_all` is not set above it, when the hook plainly ends before it, or when git would skip the hook. They no longer show that your own hook reaches the block: `layers.md`, Setup, step 7 proves that by hand, now for a push too.

**If you use the layer gate:** copy `reference/tests/` again (`gate-hooks.ts` is new) and `hooks/pre-merge-commit`, which now has the `# >>>` and `# <<<` marker lines. If you merged it into a hook of your own, add those two lines. The gate itself did not change.

## v1.11 (2026-12-27)

**A check you run now and then.** The trial of the guard (#12) found no repo that suited it, while every repo got something from the measuring step and the splitting guide. `SKILL.md` and the README now lead with those; hooks are an extra.

The measuring step gives better advice (#13, #14, #17):
- **A folder loop that only runs through the files directly in a source folder** no longer picks the layer gate. A repo that had sorted its code into folders was told to install the heaviest gate for it.
- **Loops closed only by a lazy `import()`,** or in Python by an import inside a function, are marked usually harmless and ask for no tool, unless that import runs while the files load.
- **A relative import with no file behind it** (a browser URL, a file made at build time) no longer makes the pick `undecided`.
- **How often a long file changed** is counted over the last 100 commits first, then the last 500, and a file that is new there is marked: its history before a move is not counted.
- **git-ignored files** are left out, and several packages without a workspace are named (uv, Lerna and Nx workspaces are recognized).
- **New: files that only tests import** (#4), with the chain behind them. Files named elsewhere in the repo are kept apart as probably used, and files that a framework loads by place or name are left out.

An independent review in two rounds found eight serious faults before the release, most of them advice that these changes had made too optimistic or too strict. All fixed, each with a test.

The rest:
- **New: `tests.md`,** how to audit a test suite.
- `limits.config.json`: only a database boundary; no size limits and no network or environment example. `limits.md` says when size is worth it, and covers existing hooks and files that import a driver only for its errors. Nothing changes for a repo that has its settings already.
- `SKILL.md`: freezing today's violations of one ESLint rule with `--suppress-rule`. `splitting.md`: `'use client'` and `'use server'`.
- `--json`: new `onlyTests`, `gitIgnored`, `packages`, `unresolved.nowhere`, `fileCycles.atLoad`, and `recent` per file.

## v1.10.1 (2026-12-27)

- `limits-gate.sh`: a commit that is on a remote already could be refused when it was pushed again under another branch name (`git push origin develop:release-1`, with `main` behind). It now passes: what is on any remote counts as published. **If you use the limits, copy `hooks/limits-gate.sh` again.** An older lookup of the main branch, which no longer decided anything, is gone.
- `layers.md`: run the copied tests as their own script, not on every test run (#16).
- Our own tests, after an audit that broke the code in about 130 ways: seven removed that never noticed anything another test missed, two merged, about 80 small cases share a commit instead of making one each. Repeating the breaks afterwards: everything noticed before is still noticed. New: a test that fails when the shipped setting for type-only imports is switched off (nothing noticed before), and one that fails when the shortest loop is searched depth-first (the old one did not). `graph.test.ts` no longer times out on a busy machine, and `npm test` uses every core.

## v1.10 (2026-12-25)

An optional guard, in trial (#12): limits with a level for each rule, for TypeScript, JavaScript and Python (issues #4 to #10). See `limits.md`; the reasons are in `docs/ROADMAP.md`.

- `reference/limits.mjs`, `hooks/limits-gate.sh`, `limits.config.json`: package boundaries, and size limits for files and functions, each set to block or warn. Presets: `advise`, `balanced` (default: boundaries block, size warns), `strict`.
- `--replay` forecasts from the repo's own history. It judges no rule on fewer than 50 changes, and does not take "never fired" as a reason to block.
- `--log` says what was warned about and refused in this clone, and how much of it was fixed since.
- `--guide` writes a "Where things go" section for CLAUDE.md, AGENTS.md or GEMINI.md.
- `languages` in the settings: `js`, `python` or both; left out, `js` only. Python files are read by `measure_python.py`, and a repo with only Python needs no ESLint. Checked against Ruff's banned imports on docling, Flask and Requests: every difference explained.
- `limits-gate.sh` compares a pushed branch with what is already on a remote, so a branch cut from `develop`, or pushed to a fork that lags behind, is not refused for old entries.
- Set up from the trial branch? Copy `limits.mjs`, `measure_python.py` and `hooks/limits-gate.sh` again.
- `measure_python.py`: a file's own encoding line is honored, a long f-string counts the same on every Python version (it did not in v1.9.1 when values stood on lines of their own), and code beside a loose string counts.
- Existing ratchet tools (ESLint suppressions, eslint-seatbelt, Betterer) were tried and not used: `docs/MAINTAINING.md`.
- An independent review in three rounds found ten serious faults, most of them wrong refusals; all fixed, each with a test except where only the text changed. What stays is in `limits.md`, "What it does not stop". Not known yet: whether agents act on the warnings.

## v1.9.1 (2026-12-25)

The measuring step reads Python (#5), and one hole in the push hook is closed.

Not tagged on its own; it was released together with v1.10.

- `measure.mjs` measures the Python files in the folders it is given, through the new `measure_python.py`: longest files and functions, how often each changes, import circles, loops between neighbours in a package (what import-linter's `acyclic_siblings` checks), and database spread. Files are parsed, never run; it needs `python3` 3.8 or later and nothing installed. A repo with both languages gets a part for each. New pick: `import-linter`.
- Checked on docling, Flask and Requests (404 files): line counts equal to a separate recount on every file; no import link missed that import-linter's own engine finds; on docling, loops in the same six packages as import-linter; same sizes, links and loops on Python 3.8, 3.9, 3.11, 3.12 and 3.14.
- `splitting.md` has a Python section, and `SKILL.md` a contract that keeps a database package in one place.
- **pre-push:** the first push of a branch was compared with `origin/main` only, and with a main branch called `master` or a remote not called `origin` a grown baseline got through with a note. It now uses the nearest main branch, of the remote being pushed to or of `origin` (#7, #8). Copy `hooks/pre-push` again.
- `layers.md`: with npm's `ignore-scripts=true` the hooks are never installed (#7); keep `scripts/arch/` out of the repo's own lint (#11).
- In `--json`, `language` names the main part and `python` holds the second one.

## v1.9 (2026-12-25)

Finding and splitting long files. No change to the checker or the hooks.

- New `splitting.md`: how to break up a file or function that has grown too long, in pure moves. Tried on one real file (1,141 to 764 lines of code in seven commits, no test edited).
- `measure.mjs` lists the longest files and functions, how often each file changed in the last 500 commits, and how far database packages, `fetch` and `process.env` are spread, and sums it up in an `also:` line. Lines are counted without blank lines and comments, as ESLint does (no difference on 1,682 files, with TypeScript installed). The pick is unchanged, except that minified files no longer count.
- `measure.mjs --ignore <path>` leaves out fixtures, generated or vendored code. On a mostly Python repo it says that sizes were not read (#5).
- `SKILL.md` is shorter: the layer gate's setup moved to `layers.md`, which is read only when it is the pick. "One rule" shows how to keep a database package in one folder.
- Limits with a level per rule (issues #4 to #10) are not in this release. They are in trial for v1.10.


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
