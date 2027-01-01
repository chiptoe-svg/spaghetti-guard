# The layer gate

For the **layers** pick of Step 0 in [SKILL.md](SKILL.md): a single-package TypeScript or JavaScript app with real layers. Do not install it for any other pick.

Give every module a layer. An import may target its own layer or a lower one, never a higher one, and modules may not import each other in a loop. A blocking check enforces it. Today's violations sit in a baseline that may only shrink.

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

## Setup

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
   - `layers.cjs`, `module-graph.mjs`, `check-deps.mjs`, `graph.mjs`, `measure.mjs` and `measure_python.py` go to `scripts/arch/` (the gate does not use the last two; the bundled tests do). `trend.mjs` can stay in the skill; its tests are skipped without it.
   - Add `/arch-graph.md` to `.gitignore` (the generated graph is not committed).
   - `dependency-cruiser.cjs` goes to `.dependency-cruiser.cjs`.
   - `tests/*` goes to `tests/arch/`.
   - Add the devDependencies: exact-pinned `dependency-cruiser@18.9.1`, `typescript` (5.x; without it dependency-cruiser cruises nothing and the check says "zero modules"), and `vitest` for the bundled tests.
   - Add the script `"lint:deps": "node scripts/arch/check-deps.mjs"`.
   - Add `scripts/arch/` **and `tests/arch/`** to the ESLint ignores: they are copies, not the repo's code, and a repo's own rules can reject them (`no-explicit-any` in the tests, for example). Do not patch the copies, and do not put their errors in a baseline: they change with every release. The tests still run and are still type-checked.
   - Exclude `tests/arch/fixtures` from the type check and the test runner too (vitest: `--exclude '**/fixtures/**'`, or `test.exclude` in its config). Some fixtures are named `*.test.mts` on purpose and fail as empty suites otherwise.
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
   - Then keep them out of the everyday test run: they start git and node for almost every case, and in one app they were half of the whole run (#16). Add `'tests/arch/**'` to `test.exclude` in the repo's Vitest config (next to `...configDefaults.exclude`), and give them a config of their own, run with `vitest run --config vitest.gate.config.ts` as a `test:gate` script:

     ```ts
     import { defineConfig } from 'vitest/config';
     export default defineConfig({ test: { include: ['tests/arch/**/*.test.ts'], exclude: ['**/fixtures/**', '**/node_modules/**'] } });
     ```

     Run `test:gate` after copying a release, and after a change to the table, the hooks or `.dependency-cruiser.cjs`; say so in the repo's agent instructions.
   - Most other tests use fixture repos built for a `lib/` layout and the reference table. On any other layout, expect most of `check-deps.test.ts`, `hooks.test.ts`, `module-graph.test.ts` and the fixture cases in `layer-rules.test.ts` to fail. Port their fixtures to your layout, or keep them running against the reference table (they test the gate's mechanics, not your table). Do not delete them silently: they are the gate's regression tests. `other-table.test.ts` brings its own table and a `src/` layout, so it must pass whatever your table says.
5. **Install the hooks before anything else touches git:**
   - Make sure `core.hooksPath` points at the repo's hook folder for every clone (`"prepare": "git config core.hooksPath .githooks || true"`). **With `ignore-scripts=true` in `.npmrc` (or pnpm set to block scripts), `prepare` never runs and the gate is silently missing:** each clone then needs `git config core.hooksPath .githooks` once, by hand. Say so in the agent instructions. Check with `git config core.hooksPath`.
   - Copy `reference/hooks/layer-gate.sh` (the shared blocking check), `pre-merge-commit` and `pre-push` into the hook folder.
   - Insert the lines from `reference/hooks/pre-commit-snippet.sh` into the pre-commit hook, **before** any step that can `exit 0` early. They expect `staged_all=$(git diff --cached --name-only --diff-filter=ACMRD)` above them, so that deletions trigger the check.
   - If a hook already exists, add these blocks to it rather than replacing it, **with their `# >>>` and `# <<<` marker lines**: the bundled tests take what stands between them, and leave the hook's other steps out. Step 7 is what proves your hook reaches them. If there is no pre-commit hook, create one: `#!/bin/sh`, then the `staged_all=` line, then the snippet.
   - Make `pre-commit`, `pre-merge-commit` and `pre-push` executable (`chmod +x`). `layer-gate.sh` is sourced and does not need it.
   - Four places name the hook folder: `GATE_PATHS` and `GRAPH_FORBIDDEN` in `check-deps.mjs`, the `layer_machinery` pattern in `layer-gate.sh`, and `HOOKS` in `tests/arch/gate-hooks.ts`. They match `.githooks/` and `.husky/`; for any other folder, change all four, or the "machinery changed" notice misses your hook files. The hooks are safe under `sh -e` (husky's runner).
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
   - Commit the violation on a throwaway branch with `--no-verify` and run `git push --dry-run origin HEAD`. It must be refused as well (a dry run calls the hook and sends nothing). If it is not, look for an earlier step in `pre-push` that reads standard input: git hands the pushed branches over there, once.
   - Remove all of it.
   - Do this again after changing a hook file: the bundled tests check the gate's block, not whether your hook gets to it.
   - A commit touching only docs should not run the check.
8. **Add a short "Layers" section to the repo's agent instructions** (`AGENTS.md`, `CLAUDE.md` or `GEMINI.md`, whichever the agents in this repo read):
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
- **A repo that tests with `node --test` (or jest):** the bundled tests import only `describe`, `it`, `expect`, `beforeAll`, `afterEach` and `vi` (for a longer timeout) from vitest and use no mocks. Either add vitest as a devDependency just for them and run `npx vitest run tests/arch/ --exclude '**/fixtures/**'`, or port them: `node:test` for `describe`/`it`, and `node:assert/strict` in place of `expect` (`toBe` → `strictEqual`, `toEqual` → `deepStrictEqual`, `toContain` → `ok(x.includes(...))`, `toMatch` → `match`). Keeping vitest for these files is the smaller change; say which you chose in the repo's agent instructions.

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
