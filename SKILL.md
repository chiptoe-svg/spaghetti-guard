---
name: spaghetti-guard
description: Use when a TypeScript, JavaScript or Python codebase has turned into spaghetti code, with a tangled import graph (folders or modules importing each other in loops, a database or core layer importing feature or UI code), when a file or function has grown too long and needs splitting, when a test suite has grown slow or full of tests that may not be needed, when the same function or helper seems to be written more than once (duplicate code), when asked for a full checkup of a codebase, or what got better or worse in it since last month or the last release, when deciding whether and how to enforce layers or block circular imports (dependency-cruiser, import-linter, a pre-commit import check, a baseline or ratchet of known violations), when cleaning up existing layer violations or module loops, or when working in a repo that has this gate and a commit is blocked, a file is renamed, or a new top-level folder or module is added.
---

# Spaghetti guard

Three kinds of mess build up in fast-written code: imports that run in every direction, files that only ever get longer, and the same helper written again and again. This skill has a check and guards. **The check is for every repo:** measure, split the long file that keeps changing, break the loops that matter, merge the helpers that drifted apart, and measure again in a month or before a large feature. **The guards are for some repos:** hooks or a lint rule that hold a clear-cut rule on every commit, such as "only this folder talks to the database" or a full table of layers. Offer one when the measurement points to it and install it on the owner's yes. Most repos need none; do not install one because it is there.

| Job | Where |
|---|---|
| "Full checkup": everything quick in one report, then offer the rest | this file, "Full checkup" |
| Decide what, if anything, to do (start here, and come back to it) | this file, "Step 0: measure, then pick" |
| Break up a file or function that has grown too long | [splitting.md](splitting.md) |
| Untangle existing import loops and upward imports | [cleanup.md](cleanup.md) |
| Find slow, useless and missing tests, and code only tests use | [tests.md](tests.md) |
| Find the same function written more than once | [duplicates.md](duplicates.md) |
| See what got better or worse since last time | this file, "Again, later" |
| Guard: the full layer gate, if that was the pick and the owner wants it | [layers.md](layers.md) |
| Guard: keep a package in one folder on every commit; JS, TS and Python | [limits.md](limits.md) |
| Write code in a repo that has the gate, or get unblocked | this file, "When the check blocks you" |

The lighter guards (one lint rule, circular imports, import-linter) are in this file, below the pick table. Fixing comes before guarding: a check keeps a clean repo clean, but it does not clean one.

## Full checkup

For "do a full checkup", or any request to check a repo that names nothing in particular. **It reports; it changes and installs nothing.**

1. **Run the two quick ones:** `measure.mjs` ("Step 0" below) and `trend.mjs --since "1 month ago"` ("Again, later" below), with the same source folders. When the report shows fewer than about 100 commits since then, go back three months instead: in a quiet repo a month is too short to show anything (on one repo it missed the best find, which was six weeks old). If the repo is younger than that or the clone is shallow, use the last release or the oldest commit that works, or leave the trend out and say so.
2. **Choose at most three things worth fixing,** in this order, and leave out what does not apply:
   1. copies that drifted apart, once you have read the commit and the other copy really lacks something;
   2. an import loop that is new since then, or loops that count toward a pick;
   3. the long file that keeps changing, more so if it is still growing;
   4. copies worth merging: a shared version exists, or one file already imports the other;
   5. files only tests use.
3. **Open the code behind each one before you name it.** The numbers are leads. Drop what turns out to be fine, and say that you looked.
4. **Report in one page:** how the repo is doing in a sentence, the three things (what, where, why it matters here, roughly how much work), what got better, and the pick from Step 0 if it is not "none". "Nothing needs fixing" is a good answer; do not fill up to three.
5. **Then offer the slow ones, only where something points to them,** with the reason and the time, and wait for a yes:
   - [duplicates.md](duplicates.md), section 2 (about half an hour an area): when there are many copies, when they are growing, when copies have drifted, or when several sessions write helpers in the same folders;
   - [tests.md](tests.md) (an hour or more): when the suite is slow, when files only tests use turned up, or when tests are added with every change and never removed.

   When nothing points to them, say that they exist and that you would skip them.

