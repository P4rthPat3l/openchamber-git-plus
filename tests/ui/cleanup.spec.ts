import type { Page } from '@playwright/test';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, repository, setAuthor, temporaryFolder, write } from '../service/harness.ts';
import { commitFile, expect, head, open, press, test, withRemote } from './fixtures.ts';

const short = (repo: string, ref = 'HEAD') => head(repo, ref).slice(0, 7);
const subjects = (repo: string) => git(repo, 'log', '--format=%s').trim().split('\n');
const status = (repo: string) => git(repo, 'status', '--porcelain', '-uall').trimEnd();
const row = (page: Page, oid: string) => page.getByTestId(`edit-commits-row-${oid}`);
const action = (page: Page, oid: string) => page.getByTestId(`edit-commits-action-${oid}`);
const message = (page: Page, oid: string) => page.getByTestId(`edit-commits-message-${oid}`);
const summary = (page: Page) => page.getByTestId('edit-commits-summary');
const applyButton = (page: Page) => page.getByTestId('edit-commits-apply-button').getByRole('button');
const rowSubjects = (page: Page) => page.locator('.edit-row-subject').allTextContents();
const isNarrow = (page: Page) => (page.viewportSize()?.width ?? 0) < 600;

/** `main` with `base` and one commit for each name, which adds a file of that name. */
function branch(...names: string[]): string {
  const repo = repository({ 'base.txt': 'base\n' });
  setAuthor(repo);
  for (const name of names) commitFile(repo, `${name}.txt`, `${name}\n`, name);
  return repo;
}

async function openEditor(page: Page, from: string) {
  await page.getByTestId(`history-commit-row-${from}`).click({ button: 'right' });
  await page.getByTestId('history-menu-edit-button').click();
}

async function start(page: Page, repo: string, ref: string, query = '') {
  await open(page, repo, query);
  await page.getByTestId('view-tab-history').click();
  await openEditor(page, short(repo, ref));
  await expect(page.getByTestId('edit-commits').locator('li').first()).toBeVisible();
}

const confirm = async (page: Page) => {
  await applyButton(page).click();
  await press(page, 'edit-commits-dialog-confirm');
};

test('rewords, squashes, drops and reorders, asks once, and Undo puts it back', async ({ page }) => {
  const repo = branch('a', 'b', 'c', 'd', 'e');
  const before = head(repo);
  const [a, b, c, d, e] = ['HEAD~4', 'HEAD~3', 'HEAD~2', 'HEAD~1', 'HEAD'].map((ref) => short(repo, ref)) as [string, string, string, string, string];
  await start(page, repo, 'HEAD~4');

  expect(await rowSubjects(page)).toEqual(['e', 'd', 'c', 'b', 'a']);
  await expect(applyButton(page)).toBeDisabled();
  await expect(action(page, e)).toBeFocused();
  await action(page, a).selectOption('reword');
  await message(page, a).fill('A, reworded\n\n# kept');
  await action(page, b).selectOption('squash');
  await expect(message(page, b)).toHaveValue('A, reworded\n\n# kept');
  await action(page, c).selectOption('squash');
  // The field moves to the newest of the squash. Typed text stays as it is.
  await expect(message(page, c)).toHaveValue('A, reworded\n\n# kept');
  await expect(message(page, b)).toHaveCount(0);
  await message(page, c).fill('A B C');
  await action(page, d).selectOption('drop');
  await expect(row(page, d)).toHaveAttribute('data-action', 'drop');
  await page.getByTestId(`edit-commits-up-button-${c}`).click();
  await expect(summary(page)).toHaveText('5 commits become 2');

  await applyButton(page).click();
  const dialog = page.getByTestId('edit-commits-dialog');
  await expect(dialog).toContainText('5 commits become 2.');
  await expect(dialog).toContainText('1 commit is dropped with its changes.');
  await expect(dialog).toContainText(`${d} d`);
  await press(page, 'edit-commits-dialog-confirm');

  await expect(page.getByTestId('edit-commits')).toHaveCount(0);
  await expect.poll(() => subjects(repo)).toEqual(['e', 'A B C', 'base']);
  await expect(page.getByTestId('edited-banner')).toContainText(`Undo puts the branch back at ${before.slice(0, 7)}.`);
  await expect(page.getByTestId(`history-commit-row-${short(repo)}`)).toBeVisible();
  await page.getByTestId('edited-undo-button').click();
  await expect.poll(() => head(repo)).toBe(before);
  await expect(page.getByTestId('edited-banner')).toHaveCount(0);
});

