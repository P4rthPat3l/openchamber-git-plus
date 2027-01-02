# Sync

The Sync controls in the header fetch incoming commits, pull them, push outgoing commits, publish a branch without an upstream, push to a chosen remote branch, and recover from a rejected push with Pull and push or a listed Force push. Git+ never asks for a password and never retries a push or pull.

## Sub-features

- `sync-fetch-pull` fetches all remotes from the header menu, shows the incoming count and pulls it.
- `sync-push` shows the outgoing count and pushes to the tracking upstream.
- `sync-publish` publishes a new branch without an upstream to the only remote.
- `sync-push-to` pushes the current commit to a chosen remote and branch.
- `sync-rejected-force` handles a rejected push by listing the replaced commits before a leased force push.

## How to get to it (user POV)

- The header beside the branch name shows Fetch, Publish, or Pull and Push counts.
- The header `⋯` menu has Fetch all remotes, Pull with rebase, Push to… and other actions.
- Publish appears on a branch with no upstream. A rejected push opens a dialog offering Pull and push or Force push.

## Driving it with control-git-plus

Preconditions:

- Fresh baseline `launch`, `doctor` passes.
- Use a dedicated `new-repo` and `new-bare` fixture so the baseline staged file does not interfere with Git commits. Run this setup block once:
  ```sh
  C=./.agents/skills/verify-git-plus/control-git-plus
  R=$($C new-repo sync-repo)
  B=$($C new-bare sync-remote)
  printf 'a\n' > "$R/a.txt"
  git -C "$R" add -A
  git -C "$R" commit -qm base
  git -C "$R" remote add origin "$B"
  git -C "$R" push -q -u origin main
  O=$($C run-dir)/sync-other
  rm -rf "$O"
  git clone -q "$B" "$O"
  git -C "$O" config user.name Verify
  git -C "$O" config user.email verify@example.invalid
  git -C "$O" config commit.gpgsign false
  printf 'from remote\n' > "$O/remote.txt"
  git -C "$O" add remote.txt
  git -C "$O" commit -qm "change remote.txt"
  git -C "$O" push -q origin main
  ```

