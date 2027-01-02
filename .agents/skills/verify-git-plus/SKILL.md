---
name: verify-git-plus
description: Scripted verification of Git+ for OpenChamber, the Git extension panel and workspace page in this repository. Use when asked to verify, prove or regression-check Git+ behavior in a real browser against real Git repositories.
---

# Verify Git+

Git+ is an OpenChamber extension. Its user-facing surface is a browser panel and workspace page built from `src/panel/`, backed by a local service in `src/service/` that runs real Git. The repo's scripted harness (`tests/harness/server.ts`) serves the real built panel with a stand-in OpenChamber host and runs the real built service under Node on disposable Git repositories. Playwright drives that harness through `control-git-plus`.

The harness proves the panel, its service calls and Git effects. It does not prove the extension inside the real OpenChamber application frame, sandbox, permissions or phone shell. Check that boundary by hand in OpenChamber when it matters.

## Launch

From the repository root:

```sh
./.agents/skills/verify-git-plus/control-git-plus launch
```

The default run id is `default`. For a parallel run pass `--run-id NAME` with the same name on every command. Launch builds `panel/main.js` and `service/main.js`, seeds a disposable repository and bare remote under `scratch/verify-git-plus/default/`, starts `bun tests/harness/server.ts` on a free port with a fresh temporary service data folder, starts a detached headless Chromium session on another free port, and opens the seeded repository.

Ready means the process answers, the panel renders, and the seeded baseline is usable. Launch waits for the staged and unstaged baseline rows and their group counts, not only for HTTP. Confirm with `doctor` before driving. Launch prints the URL, repository, remote, evidence folder and scratch state path. If launch fails it stops the processes it started and prints both log paths under `scratch/verify-git-plus/default/`.

Teardown:

```sh
./.agents/skills/verify-git-plus/control-git-plus cleanup
```

Cleanup stops only the PIDs recorded for that run after checking each command line and process start time, sending SIGTERM before any kill. It removes `scratch/verify-git-plus/default/` and keeps `test-results/verify/default/`. Never kill verification processes by process name. If cleanup reports that a PID now runs a different command, do not force kill it; inspect the state file and stop only what this run started.

## Doctor

```sh
./.agents/skills/verify-git-plus/control-git-plus doctor
```

Doctor is read-only. It checks that run state exists, the source tree, built bundles and git HEAD still match the launched revision, the seeded repository is a Git worktree, the harness process is alive and its environment owns the port, the panel HTTP answers, `/service/state` accepts the service token and reads the repository, and the browser daemon is alive with `[data-testid="app"]` loaded. It exits 0 only when every check passes; otherwise each failed check is named. Run it before a verification and whenever the page, port or build looks wrong. If source or bundles changed since launch, clean up and launch a fresh instance.

## Drive

The helper keeps one persistent page in a headless Chromium session. Every browser action goes through it; do not open a second driver or use a shared browser profile.

Example from the repository root:

```sh
./.agents/skills/verify-git-plus/control-git-plus browser wait --testid changes-group-toggle-staged --text "1"
./.agents/skills/verify-git-plus/control-git-plus browser click --testid changes-file-row-unstaged-src/app.ts
./.agents/skills/verify-git-plus/control-git-plus browser expect-text --testid diff-view-unified --text "value2 = 200;"
./.agents/skills/verify-git-plus/control-git-plus browser hover --testid changes-file-row-unstaged-src/util.ts
./.agents/skills/verify-git-plus/control-git-plus browser click --testid changes-file-stage-button-src/util.ts
git -C "$(./.agents/skills/verify-git-plus/control-git-plus repo)" diff --cached --name-only
```

Locator flags shared by click, hover, fill, press, wait, text, count, expect-text, expect-value, aria and screenshot: `--testid ID`, `--within ID`, `--role ROLE`, `--name NAME`, `--exact`, `--nth N`. Prefer `data-testid` handles, which are stable in this repo. Use role and accessible name for menus and options, for example `--role menuitem --name "Fetch all remotes"` or `--role option --name "feature" --exact`. A click on a testid clicks its single interactive child when the testid wraps one control, such as kit buttons and dialog confirm buttons.

Waiting: `browser wait` polls up to 10 seconds by default. Flags are `--text TEXT`, `--exact`, `--count N`, `--gone`, `--hidden`, `--attached`, `--timeout MS`. `expect-text` and `expect-value` poll and fail with the actual value. The panel rereads the repository every 3 seconds after outside Git changes, so wait for the UI state instead of sleeping. `browser open --dir PATH` switches the page to another repository, `browser open --no-dir` shows the no-folder state, `browser open --query "theme=light&agent=running"` adds query values, `browser resize --width W --height H` changes the viewport (default 1280x800), and `browser reload` reloads the page.

