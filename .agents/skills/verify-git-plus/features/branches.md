# Branches

The branch menu searches local and remote branches, creates a branch, switches branches, renames and deletes branches, and shows how many commits each local branch is behind or ahead of its upstream. A local branch with an upstream can pull that upstream from its actions menu without switching to it.

## Sub-features

- `branches-create` creates a branch from the menu and switches to it.
- `branches-search-switch` searches local and remote branches and switches to the chosen branch.
- `branches-rename` renames a branch from its `⋯` actions menu.
- `branches-delete` deletes a merged branch after confirmation and warns a second time for an unmerged branch.
- `branches-upstream-counts` shows behind and ahead counts beside each local branch with an upstream, and updates that branch without switching.

## How to get to it (user POV)

- Choose the branch button in the header beside the branch name.
- Use New branch in the branch menu, type in its search box to filter branches, choose a branch row to switch, or open a branch's `⋯` menu to rename, delete or update it.

## Driving it with control-git-plus

Preconditions:

- Fresh baseline `launch`, `doctor` passes.
- The baseline repository has `main` tracking `origin/main` and staged or unstaged changes; creating and switching branches carries those changes without conflict.
- The unmerged-delete and upstream-count journeys use dedicated `new-repo` and `new-bare` fixtures as shown.

- **Create a branch.** Open the branch menu and create `topic`. Run `./.agents/skills/verify-git-plus/control-git-plus browser click --testid branch-menu-button`, `./.agents/skills/verify-git-plus/control-git-plus browser click --testid branch-menu-create-button`, `./.agents/skills/verify-git-plus/control-git-plus browser fill --testid create-branch-dialog-field-name --value "topic"`, and `./.agents/skills/verify-git-plus/control-git-plus browser press --testid create-branch-dialog-field-name --key Enter`. `branch-name` reads `topic` and `git -C "$(./.agents/skills/verify-git-plus/control-git-plus repo)" branch --show-current` prints `topic`.
- **Rename the current branch.** Open the branch menu, open `topic`'s actions, choose rename, enter `renamed` and confirm. Run `./.agents/skills/verify-git-plus/control-git-plus browser click --testid branch-menu-button`, `./.agents/skills/verify-git-plus/control-git-plus browser click --testid branch-menu-more-button-topic`, `./.agents/skills/verify-git-plus/control-git-plus browser click --testid branch-menu-rename-button-topic`, `./.agents/skills/verify-git-plus/control-git-plus browser fill --testid rename-branch-dialog-field-to --value "renamed"`, and `./.agents/skills/verify-git-plus/control-git-plus browser click --testid rename-branch-dialog-confirm`. The header `branch-name` reads `renamed`.
- **Search and switch to main.** Open the menu, type `mai` in the search box, move to `main` with ArrowDown and press Enter. Run `./.agents/skills/verify-git-plus/control-git-plus browser click --testid branch-menu-button`, `./.agents/skills/verify-git-plus/control-git-plus browser fill --testid branch-menu-search --role searchbox --value "mai"`, `./.agents/skills/verify-git-plus/control-git-plus browser wait --testid branch-menu-item-main --attached`, `./.agents/skills/verify-git-plus/control-git-plus browser press --testid branch-menu-search --role searchbox --key ArrowDown`, and `./.agents/skills/verify-git-plus/control-git-plus browser press --key Enter`. The header `branch-name` reads `main` and `git branch --show-current` prints `main`.
- **Delete the merged branch.** Open the menu, open `renamed`'s actions, choose delete and confirm. Run `./.agents/skills/verify-git-plus/control-git-plus browser click --testid branch-menu-button`, `./.agents/skills/verify-git-plus/control-git-plus browser click --testid branch-menu-more-button-renamed`, `./.agents/skills/verify-git-plus/control-git-plus browser click --testid branch-menu-delete-button-renamed`, `./.agents/skills/verify-git-plus/control-git-plus browser wait --testid delete-branch-dialog --attached`, and `./.agents/skills/verify-git-plus/control-git-plus browser click --testid delete-branch-dialog-confirm`. `test -z "$(git -C "$(./.agents/skills/verify-git-plus/control-git-plus repo)" branch --list renamed)"` succeeds.
- **Deleting an unmerged branch asks again.** Create a clean fixture with one commit on `side`, return to `main`, open it in the panel and delete `side`:
  ```sh
  C=./.agents/skills/verify-git-plus/control-git-plus
  R=$($C new-repo branch-unmerged)
  printf 'a\n' > "$R/a.txt"
  git -C "$R" add -A
  git -C "$R" commit -qm base
  git -C "$R" switch -qc side
  printf 'side\n' > "$R/side.txt"
  git -C "$R" add side.txt
  git -C "$R" commit -qm "side work"
  git -C "$R" switch -q main
  $C browser open --dir "$R"
  ```
  Then run `./.agents/skills/verify-git-plus/control-git-plus browser click --testid branch-menu-button`, `./.agents/skills/verify-git-plus/control-git-plus browser click --testid branch-menu-more-button-side`, `./.agents/skills/verify-git-plus/control-git-plus browser click --testid branch-menu-delete-button-side`, `./.agents/skills/verify-git-plus/control-git-plus browser click --testid delete-branch-dialog-confirm`. Wait for `./.agents/skills/verify-git-plus/control-git-plus browser wait --testid unmerged-dialog --text "1 commit is on no other branch."`. Capture the dialog with `./.agents/skills/verify-git-plus/control-git-plus browser screenshot --path branches/unmerged-dialog.png` and `./.agents/skills/verify-git-plus/control-git-plus browser aria --path branches/unmerged-dialog.aria.txt`. The branch still exists before confirmation. Choose `./.agents/skills/verify-git-plus/control-git-plus browser click --testid unmerged-dialog-confirm`; `test -z "$(git -C "$R" branch --list side)"` succeeds.
