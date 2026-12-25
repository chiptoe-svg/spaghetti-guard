---
name: spaghetti-guard
description: Use when a TypeScript, JavaScript or Python codebase has turned into spaghetti code at the file and folder level, its import graph tangled (folders or modules importing each other in loops, a database or core layer importing feature or UI code), when source files or functions keep growing, when database, fetch or process.env access is scattered through an app, when deciding whether and how to enforce layers or block circular imports (dependency-cruiser, import-linter, a pre-commit import check, a baseline or ratchet of known violations), when cleaning up existing layer violations or module loops, or when working in a repo that has this gate and a commit is blocked, a file is renamed, or a new top-level folder or module is added.
---

# Spaghetti guard

Give every module a layer. An import may target its own layer or a lower one, never a higher one, and modules may not import each other in a loop. A blocking check enforces it. Today's violations sit in a baseline that may only shrink.

That full gate pays off only in some repos. **Measure first and pick the lightest check that catches the tangles the repo actually has** (Step 0); for some repos the right answer is nothing. A separate, lighter check covers files that only grow and packages used from everywhere ("Limits").

| Job | Where |
|---|---|
| Decide what, if anything, to install | this file, "Step 0: measure, then pick" |
| Stop files and functions growing, keep database, network and settings access in one place | this file, "Limits" |
| Set the full gate up in a repo | this file, "Setup" |
| Burn down the existing violations and loops | [cleanup.md](cleanup.md) |
| Write code in a repo that has the gate, or get unblocked | this file, "When the check blocks you" |

## What the gate is, and what it is not

It is a guard against honest mistakes by agents and people who are not trying to get around it. It is not a security control.

It stops:
- a new upward import or module loop;
- an import that routes around the check: through a file outside the scanned roots, through a test file, or through anything it cannot resolve;
- a baseline that grows, is deleted or is unstaged in a commit;
- a merge whose result violates, even when both branches are fine on their own (pre-merge-commit);
- a violation or baseline growth that arrived by `--no-verify`, revert, cherry-pick, a fast-forward or rebase. This is caught only at `git push`: the pre-push hook runs the full check on the tip of each pushed branch and compares its baselines with the remote, so the state that lands is checked. Commits in between are not checked one by one.

It does not stop:
- `--no-verify` on push;
- a `core.hooksPath` override;
- an unstaged edit to the hook file itself;
- a clone that has not run `pnpm install` (no hooks are installed yet);
- imports built at runtime (`import(variable)`, `createRequire`, concatenated `require` paths);
- coupling that crosses layers without an import (dependency injection, events);
- loops between files inside one module;
- new code reaching a higher layer through an edge that is already baselined: re-exports through that one file carry the whole target. The burn-down closes this; see cleanup.md;
- a baselined exemption being reused one for one: the old file is deleted and a similar new file takes over its entry. The count does not rise, but the exemption now covers different code.

An edit to the layer table or to the gate's own files is allowed, with a loud notice that the owner must approve it. Say all of this to the owner when you set it up.

## Step 0: measure, then pick

Before installing anything, measure the repo and pick one of the outcomes below. Show the owner the numbers and the pick, with the reason, before you install.

**Measure** with the skill's own script, from the repo root (it needs nothing installed in the repo: it uses a local dependency-cruiser if there is one, otherwise fetches the pinned version through npx):

```sh
node ~/.claude/skills/spaghetti-guard/reference/measure.mjs <source folders>        # e.g. src, or app lib components
```

