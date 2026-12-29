import type { Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, repository, temporaryFolder, write } from '../service/harness.ts';
import { commitFile, expect, open, test, writeCommitMessage } from './fixtures.ts';

/** The service commits with the user's own Git settings, so each repository brings them. */
function identify(repo: string): string {
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'commit.gpgsign', 'false');
  git(repo, 'config', 'core.hooksPath', join(repo, '.git', 'hooks'));
  return repo;
}

/** `a.txt` and `b.txt` changed on disk, and `new.txt` untracked. */
function changedRepository(): string {
  const repo = identify(repository({ 'a.txt': 'a\n', 'b.txt': 'b\n' }));
  write(repo, 'a.txt', 'a changed\n');
  write(repo, 'b.txt', 'b changed\n');
  write(repo, 'new.txt', 'new\n');
  return repo;
}

/** A repository on `main` with one staged edit. */
function stagedRepository(): string {
  const repo = identify(repository({ 'a.txt': 'a\n' }));
  write(repo, 'a.txt', 'a changed\n');
  git(repo, 'add', 'a.txt');
  return repo;
}

/** Two changed blocks, far enough apart to stay apart. */
function twoBlocks(): string {
  const lines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
  const repo = identify(repository({ 'f.txt': `${lines.join('\n')}\n` }));
  write(repo, 'f.txt', `${lines.join('\n').replace('line 3\n', 'line three\n').replace('line 15\n', 'line fifteen\n')}\n`);
  return repo;
}

const staged = (repo: string) => git(repo, 'diff', '--cached', '--name-only').split('\n').filter(Boolean);
const read = (repo: string, path: string) => readFileSync(join(repo, path), 'utf8');
const lastMessage = (repo: string) => git(repo, 'log', '-1', '--format=%B').trim();
const commitCount = (repo: string) => Number(git(repo, 'rev-list', '--count', 'HEAD').trim());
const row = (page: Page, group: string, path: string) => page.getByTestId(`changes-file-row-${group}-${path}`);
const press = (page: Page, testId: string) => page.getByTestId(testId).getByRole('button').click();
const message = (page: Page) => page.getByTestId('commit-message');

test('stages and unstages a file from its row and by Space', async ({ page }) => {
  const repo = changedRepository();
  await open(page, repo);

  await row(page, 'unstaged', 'a.txt').hover();
  await page.getByTestId('changes-file-stage-button-a.txt').click();
  await expect(row(page, 'staged', 'a.txt')).toBeVisible();
  expect(staged(repo)).toEqual(['a.txt']);

  await row(page, 'staged', 'a.txt').hover();
  await page.getByTestId('changes-file-unstage-button-a.txt').click();
  await expect(row(page, 'staged', 'a.txt')).toHaveCount(0);
  expect(staged(repo)).toEqual([]);

  await row(page, 'unstaged', 'b.txt').focus();
  await page.keyboard.press('Space');
  await expect(row(page, 'staged', 'b.txt')).toBeVisible();
  expect(staged(repo)).toEqual(['b.txt']);
});

test('stage all under a filter touches only the matches, after asking', async ({ page }) => {
  const repo = changedRepository();
  await open(page, repo);
  await page.getByTestId('changes-filter-button').click();
  await page.getByTestId('changes-filter').getByRole('searchbox').fill('a.txt');

  await page.getByTestId('changes-group-stage-button').click();
  await expect(page.getByTestId('filter-dialog')).toContainText('Stage 1 file?');
  await press(page, 'filter-dialog-confirm');

  await expect(row(page, 'staged', 'a.txt')).toBeVisible();
  expect(staged(repo)).toEqual(['a.txt']);
});

test('stages a folder from its tree row and the whole group from the header', async ({ page }) => {
  const repo = changedRepository();
  write(repo, 'src/one.txt', '1\n');
  write(repo, 'src/two.txt', '2\n');
  await open(page, repo, `&view=${encodeURIComponent(JSON.stringify({ isTree: true }))}`);

  await page.getByTestId('changes-folder-toggle-unstaged-src').hover();
  await page.getByTestId('changes-folder-stage-button-unstaged-src').click();
  await expect(row(page, 'staged', 'src/one.txt')).toBeVisible();
  expect(staged(repo)).toEqual(['src/one.txt', 'src/two.txt']);

  await page.getByTestId('changes-group-stage-button').click();
  await expect(page.getByTestId('changes-group-toggle-unstaged')).toHaveCount(0);
  await page.getByTestId('changes-group-unstage-button').click();
  await expect(page.getByTestId('changes-group-toggle-staged')).toHaveCount(0);
  expect(staged(repo)).toEqual([]);
});

test('discarding an untracked file asks first and deletes it', async ({ page }) => {
  const repo = changedRepository();
  await open(page, repo);

  await row(page, 'unstaged', 'new.txt').hover();
  await page.getByTestId('changes-file-discard-button-new.txt').click();
  await expect(page.getByTestId('discard-dialog')).toContainText('new.txt will be deleted from disk.');
  await press(page, 'discard-dialog-cancel');
  expect(existsSync(join(repo, 'new.txt'))).toBe(true);

  await row(page, 'unstaged', 'new.txt').hover();
  await page.getByTestId('changes-file-discard-button-new.txt').click();
  await press(page, 'discard-dialog-confirm');
  await expect(row(page, 'unstaged', 'new.txt')).toHaveCount(0);
  expect(existsSync(join(repo, 'new.txt'))).toBe(false);
});

test('with several repositories, discard and stash dialogs name the repository when paths match', async ({ page }) => {
  const folder = temporaryFolder();
  const lines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
  for (const name of ['web', 'api']) {
    const repo = join(folder, name);
    mkdirSync(repo);
    git(repo, 'init', '-q');
    git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    git(repo, 'config', 'user.name', 'Test');
    git(repo, 'config', 'user.email', 'test@example.invalid');
    commitFile(repo, 'f.txt', `${lines.join('\n')}\n`, 'base');
    write(repo, 'f.txt', `${lines.join('\n').replace('line 15\n', 'line fifteen\n')}\n`);
  }
  await open(page, folder);

  await page.getByTestId('changes-file-row-unstaged-web/f.txt').click({ button: 'right' });
  await page.getByTestId('context-menu-stash-button').click();
  await expect(page.getByTestId('stash-dialog')).toContainText('Stash web/f.txt');
  await press(page, 'stash-dialog-cancel');

  await row(page, 'unstaged', 'web/f.txt').hover();
  await page.getByTestId('changes-file-discard-button-web/f.txt').click();
  await expect(page.getByTestId('discard-dialog')).toContainText('Your changes to web/f.txt will be lost.');
  await press(page, 'discard-dialog-cancel');

  await page.getByTestId('changes-file-row-unstaged-web/f.txt').click();
  const diff = page.getByTestId('diff-view-unified');
  await diff.getByText('line fifteen').hover();
  await page.getByTestId('diff-block-discard-button-0').click();
  await expect(page.getByTestId('undo-toast')).toContainText('web/f.txt');
  expect(read(join(folder, 'api'), 'f.txt')).toContain('line fifteen\n');
});

