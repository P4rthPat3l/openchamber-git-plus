# Git+ verification map

This directory is the maintained source for verifying the user-facing behavior of Git+ for OpenChamber. Read this index before driving the panel, then use the matching feature file as the recipe. This is the seed map; add feature files for more surfaces as coverage grows.

## Baseline preconditions

- Run every command from the Git+ repository root.
- Launch an isolated instance with `./.agents/skills/verify-git-plus/control-git-plus launch`. The default run id is `default`. For a parallel run pass the same `--run-id NAME` to every command.
- Launch builds `panel/main.js` and `service/main.js`, starts `tests/harness/server.ts` on a free port with a fresh temporary service data folder, starts a detached headless Chromium page at 1280x800, and opens the baseline repository.
- Baseline repository: `main` tracks `origin/main` and is pushed to the bare remote printed by `control-git-plus remote`. The base commit has `src/app.ts` with 30 lines (`const value0 = 0;` through `const value29 = 29;`) and `src/util.ts` with `export const one = 1;`.
- Baseline working tree: `src/app.ts` is partly staged (index adds `const staged = true;`, worktree also changes `value2 = 2;` to `value2 = 200;`), `src/util.ts` is changed to `export const one = 2;` and `notes.txt` is untracked with content `remember`. Group counts are 1 staged and 3 unstaged; `git status --porcelain` reports `MM src/app.ts`, ` M src/util.ts`, `?? notes.txt`.
- Run `./.agents/skills/verify-git-plus/control-git-plus doctor` and require `doctor: all checks passed` before driving. Never drive an instance this verification run did not start.
- Every run id uses its own port, browser page, service data folder and scratch repository under `scratch/verify-git-plus/<run-id>/`, so two runs can coexist with different run ids.

## Driving conventions

- Start every recipe from a fresh baseline launch unless its preconditions say otherwise. Several recipes mutate the baseline repository; relaunch before another recipe.
- Prefer stable `data-testid` handles. Use role and accessible name for menus, options and checkboxes.
- Treat every command as literal. The helper keeps one persistent browser page; run browser commands in order.
- Wait on observable UI state with `browser wait` or `expect-text` instead of fixed sleeps. Outside Git edits appear after the 3-second poll.
- Use `control-git-plus repo` and `control-git-plus remote` for side-effect checks with real Git. Use `new-repo`, `new-bare` and `run-dir` for isolated fixtures under the run scratch folder.
- Evidence goes under `test-results/verify/default/` for the default run, or `test-results/verify/<run-id>/` for a named run. Relative `browser screenshot` and `browser aria` paths resolve there. Cleanup preserves evidence.
- Do not use `git commit` or `git commit --allow-empty` on the baseline repository while `src/app.ts` is staged; either commits the staged file. Stage and commit through the UI, or use a dedicated `new-repo` fixture.
- Never kill verification processes by process name; use `./.agents/skills/verify-git-plus/control-git-plus cleanup` and only the PIDs recorded for that run.

## Proof and skip reporting

- Capture the user action and the resulting state, not only the final screen.
- UI proof includes an ARIA snapshot and a screenshot with the Git+ panel identity visible.
- Mutation proof includes a read-only second view of the result, such as `git diff --cached --name-only`, `git log`, `git status`, a branch or remote ref, or the file on disk.
- Run `browser console-errors --fail` at the end of a journey; console or page errors fail the proof.
- Record the feature ID, entry point, run id, commands and artifact paths with every proof.
- Scripted proof uses the repo's stand-in OpenChamber host. It exercises the real panel and real service but does not prove the real OpenChamber frame, permissions or phone shell; report that boundary instead of claiming host integration.
- Report an unreachable path with the attempted command and the unmet precondition. Do not report a skipped entry point as verified through a different path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior. It then uses exactly four H2 sections in this order.

1. `Sub-features` lists short IDs with one line for each behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with control-git-plus` starts with `Preconditions:` and uses labeled bullets that pair each user action with an exact command and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

Keep implementation details out of the map. Name only user paths, stable handles, required state, commands, and observable proof.

## Features

- [Changes and diffs](./changes.md) covers the Changes tab: baseline lists, unified and split diffs, staging, discard confirmations and filters.
- [Commit](./commit.md) covers typing, generating and pushing commits, hook failures with Skip hooks, and amending a pushed commit.
- [Sync](./sync.md) covers fetch, pull, push, publish, Push to…, and rejected push with Force push.
- [Branches](./branches.md) covers creating, searching, switching, renaming and deleting branches, plus upstream counts and Update without switching.
- [Compare with base](./compare.md) covers the Compare tab: branch file list, read-only diffs, base selection persistence and empty states.