test('moves rows with Alt and an arrow key, and Reset changes puts the list back', async ({ page }) => {
  const repo = branch('a', 'b', 'c');
  const [a, c] = [short(repo, 'HEAD~2'), short(repo)];
  await start(page, repo, 'HEAD~2');

  await action(page, a).focus();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(action(page, a)).toBeFocused();
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(() => rowSubjects(page)).toEqual(['a', 'c', 'b']);
  await expect(action(page, a)).toHaveValue('keep');
  await page.getByTestId(`edit-commits-down-button-${c}`).press('Enter');
  await expect.poll(() => rowSubjects(page)).toEqual(['a', 'b', 'c']);
  // It reached the end, where the button for that way is off.
  await expect(action(page, c)).toBeFocused();

  await press(page, 'edit-commits-reset-button');
  expect(await rowSubjects(page)).toEqual(['c', 'b', 'a']);
  await expect(applyButton(page)).toBeDisabled();
});

test('says why Apply waits: nothing left, a squash with nothing older, an empty message', async ({ page }) => {
  const repo = branch('a', 'b');
  const [a, b] = [short(repo, 'HEAD~1'), short(repo)];
  await start(page, repo, 'HEAD~1');
  const reason = page.getByTestId('edit-commits-reason');

  await action(page, b).selectOption('squash');
  await page.getByTestId(`edit-commits-down-button-${b}`).click();
  await expect(reason).toHaveText('The oldest commit that stays cannot be squashed.');
  await action(page, a).selectOption('drop');
  await action(page, b).selectOption('drop');
  await expect(reason).toHaveText('At least one commit has to stay.');
  await action(page, b).selectOption('reword');
  await message(page, b).fill('  ');
  await expect(reason).toHaveText('Write a message for each commit that needs one.');
  await expect(applyButton(page)).toBeDisabled();
});

test('the oldest commit of the editor cannot be squashed, and says where to start', async ({ page }) => {
  const repo = branch('a', 'b');
  const [a, b] = [short(repo, 'HEAD~1'), short(repo)];
  await start(page, repo, 'HEAD');

  await expect(action(page, b).locator('option[value="squash"]')).toBeDisabled();
  await expect(row(page, b)).toContainText('To squash it, start the edit from an older commit.');

  await press(page, 'edit-commits-cancel-button');
  await openEditor(page, a);
  await expect(action(page, b).locator('option[value="squash"]')).toBeEnabled();
  await expect(action(page, a).locator('option[value="squash"]')).toBeDisabled();
});

test('leaving asks only when there are edits', async ({ page }) => {
  const repo = branch('a', 'b');
  const b = short(repo);
  await start(page, repo, 'HEAD~1');
  const dialog = page.getByTestId('leave-edit-dialog');

  await press(page, 'edit-commits-cancel-button');
  await expect(page.getByTestId('edit-commits')).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId(`history-commit-row-${short(repo, 'HEAD~1')}`)).toBeFocused();

  await openEditor(page, short(repo, 'HEAD~1'));
  await action(page, b).selectOption('drop');
  await page.getByTestId('edit-commits-back-button').click();
  await press(page, 'leave-edit-dialog-cancel');
  await expect(action(page, b)).toHaveValue('drop');

  if (!isNarrow(page)) {
    await page.getByTestId('view-tab-changes').click();
    await expect(dialog).toContainText('No commit has been changed yet.');
    await press(page, 'leave-edit-dialog-cancel');
    await page.getByTestId(`history-commit-row-${b}`).click();
    await expect(dialog).toBeVisible();
    await press(page, 'leave-edit-dialog-cancel');
    await expect(action(page, b)).toHaveValue('drop');
  }
  await page.getByTestId('edit-commits-back-button').click();
  await press(page, 'leave-edit-dialog-confirm');
  await expect(page.getByTestId('edit-commits')).toHaveCount(0);
  expect(subjects(repo)).toEqual(['b', 'a', 'base']);
});