test('discard all names the count and leaves staged work', async ({ page }) => {
  const repo = changedRepository();
  git(repo, 'add', 'a.txt');
  write(repo, 'a.txt', 'a again\n');
  await open(page, repo);

  const discardAll = page.getByTestId('changes-group-discard-button');
  await expect(discardAll).toHaveCSS('opacity', '0');
  await page.getByTestId('changes-group-toggle-unstaged').hover();
  await expect(discardAll).toHaveCSS('opacity', '1');
  await discardAll.click();
  await expect(page.getByTestId('discard-dialog')).toContainText('3 files will be lost. 1 of them is new and is deleted from disk.');
  await press(page, 'discard-dialog-confirm');

  await expect(page.getByTestId('changes-group-toggle-unstaged')).toHaveCount(0);
  expect(read(repo, 'a.txt')).toBe('a changed\n');
  expect(read(repo, 'b.txt')).toBe('b\n');
  expect(staged(repo)).toEqual(['a.txt']);
});

test('with several repositories, each one is discarded from its own row', async ({ page }) => {
  const folder = temporaryFolder();
  const setUp = (name: string) => {
    const repo = join(folder, name);
    mkdirSync(repo);
    git(repo, 'init', '-q');
    write(repo, 'a.txt', 'a\n');
    write(repo, 'b.txt', 'b\n');
    git(repo, 'add', 'a.txt', 'b.txt');
    git(repo, 'commit', '-qm', 'base');
    write(repo, 'a.txt', 'a staged\n');
    git(repo, 'add', 'a.txt');
    write(repo, 'a.txt', 'a edited\n');
    write(repo, 'b.txt', 'b edited\n');
    return repo;
  };
  const web = setUp('web');
  const api = setUp('api');
  await open(page, folder);

  await page.getByTestId('changes-repo-toggle-staged-web').hover();
  await expect(page.getByTestId('changes-repo-unstage-button-staged-web')).toBeVisible();
  await expect(page.getByTestId('changes-repo-discard-button-staged-web')).toHaveCount(0);
  await expect(page.getByTestId('changes-group-discard-button')).toHaveCount(0);
  await page.getByTestId('changes-repo-toggle-unstaged-web').hover();
  await page.getByTestId('changes-repo-discard-button-unstaged-web').click();
  await expect(page.getByTestId('discard-dialog')).toContainText('Your changes to 2 files in web will be lost.');
  await press(page, 'discard-dialog-confirm');

  await expect(page.getByTestId('changes-repo-toggle-unstaged-web')).toHaveCount(0);
  await expect(page.getByTestId('changes-repo-toggle-unstaged-api')).toBeVisible();
  expect([read(web, 'a.txt'), read(web, 'b.txt')]).toEqual(['a staged\n', 'b\n']);
  expect([read(api, 'a.txt'), read(api, 'b.txt')]).toEqual(['a edited\n', 'b edited\n']);
});

test('stages one block, discards another and puts it back', async ({ page }) => {
  const repo = twoBlocks();
  await open(page, repo);
  await row(page, 'unstaged', 'f.txt').click();
  const diff = page.getByTestId('diff-view-unified');

  await diff.getByText('line three').hover();
  await page.getByTestId('diff-block-stage-button-0').click();
  await expect(diff).not.toContainText('line three');
  expect(git(repo, 'show', ':f.txt')).toContain('line three');
  expect(git(repo, 'show', ':f.txt')).toContain('line 15\n');

  await diff.getByText('line fifteen').hover();
  await page.getByTestId('diff-block-discard-button-0').click();
  await expect(page.getByTestId('undo-toast')).toContainText('f.txt');
  expect(read(repo, 'f.txt')).toContain('line 15\n');
  await expect(page.getByTestId('discard-dialog')).toHaveCount(0);

  await page.getByTestId('undo-toast-undo-button').click();
  await expect(page.getByTestId('undo-toast')).toHaveCount(0);
  expect(read(repo, 'f.txt')).toContain('line fifteen\n');
});

test('a block action reloads the diff without losing its place', async ({ page }) => {
  const lines = Array.from({ length: 400 }, (_, index) => `line ${index + 1}`);
  const repo = identify(repository({ 'f.txt': `${lines.join('\n')}\n` }));
  write(repo, 'f.txt', `${lines.map((line, index) => (index % 20 === 10 ? `${line} changed` : line)).join('\n')}\n`);
  await open(page, repo);
  await row(page, 'unstaged', 'f.txt').click();
  const diff = page.getByTestId('diff-view-unified');
  await expect(diff).toContainText('line 11 changed');
  await diff.evaluate((view) => view.scrollTo(0, 2000));
  const picked = diff.getByText('line 251 changed');
  await picked.hover();
  const before = await diff.evaluate((view) => view.scrollTop);

  await page.getByTestId('diff-block-stage-button-12').click();

  await expect(picked).toHaveCount(0);
  expect(await diff.evaluate((view) => view.scrollTop)).toBe(before);
});

test('unstages a block from the staged diff, also side by side', async ({ page, viewport }) => {
  const repo = twoBlocks();
  git(repo, 'add', 'f.txt');
  await open(page, repo);
  await row(page, 'staged', 'f.txt').click();
  if ((viewport?.width ?? 0) >= 600) await page.getByTestId('diff-split-button').click();

  await page.getByTestId('diff-block-unstage-button-1').focus();
  await page.keyboard.press('Enter');

  await expect.poll(() => git(repo, 'show', ':f.txt')).toContain('line 15\n');
  expect(git(repo, 'show', ':f.txt')).toContain('line three');
});

