---
name: spaghetti-guard
description: Use when a TypeScript or JavaScript codebase has turned into spaghetti code at the file and folder level, its import graph tangled (folders or modules importing each other in loops, a database or core layer importing feature or UI code), when setting up layer or architecture enforcement (dependency-cruiser, a pre-commit import check, a baseline or ratchet of known violations), when cleaning up existing layer violations or module loops, or when working in a repo that has this gate and a commit is blocked, a file is renamed, or a new top-level folder or module is added.
---

# Spaghetti guard

Give every module a layer. An import may target its own layer or a lower one, never a higher one, and modules may not import each other in a loop. A blocking check enforces it. Today's violations sit in a baseline that may only shrink.

Three jobs, three places:

| Job | Where |
|---|---|
| Set the gate up in a repo | this file, "Setup" |
| Burn down the existing violations and loops | [cleanup.md](cleanup.md) |
| Write code in a repo that has the gate, or get unblocked | this file, "When the check blocks you" |

## What the gate is, and what it is not

It is a guard against honest mistakes by agents and people who are not trying to get around it. It is not a security control.

It stops:
- a new upward import or module loop;
- an import that routes around the check: through a file outside the scanned roots, through a test file, or through anything it cannot resolve;
- a baseline that grows, is deleted or is unstaged in a commit;
- a merge whose result violates, even when both branches are fine on their own (pre-merge-commit);
- a violation or baseline growth that arrived by `--no-verify`, revert, cherry-pick, a fast-forward or rebase. This is caught only at `git push`: the pre-push hook checks every pushed commit in full.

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

## Setup (TypeScript / JavaScript, single package)

A proven implementation is in `reference/` (dependency-cruiser 18.9.1 underneath, plus tests). **Adapt it; do not write a new checker.** Monorepos with workspace packages (`packages/*`) are not supported: the hook fails closed there.

