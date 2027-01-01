# Roadmap

## Direction (2027-01-01)

**A check for every repo, run now and then, and guards to install where a clear-cut rule is worth holding.**

- **What the trials showed** (#1, #6, #12 to #15, #17): every repo got something from the measuring step and the splitting guide, and none was a good subject for a guard that warns about size. The first repo still uses the import gate, which fits it.
- **So the work goes into the check:** right advice first (v1.11), duplicate functions (v1.12), a comparison with an earlier commit (v1.13). Next: use it for a while before adding more.
- **The guards (`layers.md`, `limits.md`) stay as they are.** Fixes, yes; new features only when a repo that uses it needs one. Size limits are out of its sample settings.
- **What we do not know:** nobody has worked with v1.10's warnings, so whether agents act on them is open. All trial repos belong to one owner, and the reports were written by Claude sessions.

## The seven suggestions of issue #4

"Trial" below means NanoClaw at its 2026-12-24 state (`src`, `setup` and `scripts`: 428 TypeScript files without tests) unless it names another. One repo is a data point, not proof.

| # | Item | State |
|---|---|---|
| 1 | Size limits | v1.10, optional, off in the sample settings since v1.11 |
| 2 | Package boundaries | v1.10, optional, block by default |
| 6 | "Where things go" section for agents | v1.10, optional |
| 7 | Trend report | v1.13 |
| 3 | Copy detection | v1.12, as a report |
| 4 | Dead code | v1.11 for files only tests import; the rest parked |
| 5 | Restructuring plan for flat repos | parked |

Python (#5): the measuring step reads it since v1.9.1, the limits since v1.10.

Also waiting: a warn level for the layer gate, if someone needs it.

## 1. Size limits (v1.10)

Files and functions have a limit. Today's oversized ones are listed, and growth past the list is reported or refused.

- **Pros:** hits the most common failure directly; needs no layer table; works on a flat repo. Detection is stock ESLint.
- **Cons:** length is a stand-in for complexity: a long table of data is fine, and a short function can be a mess. A limit can push an agent to split a file at a bad place just to pass.
- **Challenges:** ESLint's own list of accepted violations counts violations, not lines, so a listed file could keep growing (tested). We keep our own list. The starting limits, 500 and 100, are judgment; on NanoClaw they listed 20 files and 49 functions, against 45 and 195 at 300 and 50. Two trial apps found the file limit right and the function limit noisier: page templates (now left out) and route lists (now a setting).
- **What the forecast says:** on NanoClaw's last 200 changes, growth fired on 42% with no allowance and 16% with 20 lines; `balanced` would have refused 1%, `strict` 24%.
- **Still open:** do agents act on a warning? Do they split files sensibly, or shuffle lines?

## 2. Package boundaries (v1.10)

Only the named folder may import the database package, call `fetch`, or read `process.env`.

- **Pros:** data, network and secrets access stay in one place, with no layer table. The message says which folder to use.
- **Cons:** someone has to choose the folders. An app with no such folder starts with a long list.
- **Challenges:** wrappers hide access: once `src/db` exports a raw connection, anyone can use it. SDKs make network calls without `fetch`, so each must be named. In the trial `better-sqlite3` was imported in 9 folders and `process.env` was read in 62 files (`src` and `setup`), so start with one boundary, not three.
- **Still open:** which boundary pays first? Is `process.env` too noisy in command-line tools? (First answer, from one app: yes.)

## 6. "Where things go" for agents (v1.10)

`--guide` writes a short section into CLAUDE.md or AGENTS.md from the settings, and the layer table when there is one.

- **Pros:** the agent knows the rules before it writes, which costs less than a blocked commit. Generated, so it cannot disagree with the check: a stale section blocks the commit.
- **Cons:** it takes room in a file every session reads. It is only as good as the `places` the owner writes.
- **Challenges:** whether it changes what agents do is unproven.
- **Still open:** are there fewer blocked commits with the section than without?

## 3. Copy detection (v1.12, as a report)

`measure.mjs` lists functions that stand in more than one place, and `duplicates.md` is the guide for the rest.

- **Why not jscpd for this:** it was the plan, and it misses short helpers, which are what agents write again. Of the 17 groups found on NanoClaw it caught 3 at 50 tokens, and 12 at 30 tokens in a list of 304 pairs. It stays in the guide for copied blocks inside functions. The measuring step already parses every function, so comparing them needs nothing installed.
- **Written differently:** a list of names and arguments, grouped by a Claude session, then read. 9 of 17 groups in one trial were the same job. Embeddings were not tried; the list was small enough to read.
- **Nine trials** (#19 to #26 and NanoClaw): about a quarter of the listed copies were worth merging, and the real bugs all came from the second step. Results in `duplicates.md`.
- **Asked for and not built:** a saved list of copies to leave alone, a tier for copies that differ in one token, printing a function's code by name, and leaving out test data folders (use `--ignore`). Each came up once or twice; build one when it keeps coming up.

## 4. Dead code (parked 2027-01-01)

**Why parked:** a quick check on NanoClaw (956 files) found 56 that nothing imports, and 8 of those are not named anywhere else either: 7 look like scripts run by hand, and 1 is a type kept on purpose. **Take it up again** when two or three repos report dead files that the present check missed.

[knip](https://knip.dev) for unused files, exports and dependencies.

- **Pros:** removes abandoned attempts, which mislead agents as well as people. knip 6.58 has a suppressions file with prune and check options (seen in its help, not tested).
- **Cons:** the first report can be huge, and deleting is riskier than moving.
- **Challenges:** false alarms. Unconfigured, it called 387 files and 259 exports in NanoClaw unused. We have not checked how many really are; the repo loads files in ways knip has to be told about. Each repo needs setup before the numbers mean anything.
- **Done (v1.11):** `measure.mjs` lists files that only tests import, with the chain behind them. On NanoClaw the import graph alone named 12, and nearly all were in use: helpers for tests, or used from a folder that was not measured. It now also searches the repo for the name; on NanoClaw and docling 3 were left, all three unused by anything but their tests.
- **First step:** a report the owner reads. Block commits only on a repo where the report has been clean for a while.

## 7. Trend report (v1.13)

`trend.mjs` compares an older commit with today's files.

- **Why not from a saved report, or from the lists' git history,** as first planned: git already holds the old code. Measuring it again with today's script needs nothing kept in the repo, works for any date, and a new version of the script cannot look like progress or decay.
- **Tried on** NanoClaw's history: over three months (416 commits), long files went from 15 to 21 and copied functions from 25 to 46, in about 9 seconds. It named one pair of copies that had drifted apart; read by hand, it was a real fix that had reached only one of them.
- **Still open:** whether owners run it, and whether the sizes of change worth a line are right (20 lines for a file, 10 for a function: judgment).

## 5. Restructuring plan for flat repos (parked 2027-01-01)

**Why parked:** none of the eight trials of v1.12 asked for it, and in the flat repo that started this, splitting the long files is what helped. **Take it up again** when a flat repo is still hard to find your way in after that.

When most files sit in one folder, propose folders from the import graph, then move files in small steps.

- **Pros:** the only item that fixes a flat repo instead of holding it still; opens the way to a layer check.
- **Cons:** the largest and riskiest: it moves the owner's code, breaks open branches and blurs `git blame`.
- **Challenges:** files that import each other are not always files that belong together, and a hub file such as `utils` pulls everything into one lump. Names have to come from a person or a model, not from the graph. Re-exports at the old paths can stay forever.
- **First step:** a report only (proposed groups, and what crosses between them) on a repo whose good structure is already known, to see whether the grouping comes close.