test('a block of a file that changed since the diff does nothing and offers a reload', async ({ page }) => {
  const repo = twoBlocks();
  await open(page, repo);
  await row(page, 'unstaged', 'f.txt').click();
  await expect(page.getByTestId('diff-view-unified')).toContainText('line three');
  // The panel must not learn of the change before the click, so it keeps getting the state it had.
  const response = await page.waitForResponse('**/service/state');
  const body = await response.text();
  await page.route('**/service/state', (route) => route.fulfill({ body, contentType: 'application/json' }));
  write(repo, 'f.txt', 'something else\n');

  await page.getByTestId('diff-view-unified').getByText('line three').hover();
  await page.getByTestId('diff-block-stage-button-0').click();

  await expect(page.getByTestId('diff-stale')).toContainText('Nothing was changed.');
  expect(staged(repo)).toEqual([]);
  await press(page, 'diff-reload-button');
  await expect(page.getByTestId('diff-view-unified')).toContainText('something else');
});

test('an undo that no longer fits offers the removed lines', async ({ page }) => {
  const repo = twoBlocks();
  await open(page, repo);
  await row(page, 'unstaged', 'f.txt').click();
  await page.getByTestId('diff-view-unified').getByText('line three').hover();
  await page.getByTestId('diff-block-discard-button-0').click();
  await expect(page.getByTestId('undo-toast')).toBeVisible();
  write(repo, 'f.txt', read(repo, 'f.txt').replace('line 3\n', 'edited since\n'));

  await page.getByTestId('undo-toast-undo-button').click();

  await expect(page.getByTestId('undo-conflict-toast')).toContainText('The file changed, so the discard cannot be undone.');
  await page.getByTestId('undo-conflict-copy-button').click();
  expect((await page.evaluate(() => window.harness.clipboard))[0]).toContain('line three');
  expect(read(repo, 'f.txt')).toContain('edited since');
});

test('a submodule can be staged but not discarded', async ({ page }) => {
  const inner = repository({ 'i.txt': 'one\n' });
  const repo = identify(repository({ 'a.txt': 'a\n' }));
  git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner, 'vendor');
  git(repo, 'commit', '-qm', 'submodule');
  identify(join(repo, 'vendor'));
  git(join(repo, 'vendor'), 'commit', '-qm', 'moved', '--allow-empty');
  await open(page, repo);

  await row(page, 'unstaged', 'vendor').click();
  await expect(page.getByTestId('diff-stage-button')).toBeVisible();
  await expect(page.getByTestId('diff-discard-button')).toHaveCount(0);
  await expect(page.getByTestId('changes-file-discard-button-vendor')).toHaveCount(0);
  await expect(page.getByTestId('changes-group-discard-button')).toHaveCount(0);
  await page.getByTestId('diff-stage-button').click();

  await expect(row(page, 'staged', 'vendor')).toBeVisible();
  expect(staged(repo)).toEqual(['vendor']);
});

test('a commit whose answer is lost is found again, and sent only once', async ({ page }) => {
  const repo = changedRepository();
  git(repo, 'add', 'a.txt');
  let sent = 0;
  await page.route('**/service/commit', async (route) => {
    sent += 1;
    await route.fetch();
    await route.fulfill({ json: { status: 504, body: '{}' } });
  });
  await open(page, repo);
  await message(page).fill('once');
  await page.getByTestId('commit-button').click();

  await expect(page.getByTestId('commit-expand-button')).toBeVisible();
  await page.getByTestId('commit-expand-button').click();
  await expect(message(page)).toHaveValue('');
  expect([sent, commitCount(repo), lastMessage(repo)]).toEqual([1, 2, 'once']);
});

test('commits with the button, then with Ctrl+Enter', async ({ page }) => {
  const repo = changedRepository();
  git(repo, 'add', 'a.txt');
  await open(page, repo);
  await expect(page.getByTestId('changes-group-toggle-staged')).toContainText('1');
  await expect(page.getByTestId('commit-hint')).toHaveText('1 staged');
  await expect(page.getByTestId('commit-collapse-button')).toBeVisible();
  await expect(page.getByTestId('commit-button')).toBeDisabled();

  await message(page).fill('first');
  await page.getByTestId('commit-button').click();
  await expect(page.getByTestId('commit-expand-button')).toContainText('Nothing staged');
  await page.getByTestId('commit-expand-button').click();
  await expect(message(page)).toHaveValue('');
  expect(lastMessage(repo)).toBe('first');

  git(repo, 'add', 'b.txt');
  await expect(page.getByTestId('changes-file-row-staged-b.txt')).toBeVisible();
  await message(page).fill('second\n\nwith a body');
  await message(page).press('Control+Enter');
  await expect(message(page)).toHaveValue('');
  expect(lastMessage(repo)).toBe('second\n\nwith a body');
});

test('with nothing staged, stages the shown files and commits them', async ({ page }) => {
  const repo = changedRepository();
  await open(page, repo);
  await page.getByTestId('changes-filter-button').click();
  await page.getByTestId('changes-filter').getByRole('searchbox').fill('txt');
  await writeCommitMessage(page, 'everything');
  await page.getByTestId('commit-button').click();

  await expect(page.getByTestId('stage-commit-dialog')).toContainText('3 files');
  await press(page, 'stage-commit-dialog-confirm');

  await expect(page.getByTestId('changes-clean')).toBeVisible();
  expect(lastMessage(repo)).toBe('everything');
  expect(git(repo, 'status', '--porcelain')).toBe('');
});

test('a failing hook keeps the message and shows its output, and can be skipped', async ({ page }) => {
  const repo = changedRepository();
  git(repo, 'add', 'a.txt');
  write(repo, '.git/hooks/pre-commit', '#!/bin/sh\necho "lint says no" >&2\nexit 1\n', 0o755);
  await open(page, repo);
  await message(page).fill('try');
  await page.getByTestId('commit-button').click();

  await expect(page.getByTestId('commit-error')).toContainText('lint says no');
  await expect(message(page)).toHaveValue('try');
  await press(page, 'commit-error-copy-button');
  expect((await page.evaluate(() => window.harness.clipboard))[0]).toContain('lint says no');
  expect(commitCount(repo)).toBe(1);

  const skipping = page.getByRole('checkbox', { name: 'Skip hooks' });
  await expect(skipping).not.toBeChecked();
  await skipping.check();
  await expect(skipping).toBeChecked();
  await page.getByTestId('commit-button').click();
  await expect.poll(() => lastMessage(repo)).toBe('try');

  // The next commit runs the hooks again, and an amend can skip them too.
  await page.getByTestId('commit-expand-button').click();
  await expect(skipping).not.toBeChecked();
  await page.getByRole('checkbox', { name: 'Amend last commit' }).click();
  await message(page).fill('try again');
  await page.getByTestId('commit-button').click();
  await expect(page.getByTestId('commit-error')).toContainText('lint says no');
  await expect(message(page)).toHaveValue('try again');
  await skipping.check();
  await page.getByTestId('commit-button').click();
  await expect.poll(() => lastMessage(repo)).toBe('try again');
  expect(commitCount(repo)).toBe(2);
});