For side effects use real Git against the seeded repository or the paths printed by the helper:

```sh
./.agents/skills/verify-git-plus/control-git-plus repo
./.agents/skills/verify-git-plus/control-git-plus remote
./.agents/skills/verify-git-plus/control-git-plus new-repo compare
./.agents/skills/verify-git-plus/control-git-plus new-bare mirror
./.agents/skills/verify-git-plus/control-git-plus run-dir
```

`new-repo` and `new-bare` create fresh fixtures under the run scratch folder; `new-repo` configures identity, disables commit signing, sets `core.autocrlf false`, `pull.rebase false` and a local hooks folder. Normal `git commit` works in those repositories. On the baseline repository, never use `git commit` or `git commit --allow-empty` while `src/app.ts` is staged: both commit the staged file. Use UI staging and commits, or a dedicated `new-repo` fixture.

The feature map in `features/README.md` lists the seeded journeys. Read it before driving a feature and follow the matching file.

## Evidence

Proof artifacts go in `test-results/verify/default/` for the default run, or `test-results/verify/<run-id>/` for a named run (ignored by Git). Relative `--path` values on `browser screenshot` and `browser aria` resolve under that folder; the helper prints the absolute path. Cleanup preserves this folder. Keep artifact names scoped by feature, such as `changes/diff.png` and `changes/diff.aria.txt`, and record the feature ID, entry point, commands and side-effect outputs in the run notes.

Proof standards:

- Exercise the real user path through UI controls: click rows and buttons, type messages, press keyboard shortcuts. Do not call service endpoints directly or set internal state when a UI path exists.
- Capture the action and the resulting state, not only the final screen. Use an ARIA snapshot for structure and a PNG for the visible result.
- Verify side effects alongside what is visible: staged paths with `git diff --cached --name-only`, commits with `git log`, branch refs with `git branch`, remote refs against the bare remote, files present or deleted on disk, and clipboard or toast values with `browser eval --js` against `window.harness`.
- After a journey run `browser console-errors --fail`; the repo's UI tests treat console errors and page errors as failures.
- The host boundary is already mocked by the repo's stand-in host in `tests/harness/main.tsx`: service requests, storage, sessions, prompt, generate, clipboard, toasts, badge and open URL are answered in the page. The real panel bundle, real service process and real temporary Git repositories are exercised. State clearly that the real OpenChamber frame and host permissions are not part of the scripted proof.
- There is no dry-run mode. Mutations write to the temporary repositories in the run scratch folder; cleanup deletes them, not the evidence.
- A journey that cannot reach its entry point reports the attempted command and the unmet precondition. Do not call it verified through a different path.

## Cleanup

```sh
./.agents/skills/verify-git-plus/control-git-plus cleanup
```

Run cleanup after every pass and after a failed attempt. It stops the browser daemon and harness server recorded in the run state, waits for the harness to stop the service child and remove its temporary service data folder, removes the run scratch folder, and keeps evidence. After cleanup, confirm the evidence files still exist under `test-results/verify/default/`. Only the helper's cleanup is the supported teardown; never kill by process name.

## Helpers

`.agents/skills/verify-git-plus/control-git-plus` is an executable Bun script. It requires Bun, Node (the service runs under Node), Git, and the Playwright Chromium build already installed for this repo (`bunx playwright install chromium` if missing).

| Command | Purpose |
| --- | --- |
| `launch [--run-id ID] [--port N]` | Build, seed baseline repository and remote, start harness and browser, wait for usable panel. |
| `doctor [--run-id ID]` | Read-only health, build, service and browser checks. |
| `cleanup [--run-id ID]` | Stop recorded processes, remove run scratch, preserve evidence. |
| `repo`, `remote`, `url`, `run-dir`, `evidence-dir` | Print the current run paths. |
| `new-repo NAME`, `new-bare NAME` | Create a fresh configured repository or bare remote in the run scratch folder. |
| `browser open [--dir PATH \| --no-dir] [--query "k=v"]` | Navigate the page to the seeded repo or another path. |
| `browser click\|hover\|fill\|press` | Act on a locator; `fill` takes `--value`, `press` takes `--key` and optional locator. |
| `browser wait` | Poll for visible, attached, hidden, gone, count or text state. |
| `browser text`, `browser count`, `browser eval --js EXPR` | Read page state. |
| `browser expect-text --text`, `browser expect-value --value` | Assert visible text or input value with polling. |
| `browser aria --path FILE`, `browser screenshot --path FILE` | Capture ARIA snapshot or PNG into evidence. |
| `browser resize`, `browser reload`, `browser console-errors [--fail]` | Viewport change, reload, and console/page error report. |

The internal `__browser-daemon` subcommand is started by `launch` and is not called directly. For maintaining this skill as the app changes, use `/maintain-verification-skill`.