## Step 0: measure, then pick

Before installing anything, measure the repo and pick one of the outcomes below. Show the owner the numbers and the pick, with the reason, before you install.

**Measure** with the skill's own script, from the repo root. `<skill>` stands for the folder this file is in, such as `~/.claude/skills/spaghetti-guard` or `~/.agents/skills/spaghetti-guard`; put the real path in its place (it needs nothing installed in the repo: it uses a local dependency-cruiser if there is one, otherwise fetches the pinned version through npx. Function sizes and copied functions in TypeScript and JavaScript need the `typescript` package; when the repo has none it can use, the report says so, and `npm ci --ignore-scripts` in this skill's folder is enough):

```sh
node <skill>/reference/measure.mjs <source folders>        # e.g. src, or app lib components
```

It reads Python too, with the machine's `python3` (3.8 or later): files are parsed, never run. Give the package's own folder, and the scripts folder if there is one. **Several packages without a workspace** (a main app and two small servers, say): measure each on its own; the report names them. A repo with both languages gets a part for each.

Options: `--ts-config <file>` for the tsconfig that holds path aliases (needed when the aliases are not in `tsconfig.json`, as in a stock Vite layout); `--with-tests` to count test files (left out by default, like the gate); git-ignored files are always left out; `--ignore <path>` to leave out fixtures, generated or vendored code (repeatable); `--json` for machine-readable output; `--functions` only lists named functions, for [duplicates.md](duplicates.md). It reports files and top-level folders, file-level circles with and without type-only imports, loops between top-level folders (with each edge's import and type-only counts), unresolved local imports, and **a pick from the table below with the row's reason**. It also lists the longest files and functions, how often each of those files changed in the last 100 commits (and the last 500), files that only tests import, functions that stand in more than one place, and how far database packages are spread, and sums that up in an `also:` line. Exit 2 means it could not measure (no folders, no code file it can read, dependency-cruiser or `python3` missing); read the message.

The `also:` line comes on top of the pick, **none** included:
- **long files:** offer to split the one that changes most often, with [splitting.md](splitting.md). Go by the last 100 commits: a file that was busy a year ago can wait. A file marked **new here** may have been moved in from a busy one. Do not start without the owner's yes.
- **database access** in several places: "One rule" below can keep it in one.
- **nothing pressing:** only long functions. Read them; a list of routes or a page template is fine as it is.

Read its output with these cautions:
- **`pick: undecided`** means do not install anything yet: either local imports did not resolve (pass `--ts-config` or fix the paths and measure again), or no row fits and the owner must name the upward imports worth stopping.
- **Its folder loops are a pre-table estimate.** It groups by the first folder under each source folder; a gate with a layer table that splits folders (`lib/ai/agent` apart from `lib/ai`) will find fewer or different loops. Use it to choose a pick and to see where the tangle is, not as the gate's count.
- **Loops it calls usually harmless** are closed only by a lazy `import()`, or in Python by an import inside a function: normally everything is loaded before that line runs. They do not count toward the pick. It checks for the exceptions it can see (`await import()` outside any function; a Python function that its own file calls by name while loading), not for a call from another file.
- **A folder loop that only runs through the files directly in a source folder** does not count either: those files are one "folder" here only because they lie side by side. If the owner can name layers that must hold, that still speaks for **layers**.
- **"Imported only by tests" is a lead, not a verdict:** see [tests.md](tests.md), section 2.
- **"Same function in more than one place" is a lead too:** some copies are on purpose. And 0 does not mean there are no duplicates: the same job written differently is not in the list, and that is where the trials found the bugs. When helpers pile up, or the owner asks about duplicates, go on to [duplicates.md](duplicates.md), section 2.
- It cannot judge the process-boundary rows, whether Python has layers worth naming, or whether one named boundary is the real need; it says so in its last line.

**Pick:** go down the table and **take the first row that fits**. The thresholds are judgment, not measured; when the owner is not available, make the pick, write down why, and install nothing heavier than **cycles** (or **Python: import-linter**) until they confirm.

| What you measured | Pick |
|---|---|
| Not TS/JS or Python, or a monorepo with workspace packages | **none from this skill.** For a monorepo, the package manager's strict mode plus Nx `enforce-module-boundaries` or eslint-plugin-boundaries |
| The real boundary is a process call (one program runs another through `subprocess` or HTTP), not an import | **none.** No import check sees it; the right check is a test of the call |
| Python with layers worth naming, or a loop between neighbours in a package | **Python: import-linter** |
| Python without either | **none** |
| Under about 50 files, no circular imports, no folder loops | **none**, or **one rule** if there is one boundary worth naming |
| One boundary that must hold ("core never imports ui") | **one rule** |
| Mostly one flat folder (most code files directly in it), or under about 5 folders that hold code | **cycles** if any file-level circle exists, otherwise **none** |
| The only folder loop runs through the files directly in a source folder, counted as one folder | **cycles** if any file-level circle exists, otherwise **none** |
| 5 or more code folders with a folder loop or upward imports | **layers** (the full gate, [layers.md](layers.md)) |

**A pick other than none is an offer, not a to-do.** Cleaning up first ([cleanup.md](cleanup.md)) is often enough: in one trial repo, file loops went from 2 to 0 with no check installed. Install the check when the owner wants to be held to it.

Before grandfathering anything in **cycles** or **Python**, show the owner the circles: a circle where one side is only `import type` is often fixed in one move (put the shared type in its own file), which is cheaper than listing it.

**Installing the hook (cycles and Python).** Add the check command to the repo's existing pre-commit hook (husky, lefthook, the `pre-commit` framework, or `.git/hooks`). If there is none, create `.githooks/pre-commit` (`#!/bin/sh` then the command, `chmod +x`) and set `git config core.hooksPath .githooks`; in a Node repo put that in a `prepare` script so every clone gets it, and in a Python repo say in the agent instructions that each clone must run it once.

Say the pick and its reason in the repo's agent instructions (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, or whatever the agents in this repo read), so the next agent does not install the full gate on top.

### Again, later

Run this a month on, before a large feature, or after a cleanup. It compares an older commit with the files as they are now:

```sh
node <skill>/reference/trend.mjs --since "1 month ago" <source folders>   # or a tag, a commit, 2026-12-01
```

It measures both with the same script, so nothing has to be saved from the last run and nothing is added to the repo. It takes the same `--ignore`, `--with-tests` and `--ts-config` as `measure.mjs`, and `--json`. The report: a table of counts, then what got **worse** and what got **better** (long files and functions, import loops, copied functions, files only tests import), then long files that keep changing. It never blocks: it exits 0 whatever it finds, and 2 when it could not compare.

How to read it:
- **"copies drifted apart"** comes first because it can be a bug: one copy was changed and the other was not. Read the whole commit that changed it, not only the line that differs: the first time this fired, the line itself was harmless and the fix that was really missing stood next to it.
- **"new import loop"** is cheapest to undo now, while one commit made it.
- **Growth** is a lead. In a repo that is growing, some long files are normal; the ones to name to the owner are those that grew most or keep changing.
- Tell the owner two or three things, not the whole list, and offer one.

What it does not see: a file that was moved but not yet added to git counts as a new one, and git-ignored files are not in the old commit. Submodules are left out. Packages are those installed today. A bare date means the start of that day.

**On a schedule or in CI,** if the owner wants it: run it monthly and post the text. It needs the history (`fetch-depth: 0` on GitHub Actions). Do not turn it into a check that fails.

### One rule

One stock rule in the linter the repo already runs. Do not write a test or a script for it. With ESLint:

```js
// eslint.config.mjs
{ files: ['src/core/**'],
  rules: { 'no-restricted-imports': ['error', { patterns: [{ group: ['**/ui/**'], message: 'core must not import ui' }] }] } }
```

The same rule keeps a package in one folder. **Two entries for one rule do not add up in ESLint: for a file both match, the later one replaces the earlier.** So build them from one shared piece:

```js
const db = {
  paths: [{ name: 'pg', message: 'only src/db talks to the database' }],
  patterns: [{ group: ['pg/*'], message: 'only src/db talks to the database' }], // pg/lib/client
};
// in the config, general entry first:
{ files: ['src/**'], ignores: ['src/db/**'], rules: { 'no-restricted-imports': ['error', db] } },
{ files: ['src/core/**'],
  rules: { 'no-restricted-imports': ['error', { ...db, patterns: [...db.patterns, { group: ['**/ui/**'], message: 'core must not import ui' }] }] } },
```

Check whether the repo's config already sets this rule, and merge with it. It does not see `require()` or `import()`.

**When the rule already has violations,** ESLint (9.24 or later) can freeze them: `npx eslint src --suppress-rule no-restricted-imports` lists today's in `eslint-suppressions.json` and touches no other rule's entries. A new import, and a second one in a listed file, then fail (tried with 10.17). For imports, counting violations is what you want; for file length it is not.

**Expect one honest exception:** a file that imports the driver only to recognize its errors (to retry a lost connection, say). Name that file next to the folder instead of forcing a wrapper.

The folder rule in dependency-cruiser is one `forbidden` entry with `from: { path: '^src/core' }, to: { path: '^src/ui' }`.

### Cycles

For flat or small repos, where the tangle is file to file. No layer table. dependency-cruiser and typescript as devDependencies, and this config:

```js
// .dependency-cruiser.cjs
module.exports = {
  forbidden: [
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    // optional: only circles that exist at run time, ignoring `import type`
    { name: 'no-circular-runtime', severity: 'error', from: {}, to: { circular: true, viaOnly: { dependencyTypesNot: ['type-only'] } } },
  ],
  options: { tsPreCompilationDeps: true, tsConfig: { fileName: 'tsconfig.json' } },
};
```

Grandfather today's circles once, then check with the list in the pre-commit hook (use the repo's source folders in place of `src`):

