# Maintaining spaghetti-guard

For whoever develops this skill next. Working rules are in `CLAUDE.md`; this page is the history, the decisions already made, the known limits and the backlog.

## Where things are

- Releases are git tags (`v1.0` onward); `CHANGELOG.md` says what each changed. v1.9.1 and v1.10.1 have no tag of their own: they went out with v1.10 and v1.11.
- The skill is installed on a machine as a clone at `~/.claude/skills/spaghetti-guard`, pinned to the latest tag. Develop in a separate clone, never in the installed one.
- The first adopting repo (a single-package Next.js app, the "live install" in the docs) runs the full gate and is the main test bed. Adopting repos copy `reference/` at a tag and report problems as GitHub issues here.

## History

Built as a layer + module-loop gate for that first repo: dependency-cruiser rules, shrink-only baselines, a snapshot of the git index, and pre-commit / pre-merge-commit / pre-push hooks. Two adversarial reviews hardened it (v1.0). v1.4 added the Mermaid layer graph and the shortest-chain loop message. A prior-art survey of about 40 tools found none doing the whole job; dependency-cruiser's own shrink-only baseline was tested and rejected (it lets growth through, drops a renamed file's entries, and silently creates a missing baseline). Trials on four other repos (a flat-src TS app, a small `node --test` app, a Python service, a small Python repo with a subprocess boundary) adopted nothing, so v1.6 made the skill start with "measure, then pick" (none / one rule / cycles / layers / Python via import-linter), with each recommended config tested. v1.7 added `reference/measure.mjs` (Step 0 with no layer table), type-only counts, package-manager-neutral messages, `.husky/` support and `sh -e` safe hooks. In the first repo the gate took module loops from 178 to 0 and upward imports from 62 to 1.

v1.8 made the repo self-contained: `npm test` runs `dev/test.mjs`, which builds an adopting repo's layout from `reference/` in a temp folder and runs the shipped tests there unmodified, so they also check the copy steps in layers.md. `reference/tests/fixtures/src-app` is a second repo with its own layer table.