Options: `--ts-config <file>` for the tsconfig that holds path aliases (needed when the aliases are not in `tsconfig.json`, as in a stock Vite layout); `--with-tests` to count test files (left out by default, like the gate); `--json` for machine-readable output. It reports files and top-level folders, file-level circles with and without type-only imports, loops between top-level folders (with each edge's import and type-only counts), unresolved local imports, and **a pick from the table below with the row's reason**. Exit 2 means it could not measure (no folders, zero modules, not a TS/JS tree); read the message.

Read its output with three cautions:
- **`pick: undecided`** means do not install anything yet: either local imports did not resolve (pass `--ts-config` or fix the paths and measure again), or no row fits and the owner must name the upward imports worth stopping.
- **Its folder loops are a pre-table estimate.** It groups by the first folder under each source folder; a gate with a layer table that splits folders (`lib/ai/agent` apart from `lib/ai`) will find fewer or different loops. Use it to choose a pick and to see where the tangle is, not as the gate's count.
- It cannot judge the process-boundary rows, Python, or whether one named boundary is the real need; it says so in its last line. For Python, run import-linter (below) or read the imports with a short AST pass.

**Pick:** go down the table and **take the first row that fits**. The thresholds are judgment, not measured; when the owner is not available, make the pick, write down why, and install nothing heavier than **cycles** (or **Python: import-linter**) until they confirm.

| What you measured | Pick |
|---|---|
| Not TS/JS or Python, or a monorepo with workspace packages | **none from this skill.** For a monorepo, the package manager's strict mode plus Nx `enforce-module-boundaries` or eslint-plugin-boundaries |
| The real boundary is a process call (one program runs another through `subprocess` or HTTP), not an import | **none.** No import check sees it; the right check is a test of the call |
| Python with layers worth naming or a loop between packages | **Python: import-linter** |
| Python without either | **none** |
| Under about 50 files, no circular imports, no folder loops | **none**, or **one rule** if there is one boundary worth naming |
| One boundary that must hold ("core never imports ui") | **one rule** |
| Mostly one flat folder (most code files directly in it), or under about 5 folders that hold code | **cycles** if any file-level circle exists, otherwise **none** |
| 5 or more code folders with a folder loop or upward imports | **layers** (the full gate, "Setup" below) |

Before grandfathering anything in **cycles** or **Python**, show the owner the circles: a circle where one side is only `import type` is often fixed in one move (put the shared type in its own file), which is cheaper than listing it.

**Installing the hook (cycles and Python).** Add the check command to the repo's existing pre-commit hook (husky, lefthook, the `pre-commit` framework, or `.git/hooks`). If there is none, create `.githooks/pre-commit` (`#!/bin/sh` then the command, `chmod +x`) and set `git config core.hooksPath .githooks`; in a Node repo put that in a `prepare` script so every clone gets it, and in a Python repo say in the agent instructions that each clone must run it once.

Say the pick and its reason in the repo's agent instructions, so the next agent does not install the full gate on top.

### One rule

One stock rule in the linter the repo already runs. Do not write a test or a script for it. With ESLint:

```js
// eslint.config.mjs
{ files: ['src/core/**'],
  rules: { 'no-restricted-imports': ['error', { patterns: [{ group: ['**/ui/**'], message: 'core must not import ui' }] }] } }
```

The same rule in dependency-cruiser is one `forbidden` entry with `from: { path: '^src/core' }, to: { path: '^src/ui' }`.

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

Use [import-linter](https://github.com/seddonym/import-linter) as it is; do not build a checker around it. `layers` blocks upward imports; `acyclic_siblings` blocks loops between the packages directly under each `ancestors` package (not `independence`, which also bans one-way imports). Use the root package as the ancestor to cover top-level packages; a layer may be a single module such as `app.settings`. Imports made inside functions count. Measure first: run `lint-imports` with the contracts and no `ignore_imports` and read what breaks. If a loop needs dozens of pairs to grandfather, break its bridge imports first (cleanup.md) and list only what remains.

```ini
# .importlinter
[importlinter]
root_package = app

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

Run `lint-imports` in the pre-commit hook; it exits non-zero on a broken contract. Grandfather today's violations as exact pairs in `ignore_imports` (`app.data.store -> app.features.billing.api`), **never wildcards**, which would swallow new violations. An entry whose import has been fixed fails the run until it is removed, so the list cannot go stale. What is missing compared with the TS gate: nothing blocks adding an entry; treat any change to `.importlinter` as needing the owner's approval, and say so in the agent instructions. There is no merge or push hook and no rename handling.

## Limits: file size, function size, package boundaries

For TypeScript and JavaScript. Needs no layer table, works on a flat repo, and stacks with any pick above, **none** included. The `also:` line of `measure.mjs` says whether it fits. "Nothing more": do not install it. "Nothing pressing": there are only long functions; read them with the owner first. "Not measured": the repo is mostly Python, which this does not cover.

- **Boundaries:** only the named folders may import a package, use a global such as `fetch`, or read `process.env`.
- **Size:** files and functions over a limit, and listed ones that keep growing. Blank lines and comments do not count, nor, for functions, lines that hold only template text.
- **A "where things go" section** in CLAUDE.md, written from the same settings, so an agent knows the rules before it writes.

ESLint's stock rules detect; `limits.mjs` keeps the list of what is there today. The repo's own ESLint config is neither read nor changed.

### How firm: a level for each rule

| Preset | Boundaries | New oversized file | New oversized function | Growth of a listed one |
|---|---|---|---|---|
| `advise` | warn | warn | warn | warn |
| `balanced` (default) | block | warn | warn | warn |
| `strict` | block | block | block | warning at commit, refused at push |

`levels` in the settings takes a preset name, or an object such as `{ "newFile": "block" }` for single rules (`boundaries`, `newFile`, `newFunction`, `growth`; the rest stay as in `balanced`). A boundary can have its own `level`. If one rule gets in the way, turn down that rule, not the preset. Loosening a level prints a notice, because the owner must approve it.

Boundaries are nearly always right when they fire, so they block. Size is a judgment: in the trials, growth of files that were already huge fired on a third to two thirds of all changes, and a gate like that gets bad splits or `--no-verify`.

### Set it up

1. **Agree on the settings with the owner.** Copy `reference/limits.config.json` to the repo root and edit it:
   - `folders`: where the code is (`.` for the whole repo). `ignore`: generated or vendored code, by path.
   - `boundaries`: delete the examples and keep what is true here. **Start with one**, usually the database. Each needs `name`, `only` (folders or files) and at least one of `packages`, `globals`, `env: true`. `why` ends up in the message. `env: true` was too noisy in the first trial app.
   - `maxFileLines`, `maxFunctionLines`: 500 and 100 are judgment, not measured optima. Leave one out to switch it off. `noFunctionLimit`: files where long functions are normal, such as route lists.
   - `growthAllowance`: how far a listed file or function may stand above its listed number before it counts as growth. The number never rises, so this is spent once.
   - `places`: one line per folder on what belongs there.
2. **Copy** `reference/limits.mjs` to `scripts/arch/` and `reference/hooks/limits-gate.sh` to the hook folder (`chmod +x`). Add `eslint` (9 or later) and `typescript-eslint` as devDependencies if the repo lacks them.
3. **Forecast, then choose:** `node scripts/arch/limits.mjs --replay` runs the last 100 changes on the main line through the rules and prints how often each would have fired and what each preset would have refused. It needs only the settings, and takes a minute or so. Show the owner. A rule under about 5% can block; above that, let it warn. If a few files take most of the growth, splitting them is worth more than any rule (`cleanup.md`); forecast again afterwards.
4. **Create the list:** `node scripts/arch/limits.mjs --update --init`. If nearly everything is listed, the settings are wrong: change them and run it again (allowed until the list is committed).
5. **Write the section:** `node scripts/arch/limits.mjs --guide` (or `--guide AGENTS.md`).
6. **Call it from the hooks,** right after the `#!` line and before anything that can `exit 0`:
   - `pre-commit` and `pre-merge-commit`: `"$(dirname "$0")/limits-gate.sh" commit || exit 1`
   - `pre-push`, which has to hand git's input on to whatever follows:

     ```sh
     refs=$(cat)
     printf '%s\n' "$refs" | "$(dirname "$0")/limits-gate.sh" push "$1" || exit 1
     exec <<REFS
     $refs
     REFS
     ```
   - If a hook does not exist, create it with `#!/bin/sh` and that line, and `chmod +x` it. `core.hooksPath` must point at the folder in every clone (Setup, step 5). With `ignore-scripts=true` in `.npmrc`, npm skips the `prepare` script that sets it: run `git config core.hooksPath <folder>` by hand in each clone. `limits.mjs`, run by hand, says so when a clone does not call the hook.
7. **Commit** the settings, list, script, hooks and section together.
8. **Prove it:** add a forbidden import, commit, and see it refused. Undo it.
9. **CI, if any:** `node scripts/arch/limits.mjs --commit HEAD --base origin/main`, with enough history for a merge base.

### Working with it

- After making something smaller, run `node scripts/arch/limits.mjs --update` and stage the list, which locks the gain in.
- Changing settings: edit, run `--update`, commit both. For a rule that blocks, only code that was already committed can enter the list, so new code and the settings that would excuse it cannot arrive together.
- A warning is printed when a commit or push touches the file. Run by hand, the check shows all of them.
- It took 1 to 2 seconds a commit in the trial apps (90 and 133 files) and about 5 on 385 files.

### What it does not stop

`--no-verify` on push, `core.hooksPath` overrides and an unstaged edit to the hook file, as for the layer gate. Also:
- whatever only warns;
- a commit that changes `limits.mjs` or the settings: it is judged by the changed version, with a notice at commit and at push;
- access through a wrapper: if `src/db` exports a raw connection, anyone may use it;
- network calls inside a package that is not named; aliases (`const p = process`, `import * as p from 'node:process'`); a `createRequire` result under an unusual name; package.json `imports` and npm aliases; paths built at run time;
- tests, `.d.ts`, `.min.js`, `.vue` and `.svelte` files. Renaming a listed file to a test name takes it out, with a notice;
- code written as text inside a template: only the file limit sees it;
- a function that shrank making room for a renamed or unnamed one in the same file, until `--update`;
- code split badly, or lines joined, to get under a limit. Read the change.

Not tried on a monorepo.

## Setup (TypeScript / JavaScript, single package): the **layers** pick

A proven implementation is in `reference/` (dependency-cruiser 18.9.1 underneath, plus tests). **Adapt it; do not write a new checker.** Monorepos with workspace packages (`packages/*`) are not supported: the hook fails closed there.

How it behaves:
- **Judges the index, not the working tree.** The pre-commit hook copies the checker out of the index and cruises a snapshot of the whole index. Unstaged edits by other sessions cannot rescue a commit. An unstaged baseline change still blocks one, so commit or discard it.
- **Shrink-only baselines** (`.dependency-cruiser-known-violations.json` for rule violations, `.module-cycles-baseline.json` for loop edges). Entries are identified by rule, importing file and imported file, and compared one for one. A rename carries its entries only in the commit that makes it, and only once `--update` rewrites them. `--update` refuses to add entries, and creating a missing baseline needs `--init`. `--base <ref>` compares against the merge base; the pre-push hook runs it.
- **Fails closed** with a readable reason: bad config, zero modules cruised, missing binary ("install the dependencies"), a checker that exits without reporting.
- **Two checks:**
  - dependency-cruiser rules: `no-upward-L<n>`, `not-outside-roots`, `not-to-test`, `not-unresolvable`, `unmapped-module`;
  - a module-level loop check (Tarjan SCC; `.module-cycles-baseline.json` holds the edges inside today's loops).

### Steps

1. **Measure by module.** Using the Step 0 JSON, group files by top-level module and report the module loops (strongly connected components) and the edge counts between modules. Show the owner the numbers.
2. **Propose the layer table; the owner decides it.**
   - Order the modules so the fewest edges point up. The usual shape:
     - 0 pure types and rules
     - 1 data access
     - 2 services and outside APIs
     - 3 features
     - 4 UI and routes
   - Any number of layers from 2 up works.
   - A folder that mixes kinds (an `ai/` folder holding both provider plumbing and feature code) can be split by path without moving files.
   - The table is the one decision that is expensive to change later.
3. **Copy `reference/` into the repo:**
   - `layers.cjs`, `module-graph.mjs`, `check-deps.mjs`, `graph.mjs`, `measure.mjs` and `limits.mjs` go to `scripts/arch/` (the layer gate does not use the last two; the bundled tests do). Put `hooks/limits-gate.sh` in the hook folder for the same reason, and add `eslint` and `typescript-eslint` if you run `limits.test.ts`; or leave that file and the last test in `other-table.test.ts` out.
   - Add `/arch-graph.md` to `.gitignore` (the generated graph is not committed).
   - `dependency-cruiser.cjs` goes to `.dependency-cruiser.cjs`.
   - `tests/*` goes to `tests/arch/`.
   - Add the devDependencies: exact-pinned `dependency-cruiser@18.9.1`, `typescript` (5.x; without it dependency-cruiser cruises nothing and the check says "zero modules"), and `vitest` for the bundled tests.
   - Add the script `"lint:deps": "node scripts/arch/check-deps.mjs"`.
   - Exclude `tests/arch/fixtures` from the type check, the linter and the test runner (vitest: `--exclude '**/fixtures/**'`, or `test.exclude` in its config). Some fixtures are named `*.test.mts` on purpose and fail as empty suites otherwise.
4. **Edit the `TABLE` at the top of `layers.cjs`, and nothing else in the scripts:**
   - `roots` (scanned folders or single files, each `self` or `children`);
   - `splits`;
   - `layers` (every module exactly once);
   - `names` (optional, one short name per layer, used as graph titles);
   - `testPaths` (add `.spec.` or helper folders the repo uses);
   - `assetExtensions` (data files outside the roots that code may import);
   - `tsConfig` (a config that uses `extends` and `paths` aliases works).
   - To make each subfolder of one folder its own module (`src/features/billing`, `src/features/reports`), use a split with an empty keep list: `splits: [{ module: 'src/features', keep: [] }]`.
   - Delete the reference table's entries (they describe the repo the reference came from); do not keep them.
   - If the repo uses npm or yarn instead of pnpm, change `pnpm` in the hook messages and in these steps.
   - Run the bundled tests (`pnpm vitest run tests/arch/ --exclude '**/fixtures/**'`). The tests named `pairwise parity` and the `moduleOf`/`layerOf` parity test check your table; they must pass.
   - Most other tests use fixture repos built for a `lib/` layout and the reference table. On any other layout, expect most of `check-deps.test.ts`, `hooks.test.ts`, `module-graph.test.ts` and the fixture cases in `layer-rules.test.ts` to fail. Port their fixtures to your layout, or keep them running against the reference table (they test the gate's mechanics, not your table). Do not delete them silently: they are the gate's regression tests. `other-table.test.ts` brings its own table and a `src/` layout, so it must pass whatever your table says.
5. **Install the hooks before anything else touches git:**
   - Make sure `core.hooksPath` points at the repo's hook folder for every clone (`"prepare": "git config core.hooksPath .githooks || true"`).
   - Copy `reference/hooks/layer-gate.sh` (the shared blocking check), `pre-merge-commit` and `pre-push` into the hook folder.
   - Insert the lines from `reference/hooks/pre-commit-snippet.sh` into the pre-commit hook, **before** any step that can `exit 0` early. They expect `staged_all=$(git diff --cached --name-only --diff-filter=ACMRD)` above them, so that deletions trigger the check.
   - If a hook already exists, add these blocks to it rather than replacing it. If there is no pre-commit hook, create one: `#!/bin/sh`, then the `staged_all=` line, then the snippet.
   - Make `pre-commit`, `pre-merge-commit` and `pre-push` executable (`chmod +x`). `layer-gate.sh` is sourced and does not need it.
   - Four places name the hook folder: `GATE_PATHS` and `GRAPH_FORBIDDEN` in `check-deps.mjs`, the `layer_machinery` pattern in `layer-gate.sh`, and `tests/arch/hooks.test.ts`. They match `.githooks/` and `.husky/`; for any other folder, change all four, or the "machinery changed" notice misses your hook files. The hooks are safe under `sh -e` (husky's runner).
   - With husky or lefthook, call the same scripts from their config.
   - The three hooks do these jobs:
     - pre-commit checks the index.
     - pre-merge-commit checks the result of a non-fast-forward merge.
     - pre-push runs the full check on the tip of each pushed branch and compares its baselines with the remote. Branches that started before the gate are skipped with a note.
6. **Bootstrap and commit:**
   - Run `pnpm lint:deps --update --init`, then `pnpm lint:deps`.
   - Check the counts against step 1; a large gap means a wrong table, not a clean repo.
   - Run `pnpm lint:deps --graph` and show the owner `arch-graph.md` (it renders on GitHub): one group per layer, upward edges red with how many are baselined, loop edges dashed. It is read-only and refuses to overwrite anything but its own output.
   - Commit the baselines, scripts, config and hooks together.
7. **Red-proof the live gate:**
   - Add one upward import in a new file, stage it, and run `git commit`. It must be refused, naming the rule and the file.
   - Then try an import of a file outside the roots; it must be refused too.
   - Remove both.
   - A commit touching only docs should not run the check.
8. **Add a short "Layers" section to the repo's agent instructions** (CLAUDE.md):
   - the table's location;
   - the rules;
   - "the hook blocks; fix by moving code down or passing the dependency in from above; never add to a baseline";
   - "a machinery-changed notice needs the owner's approval";
   - a pointer to the spec.
9. **Every worktree and clone needs `pnpm install`** before it can commit to the gated paths. The hook's message says so.
10. **If the repo has CI, run `pnpm lint:deps --base origin/main` there** on the checked-out commit, using the checker from the base ref if you can. Plain `pnpm lint:deps` cannot see a baseline that was grown and committed: on a clean checkout HEAD and the working tree agree. Without CI, tell the owner that the gate is local only and that pre-push is the backstop.

### Other package managers and test runners

The gate itself does not depend on pnpm or vitest: the hooks run `node scripts/arch/check-deps.mjs` directly, and the checker only needs `dependency-cruiser` and `typescript` in `node_modules`. What assumes pnpm and vitest is text and tooling around it:

- **npm or yarn:** use `npm run lint:deps` / `yarn lint:deps` in every command in these steps, the `prepare` script works unchanged, and change the word `pnpm` in the checker's messages (`UPDATE_HINT` and the two "dependency-cruiser not installed" errors in `check-deps.mjs`). `GATE_PATHS` and the workspace check name `pnpm-workspace.yaml`; on npm or yarn the `workspaces` key in `package.json` is what the monorepo check reads, and it already does.
- **A repo that tests with `node --test` (or jest):** the bundled tests import only `describe`, `it`, `expect`, `afterEach` and `vi` (for a longer timeout) from vitest and use no mocks. Either add vitest as a devDependency just for them and run `npx vitest run tests/arch/ --exclude '**/fixtures/**'`, or port them: `node:test` for `describe`/`it`, and `node:assert/strict` in place of `expect` (`toBe` → `strictEqual`, `toEqual` → `deepStrictEqual`, `toContain` → `ok(x.includes(...))`, `toMatch` → `match`). Keeping vitest for these files is the smaller change; say which you chose in the repo's agent instructions.

## When the check blocks you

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
| `file-too-long` / `function-too-long` | Put the new code in its own file or function, or move something out first. Split where the subject changes, not where the count runs out. As a `warning:`, act on it now or tell the owner why not. |
| `boundary <name>` | Put the call in a folder the message names and import that. |
| `list grown` / `listed file renamed` / `is gone` | Never add to the list by hand. After a rename or deletion, stage it, run `node scripts/arch/limits.mjs --update` and stage the list. |
| `could not run` | Usually the dependencies are not installed in this worktree (`pnpm install` / `npm install`). Fix the environment; never bypass. |
| `layer-gate machinery changed` (notice) | Not a block. Tell the owner, who must approve the commit. |

**Renaming or deleting a file that has a baseline entry:** expect the first commit attempt to be blocked. The hook prints "file renamed: run node scripts/arch/check-deps.mjs --update and stage both baselines", and may also print "baseline grown" for the same entry. Run `pnpm lint:deps --update`, `git add` both baseline files and the updated importers, and commit again; `--update` rewrites the paths. Git decides what counts as a rename (about 50% similarity), so rename first and make heavy edits in a later commit. Never add an entry to a baseline, regenerate one to absorb a new violation, delete one, or use `--no-verify`. If no fix fits, stop and ask the owner: the layer table may be wrong, and that is their decision.

## Common mistakes

| Mistake | What happens |
|---|---|
| Checking the working tree in the hook | Another session's unstaged edit rescues or blocks unrelated commits |
| Hook skips delete-only commits | `git rm` the baseline, regenerate it with the violation inside, commit: laundered |
| Hook block placed after an early `exit 0` | The gate silently never runs |
| Red-proofing before the hook is installed | The "blocked" test commit lands in history |
| Plain `lint:deps` as the CI ratchet | A grown baseline committed with `--no-verify` passes; use `--base` |
| Rules that only cover the scanned roots | A file outside the roots or a test file becomes a tunnel |
| `??` for env defaults, or `ARCH_*` overrides live outside tests | An empty or hostile env var disables the check |
| Writing a new checker per repo | Each rediscovers the bugs above; use `reference/` |