test('a merge can be finished without its hooks', async ({ page }) => {
  const repo = identify(repository({ 'a.txt': 'a\n' }));
  git(repo, 'switch', '-qc', 'topic');
  commitFile(repo, 'b.txt', 'b\n');
  git(repo, 'switch', '-q', 'main');
  git(repo, 'merge', '-q', '--no-ff', '--no-commit', 'topic');
  write(repo, '.git/hooks/pre-commit', '#!/bin/sh\necho "lint says no" >&2\nexit 1\n', 0o755);
  await open(page, repo);

  await page.getByTestId('commit-button').click();
  await expect(page.getByTestId('commit-error')).toContainText('lint says no');
  await page.getByRole('checkbox', { name: 'Skip hooks' }).check();
  await page.getByTestId('commit-button').click();
  await expect(page.getByTestId('operation-banner')).toHaveCount(0);
  expect(git(repo, 'show', '-s', '--format=%P').trim().split(' ')).toHaveLength(2);
});

test('a running commit can be cancelled and blocks other writes meanwhile', async ({ page }) => {
  const repo = changedRepository();
  git(repo, 'add', 'a.txt');
  write(repo, '.git/hooks/pre-commit', '#!/bin/sh\nsleep 20\n', 0o755);
  await open(page, repo);
  await message(page).fill('slow');
  await page.getByTestId('commit-button').click();

  await expect(page.getByTestId('commit-cancel-button')).toBeVisible();
  await expect(page.getByTestId('changes-group-stage-button')).toBeDisabled();
  await page.getByTestId('commit-cancel-button').click();

  await expect(page.getByTestId('commit-cancel-button')).toHaveCount(0);
  await expect(page.getByTestId('changes-group-stage-button')).toBeEnabled();
  await expect(message(page)).toHaveValue('slow');
  expect(commitCount(repo)).toBe(1);
});

test('the worktree selector is off while an action runs', async ({ page }) => {
  const repo = changedRepository();
  git(repo, 'worktree', 'add', '-q', '-b', 'side', join(temporaryFolder(), 'side-tree'));
  git(repo, 'add', 'a.txt');
  write(repo, '.git/hooks/pre-commit', '#!/bin/sh\nsleep 20\n', 0o755);
  await open(page, repo);
  await message(page).fill('slow');
  await page.getByTestId('commit-button').click();

  await expect(page.getByTestId('commit-cancel-button')).toBeVisible();
  await expect(page.getByTestId('worktree-select').getByRole('button')).toBeDisabled();
  await page.getByTestId('commit-cancel-button').click();

  await expect(page.getByTestId('commit-cancel-button')).toHaveCount(0);
  await expect(page.getByTestId('worktree-select').getByRole('button')).toBeEnabled();
});

test('amends the last commit, and asks first when it is pushed', async ({ page }) => {
  const repo = changedRepository();
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  await open(page, repo);
  await writeCommitMessage(page, 'typed');
  const amend = page.getByRole('checkbox', { name: 'Amend last commit' });
  await amend.click();
  await expect(amend).toBeChecked();
  await expect(message(page)).toHaveValue('base');
  await expect(page.getByTestId('commit-button')).toHaveText('Amend commit');
  const overflow = await page.getByTestId('commit-box').evaluate((box) => box.scrollWidth - box.clientWidth);
  expect(overflow).toBe(0);
  await amend.click();
  await expect(amend).not.toBeChecked();
  await expect(message(page)).toHaveValue('typed');

  await amend.click();
  await expect(message(page)).toHaveValue('base');
  await message(page).fill('base, reworded');
  await page.getByTestId('commit-button').click();
  await expect(page.getByTestId('amend-pushed-dialog')).toContainText('force push');
  await press(page, 'amend-pushed-dialog-confirm');

  await expect.poll(() => lastMessage(repo)).toBe('base, reworded');
  expect(commitCount(repo)).toBe(1);
  await expect(amend).not.toBeChecked();
  await expect(message(page)).toHaveValue('typed');
});

/** A plain folder holding `web` and `api`, each with one staged file. */
function folderOfRepositories(): { folder: string; web: string; api: string } {
  const folder = temporaryFolder();
  const make = (name: string) => {
    const repo = join(folder, name);
    mkdirSync(repo);
    git(repo, 'init', '-q');
    identify(repo);
    write(repo, 'app.ts', `${name}\n`);
    git(repo, 'add', 'app.ts');
    git(repo, 'commit', '-qm', 'base');
    write(repo, 'app.ts', `${name} edited\n`);
    git(repo, 'add', 'app.ts');
    return repo;
  };
  return { folder, web: make('web'), api: make('api') };
}

test('one message commits every repository with staged files', async ({ page }) => {
  const { folder, web, api } = folderOfRepositories();
  await open(page, folder);
  await expect(page.getByTestId('changes-group-toggle-staged')).toContainText('2 in 2 repositories');
  await expect(page.getByTestId('commit-amend-checkbox')).toHaveCount(0);

  await message(page).fill('both');
  await page.getByTestId('commit-button').click();

  await expect(page.getByTestId('commit-expand-button')).toBeVisible();
  await page.getByTestId('commit-expand-button').click();
  await expect(message(page)).toHaveValue('');
  expect([lastMessage(web), lastMessage(api)]).toEqual(['both', 'both']);
});

test('when one repository fails the others stay committed, and a retry only takes the rest', async ({ page }) => {
  const { folder, web, api } = folderOfRepositories();
  write(api, '.git/hooks/pre-commit', '#!/bin/sh\necho "api refuses" >&2\nexit 1\n', 0o755);
  await open(page, folder);
  await message(page).fill('shared');
  await page.getByTestId('commit-button').click();

  await expect(page.getByTestId('commit-error')).toContainText('Commit failed in api');
  await expect(page.getByTestId('commit-error')).toContainText('api refuses');
  await expect(message(page)).toHaveValue('shared');
  expect([commitCount(web), commitCount(api)]).toEqual([2, 1]);

  write(api, '.git/hooks/pre-commit', '#!/bin/sh\nexit 0\n', 0o755);
  await expect(page.getByTestId('changes-group-toggle-staged')).toContainText('1 in 1 repository');
  await page.getByTestId('commit-button').click();
  await expect(page.getByTestId('commit-expand-button')).toBeVisible();
  await page.getByTestId('commit-expand-button').click();
  await expect(message(page)).toHaveValue('');
  expect([commitCount(web), commitCount(api)]).toEqual([2, 2]);
});