```sh
npx depcruise src --output-type baseline --output-to .dependency-cruiser-known-violations.json   # once
npx depcruise src --ignore-known                                                                   # in pre-commit
```

A new circle exits non-zero and blocks the commit; listed circles pass. **Tell the owner plainly:** this list is kept by review, not enforced. Nothing stops someone regenerating it to absorb a new circle, and a renamed file's entry goes stale (see the comment at the top of the baseline code in `reference/check-deps.mjs`). Review every diff to that file. There is no table, no push or merge hook and no rename handling. Move up to **layers** when the repo grows real layers.

### Python: import-linter

The measuring step finds the loops this contract would catch (`pick: import-linter`), and breaking them ([cleanup.md](cleanup.md)) may be all that is needed. Install this to keep them out, or to hold layers the owner can name. A circle that only goes through a package's own `__init__.py` is reported too, but import-linter does not check it, and most are harmless. It also skips folders without an `__init__.py`, and loops between two separate packages; the measuring step says when that is the case. `exclude_type_checking_imports` makes the contract count as the measuring step does.

Use [import-linter](https://github.com/seddonym/import-linter) as it is; do not build a checker around it. `layers` blocks upward imports; `acyclic_siblings` blocks loops between neighbours (files and packages side by side) under each `ancestors` package, at every level below it (not `independence`, which also bans one-way imports). Use the root package as the ancestor to cover top-level packages; a layer may be a single module such as `app.settings`. Imports made inside functions count. Measure first: run `lint-imports` with the contracts and no `ignore_imports` and read what breaks. If a loop needs dozens of pairs to grandfather, break its bridge imports first (cleanup.md) and list only what remains.

```ini
# .importlinter
[importlinter]
root_package = app
exclude_type_checking_imports = True

[importlinter:contract:layers]
name = Layers
type = layers
layers =
    app.features
    app.data
    app.core

[importlinter:contract:features-acyclic]
name = Feature packages do not import each other in a loop
type = acyclic_siblings
ancestors =
    app.features
```

To keep a database package in one place, add a `forbidden` contract, and `include_external_packages = True` under `[importlinter]`:

```ini
[importlinter:contract:database]
name = Only app.data talks to the database
type = forbidden
source_modules =
    app.features
    app.core
forbidden_modules =
    sqlalchemy
allow_indirect_imports = True
```

List every package that may not; a new one has to be added. Without `allow_indirect_imports`, importing `app.data` would already break it.

Run `lint-imports` in the pre-commit hook; it exits non-zero on a broken contract. Grandfather today's violations as exact pairs in `ignore_imports` (`app.data.store -> app.features.billing.api`), **never wildcards**, which would swallow new violations. An entry whose import has been fixed fails the run until it is removed, so the list cannot go stale. What is missing compared with the TS gate: nothing blocks adding an entry; treat any change to `.importlinter` as needing the owner's approval, and say so in the agent instructions. There is no merge or push hook and no rename handling.

## When the check blocks you

For a repo that has the layer gate. (`file-too-long`, `function-too-long`, `boundary` or `list grown` comes from the limits: see "When it speaks" in [limits.md](limits.md).) The rule: an import may target its own layer or a lower one, never a higher one, and modules may not import each other in a loop. The layer table is `TABLE` in `scripts/arch/layers.cjs`; [layers.md](layers.md) has the rest.

The message names the rule and the import.

| Message | What to do |
|---|---|
| `no-upward-L<n>` | **Move the shared code down** to the lowest layer whose imports it already satisfies (keep a re-export at the old path), **or pass the dependency in from above** (the higher layer supplies the value or function as a parameter). |
| `not-outside-roots` | The import reaches a file the gate does not scan. Move that code into a root at the right layer, or import a package instead. |
| `not-to-test` | Production code imported a test file or helper. Move the shared helper out of the test path. |
| `not-unresolvable` | Fix the import path. If a package truly needs a resolver option, that is a table change for the owner. |
| `unmapped-module` | A new top-level folder or file. Adding it to the table is the owner's decision; propose a layer and ask. |
| `module-loop` | Your new import closes a loop, or adds an edge inside an existing one (even if your change shrinks it elsewhere). The message prints the shortest chain that closes the loop, with one example import per hop, each marked new or already baselined. Extract the shared piece down a layer, or ask. |
| `baseline missing` / `baseline grown` | Never regenerate a baseline to absorb a violation. If an unstaged baseline edit from someone else blocks you, leave it to its owner and ask. |
| `could not run` | Usually the dependencies are not installed in this worktree (`pnpm install` / `npm install`). Fix the environment; never bypass. |
| `layer-gate machinery changed` (notice) | Not a block. Tell the owner, who must approve the commit. |

**Renaming or deleting a file that has a baseline entry:** expect the first commit attempt to be blocked. The hook prints "file renamed: run node scripts/arch/check-deps.mjs --update and stage both baselines", and may also print "baseline grown" for the same entry. Run `pnpm lint:deps --update`, `git add` both baseline files and the updated importers, and commit again; `--update` rewrites the paths. Git decides what counts as a rename (about 50% similarity), so rename first and make heavy edits in a later commit. Never add an entry to a baseline, regenerate one to absorb a new violation, delete one, or use `--no-verify`. If no fix fits, stop and ask the owner: the layer table may be wrong, and that is their decision.
