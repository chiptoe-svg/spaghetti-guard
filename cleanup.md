# Initial cleanup: burning down the baseline

Use after the gate is in place ([layers.md](layers.md)), or on its own: the method (measure, find the loops, then move shared code down or pass the dependency in from above) works without installing anything, using the Step 0 measurement to find the tangles and re-measuring after each move. Goal: shrink the violations (upward imports and loops) with **no behavior change**. Every commit is a pure move, and every commit makes the count shrink.

## Before the first move

1. **Find out what the test suite and the build touch before you run either.** In some repos they write to a live database or call paid services. Read the repo's agent instructions and test setup. If anything is unsafe, use only what is safe (type check, unit tests that are known to be isolated, `lint:deps`) and say so in every report.
2. **Work in a worktree** on its own branch; stage by path. The main checkout may hold other sessions' edits. Run `pnpm install` in the worktree before the first commit, or the hook refuses ("dependency-cruiser not installed").
3. **Record the starting point:** type check, the safe test set from step 1 (note the counts and any failures that already exist; those are not yours), `lint:deps`, and both baseline sizes. Every later step is compared against this.
4. **List the baseline by kind**, one row per entry: what is imported (type only / pure function or constant / schema / SQL fragment / service or feature call / anything pinned by a guard test), and its fan-in (how many files reach the higher layer through that one edge, including through re-exports). One baselined edge can carry a whole layer, so high fan-in goes first within each kind. This list is the work queue.
5. **For each symbol you will move:** find every caller (code-graph impact if the repo has one, then grep, which also catches `vi.mock('path')` strings and dynamic imports no graph sees) and every test that mocks or spies on its module path.

## Order: cheapest first

1. **Imports from the UI layer into lower layers** (usually a type in a component file). Move the type and anything it references from the same file; the component re-exports it.
2. **Type-only imports.** Move hand-written types to the foundation layer (`domain/<topic>`), re-export at the old path. Types generated from the database schema stay with the database layer.
3. **Pure functions and constants** the lower layer borrows. Movable only if all of *their* imports are already foundation-level (or pure libraries). Move private helpers with them. Bodies verbatim.
4. **Schemas from a pure validation library** (zod and similar) used for inferred types: they may move to the foundation layer with their inferred types, re-exported at the old path.
5. **Query fragments built with the database library** (a drizzle `sql` tag): they belong *in* the data layer, not the foundation. Move them down to it; re-export from the feature.
6. **Data-layer functions that call services or features** (embeddings, scoring, scrubbing): move the orchestration *up* to the feature that calls it most; the data layer keeps only its SQL. Names and signatures unchanged, every importer updated, and **no re-export from the data layer** (that recreates the edge). One function per commit. If moving it would change a transaction boundary, ordering, retries or error handling, stop and ask. Check every caller first: if callers sit in other features or in lower layers, the move creates new edges between them and the feature you move it to. A new edge between two modules that are already in one loop is refused as loop growth even when the move shrinks the loop overall. In that case extract the shared piece down a layer first, or take it to the owner.
7. **Module loops,** once the upward imports are mostly gone. See below.

## Passing the dependency in

When the shared code cannot move down (it needs things only the higher layer has), the higher layer hands it in: the lower function takes the value or function as a parameter, and the caller supplies it.

- Make the parameter required where you can. A default value that imports the higher layer keeps the upward import.
- **Search for the bare function name, not only its calls** (`grep -rn "\bcheckFn\b"`). A caller that passes the function as a value (`deps.check ?? checkFn`, a callback, a map of handlers) does not show up as a call. If you replace a default parameter that imported upward, such a caller silently loses the injected dependency, and tests often cannot see it because the injected state is empty in tests either way.
- Keep the signature change and every caller in one commit; tsc must stay clean.

## Breaking module loops

Upward-import cleanup shrinks loops as a side effect; what remains needs its own pass.

- **Find bridge imports first.** For each import edge inside the loop, ask: does removing it split the loop? Recompute the strongly connected components without that edge. A single edge can pull a whole subsystem in. One service file borrowing a helper from a feature can keep the entire service layer, settings and more inside the feature loop. Fix those edges first; they buy the most per change.
- **Then decide an order among the features.** Same-layer imports are legal, but loops are not, so the features in the loop need an order (which may build on which), or shared pieces extracted to the foundation. That order is a design decision: map the remaining feature-to-feature edges, propose an order, and get the owner's yes before moving anything.
- A large drop in loop edges after a small fix is normal (a module left the loop and took its edges with it). Confirm it by recomputing the components, not by assuming stale entries were pruned.

## Traps

- **A re-export can leak runtime imports into browser code.** If you move a pure helper into a foundation file that also imports a server-only module (`node:crypto`, `child_process`, a database client), every client component that imports the *old* path through the re-export now pulls that module into its bundle. Keep server-only helpers in their own foundation file (e.g. `domain/catalog-hash.ts` beside `domain/catalog.ts`). After each move, trace the runtime imports of every `'use client'` file that reaches the moved code, and compare the set of reachable server-only modules before and after: it must not grow.
- **Server boundaries move with files.** A function moved out of a `'use server'` file stops being a server action, and one moved into such a file becomes one. A file that starts with `import 'server-only'` fails the build if client code reaches it. Check both directives on the source and destination files of every move, and keep them where they were.
- **Guard tests are policy.** A test that pins a function to a file (for example "the only writer of extracted text") protects an invariant. Never edit it to make a move pass. Leave that entry in the baseline with its reason and ask the owner.
- **Mocks follow module paths.** When a function moves and its callers import the new path, a `vi.mock` of the old path stops intercepting. Update mock paths in the same commit. Changing a test's import or mock path is allowed; changing an expected value means behavior changed — stop.
- **Don't hide an edge to make a count drop.** Routing through a dynamic import, a barrel or a registration callback only to dodge the check leaves the coupling in place. Leave the entry and report it.
- **Don't edit the layer map** to make the count fall. A wrong table is the owner's decision.

## Each step

1. Make the move (a cluster of the same kind, or one function).
2. Type check clean; the safe test set from "Before the first move" with the same counts and no new failures; targeted tests for the touched modules.
3. `lint:deps --update`: both baselines shrink or stay the same, never gain (the tool refuses growth). Then `lint:deps` exits 0. Never hand-edit a baseline file.
4. Confirm the move is verbatim: `git diff -M` or `--color-moved`; any changed line that isn't an import or a re-export needs a reason.
5. Commit by path with the counts in the message (`refactor(arch): … (upward 42→31, loop edges 129→75)`). The hook runs the check on the commit.

Run a production build only if step 1 of "Before the first move" found it safe; otherwise use the type check plus the client-import trace.

## Finish

- Record every entry left in either baseline, each with one line on why it stays (guard-pinned, needs an owner decision, needs the feature-order design), in the project's debt list. A decision not to fix leaves no diff, so nothing else will record it.
- Report: start and end counts for both baselines, the remaining entries with reasons, the loops that remain (the component members), and the open questions for the owner.
- Get an independent review of the whole branch before merging. The reviewer checks that moves are verbatim, that browser code reaches the same server-only modules as before, and that no guard test changed.
