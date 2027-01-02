# Changes and diffs

The Changes tab lists staged and unstaged files, shows real diffs in unified or side-by-side view, and lets a user stage, unstage or discard files after confirmation. It is the default view of the Git+ panel and page.

## Sub-features

- `changes-list` lists Staged changes and Changes groups with counts and file statuses.
- `changes-diff-unified` opens a file's unified diff with the changed line visible.
- `changes-diff-split` shows side by side with column titles and highlighted changed words on a wide frame.
- `changes-stage-file` stages and unstages a file from its row.
- `changes-discard-confirm` asks before discarding a file and deletes an untracked file on confirm.
- `changes-filter` filters both lists, counts matches and clears with Escape.

## How to get to it (user POV)

- Open Git+ for the current folder: the Changes tab is the default view.
- Click a file row to open its diff beside the list on a wide frame or over the list on a narrow frame.
- Use the diff header's side-by-side button, the row actions that appear on hover or focus, and the header filter button.

## Driving it with control-git-plus

Preconditions:

- The repository is at the baseline state from a fresh `launch`, and `doctor` reports `doctor: all checks passed`.
- Viewport is the default 1280x800 so the list and diff sit side by side.

- **Open the baseline.** Open the baseline repository and check both group counts. Run `./.agents/skills/verify-git-plus/control-git-plus browser open`, then `./.agents/skills/verify-git-plus/control-git-plus browser wait --testid changes-group-toggle-staged --text "1"`, then `./.agents/skills/verify-git-plus/control-git-plus browser wait --testid changes-group-toggle-unstaged --text "3"`. Rows `changes-file-row-staged-src/app.ts`, `changes-file-row-unstaged-src/app.ts`, `changes-file-row-unstaged-src/util.ts` and `changes-file-row-unstaged-notes.txt` are visible. `git -C "$(./.agents/skills/verify-git-plus/control-git-plus repo)" status --porcelain` prints `MM src/app.ts`, ` M src/util.ts` and `?? notes.txt`.
- **Open unified diff.** Click the changed `src/app.ts` row. Run `./.agents/skills/verify-git-plus/control-git-plus browser click --testid changes-file-row-unstaged-src/app.ts`, then `./.agents/skills/verify-git-plus/control-git-plus browser wait --testid diff-view-unified --text "value2 = 200;"`. The diff pane shows the changed working-tree line.
- **Switch to side by side.** Choose the side-by-side control in the diff header. Run `./.agents/skills/verify-git-plus/control-git-plus browser click --testid diff-split-button`, then `./.agents/skills/verify-git-plus/control-git-plus browser wait --testid diff-view-split --text "value20 = 20;"`. `diff-split-left-title` reads `Staged version` and `diff-split-right-title` reads `Your file`. `./.agents/skills/verify-git-plus/control-git-plus browser eval --js "[...document.querySelectorAll('[data-testid=\"diff-view-split\"] mark')].map((node) => node.textContent)"` returns `["2", "200"]`.
- **Stage a file.** Hover the `src/util.ts` row to reveal its actions, then choose its stage button. Run `./.agents/skills/verify-git-plus/control-git-plus browser hover --testid changes-file-row-unstaged-src/util.ts` and `./.agents/skills/verify-git-plus/control-git-plus browser click --testid changes-file-stage-button-src/util.ts`. Wait for `changes-file-row-staged-src/util.ts` to appear and `changes-file-row-unstaged-src/util.ts` to be gone. `git -C "$(./.agents/skills/verify-git-plus/control-git-plus repo)" diff --cached --name-only` prints both `src/app.ts` and `src/util.ts`.
- **Unstage the file.** Hover the staged row and choose its unstage button. Run `./.agents/skills/verify-git-plus/control-git-plus browser hover --testid changes-file-row-staged-src/util.ts` and `./.agents/skills/verify-git-plus/control-git-plus browser click --testid changes-file-unstage-button-src/util.ts`. The row returns to Changes and `git diff --cached --name-only` prints only `src/app.ts`.
- **Discard with confirmation.** Hover the untracked `notes.txt` row, choose discard, cancel first, then confirm. Run `./.agents/skills/verify-git-plus/control-git-plus browser hover --testid changes-file-row-unstaged-notes.txt`, then `./.agents/skills/verify-git-plus/control-git-plus browser click --testid changes-file-discard-button-notes.txt`. Wait for `discard-dialog` containing `notes.txt will be deleted from disk.`, then `./.agents/skills/verify-git-plus/control-git-plus browser click --testid discard-dialog-cancel`. The file still exists on disk. Repeat the hover, discard click and dialog wait, then `./.agents/skills/verify-git-plus/control-git-plus browser click --testid discard-dialog-confirm`. The row disappears and `test ! -e "$(./.agents/skills/verify-git-plus/control-git-plus repo)/notes.txt"` succeeds.
- **Filter both lists.** Open the filter, type a query, then clear it. Run `./.agents/skills/verify-git-plus/control-git-plus browser click --testid changes-filter-button`, then `./.agents/skills/verify-git-plus/control-git-plus browser fill --testid changes-filter --role searchbox --value "util"`. `changes-match-count` reads `1 file matches`, the util row remains and the unstaged app row is gone. Run `./.agents/skills/verify-git-plus/control-git-plus browser press --testid changes-filter --role searchbox --key Escape`; both lists return.
- **Proof.** Capture the list and open diff, check for runtime errors, then keep the artifacts. Run `./.agents/skills/verify-git-plus/control-git-plus browser aria --path changes/list.aria.txt`, `./.agents/skills/verify-git-plus/control-git-plus browser screenshot --path changes/list.png`, and `./.agents/skills/verify-git-plus/control-git-plus browser console-errors --fail`. Both files exist under `test-results/verify/default/changes/` and console errors are `[]`.

## Gotchas

- The diff title and file rows render the file name before the folder in the DOM (for example `app.tssrc`), while CSS displays the path. Match rows by their full `data-testid` such as `changes-file-row-unstaged-src/app.ts` instead of asserting the title text.
- Row stage, unstage and discard buttons show on hover or focus. Hover the row before clicking them on a fine pointer.
- The side-by-side control exists only when the diff has room. Keep the default 1280x800 viewport; below 600 px the diff always uses unified.
- `changes-filter` is a wrapper around the search box. Pass `--role searchbox` to `fill` and `press`.
- Discarding `notes.txt` deletes it from disk. The recipe mutates the baseline, so relaunch before running another feature against a fresh baseline.
- Killing or navigating away during a pending action can leave the repository index locked until Git finishes; wait for the action's UI state before cleanup.
- Scripted proof uses the stand-in host. The real OpenChamber frame and sandbox behavior remain a manual check.