test('the draft survives a reload', async ({ page }) => {
  const repo = changedRepository();
  await open(page, repo);
  await writeCommitMessage(page, 'half a thought');
  await expect.poll(() => page.evaluate(() => [...window.harness.stored.values()])).toContain('half a thought');

  await page.reload();

  await expect(message(page)).toHaveValue('half a thought');
});

test('generate writes a message from the staged diffs and asks before replacing text', async ({ page }) => {
  const { folder } = folderOfRepositories();
  await open(page, folder);
  await page.getByTestId('commit-menu').click();
  await page.keyboard.press('Escape');
  await page.getByTestId('commit-generate-button').click();
  await expect(message(page)).toHaveValue('feat: generated message');
  const [request] = await page.evaluate(() => window.harness.prompts);
  expect(request?.prompt).toContain('web edited');
  expect(request?.prompt).toContain('api edited');
  expect(request?.system).toContain('type(scope): imperative summary');
  expect(request?.system).toContain('Always include a scope');
  expect(request?.system).toContain('short body');
  expect(request?.maxOutputTokens).toBe(500);

  await message(page).fill('mine');
  await page.evaluate(() => (window.harness.generated = new Error('No Small Model is set')));
  await page.getByTestId('commit-generate-button').click();
  await press(page, 'replace-message-dialog-confirm');
  await expect.poll(() => page.evaluate(() => window.harness.toasts)).toContain('Could not generate a message: No Small Model is set');
  await expect(message(page)).toHaveValue('mine');
});

test('generate chooses which files to read when the staged diffs are too long', async ({ page }) => {
  const repo = repository({ 'dist/main.js': 'old\n', 'src/app.ts': 'old\n' });
  write(repo, 'dist/main.js', 'built '.repeat(20_000));
  write(repo, 'src/app.ts', 'the real change\n');
  git(repo, 'add', '-A');
  await open(page, repo);
  await expect(page.getByTestId('commit-generate-button')).toBeVisible();
  await page.evaluate(() => (window.harness.generated = ({ system }) => (system?.includes('Choose') ? '2' : 'fix(app): real')));

  await page.getByTestId('commit-generate-button').click();

  await expect(message(page)).toHaveValue('fix(app): real');
  const [choose, compose] = await page.evaluate(() => window.harness.prompts);
  expect(choose?.prompt).toMatch(/^1\. dist\/main\.js \(diff of \d{6} characters\)\n2\. src\/app\.ts /);
  expect(compose?.prompt).toContain('1. dist/main.js');
  expect(compose?.prompt).toContain('+the real change');
  expect(compose?.prompt).not.toContain('built built');
});

test('generate reads the start of each file when the model chooses none', async ({ page }) => {
  const repo = repository({ 'dist/main.js': 'old\n', 'src/app.ts': 'old\n' });
  write(repo, 'dist/main.js', 'built '.repeat(20_000));
  write(repo, 'src/app.ts', 'the real change\n');
  git(repo, 'add', '-A');
  await open(page, repo);

  await page.getByTestId('commit-generate-button').click();

  await expect(message(page)).toHaveValue('feat: generated message');
  const compose = await page.evaluate(() => window.harness.prompts[1]);
  expect(compose?.prompt).toContain('+the real change');
  expect(compose?.prompt).toMatch(/dist\/main\.js, the first \d{5} of \d{6} characters:/);
  expect(compose?.prompt.length).toBeLessThanOrEqual(64_000);
});

test('generate keeps its pending message while another folder is open', async ({ page }) => {
  const repo = stagedRepository();
  const other = identify(repository({ 'other.txt': 'other\n' }));
  write(other, 'other.txt', 'other changed\n');
  git(other, 'add', 'other.txt');
  await open(page, repo);
  await page.evaluate(() => {
    window.harness.holdGenerates = true;
  });
  await page.getByTestId('commit-generate-button').click();
  await expect.poll(() => page.evaluate(() => window.harness.prompts.length)).toBe(1);
  await expect(message(page)).not.toBeEditable();

  await page.evaluate((folder) => window.harness.setDirectory(folder), other);
  await expect(row(page, 'staged', 'other.txt')).toBeVisible();
  await page.evaluate((folder) => window.harness.setDirectory(folder), repo);
  await expect(row(page, 'staged', 'a.txt')).toBeVisible();
  await expect(message(page)).not.toBeEditable();
  expect(await page.evaluate(() => window.harness.prompts.length)).toBe(1);

  await page.evaluate(() => window.harness.answerGenerate(0, 'feat(commit): kept its place'));
  await expect(message(page)).toHaveValue('feat(commit): kept its place');
  await expect(message(page)).toBeEditable();
});

test('a generation that finishes while another folder is open saves its message for return', async ({ page }) => {
  const repo = stagedRepository();
  const other = identify(repository({ 'other.txt': 'other\n' }));
  write(other, 'other.txt', 'other changed\n');
  git(other, 'add', 'other.txt');
  await open(page, repo);
  await page.evaluate(() => {
    window.harness.holdGenerates = true;
  });
  await page.getByTestId('commit-generate-button').click();
  await expect.poll(() => page.evaluate(() => window.harness.prompts.length)).toBe(1);

  await page.evaluate((folder) => window.harness.setDirectory(folder), other);
  await expect(row(page, 'staged', 'other.txt')).toBeVisible();
  await page.evaluate(() => window.harness.answerGenerate(0, 'feat(commit): saved while away'));
  await expect.poll(() => page.evaluate(() => [...window.harness.stored.values()])).toContain('feat(commit): saved while away');

  await page.evaluate((folder) => window.harness.setDirectory(folder), repo);
  await expect(message(page)).toHaveValue('feat(commit): saved while away');
  await expect(message(page)).toBeEditable();
});