test('keeps the edits while another folder is open', async ({ page }) => {
  const repo = branch('a', 'b');
  const b = short(repo);
  await start(page, repo, 'HEAD~1');
  await action(page, b).selectOption('drop');

  await page.evaluate((folder) => window.harness.setDirectory(folder), branch('other'));
  await expect(page.getByTestId('edit-commits')).toHaveCount(0);
  await page.evaluate((folder) => window.harness.setDirectory(folder), repo);
  await page.getByTestId('view-tab-history').click();

  await expect(action(page, b)).toHaveValue('drop');
});

test('says when the branch moved meanwhile, and changes nothing', async ({ page }) => {
  const repo = branch('a', 'b');
  const b = short(repo);
  await start(page, repo, 'HEAD~1');
  await action(page, b).selectOption('drop');

  commitFile(repo, 'late.txt', 'l\n', 'late');

  await expect(page.getByTestId('edit-commits-moved')).toContainText('The branch moved since this list was read.');
  await expect(applyButton(page)).toBeDisabled();
  await press(page, 'edit-commits-reload-button');
  await expect.poll(() => rowSubjects(page)).toEqual(['late', 'b', 'a']);
  await expect(page.getByTestId('edit-commits-moved')).toHaveCount(0);
});

test('asks with the warning while an agent is at work', async ({ page }) => {
  const repo = branch('a', 'b');
  await start(page, repo, 'HEAD~1', '&agent=running');
  await action(page, short(repo)).selectOption('drop');

  await applyButton(page).click();

  await expect(page.getByTestId('edit-commits-dialog')).toContainText('An agent is working in this folder');
  await press(page, 'edit-commits-dialog-cancel');
  expect(subjects(repo)).toEqual(['b', 'a', 'base']);
});

test('a conflict shows the typed message in the commit box, and continues to the end', async ({ page }) => {
  const repo = branch();
  commitFile(repo, 'f.txt', 'base\n', 'start');
  commitFile(repo, 'f.txt', 'one\n', 'one');
  commitFile(repo, 'f.txt', 'two\n', 'two');
  const two = short(repo);
  await start(page, repo, 'HEAD~1');
  await action(page, two).selectOption('reword');
  await message(page, two).fill('two, typed');
  await page.getByTestId(`edit-commits-down-button-${two}`).click();
  expect(await rowSubjects(page)).toEqual(['one', 'two']);

  await confirm(page);

  await expect(page.getByTestId('edit-commits')).toHaveCount(0);
  await expect(page.getByTestId('operation-banner')).toContainText('Editing commits of main · 1 of 2');
  await expect(page.getByTestId('commit-message')).toHaveValue('two, typed');
  write(repo, 'f.txt', 'two\n');
  git(repo, 'add', 'f.txt');
  await page.getByTestId('commit-button').click();
  await expect(page.getByTestId('operation-banner')).toContainText('2 of 2');
  await expect(page.getByTestId('commit-message')).toHaveValue('one');
  write(repo, 'f.txt', 'one\n');
  git(repo, 'add', 'f.txt');
  await page.getByTestId('commit-button').click();

  await expect(page.getByTestId('operation-banner')).toHaveCount(0);
  expect(subjects(repo).slice(0, 2)).toEqual(['one', 'two, typed']);
  await expect(page.getByTestId('edited-banner')).toBeVisible();
  await page.getByTestId('edited-close-button').click();
  await expect(page.getByTestId('edited-banner')).toHaveCount(0);
});