- **Upstream counts and Update without switching.** Create a fixture with `feature` tracking `origin/feature`, one local commit and one remote commit, plus `behind` tracking the same upstream one commit behind; then open it:
  ```sh
  C=./.agents/skills/verify-git-plus/control-git-plus
  R=$($C new-repo branch-sync)
  B=$($C new-bare branch-sync-remote)
  printf 'a\n' > "$R/a.txt"
  git -C "$R" add -A
  git -C "$R" commit -qm base
  git -C "$R" remote add origin "$B"
  git -C "$R" push -q -u origin main
  git -C "$R" switch -qc feature
  printf 'feature\n' > "$R/f.txt"
  git -C "$R" add f.txt
  git -C "$R" commit -qm "feature one"
  git -C "$R" push -q -u origin feature
  printf 'local\n' > "$R/local.txt"
  git -C "$R" add local.txt
  git -C "$R" commit -qm "local feature"
  O=$($C run-dir)/other-feature
  rm -rf "$O"
  git clone -q "$B" "$O"
  git -C "$O" config user.name Verify
  git -C "$O" config user.email verify@example.invalid
  git -C "$O" config commit.gpgsign false
  git -C "$O" switch -q feature
  printf 'remote\n' > "$O/remote.txt"
  git -C "$O" add remote.txt
  git -C "$O" commit -qm "remote feature"
  git -C "$O" push -q origin feature
  git -C "$R" fetch -q origin
  git -C "$R" branch behind feature~1
  git -C "$R" branch --set-upstream-to=origin/feature behind
  git -C "$R" switch -q main
  $C browser open --dir "$R"
  ```
  Open the branch menu with `./.agents/skills/verify-git-plus/control-git-plus browser click --testid branch-menu-button`. `branch-menu-sync-feature` reads `↓1↑1`; `./.agents/skills/verify-git-plus/control-git-plus browser eval --js "document.querySelector('[data-testid=\"branch-menu-sync-feature\"]')?.getAttribute('aria-label')"` returns `1 commit behind origin/feature, 1 commit ahead of origin/feature`. `branch-menu-sync-behind` reads `↓1`. Capture the counts with `./.agents/skills/verify-git-plus/control-git-plus browser screenshot --path branches/upstream-counts.png` and `./.agents/skills/verify-git-plus/control-git-plus browser aria --path branches/upstream-counts.aria.txt`. Open behind's actions with `./.agents/skills/verify-git-plus/control-git-plus browser click --testid branch-menu-more-button-behind` and check `branch-menu-update-button-behind` reads `Update from origin/feature`. Click it and wait until `git -C "$R" rev-parse behind` equals `git -C "$R" rev-parse origin/feature`; `git -C "$R" branch --show-current` remains `main`. `./.agents/skills/verify-git-plus/control-git-plus browser eval --js "window.harness.toasts"` contains `Updated behind to origin/feature (1 commit)`.
- **Proof and runtime check.** Run `./.agents/skills/verify-git-plus/control-git-plus browser console-errors --fail`; it prints `[]`. The artifacts `branches/unmerged-dialog.png`, `branches/unmerged-dialog.aria.txt`, `branches/upstream-counts.png` and `branches/upstream-counts.aria.txt` remain under `test-results/verify/default/`.

## Gotchas

- Branch rows and their actions live in a popup portal. Use `branch-menu-item-<full>` for a row and `branch-menu-<action>-button-<branch>` for entries in the `⋯` popup; remote rows include the remote prefix such as `origin/feature`.
- `branch-menu-search` is a wrapper around a search box; pass `--role searchbox` for `fill` and `press`.
- The menu closes after a switch or a confirmed rename. Reopen `branch-menu-button` before the next action, and assert `branch-name` or Git state rather than expecting the old menu to stay.
- Deleting a branch with commits on no other branch requires two confirmations: `delete-branch-dialog-confirm`, then `unmerged-dialog-confirm`.
- Upstream counts render as `↓N` and `↑N` text; the full wording `N commit behind origin/…` is in the element's `aria-label` and `title`.
- On the baseline repository, avoid shell `git commit` and `git commit --allow-empty` while `src/app.ts` is staged; they commit the staged file. Use the dedicated clean fixtures for commit-based branch journeys.
- Scripted proof uses the stand-in host. The real OpenChamber phone shell and host permissions remain a manual check.