How it behaves:
- **Judges the index, not the working tree.** The pre-commit hook copies the checker out of the index and cruises a snapshot of the whole index. Unstaged edits by other sessions cannot rescue a commit. An unstaged baseline change still blocks one, so commit or discard it.
- **Shrink-only baselines.** Entries are identified by rule, importing file and imported file, and compared one for one. A rename carries its entries only in the commit that makes it, and only once `--update` rewrites them. `--update` refuses to add entries, and creating a missing baseline needs `--init`. `--base <ref>` compares against the merge base; the pre-push hook runs it.
- **Fails closed** with a readable reason: bad config, zero modules cruised, missing binary ("run `pnpm install`"), a checker that exits without reporting.
- **Two checks:**
  - dependency-cruiser rules: `no-upward-L<n>`, `not-outside-roots`, `not-to-test`, `not-unresolvable`, `unmapped-module`;
  - a module-level loop check (Tarjan SCC; `.module-cycles-baseline.json` holds the edges inside today's loops).

### Steps

1. **Measure first.** Cruise the repo once to JSON, group files by top-level module, and report the module loops (strongly connected components) and the edge counts between modules. Show the owner the numbers.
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
   - `layers.cjs`, `module-graph.mjs`, `check-deps.mjs` and `graph.mjs` go to `scripts/arch/`.
   - Add `/arch-graph.md` to `.gitignore` (the generated graph is not committed).
   - `dependency-cruiser.cjs` goes to `.dependency-cruiser.cjs`.
   - `tests/*` goes to `tests/arch/`.
   - Add the devDependencies: exact-pinned `dependency-cruiser@18.9.1`, `typescript` (5.x; without it dependency-cruiser cruises nothing and the check says "zero modules"), and `vitest` for the bundled tests.
   - Add the script `"lint:deps": "node scripts/arch/check-deps.mjs"`.
   - Exclude `tests/arch/fixtures` from the type check and the linter.
4. **Edit the `TABLE` at the top of `layers.cjs`, and nothing else in the scripts:**
   - `roots` (scanned folders or single files, each `self` or `children`);
   - `splits`;
   - `layers` (every module exactly once);
   - `names` (optional, one short name per layer, used as graph titles);
   - `testPaths` (add `.spec.` or helper folders the repo uses);
   - `assetExtensions` (data files outside the roots that code may import);
   - `tsConfig` (a config that uses `extends` and `paths` aliases works).
   - To make each subfolder of one folder its own module (`src/features/billing`, `src/features/reports`), use a split with an empty keep list: `splits: [{ module: 'src/features', keep: [] }]`.
   - Delete this repo's entries; do not keep them.
   - If the repo uses npm or yarn instead of pnpm, change `pnpm` in the hook messages and in these steps.
   - Run the bundled tests (`pnpm vitest run tests/arch/`). The tests named `pairwise parity` and the `moduleOf`/`layerOf` parity test check your table; they must pass.
   - Most other tests use fixture repos built for a `lib/` layout and the reference table. On any other layout, expect most of `check-deps.test.ts`, `hooks.test.ts`, `module-graph.test.ts` and the fixture cases in `layer-rules.test.ts` to fail. Port their fixtures to your layout, or keep them running against the reference table (they test the gate's mechanics, not your table). Do not delete them silently: they are the gate's regression tests.
5. **Install the hooks before anything else touches git:**
   - Make sure `core.hooksPath` points at the repo's hook folder for every clone (`"prepare": "git config core.hooksPath .githooks || true"`).
   - Copy `reference/hooks/layer-gate.sh` (the shared blocking check), `pre-merge-commit` and `pre-push` into the hook folder.
   - Insert the lines from `reference/hooks/pre-commit-snippet.sh` into the pre-commit hook, **before** any step that can `exit 0` early. They expect `staged_all=$(git diff --cached --name-only --diff-filter=ACMRD)` above them, so that deletions trigger the check.
   - If a hook already exists, add these blocks to it rather than replacing it. If there is no pre-commit hook, create one: `#!/bin/sh`, then the `staged_all=` line, then the snippet.
   - Make `pre-commit`, `pre-merge-commit` and `pre-push` executable (`chmod +x`). `layer-gate.sh` is sourced and does not need it.
   - The checker's trigger list (`GATE_PATHS` in `check-deps.mjs`) and `tests/arch/hooks.test.ts` assume the hook folder is `.githooks/`. Use that folder if you can; otherwise change both.
   - With husky or lefthook, call the same scripts from their config.
   - The three hooks do these jobs:
     - pre-commit checks the index.
     - pre-merge-commit checks the result of a non-fast-forward merge.
     - pre-push runs the full check on every pushed commit and compares the baselines with the remote. Branches that started before the gate are skipped with a note.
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
- **A repo that tests with `node --test` (or jest):** the bundled tests import only `describe`, `it` and `expect` from vitest and use no mocks. Either add vitest as a devDependency just for them and run `npx vitest run tests/arch/`, or port them: `node:test` for `describe`/`it`, and `node:assert/strict` in place of `expect` (`toBe` → `strictEqual`, `toEqual` → `deepStrictEqual`, `toContain` → `ok(x.includes(...))`, `toMatch` → `match`). Keeping vitest for these five files is the smaller change; say which you chose in the repo's agent instructions.

### Small, flat repos

The layer check works on modules (top-level folders), and loops between files inside one module are its blind spot. A small repo with everything in one or two folders is mostly that blind spot: few modules, so the layer table says little, while the real tangle is file-to-file. For such a repo, use a lighter check instead of this skill:

- dependency-cruiser's built-in `no-circular` rule (file-level circular imports), run in the pre-commit hook, with today's cycles in its own known-violations file (`--ignore-known`). That list does not enforce shrink-only or survive renames (see the comment at the top of the baseline code in `check-deps.mjs`), which is acceptable for a small repo where the list is short and reviewed by eye.
- Or `madge --circular` as a plain check, if there are no existing cycles to grandfather.

Move up to this skill when the repo grows real layers (data, services, features, screens) worth enforcing.

### Python repos

Not supported yet. import-linter has the pieces (`layers` plus `acyclic_siblings`; `independence` is the wrong contract, because it bans one-way imports too). But no shrink-only baseline has been built or tested for it, and its `ignore_imports` accepts wildcards that would defeat a line-count ratchet. Tell the owner instead of improvising one.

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
| `could not run` | Usually `pnpm install` is missing in this worktree. Fix the environment; never bypass. |
| `layer-gate machinery changed` (notice) | Not a block. Tell the owner, who must approve the commit. |

**Renaming or deleting a file that has a baseline entry:** expect the first commit attempt to be blocked. The hook prints "file renamed: run pnpm lint:deps --update and stage both baselines", and may also print "baseline grown" for the same entry. Run `pnpm lint:deps --update`, `git add` both baseline files and the updated importers, and commit again; `--update` rewrites the paths. Git decides what counts as a rename (about 50% similarity), so rename first and make heavy edits in a later commit. Never add an entry to a baseline, regenerate one to absorb a new violation, delete one, or use `--no-verify`. If no fix fits, stop and ask the owner: the layer table may be wrong, and that is their decision.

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