test('a running edit can be cancelled, and a refused Undo says why', async ({ page }) => {
  test.skip(process.platform === 'win32', 'needs a shell hook');
  const repo = branch('a', 'b');
  const hook = join(repo, '.git', 'hooks', 'post-commit');
  git(repo, 'config', 'core.hooksPath', join(repo, '.git', 'hooks'));
  mkdirSync(join(repo, '.git', 'hooks'), { recursive: true });
  const reached = join(repo, '.git', 'reached');
  writeFileSync(hook, `#!/bin/sh\necho x > '${reached}'; sleep 30\n`);
  chmodSync(hook, 0o755);
  const before = head(repo);
  await start(page, repo, 'HEAD~1');
  await action(page, short(repo, 'HEAD~1')).selectOption('reword');
  await message(page, short(repo, 'HEAD~1')).fill('A');

  await confirm(page);
  await expect.poll(() => existsSync(reached)).toBe(true);
  await press(page, 'edit-commits-stop-button');

  await expect(applyButton(page)).toBeEnabled();
  await expect(page.getByTestId('operation-banner')).toHaveCount(0);
  expect(head(repo)).toBe(before);
  await expect(message(page, short(repo, 'HEAD~1'))).toHaveValue('A');

  rmSync(hook);
  await action(page, short(repo, 'HEAD~1')).selectOption('keep');
  await action(page, short(repo)).selectOption('drop');
  await confirm(page);
  await expect(page.getByTestId('edited-banner')).toBeVisible();
  write(repo, 'b.txt', 'mine\n');
  await page.getByTestId('edited-undo-button').click();
  await expect.poll(() => page.evaluate(() => window.harness.toasts.join())).toContain('would be overwritten: b.txt');
  expect(subjects(repo)).toEqual(['a', 'base']);
  rmSync(join(repo, 'b.txt'));
  write(repo, 'base.txt', 'base\nmine\n');
  await page.getByTestId('edited-undo-button').click();
  // HEAD stands on the old commit while the work comes back, so the log alone says nothing of the end.
  await expect.poll(() => [subjects(repo), status(repo)]).toEqual([['b', 'a', 'base'], ' M base.txt']);
});

test('a push takes the offer of Undo away', async ({ page }) => {
  const repo = branch('a', 'b');
  await start(page, repo, 'HEAD~1');
  await action(page, short(repo)).selectOption('drop');
  await action(page, short(repo, 'HEAD~1')).selectOption('reword');
  await message(page, short(repo, 'HEAD~1')).fill('A');
  await confirm(page);
  await expect(page.getByTestId('edited-undo-button')).toBeVisible();

  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', 'origin', 'main');

  await expect(page.getByTestId('edited-banner')).toHaveCount(0);
});

test('an Undo that was cut off with HEAD detached is finished from the banner', async ({ page }) => {
  test.skip(process.platform === 'win32', 'needs a shell hook');
  const repo = branch('a', 'b');
  const before = head(repo);
  git(repo, 'config', 'core.hooksPath', join(repo, '.git', 'hooks'));
  await start(page, repo, 'HEAD~1');
  await action(page, short(repo)).selectOption('drop');
  await confirm(page);
  await expect(page.getByTestId('edited-undo-button')).toBeVisible();
  write(repo, 'base.txt', 'base\nmine\n');
  // Once HEAD is detached, a lock left on it stops Git from checking the branch out again.
  const hook = join(repo, '.git', 'hooks', 'reference-transaction');
  mkdirSync(join(repo, '.git', 'hooks'), { recursive: true });
  writeFileSync(hook, `#!/bin/sh\n[ "$1" = committed ] && grep -q ' HEAD$' && : > '${join(repo, '.git', 'HEAD.lock')}'\nexit 0\n`);
  chmodSync(hook, 0o755);

  await page.getByTestId('edited-undo-button').click();
  await expect.poll(() => page.evaluate(() => window.harness.toasts.join())).toContain("cannot lock ref 'HEAD'");
  rmSync(hook);
  rmSync(join(repo, '.git', 'HEAD.lock'));

  const banner = page.getByTestId('edited-banner');
  await expect(banner).toContainText('Undo did not finish');
  await expect(banner).toContainText(`Undo checks out main again, at ${before.slice(0, 7)}.`);
  await page.getByTestId('edited-undo-button').click();
  await expect(banner).toHaveCount(0);
  expect([git(repo, 'branch', '--show-current').trim(), head(repo), status(repo)]).toEqual(['main', before, ' M base.txt']);
});

