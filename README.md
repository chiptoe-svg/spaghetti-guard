# spaghetti-guard

A Claude Code skill that keeps a TypeScript or JavaScript codebase from turning into spaghetti, and helps untangle the spaghetti already there.

## Two kinds of spaghetti

"Spaghetti code" means code that is tangled, so that you cannot change one part without breaking something far away. The tangle comes in two kinds, and each needs a different tool.

| | Spaghetti between files | Spaghetti inside a function |
|---|---|---|
| **What it looks like** | Files and folders import each other in every direction. The database code reaches up into a feature, a feature reaches into the screens, and two areas each need the other. | One function is hundreds of lines long, with `if` inside `if` five levels deep, callbacks inside callbacks, and shared variables changed from anywhere. |
| **Why it hurts** | Nothing can be changed, tested or reused alone, because everything drags everything else along. | The function is hard to read and hard to test, and a fix in one branch breaks another. |
| **Is it clear-cut?** | Yes. Each import either breaks the rules or it doesn't, so a check can block it with no false alarms. | No. Whether a function is "too complex" is a judgment call: a long function can be clear, and a short one can be a mess. |
| **Tool** | **This skill.** | ESLint's own rules (below). Not this skill. |

## What this skill does (spaghetti between files)

1. **Puts the code in floors, like a building.** For example: 0 basic types and rules, 1 database, 2 outside services, 3 features, 4 screens. Code may use its own floor or the floors below, never a floor above. Separate areas also may not depend on each other in a circle, where A needs B and B needs A. You decide the floors once, in one table.
2. **Puts a guard at the door.** A check runs on every commit, merge and push. It refuses a change that adds an upward import or a circle, names the import, and says how to fix it: move the shared code down a floor, or pass the dependency in from above. The check catches imports that try to route around it, through test files, folders it doesn't scan, or paths it can't resolve. It also catches renames, and edits left behind by other sessions.
3. **Grandfathers the existing mess, then shrinks it.** On day one the code already breaks the rules in places. Those spots go on a list of exceptions that may only get shorter: nobody can add to it. `cleanup.md` explains how to remove the exceptions one at a time by moving code, without changing what the program does.

It is a guard against honest mistakes by people and AI agents, not a security control. Someone determined to get around it can, for example with `git commit --no-verify`. `SKILL.md` lists exactly what it stops and what it doesn't.

## Cleaning up an existing mess

Setting up the guard stops new spaghetti; it doesn't remove the old. `cleanup.md` is the step-by-step guide for that. Every change is a pure move of code that makes the list of exceptions shorter and changes nothing about what the program does.

1. **Before touching anything.** Find out whether the repo's tests or build write to a live database or call paid services; if they do, use only the safe checks. Work in a separate copy of the repo (a git worktree). Record the starting counts. List every exception by kind, and by how many files pass through it.
2. **Fix the cheapest kinds first:**
   - types borrowed from screen files;
   - type-only imports;
   - small pure functions and constants;
   - validation schemas;
   - database query pieces, which move down to the database floor;
   - database code that calls services or features, which moves up to the feature that uses it most.
3. **Break the circles.** First find the single imports that hold a whole circle together; removing one of those often frees many areas at once. The order among the remaining features is the owner's decision.
4. **Avoid the traps:**
   - moved code can drag server-only code into the browser;
   - server-action markers change meaning when code moves;
   - guard tests are policy and are never edited to make a move pass;
   - test mocks must follow moved files;
   - never hide an import or change the floor table just to make a count drop.
5. **Every step:** move the code unchanged, run the type check and the safe tests, update the exception lists (they can only shrink), confirm the move was verbatim, and commit with the before and after counts.
6. **At the end:** write down each remaining exception and why it stays, report the counts, and get an independent review before merging.

The guide covers the tangle between files only. It doesn't cover breaking up overly complex functions.

## What other tools do (spaghetti inside a function)

ESLint, which most TypeScript and JavaScript projects already have, ships rules for this:

| Rule | What it limits |
|---|---|
| `complexity` | The number of paths through a function (each `if`, loop, `&&`, `case` adds one) |
| `max-depth` | How deeply blocks may nest |
| `max-lines-per-function` | Function length |
| `max-nested-callbacks` | Callbacks inside callbacks |
| `max-params` | The number of parameters |

The `eslint-plugin-sonarjs` plugin adds `cognitive-complexity`, a score that tracks how hard code is to read more closely than the raw path count.

Because these are judgment calls, turn them on as **warnings**, not blocks, and tune the limits to the codebase. Borrowing this skill's idea, a team can also adopt "no worse than today": functions already over the limit may not grow, and new functions must stay under it. That is a possible future addition, not something this skill does yet.

## What's in the box

- `SKILL.md`: what the guard stops and doesn't, setup steps, and what to do when a commit is blocked.
- `cleanup.md`: how to remove the existing exceptions safely, cheapest first.
- `reference/`: the working implementation to copy into a repo. It includes the checker (dependency-cruiser 18.9.1 plus a check for circles between areas), the git hooks (a pre-commit snippet, pre-merge-commit and pre-push) and 92 tests.

Supported: single-package TypeScript or JavaScript repos. Not supported yet: monorepos with workspace packages, where the hook refuses to run rather than guess, and Python.

## Install

Clone into the skills folder:

```sh
git clone https://github.com/chiptoe-svg/spaghetti-guard.git ~/.claude/skills/spaghetti-guard
```

## Versions

Releases are git tags (`v1.0`, `v1.1`, ...). A repo that adopts the guard should record the version it copied in its agent instructions (for example the "Layers" section of CLAUDE.md), so later fixes can be carried over. See `CHANGELOG.md`.

The tests in `reference/tests/` run inside a repo that has adopted the guard (`pnpm vitest run tests/arch/`), not in this repo.
