# Compare with base

The Compare tab shows every file that differs between the point where the branch left its base and the files on disk, including committed, staged, unstaged and new files. The base starts from Git's record of the branch parent or the default branch, can be chosen from a menu, and is kept per branch of a repository. Its diffs are read-only.

## Sub-features

- `compare-list` lists each file changed by the branch against its base with commit count and file count.
- `compare-readonly` opens a read-only diff with no stage, discard or block controls.
- `compare-base-select` changes the base branch, updates the counts and file list, and keeps the choice per branch and repository.
- `compare-empty` shows dedicated states when there are no commits, no base, unrelated history or no differences.

## How to get to it (user POV)

- Open the Compare tab among the repository views: Changes, History, Stashes and Compare. The Compare tab's internal view id is `branch`.
- Choose a file row to open its read-only diff beside the list.
- Choose the base control in the Compare header to pick another local or remote branch.

## Driving it with control-git-plus

Preconditions:

- Fresh baseline `launch`, `doctor` passes.
- Build the comparison fixture with one committed, one staged, one unstaged and one new file on `feature`, while `main` has moved on. Run this setup block once:
  ```sh
  C=./.agents/skills/verify-git-plus/control-git-plus
  R=$($C new-repo compare-branch)
  printf 's\n' > "$R/staged.txt"
  printf 'u\n' > "$R/unstaged.txt"
  printf 'g\n' > "$R/gone.txt"
  git -C "$R" add -A
  git -C "$R" commit -qm base
  git -C "$R" switch -qc feature
  printf 'one\ntwo\n' > "$R/committed.txt"
  git -C "$R" add committed.txt
  git -C "$R" commit -qm "feature work"
  git -C "$R" switch -q main
  printf 'm\n' > "$R/main-only.txt"
  git -C "$R" add main-only.txt
  git -C "$R" commit -qm "main moves on"
  git -C "$R" switch -q feature
  printf 'staged change\n' > "$R/staged.txt"
  git -C "$R" add staged.txt
  printf 'unstaged change\n' > "$R/unstaged.txt"
  printf 'brand new\n' > "$R/new.txt"
  rm "$R/gone.txt"
  ```

- **List everything the branch changed.** Open the fixture and choose Compare. Run `./.agents/skills/verify-git-plus/control-git-plus browser open --dir "$(./.agents/skills/verify-git-plus/control-git-plus run-dir)/repos/compare-branch"` and `./.agents/skills/verify-git-plus/control-git-plus browser click --testid view-tab-branch`. Wait for `compare-summary` containing `1 commit · 5 files`, and `compare-base-select` containing `main`. `./.agents/skills/verify-git-plus/control-git-plus browser eval --js "[...document.querySelectorAll('[data-testid=\"compare-files\"] .path-name')].map((node) => node.textContent)"` returns `["committed.txt", "gone.txt", "new.txt", "staged.txt", "unstaged.txt"]`.
- **Open a read-only diff.** Click the unstaged row. Run `./.agents/skills/verify-git-plus/control-git-plus browser click --testid compare-file-row-unstaged.txt`, then `./.agents/skills/verify-git-plus/control-git-plus browser wait --testid diff-view-unified --text "unstaged change"`. Stage, discard and block controls are absent: `./.agents/skills/verify-git-plus/control-git-plus browser wait --testid diff-stage-button --gone`, `./.agents/skills/verify-git-plus/control-git-plus browser wait --testid diff-discard-button --gone`, and `./.agents/skills/verify-git-plus/control-git-plus browser eval --js "document.querySelectorAll('[data-testid^=\"diff-block-\"]').length"` prints `0`. Capture proof with `./.agents/skills/verify-git-plus/control-git-plus browser screenshot --path compare/compare.png` and `./.agents/skills/verify-git-plus/control-git-plus browser aria --path compare/compare.aria.txt`.
- **Change the base and keep the choice.** Open the base menu, choose `feature`, check the counts, switch to Changes and back. Run `./.agents/skills/verify-git-plus/control-git-plus browser click --testid compare-base-select --role button`, `./.agents/skills/verify-git-plus/control-git-plus browser click --role option --name feature --exact`, then wait for `compare-base-select` containing `feature` and `compare-summary` containing `0 commits · 4 files`. Run `./.agents/skills/verify-git-plus/control-git-plus browser click --testid view-tab-changes` and `./.agents/skills/verify-git-plus/control-git-plus browser click --testid view-tab-branch`; `compare-base-select` still contains `feature` and `compare-summary` still starts with `0 commits`.
- **Empty states.** Check a repository with no commits and a repository with one commit and no base:
  ```sh
  C=./.agents/skills/verify-git-plus/control-git-plus
  E=$($C new-repo compare-empty)
  $C browser open --dir "$E"
  $C browser click --testid view-tab-branch
  $C browser wait --testid compare-no-commits
  N=$($C new-repo compare-nobase)
  printf 'a\n' > "$N/a.txt"
  git -C "$N" add -A
  git -C "$N" commit -qm base
  $C browser open --dir "$N"
  $C browser click --testid view-tab-branch
  $C browser wait --testid compare-no-base
  ```
  Both empty states appear with their own message.
- **Proof and runtime check.** Run `./.agents/skills/verify-git-plus/control-git-plus browser console-errors --fail`; it prints `[]`. The artifacts `compare/compare.png` and `compare/compare.aria.txt` remain under `test-results/verify/default/`.

## Gotchas

- The Compare tab's internal view id is `branch`: click `view-tab-branch`, not `view-tab-compare`. Its visible label is Compare.
- The base defaults to the branch parent recorded by Git, else the default branch, preferring `origin`'s copy. The fixture creates `feature` from `main`, so the initial base is `main`. On a repository with one commit and no other branch or upstream, the Compare tab shows `compare-no-base`.
- `compare-base-select` is a wrapper around the SDK select trigger. Use `--testid compare-base-select --role button` to open it, then `--role option --name <branch> --exact` to choose.
- Compare diffs are read-only. Stage and discard actions live in Changes; do not expect `diff-stage-button`, `diff-discard-button` or `diff-block-*` controls here.
- Compare lists committed, staged, unstaged and new files while ignoring ignored files. A selected base that was deleted shows `compare-error` and can be replaced from the menu.
- Scripted proof uses the stand-in host. The real OpenChamber frame, phone layout and host permissions remain a manual check.