test('generate resumes with its pending state when the panel reopens', async ({ page }) => {
  const repo = stagedRepository();
  await open(page, repo);
  await page.evaluate(() => {
    window.harness.holdGenerates = true;
  });
  await page.getByTestId('commit-generate-button').click();
  await expect.poll(() => page.evaluate(() => window.harness.prompts.length)).toBe(1);

  await page.evaluate(() => window.harness.closePanel());
  await page.evaluate(() => window.harness.openPanel());
  await expect(message(page)).not.toBeEditable();
  expect(await page.evaluate(() => window.harness.prompts.length)).toBe(1);

  await page.evaluate(() => window.harness.answerGenerate(0, 'feat(commit): resumed'));
  await expect(message(page)).toHaveValue('feat(commit): resumed');
  await expect(message(page)).toBeEditable();
});

test('a generated message that finishes while the panel is closed fills the message on return', async ({ page }) => {
  const repo = stagedRepository();
  await open(page, repo);
  await page.evaluate(() => {
    window.harness.holdGenerates = true;
  });
  await page.getByTestId('commit-generate-button').click();
  await expect.poll(() => page.evaluate(() => window.harness.prompts.length)).toBe(1);

  await page.evaluate(() => window.harness.closePanel());
  await page.evaluate(() => window.harness.answerGenerate(0, 'feat(commit): answered while away'));
  await page.evaluate(() => window.harness.openPanel());
  await expect(message(page)).toHaveValue('feat(commit): answered while away');
  await expect(message(page)).toBeEditable();
  await expect
    .poll(() => page.evaluate(() => [...window.harness.stored.values()]))
    .toContain('feat(commit): answered while away');

  await page.reload();
  await expect(message(page)).toHaveValue('feat(commit): answered while away');
  await expect(message(page)).toBeEditable();
});

test('a large-diff generation resumes after choosing files while the panel is closed', async ({ page }) => {
  const repo = identify(repository({ 'dist/main.js': 'old\n', 'src/app.ts': 'old\n' }));
  write(repo, 'dist/main.js', 'built '.repeat(20_000));
  write(repo, 'src/app.ts', 'the real change\n');
  git(repo, 'add', '-A');
  await open(page, repo);
  await page.evaluate(() => {
    window.harness.holdGenerates = true;
  });
  await page.getByTestId('commit-generate-button').click();
  await expect.poll(() => page.evaluate(() => window.harness.prompts.length)).toBe(1);

  await page.evaluate(() => window.harness.closePanel());
  await page.evaluate(() => window.harness.answerGenerate(0, '2'));
  await page.evaluate(() => window.harness.openPanel());
  await expect.poll(() => page.evaluate(() => window.harness.prompts.length)).toBe(2);
  expect(await page.evaluate(() => window.harness.prompts[1]?.prompt)).toContain('+the real change');

  await page.evaluate(() => window.harness.answerGenerate(1, 'fix(app): chosen again'));
  await expect(message(page)).toHaveValue('fix(app): chosen again');
  await expect(message(page)).toBeEditable();
});

test('a failed generation that finishes while the panel is closed reports when it opens', async ({ page }) => {
  const repo = stagedRepository();
  await open(page, repo);
  await page.evaluate(() => {
    window.harness.holdGenerates = true;
  });
  await page.getByTestId('commit-generate-button').click();
  await expect.poll(() => page.evaluate(() => window.harness.prompts.length)).toBe(1);

  await page.evaluate(() => window.harness.closePanel());
  await page.evaluate(() => window.harness.failGenerate(0, 'No Small Model is set'));
  await page.evaluate(() => window.harness.openPanel());
  await expect
    .poll(() => page.evaluate(() => window.harness.toasts))
    .toContain('Could not generate a message: No Small Model is set');
  await expect(message(page)).toBeEditable();
  await expect(message(page)).toHaveValue('');
});

for (const [name, query] of [
  ['an agent session runs in the folder', '&agent=running'],
  ['the chat is busy and no project matches', '&busy=1'],
] as const) {
  test(`every discard asks while ${name}`, async ({ page }) => {
    const repo = twoBlocks();
    await open(page, repo, query);
    await expect(page.getByTestId('agent-banner')).toContainText('An agent is working');
    await row(page, 'unstaged', 'f.txt').click();

    await page.getByTestId('diff-view-unified').getByText('line three').hover();
    await page.getByTestId('diff-block-discard-button-0').click();

    await expect(page.getByTestId('discard-dialog')).toContainText('An agent is working');
    expect(read(repo, 'f.txt')).toContain('line three');
    await press(page, 'discard-dialog-confirm');
    await expect.poll(() => read(repo, 'f.txt')).toContain('line 3\n');
  });
}

test('the agent banner follows the session', async ({ page }) => {
  await open(page, changedRepository(), '&agent=idle');
  await expect(row(page, 'unstaged', 'a.txt')).toBeVisible();
  await expect(page.getByTestId('agent-banner')).toHaveCount(0);

  await page.evaluate(() => window.harness.setActivity('waiting-permission'));
  await expect(page.getByTestId('agent-banner')).toBeVisible();
});

test('several picked files are staged together', async ({ page }) => {
  const repo = changedRepository();
  await open(page, repo);
  // A narrow frame would open the diff over the list, so picking starts with Ctrl.
  await row(page, 'unstaged', 'a.txt').click({ modifiers: ['ControlOrMeta'] });
  await row(page, 'unstaged', 'new.txt').click({ modifiers: ['Shift'] });
  await expect(row(page, 'unstaged', 'b.txt')).toHaveAttribute('data-selected', 'true');
  await row(page, 'unstaged', 'b.txt').click({ modifiers: ['ControlOrMeta'] });

  await row(page, 'unstaged', 'new.txt').hover();
  await page.getByTestId('changes-file-stage-button-new.txt').click();

  await expect(row(page, 'staged', 'new.txt')).toBeVisible();
  expect(staged(repo)).toEqual(['a.txt', 'new.txt']);
});

