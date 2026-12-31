# Git+ for OpenChamber

A Git client inside [OpenChamber](https://github.com/openchamber/openchamber). Review what your agent changed, stage parts of it, commit, push, read history and resolve conflicts without leaving the app.

![A file with changes, side by side, next to the list of staged and changed files and the commit form](docs/images/changes.png)

## Requirements

- OpenChamber 2.7.0 or later. The phone app needs 2.7.1 or later for the Git+ workspace tab and page.
- Git 2.30 or later on the computer that runs OpenChamber

Git+ was used and checked by hand on Linux. On macOS and Windows only its Git operations have automated tests, and nobody has checked the screens there yet. Reports are welcome.

## Install

1. In OpenChamber, open Settings, then Extensions, then Add extension.
2. Paste `https://github.com/P4rthPat3l/openchamber-git-plus` and choose Add.
3. Read the permissions and choose Allow and enable.

To update, open the same page and choose Check for updates.

## Start

Choose a project in OpenChamber, then open Git+ in one of two places:

- Git+ under Pages in the left sidebar has the full workspace, with the file list beside the diff. In OpenChamber 2.7.0 it is in the `⋯` menu of that sidebar instead.
- The second branch icon in the bar on the right opens Git+ as a panel beside your chat. The first one is OpenChamber's own Git tab. The number on the Git+ icon is how many files are changed. It appears once the panel has loaded, and opening the panel clears it.
- In the phone app, open the workspace panel and choose the Git+ tab beside OpenChamber's Git tab. The full workspace page is under More in the sessions list. On a phone a diff replaces the list, with a Back button, and a rotated landscape screen shows both when it has room.

Select a file to see its diff. In the side by side view, `«` stages a block and `»` discards it. In a staged file `»` unstages it. To act on single lines, click their numbers, and Shift click to take a range. Write a message and press Ctrl or Cmd plus Enter to commit. The commit form folds into one row while nothing is staged or written.

## What it does

| Area | What you can do |
| --- | --- |
| Changes | Stage, unstage or discard files, blocks and single lines, and undo a discard of a block or lines |
| Diffs | Unified or side by side, with syntax colours, line wrapping and zoom. Blame shows who last changed each line. Side by side has a map of the changes on the scrollbar. Whitespace changes can be hidden, and Ctrl or Cmd plus F finds text. A changed picture shows its old and new version |
| Commit | Fold the form while idle, amend the last commit or skip hooks with checkboxes, commit and push, or generate a message with your Small Model. Commit on a new branch generates a message when the box is empty, commits the staged files there, pushes the branch, returns to the base branch and opens the pull request link the push prints when there is one |
| Sync | Fetch, on request or every 10 minutes, pull, push, publish, and force push after seeing which commits it replaces |
| Branches | Search, create, rename, delete, switch, merge and rebase. Each local branch shows how many commits it is behind and ahead of its upstream, and Update in its `⋯` menu pulls it without switching. The Compare tab shows everything your branch changes against another one |
| Worktrees | Switch between a repository's existing worktrees, open a repository's other worktrees from a folder holding several repositories, and delete a non-main worktree after a confirmation that names its folder and uncommitted files. The branch menu says which worktree holds a branch |
| Stashes | Stash everything or one file, then apply it and keep or delete the stash |
| History | Search and filter commits, follow one file through its renames, compare a merge with either parent, cherry-pick, revert and reset. List a branch's commits since its base, squash them into one commit, squash one commit into the older one or several selected ones together, and reword, squash, drop and reorder commits including pushed ones with Undo. Force push after an edit from the banner |
| Conflicts | Choose current, incoming, both or typed text for each conflict, or one side for the whole file. Keep or delete a file, ask an agent, then finish or abort |

A folder that holds several repositories shows them all in one list.

![A commit with its message and files under the history, and its diff beside them](docs/images/history.png)

![A merge stopped on two conflicts, each with both sides, the result between them and the buttons to choose](docs/images/conflict.png)

## Permissions

OpenChamber asks you to allow these before Git+ runs.

| Permission | What Git+ uses it for |
| --- | --- |
| Run a local service: `git`, `ssh` | The Git+ screen cannot run Git itself, so a small helper program on your computer does. `ssh` is for remotes that use SSH keys. OpenChamber does not limit what an extension's service can do, so it can do anything your user account can. |
| Access projects and sessions | Shows the repository of the project you have open, and warns you before you discard changes while an agent is working in that folder. |
| Send messages in your sessions | The Ask agent button, on a merge conflict or a failed commit hook. It sends the repository's folder with the names of the conflicted files and both branches, or with the hook's output, to your open chat. Nothing is sent until you confirm. |
| Start sessions and send messages | The same Ask agent button, when you choose a new chat instead of the open one. |
| Use your Small Model | The Generate button, which writes a commit message. It sends the names and changes of your staged files to the Small Model you set in OpenChamber. If that model runs in the cloud, they leave your computer. |

The last three are used only when you choose Ask agent or Generate.

The helper program also runs two system tools. One finds your SSH agent, the program that remembers your unlocked SSH keys, so that push and pull can use them. On Windows, `taskkill` stops a Git command, for example when you cancel it.

Git+ has no analytics and no server of its own. It contacts a remote only when you choose an action such as fetch, pull or push, or every 10 minutes while you have ticked Fetch every 10 minutes in the header menu. That tick is off at first. OpenChamber's data folder holds what it remembers: your layout choices, unfinished commit messages, the last discarded block or lines with their file, and where the branch was before you edited commits, so Undo works.

## Sign-in and SSH keys

Git+ uses the credentials Git already has and never asks for a password. If a push works in your terminal without a prompt, it should work here too, unless it depends on variables you set in your shell, such as `HTTPS_PROXY`. Put those settings in your Git config instead. When sign-in fails, Git+ shows the command to run once in a terminal.

An SSH key with a passphrase has to be in your SSH agent first. Run `ssh-add` once after you sign in to your computer.

On Windows, tell Git to use the SSH that comes with Windows, because Git's own copy cannot reach the Windows agent. In PowerShell as administrator:

```powershell
Set-Service ssh-agent -StartupType Automatic
Start-Service ssh-agent
```

Then in a normal PowerShell window:

```powershell
ssh-add
git config --global core.sshCommand C:/Windows/System32/OpenSSH/ssh.exe
```

## Limits

- A conflicted file over 5,000 lines cannot be settled conflict by conflict. Take one side, or edit the file and choose Mark resolved.
- Commits can be edited only while they are on no remote branch, up to 100 at a time and not across a merge. Only the last commit can take in more changes, with Amend last commit. There is no splitting of a commit, tag management or Git LFS support.
- Amend last commit is not offered when the open folder holds several repositories. Commit on a new branch is offered only for one repository.
- Git+ deletes a non-main worktree after confirmation, but not the worktree holding the open chat; use OpenChamber for that. It does not create worktrees; use OpenChamber or Git for that.
- Git+ does not create pull requests. Commit on a new branch opens the link the remote printed when the push included one.
- On a touch screen several files or commits cannot be selected together.
- Git+ is in English only.
- If a program outside Git+ is using the repository, an action can fail with a message about `index.lock`. Try it again when that program is done.

## Development

You need [Bun](https://bun.sh) 1.4.4 and Node.js 22.

```sh
bun install
bun run build
bun run typecheck
bun run lint
bun run knip
bun run test
bunx playwright install chromium
bun run test:ui
```

OpenChamber does not build extensions, so commit `panel/main.js` and `service/main.js` together with the source. To try your copy, add its folder in Settings, then Extensions.

## License

[MIT](LICENSE). The icons in the interface are from [Remix Icon](https://remixicon.com) under the Remix Icon License, and the file icons are from Material Icon Theme under MIT. [Third-party notices](THIRD-PARTY-NOTICES.txt) lists everything the built files contain.