test('the menu refuses a merge and allows a pushed commit', async ({ page }) => {
  const repo = branch('a', 'b');
  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', 'origin', 'HEAD~1:refs/heads/elsewhere');
  git(repo, 'switch', '-qc', 'side', 'HEAD~1');
  commitFile(repo, 'side.txt', 's\n', 'side work');
  git(repo, 'switch', '-q', 'main');
  git(repo, 'merge', '-q', '--no-edit', 'side');
  await open(page, repo);
  await page.getByTestId('view-tab-history').click();
  const item = page.getByTestId('history-menu-edit-button');

  await page.getByTestId(`history-commit-row-${short(repo)}`).click({ button: 'right' });
  await expect(item).toBeDisabled();
  await expect(item).toContainText('Merge');
  await page.keyboard.press('Escape');
  await page.getByTestId(`history-commit-row-${short(repo, 'HEAD~2')}`).click({ button: 'right' });
  await expect(item).toBeEnabled();
  await expect(item).not.toContainText('Pushed');
  await page.keyboard.press('Escape');
  // Only the service can tell that a merge stands above this one.
  await openEditor(page, short(repo, 'HEAD^2'));
  await expect(page.getByTestId('edit-commits-failure')).toContainText('Cannot edit these commits');
});

test('with several repositories, edits the one the history belongs to', async ({ page }) => {
  const folder = temporaryFolder();
  const paths = ['api', 'web'].map((name) => {
    const repo = join(folder, name);
    mkdirSync(repo);
    git(repo, 'init', '-q');
    git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    setAuthor(repo);
    commitFile(repo, 'a.txt', 'a\n', `${name} one`);
    commitFile(repo, 'b.txt', 'b\n', `${name} two`);
    write(repo, 'c.txt', 'c\n');
    return repo;
  });
  const [api, web] = paths as [string, string];
  await open(page, folder);
  await page.getByTestId('changes-repo-toggle-unstaged-web').click({ button: 'right' });
  await page.getByTestId('repo-menu-history-button').click();
  await openEditor(page, short(web));
  await action(page, short(web)).selectOption('reword');
  await message(page, short(web)).fill('web two, again');

  await confirm(page);

  await expect.poll(() => subjects(web)).toEqual(['web two, again', 'web one']);
  expect(subjects(api)).toEqual(['api two', 'api one']);
  expect(status(web)).toBe('?? c.txt');
  await expect(page.getByTestId('edited-banner-web')).toBeVisible();
});

const SIZES = [[320, 420], [320, 800], [392, 800], [626, 600], [900, 260], [1280, 800]] as const;