- **Open the sync fixture.** Open the dedicated repository and check the header. Run `./.agents/skills/verify-git-plus/control-git-plus browser open --dir "$(./.agents/skills/verify-git-plus/control-git-plus run-dir)/repos/sync-repo"`, then `./.agents/skills/verify-git-plus/control-git-plus browser wait --testid sync-fetch-button`. The branch is level with `origin/main` and the header shows Fetch.
- **Fetch all remotes and pull.** Open the header menu, choose Fetch all remotes, wait for the incoming count and pull. Run `./.agents/skills/verify-git-plus/control-git-plus browser click --testid header-menu`, `./.agents/skills/verify-git-plus/control-git-plus browser click --role menuitem --name "Fetch all remotes"`, `./.agents/skills/verify-git-plus/control-git-plus browser wait --testid sync-pull-button --text "1" --exact`, then `./.agents/skills/verify-git-plus/control-git-plus browser click --testid sync-pull-button`. Wait for `sync-pull-button` to be gone and `sync-fetch-button` to return. Then set `R="$(./.agents/skills/verify-git-plus/control-git-plus run-dir)/repos/sync-repo"` and check `test -f "$R/remote.txt"` and `test "$(git -C "$R" log -1 --format=%s)" = "change remote.txt"`.
- **Push an outgoing commit.** Create a local commit, wait for the push count, then push. Run `R="$(./.agents/skills/verify-git-plus/control-git-plus run-dir)/repos/sync-repo"`, `printf 'local\n' > "$R/local.txt"`, `git -C "$R" add local.txt`, `git -C "$R" commit -qm "local change"`. Wait for `./.agents/skills/verify-git-plus/control-git-plus browser wait --testid sync-push-button --text "1" --exact`, click `sync-push-button`, and wait for it to be gone. `test "$(git -C "$(./.agents/skills/verify-git-plus/control-git-plus remote)" log -1 --format=%s main)" = "local change"` succeeds.
- **Publish a new branch.** Create `publish-me` in the fixture (it has no upstream), wait for Publish, click it and check the new upstream and remote branch. Run `R="$(./.agents/skills/verify-git-plus/control-git-plus run-dir)/repos/sync-repo"`, `git -C "$R" switch -qc publish-me`, `./.agents/skills/verify-git-plus/control-git-plus browser wait --testid sync-publish-button`, `./.agents/skills/verify-git-plus/control-git-plus browser click --testid sync-publish-button`. Wait for `sync-publish-button` to be gone, then `test "$(git -C "$R" rev-parse --abbrev-ref '@{u}')" = "origin/publish-me"` and `test "$(git -C "$(./.agents/skills/verify-git-plus/control-git-plus remote)" rev-parse refs/heads/publish-me)" = "$(git -C "$R" rev-parse HEAD)"`.
- **Push to a chosen remote branch.** Switch the fixture back to `main`, open the header menu, choose Push to…, enter `review/one`, confirm, and check the remote branch. Run `git -C "$R" switch -q main`, wait for `branch-name` text `main`, `./.agents/skills/verify-git-plus/control-git-plus browser click --testid header-menu`, `./.agents/skills/verify-git-plus/control-git-plus browser click --role menuitem --name "Push to…"`, `./.agents/skills/verify-git-plus/control-git-plus browser fill --testid push-to-dialog-field-target --value "review/one"`, `./.agents/skills/verify-git-plus/control-git-plus browser click --testid push-to-dialog-confirm`, and wait for `push-to-dialog` to be gone. `test "$(git -C "$(./.agents/skills/verify-git-plus/control-git-plus remote)" rev-parse refs/heads/review/one)" = "$(git -C "$R" rev-parse HEAD)"` succeeds.
- **Rejected push and Force push.** Create a remote commit that the fixture does not have and a local commit on the same branch:
  ```sh
  C=./.agents/skills/verify-git-plus/control-git-plus
  R=$($C run-dir)/repos/sync-repo
  B=$($C remote)
  O2=$($C run-dir)/sync-other2
  rm -rf "$O2"
  git clone -q "$B" "$O2"
  git -C "$O2" config user.name Verify
  git -C "$O2" config user.email verify@example.invalid
  git -C "$O2" config commit.gpgsign false
  printf 'theirs\n' > "$O2/theirs.txt"
  git -C "$O2" add theirs.txt
  git -C "$O2" commit -qm "change theirs.txt"
  git -C "$O2" push -q origin main
  printf 'ours\n' > "$R/ours.txt"
  git -C "$R" add ours.txt
  git -C "$R" commit -qm "local ours"
  ```
  Wait for `sync-push-button` with text `1`, click it, and wait for `rejected-dialog` containing `origin/main has commits that you do not have.`. Choose Force push with `./.agents/skills/verify-git-plus/control-git-plus browser click --testid rejected-dialog-other`. Wait for `force-dialog` containing `This removes 1 commit from origin/main.` and `dialog-commits` containing `change theirs.txt`. Capture proof with `./.agents/skills/verify-git-plus/control-git-plus browser screenshot --path sync/force-dialog.png` and `./.agents/skills/verify-git-plus/control-git-plus browser aria --path sync/force-dialog.aria.txt`. Confirm with `./.agents/skills/verify-git-plus/control-git-plus browser click --testid force-dialog-confirm`, wait for `force-dialog` to be gone, and check `test "$(git -C "$B" rev-parse refs/heads/main)" = "$(git -C "$R" rev-parse HEAD)"`.
- **Proof and runtime check.** Run `./.agents/skills/verify-git-plus/control-git-plus browser console-errors --fail`. The command prints `[]`. The artifacts `sync/force-dialog.png` and `sync/force-dialog.aria.txt` remain under `test-results/verify/default/`.

## Gotchas

- The baseline repository has a staged `src/app.ts`. Do not create commits there with plain `git commit` or `git commit --allow-empty`; both include the staged file. Use the clean `new-repo` fixture or stage and commit through the UI.
- Header Pull and Push buttons appear only when counts are known from the last fetch. Fetch all remotes from the header menu to update incoming counts; normal pushes update the local remote-tracking ref.
- `header-menu` is a wrapper around the menu trigger button. `browser click --testid header-menu` clicks its single interactive control; use `--role menuitem --name ...` for the menu entries.
- Publish is offered only on a branch with no upstream. `push-to…` creates or updates the named remote branch without changing the current branch's upstream.
- The rejected push dialog has two outcomes. Continue with `rejected-dialog-other` for Force push, then read the `force-dialog` replaced-commit list before confirming. Cancelling leaves the remote untouched.
- Remote clones need their own `user.name`, `user.email` and `commit.gpgsign` settings; the setup blocks set them.
- The harness uses local bare remotes, not SSH or HTTPS. Sign-in failure, credential prompts and real network remotes are outside this scripted fixture.
- Scripted proof uses the stand-in host. The real OpenChamber frame and permission prompts remain a manual check.
