# Commit

The commit form commits staged files with a typed or generated message, can skip commit hooks, can commit and push in one action, and can amend the last commit after confirming when that commit is already pushed.

## Sub-features

- `commit-generate` asks the configured Small Model for a Conventional Commit message from the staged diff.
- `commit-message` commits staged files with a typed message from the Commit button.
- `commit-shortcut` commits from the message box with Ctrl or Cmd plus Enter.
- `commit-hook-failure` shows a failing hook's output, keeps the message and commits nothing.
- `commit-skip-hooks` commits with Skip hooks ticked, then resets the tick after success.
- `commit-menu-push` commits and pushes staged files from the arrow beside Commit.
- `commit-amend` prefills the last commit's message and asks before amending a pushed commit.

## How to get to it (user POV)

- The commit form sits under the Changes list and is open initially because `src/app.ts` is staged.
- Type in the message box, press Ctrl or Cmd plus Enter, or use the Commit split button and its arrow menu.
- Tick Amend last commit above the message to replace the last commit, and Skip hooks when offered.

## Driving it with control-git-plus

Preconditions:

- Fresh baseline `launch`, `doctor` passes, and the baseline repository has one staged file (`src/app.ts`), so the commit form is open and its hint reads `1 staged`.
- The baseline branch tracks `origin/main` on the bare remote printed by `control-git-plus remote`.

- **Generate a message.** Choose Generate. Run `./.agents/skills/verify-git-plus/control-git-plus browser click --testid commit-generate-button`, then `./.agents/skills/verify-git-plus/control-git-plus browser expect-value --testid commit-message --value "feat: generated message"`. `./.agents/skills/verify-git-plus/control-git-plus browser eval --js "window.harness.prompts.length"` prints `1`, proving the stand-in Small Model was asked once.
- **Commit the staged file with a typed message.** Replace the message and press the Commit button. Run `./.agents/skills/verify-git-plus/control-git-plus browser fill --testid commit-message --value "docs: record staged work"` and `./.agents/skills/verify-git-plus/control-git-plus browser click --testid commit-button`. Wait for `./.agents/skills/verify-git-plus/control-git-plus browser wait --testid commit-expand-button --text "Nothing staged"`. `git -C "$(./.agents/skills/verify-git-plus/control-git-plus repo)" log -1 --format=%s` prints `docs: record staged work`.
- **Stage another change and commit with Ctrl+Enter.** Hover the unstaged `src/app.ts` row, stage it, write a message and press the shortcut. Run `./.agents/skills/verify-git-plus/control-git-plus browser hover --testid changes-file-row-unstaged-src/app.ts`, `./.agents/skills/verify-git-plus/control-git-plus browser click --testid changes-file-stage-button-src/app.ts`, `./.agents/skills/verify-git-plus/control-git-plus browser wait --testid commit-message`, `./.agents/skills/verify-git-plus/control-git-plus browser fill --testid commit-message --value "fix(app): update value two"`, then `./.agents/skills/verify-git-plus/control-git-plus browser press --testid commit-message --key Control+Enter`. `./.agents/skills/verify-git-plus/control-git-plus browser expect-value --testid commit-message --value ""` shows the box cleared, and `git log -1 --format=%s` prints `fix(app): update value two`.
- **Hook failure keeps the message, Skip hooks commits.** Stage `src/util.ts`, install a failing pre-commit hook, attempt a commit, capture the error, then tick Skip hooks and commit. Run `./.agents/skills/verify-git-plus/control-git-plus browser hover --testid changes-file-row-unstaged-src/util.ts`, `./.agents/skills/verify-git-plus/control-git-plus browser click --testid changes-file-stage-button-src/util.ts`, and `./.agents/skills/verify-git-plus/control-git-plus browser wait --testid commit-message`. Install the hook with `printf '#!/bin/sh\necho "lint says no" >&2\nexit 1\n' > "$(./.agents/skills/verify-git-plus/control-git-plus repo)/.git/hooks/pre-commit" && chmod +x "$(./.agents/skills/verify-git-plus/control-git-plus repo)/.git/hooks/pre-commit"`. Fill `test: record util`, click `commit-button`, and wait for `commit-error` containing `lint says no`. The message still reads `test: record util` and `git log -1 --format=%s` is still `fix(app): update value two`. Capture proof now with `./.agents/skills/verify-git-plus/control-git-plus browser screenshot --path commit/hook-error.png` and `./.agents/skills/verify-git-plus/control-git-plus browser aria --path commit/hook-error.aria.txt`. Then click `commit-skip-hooks-checkbox`, click `commit-button`, and wait for `commit-expand-button` containing `Nothing staged`; `git log -1 --format=%s` prints `test: record util`. Remove the hook with `rm "$(./.agents/skills/verify-git-plus/control-git-plus repo)/.git/hooks/pre-commit"`.
- **Commit and push from the Commit menu.** Stage `notes.txt`, type a message, choose Commit and push, then verify the bare remote. Run `./.agents/skills/verify-git-plus/control-git-plus browser hover --testid changes-file-row-unstaged-notes.txt`, `./.agents/skills/verify-git-plus/control-git-plus browser click --testid changes-file-stage-button-notes.txt`, `./.agents/skills/verify-git-plus/control-git-plus browser wait --testid commit-message`, `./.agents/skills/verify-git-plus/control-git-plus browser fill --testid commit-message --value "docs: add notes"`, `./.agents/skills/verify-git-plus/control-git-plus browser click --testid commit-menu`, `./.agents/skills/verify-git-plus/control-git-plus browser wait --testid commit-menu-push-button --attached`, and `./.agents/skills/verify-git-plus/control-git-plus browser click --testid commit-menu-push-button`. Wait for the message to clear with `./.agents/skills/verify-git-plus/control-git-plus browser expect-value --testid commit-message --value ""`. Check the pushed ref with:
  ```sh
  R=$(./.agents/skills/verify-git-plus/control-git-plus repo)
  B=$(./.agents/skills/verify-git-plus/control-git-plus remote)
  for attempt in $(seq 1 50); do
    [ "$(git -C "$B" log -1 --format=%s main)" = "docs: add notes" ] && break
    sleep 0.2
  done
  test "$(git -C "$B" log -1 --format=%s main)" = "docs: add notes"
  test "$(git -C "$R" rev-parse HEAD)" = "$(git -C "$R" rev-parse '@{u}')"
  ```