test('holds 100 commits at every size, with the foot and the controls inside the frame', async ({ page }) => {
  test.slow();
  const repo = branch();
  const tree = git(repo, 'rev-parse', 'HEAD^{tree}').trim();
  let parent = head(repo);
  for (let index = 0; index < 100; index += 1) {
    parent = git(repo, 'commit-tree', tree, '-p', parent, '-m', `step ${index} with a subject that is far too long for any narrow frame to hold`).trim();
  }
  git(repo, 'reset', '-q', '--hard', parent);
  await open(page, repo);
  await page.getByTestId('view-tab-history').click();
  const oldest = short(repo, 'HEAD~99');
  const list = page.getByTestId('history-list');
  await expect(async () => {
    await list.evaluate((element) => (element.scrollTop = element.scrollHeight));
    await expect(page.getByTestId(`history-commit-row-${oldest}`)).toBeVisible({ timeout: 500 });
  }).toPass();
  await openEditor(page, oldest);
  await expect(page.locator('.edit-row')).toHaveCount(100);
  await action(page, short(repo)).selectOption('reword');
  await action(page, short(repo, 'HEAD~1')).selectOption('squash');

  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    const outside = await page.getByTestId('edit-commits').evaluate((pane) => {
      const frame = pane.getBoundingClientRect();
      const controls = [...pane.querySelectorAll('.pane-header button, .edit-foot button, .edit-row:first-child :is(button, select, textarea)')];
      return controls.filter((element) => {
        const box = element.getBoundingClientRect();
        return box.left < frame.left || box.right > frame.right + 0.5 || box.top < frame.top || box.bottom > window.innerHeight + 0.5;
      }).length;
    });
    // In a low frame the first row's message scrolls, so only the head and foot are certain to be whole.
    if (height > 300) expect(outside, `${width}x${height}`).toBe(0);
    await expect(applyButton(page)).toBeInViewport({ ratio: 1 });
    expect(await page.locator('.edit-list').evaluate((element) => element.clientHeight), `${width}x${height}`).toBeGreaterThan(40);
    expect(await page.locator('.edit-list').evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  }
});

test('in a low dock the item is in reach, and a message box shows all of a wrapped message', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 260 });
  const repo = branch(...['a', 'b'].map((name) => `${name} is a subject long enough to wrap twice in a message box of a narrow frame`.replaceAll(' ', '-')));
  git(repo, 'commit', '-q', '--amend', '-m', 'a subject long enough to wrap twice in the message box of a narrow frame, or even more often than that');
  await open(page, repo);
  await page.getByTestId('header-menu').getByRole('button').click();
  await page.getByRole('menuitem', { name: 'History' }).click();
  await page.getByTestId(`history-commit-row-${short(repo)}`).scrollIntoViewIfNeeded();
  await page.getByTestId(`history-commit-row-${short(repo)}`).click({ button: 'right' });
  const item = page.getByTestId('history-menu-edit-button');
  await item.focus();
  await expect(item).toBeInViewport({ ratio: 1 });
  await item.click();

  await action(page, short(repo)).selectOption('reword');

  expect(await message(page, short(repo)).evaluate((box) => box.scrollHeight - box.clientHeight)).toBe(0);
});

test('the question says that rewritten commits are not signed, where signing is on', async ({ page }) => {
  const repo = branch('a', 'b');
  git(repo, 'config', 'commit.gpgSign', 'true');
  await start(page, repo, 'HEAD');
  await action(page, short(repo)).selectOption('reword');
  await message(page, short(repo)).fill('B');

  await applyButton(page).click();

  await expect(page.getByTestId('edit-commits-dialog')).toContainText('The rewritten commits will not be signed.');
});

/** A post-commit hook that keeps the edit running until it is cancelled. It returns the file it writes first. */
function slow(repo: string): string {
  const reached = join(repo, '.git', 'reached');
  write(repo, '.git/hooks/post-commit', `#!/bin/sh\necho x > '${reached}'; sleep 30\n`, 0o755);
  git(repo, 'config', 'core.hooksPath', join(repo, '.git', 'hooks'));
  return reached;
}

test('leaving the editor while the edit runs asks nothing', async ({ page }) => {
  test.skip(process.platform === 'win32', 'needs a shell hook');
  const repo = branch('a', 'b');
  const reached = slow(repo);
  await start(page, repo, 'HEAD~1');
  await action(page, short(repo, 'HEAD~1')).selectOption('reword');
  await message(page, short(repo, 'HEAD~1')).fill('A');
  await confirm(page);
  await expect.poll(() => existsSync(reached)).toBe(true);

  await page.getByTestId('edit-commits-back-button').click();

  await expect(page.getByTestId('leave-edit-dialog')).toHaveCount(0);
  await expect(page.getByTestId('edit-commits')).toHaveCount(0);
  await page.getByTestId('job-cancel-button').click();
  await expect(page.getByTestId('job-bar')).toHaveCount(0);
});

