# Changelog

## 1.3.1

- A rejected push lists the commits a force push would replace in the same dialog, so Force push runs after one confirmation.

## 1.3.0

- Diff text and Blame zoom with Ctrl or Cmd plus the wheel over the diff, or with minus, percentage and plus buttons in the diff header. Only the diff body scales, and the level is kept.
- The branch menu shows incoming and outgoing commit counts for each local branch against its remote upstream, and Update in its actions still pulls the branch without switching.
- Worktrees have a labelled selector that marks the main worktree, names duplicates clearly, translates its detached label, keeps the open view when switching, and keeps commit drafts per repository root. A chosen worktree ends when the chat folder changes.
- The worktree selector is disabled while an action runs. A worktree that fails to load offers a way back to the chat folder, broken worktrees are left out, and a folder holding several repositories offers each repository's other worktrees.
- A non-main worktree can be deleted from the Worktree selector after a confirmation that names its folder and any uncommitted files. Branches stay, and the main worktree and the worktree holding the open chat are not offered for deletion.
- A remote branch whose local copy is checked out in another worktree says where it is.
- Linked worktrees share one write lock, job state, and background fetch cooldown and pause.

## 1.2.0

- Git+ works in the OpenChamber phone app from 2.7.1. Its panel appears as a workspace tab and its page opens from More in the sessions list.
- On a phone and other touch screens, rows stay 44 CSS px and controls 36 CSS px even in the phone app's 16 px text root, fields use 16 px text so typing does not zoom the page, and menus and dialogs fit narrow frames. A long press opens a row's menu, and the layout follows rotation and short screens.
- History and Compare pickers open as a bottom sheet on touch screens, with search when the list is searchable. The keyboard no longer closes the list as it opens.
- Commit on a new branch is in the arrow beside Commit. It uses the message in the box, or generates one with your Small Model when it is empty, creates `type/short-description` from the commit title, commits the staged files, pushes the branch, and returns to the base branch.
- Its toast names the branch and opens the pull request or merge request link the push output contained. It never creates a pull request itself.
- A failed commit or cancelled commit removes the empty branch and keeps the staged changes. A failed push keeps the commit on the new branch and still returns to the base branch, with the command to copy when sign-in failed.

## 1.1.0

- Changes stand on top and Staged changes below, each with its own scroll. Drag the divider to size them.
- `+` and `−` always show on headings. With several files selected, the heading has one button that stages or unstages them.
- With several repositories, choose Group by staging or Group by repository in the header menu.
- A file name has the colour of its status, readable in the light theme too. A long folder keeps its last part.
- The header shows Pull and Push counts only when there is something to sync, and a running job shows in their place.
- Amend last commit and Skip hooks are checkboxes above the message. Commit and push is in the arrow beside Commit.
- The diff header has Stage or Unstage. Column titles say Last commit, Staged version and Your file, with Git's names beside them.
- History is headed Today, Yesterday, Last 7 days and months. Commit actions are behind `⋯`, and Reset explains its three choices.
- The Branch tab is now called Compare.
- A list with nothing changed offers only what is left to sync.
- Repository rows no longer show a stash count. The Stashes tab shows it for the picked repository.
- Stash actions read Apply and keep stash, Apply and delete stash and Delete stash, and you can stash from an empty Stashes tab.
- Picking a remote branch that you already have locally switches to your local branch.
- A file with one conflict no longer repeats its choices above it, and Apply is called Save and stage.
- Typing right after you tick Amend last commit can no longer be replaced by the last commit's message.
- The rail badge count comes back after the panel opens when an edit leaves the number of changed files the same.
- History lists a branch's commits since its base and can squash them into one commit with an editable message. The squash dialog lists every commit it includes, and the list marks the oldest commit since the base.
- Edit commits accepts commits already on a remote branch, warns before rewriting them, and the Commits edited banner offers Force push after previewing the replaced commits.
- A commit's menu has Squash into older commit, which squashes it into the one before it.
- Select several commits in History with Ctrl or Cmd click or Shift click and squash them into one.
- The oldest commit in Edit commits can no longer be set to Squash into older, and says to start from an older commit.
- Squash is no longer translated as the vegetable or as crushing.
- Compare and This branch since base start from the branch yours was made from, when Git still has a record of it.
- A base you choose is kept for that branch only. Choices made before this are not carried over.

## 1.0.0

First release. It needs OpenChamber 2.7.0 and Git 2.30, or later versions.

- Review changes in unified or side by side diffs, and stage, unstage or discard files, blocks and single lines.
- Hide whitespace changes in a diff, and find text in it with Ctrl or Cmd plus F.
- See the old and new version of a changed picture.
- Commit, and tick Amend last commit to fill in and edit the last commit's message. A message typed before comes back afterwards.
- Tick Skip hooks to commit, amend or commit and push without the commit hooks. It unticks after the commit.
- Generate a message with your Small Model. When the staged diffs are too long for one request, it reads the files that matter.
- Fold the commit form into one row while nothing is staged or written, and open or collapse it when asked.
- Fetch, pull, push, publish and force push.
- Fetch every 10 minutes in the background. It is off until you tick it in the header menu.
- Create, switch, rename, delete, merge and rebase branches.
- See everything a branch changes against another branch in the Branch tab.
- Keep work in stashes.
- Search the history, and cherry-pick, revert or reset commits.
- Follow one file through its history and renames, and see who last changed each line.
- Reword, squash, drop and reorder commits that are not pushed, with Undo. Uncommitted work waits in Stashes meanwhile and comes back afterwards.
- Resolve the conflicts of a merge, rebase, cherry-pick, revert or stash pop, or send them to an agent. Settle each conflict on its own with current, incoming, both or typed text.
- Work with several repositories in one folder. Pick the one the views apply to, and see its Publish, sync and stash state on its row.
- See the number of changed files on the rail icon.
