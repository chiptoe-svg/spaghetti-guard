# Maintaining spaghetti-guard

For whoever develops this skill next. Working rules are in `CLAUDE.md`; this page is the history, the decisions already made, the known limits and the backlog.

## Where things are

- Releases are git tags (`v1.0` … `v1.9.1`); `CHANGELOG.md` says what each changed.
- The skill is installed on a machine as a clone at `~/.claude/skills/spaghetti-guard`, pinned to the latest tag. Develop in a separate clone, never in the installed one.
- The first adopting repo (a single-package Next.js app, the "live install" in the docs) runs the full gate and is the main test bed. Adopting repos copy `reference/` at a tag and report problems as GitHub issues here.

## History

Built as a layer + module-loop gate for that first repo: dependency-cruiser rules, shrink-only baselines, a snapshot of the git index, and pre-commit / pre-merge-commit / pre-push hooks. Two adversarial reviews hardened it (v1.0). v1.4 added the Mermaid layer graph and the shortest-chain loop message. A prior-art survey of about 40 tools found none doing the whole job; dependency-cruiser's own shrink-only baseline was tested and rejected (it lets growth through, drops a renamed file's entries, and silently creates a missing baseline). Trials on four other repos (a flat-src TS app, a small `node --test` app, a Python service, a small Python repo with a subprocess boundary) adopted nothing, so v1.6 made the skill start with "measure, then pick" (none / one rule / cycles / layers / Python via import-linter), with each recommended config tested. v1.7 added `reference/measure.mjs` (Step 0 with no layer table), type-only counts, package-manager-neutral messages, `.husky/` support and `sh -e` safe hooks. In the first repo the gate took module loops from 178 to 0 and upward imports from 62 to 1.

v1.8 made the repo self-contained: `npm test` runs `dev/test.mjs`, which builds an adopting repo's layout from `reference/` in a temp folder and runs the shipped tests there unmodified, so they also check the copy steps in layers.md. `reference/tests/fixtures/src-app` is a second repo with its own layer table.

## Decided, with reasons (reopen only with new evidence)

- **Splitting guide before a size check** (2026-12-25, issues #6, #7): the trials found the files to split, and a check that blocks their growth was not something a repo could live with until they were.
- **No default layer for unknown modules:** it would let new code land on the wrong layer, which `unmapped-module` exists to stop.
- **No "this loop comes only from grouping" message:** in the first repo nearly the whole real 32-module loop had no file-level circle under it, yet took about 19 commits to remove.
- **Type-only imports still count** as violations; they are labeled, not exempt.
- **No package-manager or test-runner settings in the TABLE:** the shell hooks cannot read it; messages are neutral instead.
- **Python is read with Python** (`measure_python.py`, the `ast` module), not with a tool to install: the measuring step must need nothing installed. It prints a graph in dependency-cruiser's shape, so both languages share the counting, the circles and the report.
- **Python:** import-linter as it is (layers + acyclic_siblings, exact `ignore_imports`); no shrink-only ratchet built for it, since no case has needed one.
- **Monorepos:** recommend Nx `enforce-module-boundaries` or eslint-plugin-boundaries, not this skill.

## Known limits (also in layers.md)

`--no-verify` and `core.hooksPath` overrides; imports built at runtime; coupling without an import; loops between files inside one module (add the cycles profile); re-exports through an already-baselined edge; one-for-one reuse of an exemption; `import('x').T` not counted as type-only; lefthook and pre-commit-framework config changes give no machinery notice; pre-push checks branch tips, not every commit in between. A first push is not compared when the main branch is called something else (`trunk`) and `refs/remotes/<remote>/HEAD` is not set. In the Python measuring, `import redis` beside your own `redis.py` in a folder without `__init__.py` can be read as the wrong one of the two.

## Backlog, in order

First: v1.10, limits with a level per rule, in trial on branch `v1.10-levels`; its docs/ROADMAP.md has the direction and the reasons. Then:

1. **Prefix modules for flat repos,** only on a real request: unmatched files must still fail, prefixes may not overlap, no catch-all.
2. **Maybe:** a `no-circular` rule inside the shrink-only baseline, after testing that dependency-cruiser reports cycle entries stably from run to run.
3. **Possible sibling skills (not this repo):** a self-trimming project state file (summary / recent history / next session, kept under 12 KB by a hook) and an ESLint "no worse than today" ratchet (bulk suppressions plus a staged-file pre-commit step). Both exist in the first repo.

## Useful facts found along the way

- With npm's `ignore-scripts=true`, a plain `npm rebuild <pkg>` obeys it too: it reports success and builds nothing; use `npm rebuild <pkg> --ignore-scripts=false`.
- dependency-cruiser needs `typescript` installed or it cruises zero modules; the checker and `measure.mjs` fail loudly on zero modules.
- Under `sh -e` (husky's runner), `x=$(... | grep ...)` aborts the hook when grep finds nothing; append `|| true`.