test('stages and unstages only the files picked from the group header', async ({ page }) => {
  const repo = changedRepository();
  await open(page, repo);

  await expect(page.getByTestId('changes-group-stage-selected-button')).toHaveCount(0);
  await row(page, 'unstaged', 'a.txt').click({ modifiers: ['ControlOrMeta'] });
  await expect(page.getByTestId('changes-group-stage-selected-button')).toHaveCount(0);
  await row(page, 'unstaged', 'b.txt').click({ modifiers: ['ControlOrMeta'] });

  const stageSelected = page.getByTestId('changes-group-stage-selected-button');
  await expect(stageSelected).toHaveText('Stage 2');
  await stageSelected.click();
  await expect(row(page, 'staged', 'a.txt')).toBeVisible();
  await expect(row(page, 'staged', 'b.txt')).toBeVisible();
  await expect(row(page, 'unstaged', 'new.txt')).toBeVisible();
  expect(staged(repo)).toEqual(['a.txt', 'b.txt']);

  await row(page, 'staged', 'a.txt').click({ modifiers: ['ControlOrMeta'] });
  await row(page, 'staged', 'b.txt').click({ modifiers: ['ControlOrMeta'] });
  const unstageSelected = page.getByTestId('changes-group-unstage-selected-button');
  await expect(unstageSelected).toHaveText('Unstage 2');
  await unstageSelected.click();
  await expect(row(page, 'unstaged', 'a.txt')).toBeVisible();
  await expect(row(page, 'unstaged', 'b.txt')).toBeVisible();
  expect(staged(repo)).toEqual([]);
});

test('the context menu opens by key, closes on Escape and acts on its file', async ({ page }) => {
  const repo = changedRepository();
  await open(page, repo);
  const menu = page.getByTestId('context-menu');

  await row(page, 'unstaged', 'new.txt').focus();
  await page.keyboard.press('Shift+F10');
  await expect(menu.locator('.oc-sdk-option-label')).toHaveText(['Stage', 'Discard changes', 'Stash this file', 'Add to .gitignore', 'Show file history', 'Copy path', 'Attach to chat']);
  await expect(page.getByTestId('context-menu-stage-button').locator('kbd')).toHaveText('Space');
  const discard = page.getByTestId('context-menu-discard-button');
  const resting = await discard.evaluate((element) => getComputedStyle(element).backgroundColor);
  await discard.hover();
  expect(await discard.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(resting);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(row(page, 'unstaged', 'new.txt')).toBeFocused();

  await row(page, 'unstaged', 'new.txt').click({ button: 'right' });
  await page.getByTestId('context-menu-attach-button').click();
  expect(await page.evaluate(() => window.harness.composed)).toEqual([{ text: 'new.txt', mode: 'append' }]);
  await row(page, 'unstaged', 'new.txt').click({ button: 'right' });
  await page.getByTestId('context-menu-copy-button').click();
  expect(await page.evaluate(() => window.harness.clipboard)).toEqual(['new.txt']);

  await row(page, 'unstaged', 'new.txt').click({ button: 'right' });
  await page.getByTestId('context-menu-ignore-button').click();
  await expect(row(page, 'unstaged', 'new.txt')).toHaveCount(0);
  expect(read(repo, '.gitignore')).toContain('/new.txt');
});

// The frame OpenChamber gives its side panel: at its smallest, beside the chat at first, and in between.
for (const width of [320, 392, 626]) {
  test(`no control leaves a ${width} px frame`, async ({ page, viewport }) => {
    test.skip((viewport?.width ?? 0) < 600, 'the width is set here, so one project is enough');
    await page.setViewportSize({ width, height: 700 });
    const repo = twoBlocks();
    const long = 'packages/web/src/components/settings/OrganizationMemberInvitations.tsx';
    write(repo, long, 'export {};\n');
    await open(page, repo, '&agent=running');
    const check = async () => {
      const outside = await page.locator('button:visible, textarea:visible').evaluateAll(
        (controls, limit) =>
          controls
            .filter((control) => control.getBoundingClientRect().left < 0 || control.getBoundingClientRect().right > limit)
            .map((control) => control.outerHTML.slice(0, 120)),
        width,
      );
      expect(outside).toEqual([]);
    };
    await row(page, 'unstaged', long).hover();
    await check();
    await row(page, 'unstaged', long).click({ modifiers: ['ControlOrMeta'] });
    await row(page, 'unstaged', 'f.txt').click({ modifiers: ['ControlOrMeta'] });
    await expect(page.getByTestId('changes-group-stage-selected-button')).toBeVisible();
    await check();
    await row(page, 'unstaged', 'f.txt').click();
    await expect(page.getByTestId('diff-view-unified')).toBeVisible();
    await page.getByTestId('diff-view-unified').getByText('line three').hover();
    await check();
    await expect(page.getByTestId('diff-stage-button')).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('diff-block-stage-button-0')).toBeInViewport({ ratio: 1 });
  });
}

test('arrow keys in the context menu stay in the menu', async ({ page }) => {
  const repo = changedRepository();
  await open(page, repo);
  await row(page, 'unstaged', 'b.txt').focus();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByTestId('context-menu-stage-button')).toBeFocused();

  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('context-menu-discard-button')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');

  await expect(row(page, 'staged', 'b.txt')).toBeVisible();
  expect(staged(repo)).toEqual(['b.txt']);
});

test('a question and a context menu close when the chat moves to another folder', async ({ page }) => {
  const repo = changedRepository();
  const other = changedRepository();
  await open(page, repo);
  await row(page, 'unstaged', 'a.txt').hover();
  await page.getByTestId('changes-file-discard-button-a.txt').click();
  await expect(page.getByTestId('discard-dialog')).toBeVisible();

  await page.evaluate((folder) => window.harness.setDirectory(folder), other);
  await expect(page.getByTestId('discard-dialog')).toHaveCount(0);

  await row(page, 'unstaged', 'a.txt').click({ button: 'right' });
  await expect(page.getByTestId('context-menu')).toBeVisible();
  await page.evaluate((folder) => window.harness.setDirectory(folder), repo);
  await expect(page.getByTestId('context-menu')).toHaveCount(0);
});

test('cancelling stops the repositories that are still to come', async ({ page }) => {
  const folder = temporaryFolder();
  const repos = ['one', 'two'].map((name) => {
    const repo = join(folder, name);
    write(repo, 'a.txt', 'a\n');
    git(repo, 'init', '-q');
    identify(repo);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'base');
    write(repo, 'a.txt', 'changed\n');
    git(repo, 'add', '-A');
    return repo;
  });
  // The commit exists by the time this hook runs, so the first job still ends as done.
  write(repos[0] ?? '', '.git/hooks/post-commit', '#!/bin/sh\nsleep 30\n', 0o755);
  await open(page, folder);
  await message(page).fill('both');
  await page.getByTestId('commit-button').click();
  await expect.poll(() => commitCount(repos[0] ?? '')).toBe(2);

  await page.getByTestId('commit-cancel-button').click();

  await expect(page.getByTestId('commit-cancel-button')).toHaveCount(0);
  expect(commitCount(repos[1] ?? '')).toBe(1);
  await expect(message(page)).toHaveValue('both');
});