test('keeps the focus on what follows: Cancel, Apply, the banner and the list', async ({ page }) => {
  test.skip(process.platform === 'win32', 'needs a shell hook');
  const repo = branch('a', 'b');
  const reached = slow(repo);
  const a = short(repo, 'HEAD~1');
  await start(page, repo, 'HEAD~1');
  await action(page, a).selectOption('reword');
  await message(page, a).fill('A');

  await confirm(page);
  await expect(page.getByTestId('edit-commits-stop-button').getByRole('button')).toBeFocused();
  await expect.poll(() => existsSync(reached)).toBe(true);
  await page.keyboard.press('Enter');
  await expect(applyButton(page)).toBeFocused();

  rmSync(join(repo, '.git', 'hooks', 'post-commit'));
  await confirm(page);
  await expect(page.getByTestId('edited-undo-button')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('edited-banner')).toHaveCount(0);
  // The commit the branch is back at.
  await expect(page.getByTestId(`history-commit-row-${short(repo)}`)).toBeFocused();
});

test('after a stop on a conflict the file in conflict has the focus', async ({ page }) => {
  const repo = branch();
  commitFile(repo, 'f.txt', 'base\n', 'start');
  commitFile(repo, 'f.txt', 'one\n', 'one');
  commitFile(repo, 'f.txt', 'two\n', 'two');
  const two = short(repo);
  await start(page, repo, 'HEAD~1');
  await page.getByTestId(`edit-commits-down-button-${two}`).click();

  await confirm(page);

  await expect(page.getByTestId('changes-file-row-conflicted-f.txt')).toBeFocused();
});

test('typed text stays when rows move, and only an untouched message follows the new members', async ({ page }) => {
  const repo = branch('a', 'b', 'c');
  const [a, b, c] = [short(repo, 'HEAD~2'), short(repo, 'HEAD~1'), short(repo)];
  await start(page, repo, 'HEAD~2');
  await action(page, b).selectOption('squash');
  await expect(message(page, b)).toHaveValue('a\n\nb');

  await message(page, b).fill('typed');
  // The message is now one that was written, on the oldest of the group.
  await expect(action(page, a)).toHaveValue('reword');
  await action(page, c).selectOption('squash');
  await expect(message(page, c)).toHaveValue('typed');
  await page.getByTestId(`edit-commits-up-button-${b}`).click();
  await expect(message(page, b)).toHaveValue('typed');
  await action(page, b).selectOption('keep');
  await expect(message(page, c)).toHaveValue('typed');

  // Nobody typed in this one, so it follows.
  await action(page, b).selectOption('reword');
  await action(page, b).selectOption('squash');
  await expect(message(page, b)).toHaveValue('typed');
});

test('the action of a row shows an arrow, as the menus of the other views do', async ({ page }) => {
  const repo = branch('a', 'b');
  await start(page, repo, 'HEAD~1');

  await expect(row(page, short(repo)).locator('.edit-action svg')).toBeVisible();
  expect(await action(page, short(repo)).evaluate((select) => getComputedStyle(select).appearance)).toBe('none');
});

test('says that uncommitted work is in Stashes after the edit was aborted in a terminal', async ({ page }) => {
  const repo = branch();
  commitFile(repo, 'f.txt', 'base\n', 'start');
  commitFile(repo, 'f.txt', 'one\n', 'one');
  commitFile(repo, 'f.txt', 'two\n', 'two');
  write(repo, 'base.txt', 'base\nmine\n');
  const two = short(repo);
  await start(page, repo, 'HEAD~1');
  await page.getByTestId(`edit-commits-down-button-${two}`).click();
  await applyButton(page).click();
  await expect(page.getByTestId('edit-commits-dialog')).toContainText('Uncommitted changes are stashed first and put back after.');
  await press(page, 'edit-commits-dialog-confirm');
  await expect(page.getByTestId('operation-banner')).toBeVisible();

  git(repo, 'rebase', '--abort');

  const banner = page.getByTestId('edited-banner');
  await expect(banner).toContainText('Changes are in Stashes');
  await expect(page.getByTestId('edited-undo-button')).toHaveCount(0);
  await page.getByTestId('edited-stashes-button').click();
  await expect(page.getByTestId('view-tab-stashes')).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('edited-close-button').click();
  await expect(banner).toHaveCount(0);
});

