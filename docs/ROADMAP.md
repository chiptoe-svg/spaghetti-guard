# Roadmap

From issue #4: clean up, and keep from coming back, the spaghetti in vibe-coded apps. Import layers cover one kind of mess. This page takes the issue's seven suggestions one at a time.

"Trial" below means NanoClaw at its 2026-12-24 state (`src`, `setup` and `scripts`: 428 TypeScript files without tests). One repo is a data point, not proof.

| # | Item | Release | State |
|---|---|---|---|
| 1 | Size limits | v1.9 | built, in trial |
| 2 | Package boundaries | v1.9 | built, in trial |
| 6 | "Where things go" section for agents | v1.9 | built, in trial |
| 3 | Copy detection | v1.10 | tool tried |
| 4 | Dead code | v1.10 | tool tried; report only at first |
| 7 | Trend command | v1.10 | not started |
| 5 | Restructuring plan for flat repos | its own project | not started |

Two rules hold for all of them:

- **Measure first.** Each check comes with a number from `measure.mjs`, or its own dry run, that says whether the repo needs it. Seven checks everywhere would be the overhead this skill warns about.
- **Stock tool to detect, our code only for what it lacks.**

## 1. Size limits (v1.9)

Files and functions have a limit. Today's oversized ones are listed and may not grow.

- **Pros:** hits the most common failure directly; needs no layer table; works on a flat repo. Detection is stock ESLint.
- **Cons:** length is a stand-in for complexity: a long table of data is fine, and a short function can be a mess. A limit can push an agent to split a file at a bad place just to pass.
- **Challenges:** ESLint's own list of accepted violations counts violations, not lines, so a listed file could keep growing (tested). We keep our own list. The starting limits, 500 and 100, are judgment; on NanoClaw they listed 20 files and 49 functions, against 45 and 195 at 300 and 50. Two trial apps found the file limit right and the function limit noisier: page templates (now left out) and route lists (now a setting).
- **Settle in the trial:** are 500 and 100 right? Do agents split files sensibly, or shuffle lines?

## 2. Package boundaries (v1.9)

Only the named folder may import the database package, call `fetch`, or read `process.env`.

- **Pros:** data, network and secrets access stay in one place, with no layer table. The message says which folder to use.
- **Cons:** someone has to choose the folders. An app with no such folder starts with a long list.
- **Challenges:** wrappers hide access: once `src/db` exports a raw connection, anyone can use it. SDKs make network calls without `fetch`, so each must be named. In the trial `better-sqlite3` was imported in 9 folders and `process.env` was read in 62 files (`src` and `setup`), so start with one boundary, not three.
- **Settle in the trial:** which boundary pays first? Is `process.env` too noisy in command-line tools? (First answer, from one app: yes.)

## 6. "Where things go" for agents (v1.9)

`--guide` writes a short section into CLAUDE.md or AGENTS.md from the settings, and the layer table when there is one.

- **Pros:** the agent knows the rules before it writes, which costs less than a blocked commit. Generated, so it cannot disagree with the check: a stale section blocks the commit.
- **Cons:** it takes room in a file every session reads. It is only as good as the `places` the owner writes.
- **Challenges:** whether it changes what agents do is unproven.
- **Settle in the trial:** are there fewer blocked commits with the section than without?

## 3. Copy detection (v1.10)

[jscpd](https://github.com/kucherenko/jscpd) for copied blocks. The message should name the existing copy.

- **Pros:** aims at the helper written three times. jscpd has its own list of known copies and a `--fail-on-new-clones` exit code; on a small fixture (5.4.4) it let the listed pair through and blocked a third copy. So this is mostly wiring.
- **Cons:** finds copied text, not the same idea written differently, which agents do a lot.
- **Challenges:** the threshold. The trial found 76 copies at 50 tokens and 8 at 100, the longest 23 lines. Its list can be regenerated to absorb a new copy, so it needs a guard. Some repetition is better than a bad shared helper.
- **First step:** run it on two or three real apps and read the hits by hand.

## 4. Dead code (v1.10)

[knip](https://knip.dev) for unused files, exports and dependencies.

- **Pros:** removes abandoned attempts, which mislead agents as well as people. knip 6.58 has a suppressions file with prune and check options (seen in its help, not tested).
- **Cons:** the first report can be huge, and deleting is riskier than moving.
- **Challenges:** false alarms. Unconfigured, it called 387 files and 259 exports in NanoClaw unused. We have not checked how many really are; the repo loads files in ways knip has to be told about. Each repo needs setup before the numbers mean anything.
- **First step:** a report the owner reads. Block commits only on a repo where the report has been clean for a while.

## 7. Trend command (v1.10)

One command that prints the counts over time from the lists' git history.

- **Pros:** shows whether cleanup is moving. Reads what is already committed, changes nothing, so it is low risk.
- **Cons:** helps the owner, not the code.
- **Challenges:** a changed limit makes a jump that is not progress or decay, so setting changes must be marked. History before a list existed cannot be shown.
- **First step:** wait until the v1.9 list format has survived the trial.

## 5. Restructuring plan for flat repos (its own project)

When most files sit in one folder, propose folders from the import graph, then move files in small steps.

- **Pros:** the only item that fixes a flat repo instead of holding it still; opens the way to a layer check.
- **Cons:** the largest and riskiest: it moves the owner's code, breaks open branches and blurs `git blame`.
- **Challenges:** files that import each other are not always files that belong together, and a hub file such as `utils` pulls everything into one lump. Names have to come from a person or a model, not from the graph. Re-exports at the old paths can stay forever.
- **First step:** a report only (proposed groups, and what crosses between them) on a repo whose good structure is already known, to see whether the grouping comes close.