test('a 160 px high dock keeps the list usable', async ({ page }) => {
  await page.setViewportSize({ width: 626, height: 160 });
  await open(page, changedRepository());

  await expect(row(page, 'unstaged', 'a.txt')).toBeInViewport({ ratio: 1 });
  const expand = page.getByTestId('commit-expand-button');
  await expect(expand).toBeInViewport({ ratio: 1 });
  await expand.click();
  await expect(message(page)).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId('commit-button')).toBeInViewport({ ratio: 1 });

  await page.goto(`${page.url()}&agent=running`);
  await expect(page.getByTestId('agent-banner')).toBeVisible();
  await expect(row(page, 'unstaged', 'a.txt')).toBeAttached();
  expect((await page.getByTestId('changes-list').boundingBox())?.height).toBeGreaterThan(40);
});

test('the commit box resizes from its top edge, stays within limits and keeps its height', async ({ page }) => {
  const repo = repository({ 'a.txt': 'a\n' });
  write(repo, 'a.txt', 'b\n');
  await open(page, repo);
  await page.getByTestId('commit-expand-button').click();
  const edge = page.getByTestId('commit-resizer');
  const box = page.getByTestId('commit-box');
  const message = page.getByTestId('commit-message');
  const heightOf = async (part: typeof box) => Math.round((await part.boundingBox())?.height ?? 0);
  const dragBy = async (y: number) => {
    const at = await edge.boundingBox();
    if (!at) throw new Error('the edge is not drawn');
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.mouse.down();
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2 + y, { steps: 5 });
    await page.mouse.up();
  };
  await expect(box).toBeVisible();
  const initial = await heightOf(box);
  const initialMessage = await heightOf(message);

  await dragBy(-150);
  await expect.poll(() => heightOf(box)).toBe(initial + 150);
  expect(await heightOf(message)).toBe(initialMessage + 150);
  await expect.poll(() => page.evaluate(() => window.harness.stored.get('view'))).toMatchObject({ commitHeight: initial + 150 });

  // A long message scrolls inside the chosen size.
  await message.fill('line\n'.repeat(60));
  expect(await heightOf(box)).toBe(initial + 150);
  await expect(page.getByTestId('commit-button')).toBeInViewport({ ratio: 1 });

  await edge.press('ArrowUp');
  await expect.poll(() => heightOf(box)).toBe(initial + 166);
  await dragBy(-700);
  await expect.poll(() => heightOf(box)).toBe(480);
  await dragBy(700);
  await expect(page.getByTestId('commit-button')).toBeInViewport({ ratio: 1 });
  expect(await heightOf(message)).toBeGreaterThan(30);

  // A low dock has no room to share, so the chosen size waits there.
  const size = page.viewportSize();
  await page.setViewportSize({ width: 626, height: 200 });
  await expect(edge).toBeHidden();
  await expect.poll(() => heightOf(message)).toBeLessThan(40);
  if (size) await page.setViewportSize(size);

  await message.fill('');
  await edge.dblclick();
  await expect.poll(() => heightOf(box)).toBe(initial);
});

test('the commit form starts collapsed while idle and follows staged work', async ({ page }) => {
  const repo = changedRepository();
  await open(page, repo);
  const expand = page.getByTestId('commit-expand-button');

  await expect(expand).toContainText('Commit');
  await expect(expand).toContainText('Nothing staged');
  await expect(page.getByTestId('commit-box')).toHaveCount(0);

  await expand.click();
  await expect(page.getByTestId('commit-box')).toBeVisible();
  await expect(message(page)).toBeFocused();

  await page.getByTestId('commit-collapse-button').click();
  await expect(expand).toBeVisible();
  await expect(expand).toBeFocused();

  await row(page, 'unstaged', 'a.txt').hover();
  await page.getByTestId('changes-file-stage-button-a.txt').click();
  await expect(page.getByTestId('commit-box')).toBeVisible();
  await page.getByTestId('commit-collapse-button').click();
  await expect(expand).toBeVisible();
  await expect(expand).toContainText('1 staged');
  await expect(expand).toBeFocused();
  await expand.click();
  await expect(page.getByTestId('commit-box')).toBeVisible();

  await row(page, 'staged', 'a.txt').hover();
  await page.getByTestId('changes-file-unstage-button-a.txt').click();
  await expect(expand).toBeVisible();
  await expect(page.getByTestId('commit-box')).toHaveCount(0);
});

test('the message takes no typing while the last commit is being read', async ({ page }) => {
  const repo = changedRepository();
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/service/head', async (route) => {
    await held;
    await route.continue();
  });
  await open(page, repo);
  await writeCommitMessage(page, 'typed');

  await page.getByRole('checkbox', { name: 'Amend last commit' }).click();
  await expect(message(page)).not.toBeEditable();
  release();

  await expect(message(page)).toHaveValue('base');
  await expect(message(page)).toBeEditable();
});

test('a filter shows how many files the commit takes', async ({ page }) => {
  const repo = changedRepository();
  git(repo, 'add', '-A');
  await open(page, repo);

  await page.getByTestId('changes-filter-button').click();
  await page.getByTestId('changes-filter').getByRole('searchbox').fill('a.txt');

  await expect(page.getByTestId('changes-group-toggle-staged')).toContainText('1');
  await expect(page.getByTestId('commit-hint')).toHaveText('3 staged');
});

test('Skip hooks sits beside Amend as a checkbox, and goes while a conflict cannot be committed', async ({ page }) => {
  const repo = identify(repository({ 'a.txt': 'a\n' }));
  git(repo, 'switch', '-qc', 'topic');
  commitFile(repo, 'a.txt', 'topic\n');
  git(repo, 'switch', '-q', 'main');
  commitFile(repo, 'a.txt', 'main\n');
  await open(page, repo);
  await writeCommitMessage(page, 'later');
  await expect(page.getByRole('checkbox', { name: 'Amend last commit' })).toBeVisible();
  const skip = page.getByRole('checkbox', { name: 'Skip hooks' });
  await expect(skip).not.toBeChecked();
  await skip.check();
  await expect(skip).toBeChecked();

  git(repo, 'merge', '-q', 'topic');

  await expect(page.getByTestId('changes-file-row-conflicted-a.txt')).toBeVisible();
  await expect(skip).toHaveCount(0);
});