test('a step that could not run shows what Git said, and Continue runs it again', async ({ page }) => {
  test.skip(process.platform === 'win32', 'needs a shell hook');
  const repo = branch('a', 'b');
  write(repo, '.git/hooks/prepare-commit-msg', '#!/bin/sh\necho no message for you >&2; exit 1\n', 0o755);
  git(repo, 'config', 'core.hooksPath', join(repo, '.git', 'hooks'));
  const b = short(repo);
  await start(page, repo, 'HEAD~1');
  await page.getByTestId(`edit-commits-down-button-${b}`).click();

  await confirm(page);

  const banner = page.getByTestId('operation-banner');
  await expect(banner).toContainText('A step could not run.');
  await expect(page.getByTestId('operation-failure')).toContainText('no message for you');
  rmSync(join(repo, '.git', 'hooks', 'prepare-commit-msg'));
  await page.getByTestId('commit-button').click();
  await expect(banner).toHaveCount(0);
  expect(subjects(repo)).toEqual(['a', 'b', 'base']);
});

test('edits a pushed commit, warns, and force pushes from the banner', async ({ page }) => {
  const { repo, remote } = withRemote();
  git(repo, 'switch', '-qc', 'feature');
  commitFile(repo, 'a.txt', 'a2\n', 'feature one');
  commitFile(repo, 'b.txt', 'b\n', 'feature two');
  git(repo, 'push', '-q', '-u', 'origin', 'feature');
  await open(page, repo);
  await page.getByTestId('view-tab-history').click();
  await openEditor(page, short(repo, 'HEAD~1'));
  await expect(page.getByTestId('edit-commits').locator('li').first()).toBeVisible();
  await action(page, short(repo)).selectOption('reword');
  await message(page, short(repo)).fill('feature two, rewritten');
  await applyButton(page).click();
  const dialog = page.getByTestId('edit-commits-dialog');
  await expect(dialog).toContainText('2 commits are already on a remote branch. Updating that branch needs a force push.');
  await press(page, 'edit-commits-dialog-confirm');

  await expect(page.getByTestId('edited-force-push-button')).toBeVisible();
  await page.getByTestId('edited-force-push-button').click();
  const force = page.getByTestId('force-dialog');
  await expect(force).toContainText('This removes 1 commit from origin/feature.');
  await press(page, 'force-dialog-confirm');
  await expect.poll(() => git(remote, 'rev-parse', 'refs/heads/feature').trim()).toBe(head(repo));
  expect(git(repo, 'log', '-1', '--format=%s', 'HEAD').trim()).toBe('feature two, rewritten');
  await expect(page.getByTestId('edited-banner')).toHaveCount(0);
});

test('an edit without an upstream behind the branch shows no force push button', async ({ page }) => {
  const repo = branch('a', 'b');
  const before = head(repo);
  await open(page, repo);
  await page.getByTestId('view-tab-history').click();
  await openEditor(page, short(repo, 'HEAD~1'));
  await expect(page.getByTestId('edit-commits').locator('li').first()).toBeVisible();
  await action(page, short(repo)).selectOption('reword');
  await message(page, short(repo)).fill('b again');
  await confirm(page);
  await expect(page.getByTestId('edited-banner')).toBeVisible();
  await expect(page.getByTestId('edited-force-push-button')).toHaveCount(0);
  expect(head(repo)).not.toBe(before);
});