v1.9 added the longest files and how often they change to the measuring step, and `splitting.md`. v1.9.1 taught the measuring step Python. v1.10 added the second guard, `limits.mjs` (package boundaries, optional size limits, a level per rule, a forecast and a log), after trials in which blocking on size refused a third to two thirds of all changes. In the trial of that guard (#12) no repo turned out to suit it, so v1.11 put the check first, corrected several picks, and added `tests.md` and the list of files only tests import. v1.11.1 fixed what the first copy of v1.11 ran into (#18). v1.11.2 made the docs say plainly that there are guards to install, which v1.11 had played down too far. v1.12 added copied functions to the measuring step, and `duplicates.md`.

## Decided, with reasons (reopen only with new evidence)

- **Limits: a level per rule, `balanced` by default** (2026-12-25, issues #4, #6, #7, #9, #10). Not one global switch: annoyance with one rule would turn off the precise ones too. Refusing growth at push instead of at commit was tried on paper and does not help by itself: in one app 69 of 101 merges would still have been refused.
- **Nor Betterer's** (6.0.0-alpha.1, the current release, from December 2024; run 2026-12-25 with its own ESLint test, one test for size and one for boundaries). Closer than seatbelt: it blocked a listed file growing by one line, the `pg` to `axios` swap and an `eslint-disable` comment, and it follows renames and drops deleted files by itself. But it recognizes a violation by its message, which holds the line count, so an oversized file that shrank from 30 lines to 25 was blocked as a new issue. `betterer --update` absorbs new violations and a deleted list is recreated in precommit mode (`ci` mode blocks that). It reads the working copy, not the index: a bad file that was staged and then removed from disk passed. A custom Betterer test could compare line counts, but that code and the git comparison would again be ours.
- **Limits keep their own list, not eslint-seatbelt's** (0.1.3, run 2026-12-25 with ESLint 10.17.0 and `SEATBELT_FROZEN=1`). It counts violations per file and rule, so these all passed: a listed file growing from 30 to 60 lines; a listed `pg` import swapped for `axios`, because both boundaries use the same ESLint rule; a deleted file's entry reused by a new file; a number added to the list by hand; and new violations after `SEATBELT_INCREASE=ALL`. It did block new files over a limit, new imports, a renamed file and a deleted list. Using it would replace only the counting: the comparison with git, the hooks and the settings would still be ours. Worth borrowing: it lowers its numbers by itself when code improves, while ours waits for `--update`. (Weigh this again: it matters mostly for `strict`.)
- **Splitting guide before a size check** (2026-12-25, issues #6, #7): the trials found the files to split, and a check that blocks their growth was not something a repo could live with until they were.
- **Lazy imports do not count toward a pick** (v1.11, #13, #14): a circle closed only by `import()`, or by a Python import inside a function, is normally loaded before that line runs. It is still listed, and marked "usually harmless". `await import()` at the top of a file, and a Python function called while its own file loads, count as ordinary imports. import-linter counts all of them.
- **A relative import with no file behind it does not make the pick `undecided`** (v1.11, #14): the path says where the file would be, so it cannot be part of a circle. Aliases still do (also `/@/...`), and so does everything when a tsconfig has `rootDirs` or a path-like key in `paths`.
- **`measure.mjs` leaves out what the repo's own git ignores,** not what a submodule ignores inside itself; use `--ignore` for that.
- **The bundled tests take only the gate's marked block from a repo's hooks** (v1.11.1, #18, `tests/gate-hooks.ts`), so other steps there cannot fail them. The price: the tests no longer show that the real hook reaches the block. The helper catches a missing block, `staged_all` not set above it, a bare `exit` before it and a hook that is not executable; an earlier `pre-push` step that eats standard input it cannot see, so Setup step 7 in `layers.md` proves the push by hand. Left as they are after the review: Python files under `tests/arch/fixtures` are left out without being counted (the gate ships none), and naming one such folder measures all of them. `dev/test.mjs` gives its test repo hooks with an extra step, to keep it so.
- **Copied functions are compared whole, by our own code** (v1.12), not with jscpd: see `ROADMAP.md`, item 3. Names from outside a function must match, so four update functions that differ in their table are not listed. Counting every name as the same found 39 groups instead of 22 in a first try, and much of the difference was functions that only look alike. The sizes from which a copy counts were set by reading the results on four repos.
- **A test audit is a guide, not a check** (v1.11, `tests.md`): whether a test is needed is a judgment.
- **No default layer for unknown modules:** it would let new code land on the wrong layer, which `unmapped-module` exists to stop.
- **No "this loop comes only from grouping" message:** in the first repo nearly the whole real 32-module loop had no file-level circle under it, yet took about 19 commits to remove. **One exception since v1.11 (#14):** a loop that falls apart when the files directly in a source folder are taken out, with all its other folders below that one, and at least two files in it. There the grouping puts a main file and shared helpers in one "folder", and a repo that had just sorted its code into folders was told to install the layer gate. Loops among the folders themselves still count, with or without a file circle.
- **Type-only imports still count** as violations; they are labeled, not exempt.
- **No package-manager or test-runner settings in the TABLE:** the shell hooks cannot read it; messages are neutral instead.
- **Python is read with Python** (`measure_python.py`, the `ast` module), not with a tool to install: the measuring step must need nothing installed. It prints a graph in dependency-cruiser's shape, so both languages share the counting, the circles and the report. `limits.mjs` uses the same reader. Ruff was considered: it can ban packages (TID251), but has no rule for file or function length in lines, and would be one more thing to install. Its bans were used as a check instead (2026-12-25): on docling, Flask and Requests, 218 uses against Ruff's 229; the difference is 12 imports for type checking only, let through on purpose, and one line with two uses.
- **Python:** import-linter as it is (layers + acyclic_siblings, exact `ignore_imports`); no shrink-only ratchet built for it, since no case has needed one.
- **Monorepos:** recommend Nx `enforce-module-boundaries` or eslint-plugin-boundaries, not this skill.

## Known limits (also in layers.md)

`--no-verify` and `core.hooksPath` overrides; imports built at runtime; coupling without an import; loops between files inside one module (add the cycles profile); re-exports through an already-baselined edge; one-for-one reuse of an exemption; `import('x').T` not counted as type-only; lefthook and pre-commit-framework config changes give no machinery notice; pre-push checks branch tips, not every commit in between. A first push is not compared when the main branch is called something else (`trunk`) and `refs/remotes/<remote>/HEAD` is not set. In the Python measuring, `import redis` beside your own `redis.py` in a folder without `__init__.py` can be read as the wrong one of the two.

The import gate's `pre-push` compares a new branch with a main branch only: a branch cut from `develop` is refused for entries that `develop` has and `main` does not have yet. `limits-gate.sh` compares with everything on the remote; do the same there if someone meets it.

## Backlog, in order

First: `ROADMAP.md`, "Direction" (comparing a run with an earlier one). Then:

1. **Prefix modules for flat repos,** only on a real request: unmatched files must still fail, prefixes may not overlap, no catch-all.
2. **Maybe:** a `no-circular` rule inside the shrink-only baseline, after testing that dependency-cruiser reports cycle entries stably from run to run.
3. **Possible sibling skills (not this repo):** a self-trimming project state file (summary / recent history / next session, kept under 12 KB by a hook) and an ESLint "no worse than today" ratchet (bulk suppressions plus a staged-file pre-commit step). Both exist in the first repo.

## Useful facts found along the way

- With npm's `ignore-scripts=true`, a plain `npm rebuild <pkg>` obeys it too: it reports success and builds nothing; use `npm rebuild <pkg> --ignore-scripts=false`.
- dependency-cruiser needs `typescript` installed or it cruises zero modules; the checker and `measure.mjs` fail loudly on zero modules.
- Under `sh -e` (husky's runner), `x=$(... | grep ...)` aborts the hook when grep finds nothing; append `|| true`.