- **Amend the pushed commit.** With the form open, tick Amend last commit. Run `./.agents/skills/verify-git-plus/control-git-plus browser click --testid commit-amend-checkbox` and `./.agents/skills/verify-git-plus/control-git-plus browser expect-value --testid commit-message --value "docs: add notes"`. Replace the message with `docs: add notes (reworded)`, click `commit-button`, and wait for `amend-pushed-dialog` containing `force push`. Click `amend-pushed-dialog-confirm`. `git -C "$(./.agents/skills/verify-git-plus/control-git-plus repo)" log -1 --format=%s` prints `docs: add notes (reworded)` and `git rev-list --count HEAD` still prints `5`.
- **Proof and runtime check.** Run `./.agents/skills/verify-git-plus/control-git-plus browser console-errors --fail`. The command prints `[]`. The artifacts `commit/hook-error.png` and `commit/hook-error.aria.txt` remain under `test-results/verify/default/`.

## Gotchas

- The commit form folds into `commit-expand-button` only when nothing is staged, no message is typed and the form is not focused. After Ctrl+Enter or Commit and push the form can stay open with an empty message, so assert `expect-value --value ""` instead of always waiting for collapse. Stage a file or click `commit-expand-button` when the form is folded.
- Generate calls the stand-in host in `tests/harness/main.tsx`, not a real Small Model. The default answer is `feat: generated message`; `window.harness.prompts` records requests.
- The baseline repository sets `core.hooksPath` to its local `.git/hooks` folder. The hook script must be executable. Skip hooks resets to unchecked after a successful commit, and the hook stays on disk until removed.
- After a hook failure the message and staged files stay in place and `commit-error` stays visible. The next commit succeeds only after Skip hooks is ticked or the failing hook is removed.
- Amending a pushed commit asks for confirmation because the reworded commit needs a force push. The baseline branch tracks `origin/main`, and Commit and push updates that tracking ref, so the amend after Commit and push triggers the dialog.
- On the baseline repository, plain `git commit` and `git commit --allow-empty` commit the staged `src/app.ts`. Do not use them to create fixture commits there.
- Scripted proof uses the stand-in host. The real OpenChamber permissions and Small Model configuration remain a manual check.
