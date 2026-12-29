import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { git, repository, temporaryFolder, write } from '../service/harness.ts';
import type { Page } from '@playwright/test';
import { commitFile, expect, headerMenu, open, test, withRemote, writeCommitMessage } from './fixtures.ts';

/** `src/app.ts` is partly staged, and `src/util.ts` and `notes.txt` only changed on disk. */
function changedRepository(): string {
  const body = Array.from({ length: 30 }, (_, index) => `const value${index} = ${index};`).join('\n');
  const repo = repository({ 'src/app.ts': `${body}\n`, 'src/util.ts': 'export const one = 1;\n' });
  write(repo, 'src/app.ts', `${body}\nconst staged = true;\n`);
  git(repo, 'add', 'src/app.ts');
  write(repo, 'src/app.ts', `${body.replace('value2 = 2;', 'value2 = 200;')}\nconst staged = true;\n`);
  write(repo, 'src/util.ts', 'export const one = 2;\n');
  write(repo, 'notes.txt', 'remember\n');
  return repo;
}

test('lists both groups and opens a diff in each mode', async ({ page, viewport }) => {
  await open(page, changedRepository());

  await expect(page.getByTestId('changes-group-toggle-staged')).toContainText('1');
  await expect(page.getByTestId('changes-group-toggle-unstaged')).toContainText('3');
  await page.getByTestId('changes-file-row-unstaged-src/app.ts').click();

  const unified = page.getByTestId('diff-view-unified');
  await expect(unified).toContainText('const value2 = 200;');
  await expect(unified).not.toContainText('value20 = 20;');

  if ((viewport?.width ?? 0) < 600) return;
  await page.getByTestId('diff-split-button').click();
  const split = page.getByTestId('diff-view-split');
  await expect(page.getByTestId('diff-split-left-title')).toHaveText('Staged version');
  await expect(page.getByTestId('diff-split-right-title')).toHaveText('Your file');
  await expect(split).toContainText('value20 = 20;');
  await expect(split.locator('mark')).toHaveText(['2', '200']);
});

test('a hovered file row is tinted less than the open one', async ({ page }) => {
  await open(page, changedRepository());
  const fileRow = page.getByTestId('changes-file-row-unstaged-notes.txt');
  const container = fileRow.locator('..');
  const background = () => container.evaluate((element) => getComputedStyle(element).backgroundColor);

  await expect(fileRow).toHaveCSS('cursor', 'default');
  const resting = await background();
  await fileRow.hover();
  const hovered = await background();
  expect(hovered).not.toBe(resting);

  await fileRow.click();
  await expect(fileRow).toHaveAttribute('aria-current', 'true');
  expect(await background()).not.toBe(resting);
  expect(await background()).not.toBe(hovered);
});

test('repo tabs use the SDK pill track and arrow keys move between them', async ({ page }) => {
  await open(page, changedRepository());
  await expect(page.locator('.view-tabs .oc-sdk-tabs')).toHaveAttribute('data-track', 'true');
  await page.getByTestId('view-tab-changes').focus();
  await page.keyboard.press('ArrowRight');

  await expect(page.getByTestId('view-tab-history')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('view-tab-history')).toBeFocused();
});

test('colours file names by their status', async ({ page }) => {
  await open(page, changedRepository());

  await expect(page.getByTestId('changes-file-row-staged-src/app.ts').locator('.path-name')).toHaveCSS('color', 'oklch(0.76882 0.117452 216.467)');
  await expect(page.getByTestId('changes-file-row-unstaged-src/util.ts').locator('.path-name')).toHaveCSS('color', 'oklch(0.76882 0.117452 216.467)');
  await expect(page.getByTestId('changes-file-row-unstaged-src/util.ts').locator('.path-folder')).toHaveCSS('color', 'rgb(154, 151, 141)');
  await expect(page.getByTestId('changes-file-row-unstaged-notes.txt').locator('.path-name')).toHaveCSS('color', 'oklch(0.750255 0.220178 29.976)');
});

test('a staged diff compares the last commit with the index', async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 600, 'a narrow diff is always unified');
  await open(page, changedRepository());

  await page.getByTestId('changes-file-row-staged-src/app.ts').click();
  await page.getByTestId('diff-split-button').click();

  await expect(page.getByTestId('diff-split-left-title')).toHaveText('Last commit');
  await expect(page.getByTestId('diff-split-right-title')).toHaveText('Staged version');
});

test('the open diff follows the file without a reload', async ({ page }) => {
  const repo = changedRepository();
  await open(page, repo);
  await page.getByTestId('changes-file-row-unstaged-src/util.ts').click();
  await expect(page.getByTestId('diff-view-unified')).toContainText('one = 2;');

  write(repo, 'src/util.ts', 'export const one = 3;\n');

  await expect(page.getByTestId('diff-view-unified')).toContainText('one = 3;');
});

test('filters both groups and clears with Escape', async ({ page }) => {
  await open(page, changedRepository());

  await page.getByTestId('changes-filter-button').click();
  const box = page.getByTestId('changes-filter').getByRole('searchbox');
  await box.fill('util');
  await expect(page.getByTestId('changes-match-count')).toHaveText('1 file matches');
  await expect(page.getByTestId('changes-file-row-unstaged-src/util.ts')).toBeVisible();
  await expect(page.getByTestId('changes-file-row-unstaged-notes.txt')).toHaveCount(0);

  await box.fill('nothing-here');
  await expect(page.getByTestId('changes-no-match')).toBeVisible();

  await box.press('Escape');
  await expect(page.getByTestId('changes-file-row-unstaged-notes.txt')).toBeVisible();
});

test('switches to a tree and back', async ({ page }) => {
  await open(page, changedRepository());

  await page.getByTestId('header-menu').getByRole('button').click();
  await page.getByRole('menuitem', { name: 'View as tree' }).click();

  const row = page.getByTestId('changes-file-row-unstaged-src/util.ts');
  await expect(row).toContainText('util.ts');
  await expect(row).not.toContainText('src/util.ts');
  await page.getByTestId('changes-folder-toggle-unstaged-src').click();
  await expect(row).toHaveCount(0);
  await expect(page.getByTestId('changes-folder-toggle-unstaged-src')).toHaveText('src2');

  await page.getByTestId('header-menu').getByRole('button').click();
  await page.getByRole('menuitem', { name: 'View as list' }).click();
  await expect(row.locator('.path > span')).toHaveText(['util.ts', 'src']);
});

test('above 50 files opens as a tree with a filter and keeps the group header in view', async ({ page }) => {
  const repo = repository({ 'a.txt': 'a\n' });
  for (let index = 0; index < 60; index += 1) write(repo, `deep/er/file-${String(index).padStart(2, '0')}.txt`, 'x\n');
  await open(page, repo);

  await expect(page.getByTestId('changes-folder-toggle-unstaged-deep/er')).toBeVisible();
  await expect(page.getByTestId('changes-filter').getByRole('searchbox')).toHaveAttribute('placeholder', 'Filter 60 files');

  await page.getByTestId('changes-list').evaluate((list) => list.scrollTo(0, list.scrollHeight));
  await expect(page.getByTestId('changes-file-row-unstaged-deep/er/file-59.txt')).toBeInViewport();
  await expect(page.getByTestId('changes-group-toggle-unstaged')).toBeInViewport();
});

test('a large diff loads when asked', async ({ page }) => {
  const repo = repository({ 'a.txt': '' });
  write(repo, 'a.txt', 'line\n'.repeat(3001));
  await open(page, repo);

  await page.getByTestId('changes-file-row-unstaged-a.txt').click();
  await expect(page.getByTestId('diff-large')).toContainText('3,001 changed lines');
  await page.getByTestId('diff-load-button').getByRole('button').click();

  await expect(page.getByTestId('diff-view-unified')).toContainText('line');
});

test('a binary file, a rename and a nested repository explain themselves', async ({ page }) => {
  const repo = repository({ 'old.txt': 'a\nb\nc\n' });
  git(repo, 'mv', 'old.txt', 'new.txt');
  write(repo, 'logo.bin', Buffer.from([0, 1, 2]));
  write(repo, 'inner/x.txt', 'x\n');
  git(join(repo, 'inner'), 'init', '-q');
  await open(page, repo);

  await page.getByTestId('changes-file-row-unstaged-logo.bin').click();
  await expect(page.getByTestId('diff-binary')).toContainText('logo.bin · 3 B');
  await page.getByTestId('diff-copy-path-button').getByRole('button').click();
  expect(await page.evaluate(() => window.harness.clipboard)).toEqual(['logo.bin']);
  if (await page.getByTestId('diff-back-button').isVisible()) await page.getByTestId('diff-back-button').click();

  await page.getByTestId('changes-file-row-staged-new.txt').click();
  await expect(page.getByTestId('diff-title')).toHaveText('old.txt → new.txt');
  await expect(page.getByTestId('diff-unchanged')).toBeVisible();
  if (await page.getByTestId('diff-back-button').isVisible()) await page.getByTestId('diff-back-button').click();

  await page.getByTestId('changes-file-row-unstaged-inner').click();
  await expect(page.getByTestId('diff-nested')).toContainText('This folder is its own repository.');
});

/** A plain folder holding `web` with a staged and a changed file, `api` with one change, and a clean `docs`. */
function folderOfRepositories(): string {
  const folder = temporaryFolder();
  for (const name of ['web', 'api', 'docs']) {
    const repo = join(folder, name);
    mkdirSync(repo);
    git(repo, 'init', '-q');
    git(repo, 'symbolic-ref', 'HEAD', `refs/heads/${name}-branch`);
    write(repo, 'app.ts', `export const name = '${name}';\n`);
    git(repo, 'add', 'app.ts');
    git(repo, 'commit', '-qm', 'base');
  }
  write(join(folder, 'web'), 'app.ts', "export const name = 'web edited';\n");
  write(join(folder, 'web'), 'new.ts', 'export {};\n');
  git(join(folder, 'web'), 'add', 'new.ts');
  write(join(folder, 'api'), 'app.ts', "export const name = 'api edited';\n");
  return folder;
}

test('lists the changes of every repository in a folder, by group and repository', async ({ page }) => {
  await open(page, folderOfRepositories());

  await expect(page.getByTestId('changes-group-toggle-staged')).toContainText('1');
  await expect(page.getByTestId('changes-group-toggle-unstaged')).toContainText('2');
  await expect(page.getByTestId('changes-repo-branch-unstaged-api')).toHaveText('api-branch');
  await expect(page.getByTestId('changes-group-toggle-staged')).toContainText('in 1 repository');
  await expect(page.getByTestId('changes-repo-clean-docs')).toHaveCount(0);
  await page.getByTestId('changes-group-toggle-clean').click();
  await expect(page.getByTestId('changes-repo-clean-docs')).toContainText('docs-branch');

  // Both repositories hold an `app.ts`, and each opens its own.
  await page.getByTestId('changes-file-row-unstaged-api/app.ts').click();
  await expect(page.getByTestId('diff-view-unified')).toContainText('api edited');
  await expect(page.getByTestId('diff-repo')).toHaveText('api');
  await expect(page.getByTestId('changes-file-row-unstaged-web/app.ts').and(page.locator('[aria-current="true"]'))).toHaveCount(0);
  if (await page.getByTestId('diff-back-button').isVisible()) await page.getByTestId('diff-back-button').click();
  await page.getByTestId('changes-file-row-unstaged-web/app.ts').click();
  await expect(page.getByTestId('diff-view-unified')).toContainText('web edited');
});

test('files start below the name of their repository, which a long branch does not cut off', async ({ page }) => {
  const folder = folderOfRepositories();
  git(join(folder, 'api'), 'branch', '-m', 'feature/12860-a-branch-name-too-long-for-any-list-of-this-width');
  await page.setViewportSize({ width: 320, height: 800 });
  await open(page, folder);

  const name = page.getByTestId('changes-repo-toggle-unstaged-api').locator('.repo-name');
  await expect(name).toBeVisible();
  expect(await name.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  const file = page.getByTestId('changes-file-row-unstaged-api/app.ts').locator('.path-name');
  expect((await file.boundingBox())?.x).toBeGreaterThan((await name.boundingBox())?.x ?? Infinity);
});

test('closes one repository within one group', async ({ page }) => {
  await open(page, folderOfRepositories());

  await page.getByTestId('changes-repo-toggle-unstaged-web').click();

  await expect(page.getByTestId('changes-file-row-unstaged-web/app.ts')).toHaveCount(0);
  await expect(page.getByTestId('changes-file-row-staged-web/new.ts')).toBeVisible();
  await expect(page.getByTestId('changes-file-row-unstaged-api/app.ts')).toBeVisible();
});

test('the header menu ticks the view and sort in use', async ({ page }) => {
  await open(page, changedRepository());
  const openMenu = () => page.getByTestId('header-menu').getByRole('button').click();
  const ticked = page.getByRole('menuitem').filter({ hasText: '✓' });

  await openMenu();
  await expect(ticked).toHaveText(['View as list✓', 'Sort by path✓']);
  await page.getByRole('menuitem', { name: 'View as tree' }).click();
  await openMenu();
  await page.getByRole('menuitem', { name: 'Sort by status' }).click();
  await openMenu();

  await expect(ticked).toHaveText(['View as tree✓', 'Sort by status✓']);
});

test('each file shows the icon of its type, made for the theme', async ({ page }) => {
  const repo = repository();
  const icons = {
    'src/app.ts': 'typescript',
    'package-lock.json': 'npm',
    'main.abap': 'abap',
    constructor: 'document',
  };
  for (const path of Object.keys(icons)) write(repo, path, 'x\n');
  const icon = (path: string) => page.getByTestId(`changes-file-row-unstaged-${path}`).locator('use');
  await open(page, repo);

  for (const [path, name] of Object.entries(icons)) {
    await expect(icon(path)).toHaveAttribute('href', `#${name}`);
    // The symbol it points at is in the page and draws something.
    expect(await icon(path).evaluate((use: SVGUseElement) => use.getBBox().width)).toBeGreaterThan(0);
  }
  await page.getByTestId('changes-file-row-unstaged-src/app.ts').click();
  await expect(page.getByTestId('diff-pane').locator('use')).toHaveAttribute('href', '#typescript');

  await page.goto(`/?dir=${encodeURIComponent(repo)}&theme=light`);
  await expect(icon('main.abap')).toHaveAttribute('href', '#abap_light');
});

test('one column on a narrow frame, with a way back', async ({ page, viewport }) => {
  await open(page, changedRepository());
  const isNarrow = (viewport?.width ?? 0) < 600;

  await expect(page.getByTestId('diff-pane')).toHaveCount(isNarrow ? 0 : 1);
  await page.getByTestId('changes-file-row-unstaged-notes.txt').click();
  await expect(page.getByTestId('diff-view-unified')).toContainText('remember');
  await expect(page.getByTestId('diff-back-button')).toHaveCount(isNarrow ? 1 : 0);

  if (isNarrow) {
    await page.getByTestId('diff-back-button').click();
    await expect(page.getByTestId('diff-pane')).toHaveCount(0);
  }
});

test('a clean tree offers only what is left to sync', async ({ page }) => {
  const { repo, pushFromOther } = withRemote();
  const oid = pushFromOther('b.txt', 'b\n');
  await open(page, repo);
  const click = (testId: string) => page.getByTestId(testId).getByRole('button').click();

  await expect(page.getByTestId('changes-clean')).toContainText('Nothing to commit');
  await expect(page.getByTestId('changes-clean-pull-button')).toHaveCount(0);
  await expect(page.getByTestId('diff-empty')).toHaveCount(0);

  await click('changes-clean-fetch-button');
  const pull = page.getByTestId('changes-clean-pull-button');
  await expect(pull).toContainText('Pull 1 commit');
  await expect(page.getByTestId('changes-clean-fetch-button')).toHaveCount(0);
  await pull.click();
  await expect.poll(() => git(repo, 'rev-parse', 'HEAD').trim()).toBe(oid);
  await expect(pull).toHaveCount(0);

  commitFile(repo, 'c.txt', 'c\n');
  const push = page.getByTestId('changes-clean-push-button');
  await expect(push).toContainText('Push 1 commit');
  await push.click();
  await expect(push).toHaveCount(0);
});

test('a clean tree with no remote offers nothing to sync', async ({ page }) => {
  await open(page, repository({ 'a.txt': 'a\n' }));

  await expect(page.getByTestId('changes-clean')).toBeVisible();
  await expect(page.getByTestId('changes-clean').getByRole('button')).toHaveCount(0);
});

test('the header menu opens a keyboard shortcuts reference', async ({ page }) => {
  await open(page, changedRepository());
  await page.getByTestId('header-menu').getByRole('button').click();
  await page.getByRole('menuitem', { name: 'Keyboard shortcuts' }).click();
  const dialog = page.getByTestId('shortcuts-dialog');
  const keys = (label: string) => dialog.locator('.shortcut-row').filter({ hasText: label }).locator('kbd');

  await expect(dialog).toContainText('Keys for the focused list, diff, menu or commit box.');
  await expect(keys('Stage or unstage the focused file')).toHaveText(['Space']);
  await expect(keys('Open the context menu')).toHaveText(['Shift', 'F10']);
  await expect(keys('Find in the open diff')).toHaveText(['Ctrl', 'F']);
  await expect(keys('Move between changed lines')).toHaveText(['↑', '↓']);
  await expect(keys('Extend the selected lines')).toHaveText(['Shift', '↑', '↓', 'Enter']);
  await expect(keys('Commit or continue from the message box')).toHaveText(['Ctrl', 'Enter']);
  await expect(keys('Move a commit up or down in Edit commits')).toHaveText(['Alt', '↑', '↓']);
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
});

test('follows the chat to another folder', async ({ page }) => {
  await open(page, changedRepository());
  await expect(page.getByTestId('branch-name')).toHaveText('main');

  const other = repository({ 'z.txt': 'z\n' });
  git(other, 'checkout', '-qb', 'topic');
  await page.evaluate((folder) => window.harness.setDirectory(folder), other);

  await expect(page.getByTestId('branch-name')).toHaveText('topic');
  await expect(page.getByTestId('changes-clean')).toContainText('Nothing to commit');
});

test('shows another worktree of the repository when picked', async ({ page }) => {
  const repo = changedRepository();
  git(repo, 'worktree', 'add', '-qb', 'side', join(temporaryFolder(), 'side-tree'));
  await open(page, repo);

  await page.getByTestId('worktree-select').getByRole('button').click();
  await page.getByRole('option', { name: /side-tree/ }).click();

  await expect(page.getByTestId('branch-name')).toHaveText('side');
  await expect(page.getByTestId('changes-clean')).toBeVisible();
});

test('the worktree selector is labelled and marks the main worktree', async ({ page }) => {
  const repo = changedRepository();
  git(repo, 'worktree', 'add', '-qb', 'side', join(temporaryFolder(), 'side-tree'));
  await open(page, repo);

  const select = page.getByTestId('worktree-select');
  await expect(select.getByRole('button', { name: 'Worktree' })).toBeVisible();
  await select.getByRole('button').click();
  await expect(page.getByRole('option')).toHaveCount(2);
  await expect(page.getByRole('option', { name: /side-tree/ })).toContainText('side');
  await expect(page.getByRole('option', { name: new RegExp(basename(repo)) })).toContainText('Main');
});

test('switching worktree keeps the open view', async ({ page }) => {
  const repo = changedRepository();
  git(repo, 'worktree', 'add', '-qb', 'side', join(temporaryFolder(), 'side-tree'));
  await open(page, repo);
  await page.getByTestId('view-tab-history').click();
  await expect(page.getByTestId('history-list')).toBeVisible();

  await page.getByTestId('worktree-select').getByRole('button').click();
  await page.getByRole('option', { name: /side-tree/ }).click();

  await expect(page.getByTestId('branch-name')).toHaveText('side');
  await expect(page.getByTestId('view-tab-history')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('history-list')).toBeVisible();
});

test('a chosen worktree ends when the chat folder changes', async ({ page }) => {
  const repo = changedRepository();
  git(repo, 'worktree', 'add', '-qb', 'side', join(temporaryFolder(), 'side-tree'));
  const other = repository({ 'z.txt': 'z\n' });
  await open(page, repo);
  await page.getByTestId('worktree-select').getByRole('button').click();
  await page.getByRole('option', { name: /side-tree/ }).click();
  await expect(page.getByTestId('branch-name')).toHaveText('side');

  await page.evaluate((folder) => window.harness.setDirectory(folder), other);
  await expect(page.getByTestId('branch-name')).toHaveText('main');
  await page.evaluate((folder) => window.harness.setDirectory(folder), repo);
  await expect(page.getByTestId('branch-name')).toHaveText('main');
});

test('a commit draft survives switching worktrees from a repository subfolder', async ({ page }) => {
  const repo = repository({ 'sub/a.txt': 'a\n' });
  write(repo, 'sub/a.txt', 'b\n');
  git(repo, 'worktree', 'add', '-qb', 'side', join(temporaryFolder(), 'side-tree'));
  await open(page, join(repo, 'sub'));
  await writeCommitMessage(page, 'half a thought');

  await page.getByTestId('worktree-select').getByRole('button').click();
  await page.getByRole('option', { name: /side-tree/ }).click();
  await expect(page.getByTestId('branch-name')).toHaveText('side');
  await page.getByTestId('worktree-select').getByRole('button').click();
  await page.getByRole('option', { name: new RegExp(basename(repo)) }).click();

  await expect(page.getByTestId('branch-name')).toHaveText('main');
  await expect(page.getByTestId('commit-message')).toHaveValue('half a thought');
});

test('a worktree that disappears before it is read can go back to the chat folder', async ({ page }) => {
  const repo = changedRepository();
  const tree = join(temporaryFolder(), 'side-tree');
  git(repo, 'worktree', 'add', '-qb', 'side', tree);
  await open(page, repo);
  await page.getByTestId('worktree-select').getByRole('button').click();
  rmSync(tree, { recursive: true, force: true });
  await page.getByRole('option', { name: /side-tree/ }).click();

  await expect(page.getByTestId('repo-error')).toBeVisible();
  await page.getByTestId('worktree-back-button').click();
  await expect(page.getByTestId('branch-name')).toHaveText('main');
  await expect(page.getByTestId('changes-file-row-unstaged-notes.txt')).toBeVisible();
});

test('a worktree of a repository in a folder holding several can be opened and left', async ({ page }) => {
  const folder = folderOfRepositories();
  const tree = join(temporaryFolder(), 'web-side');
  git(join(folder, 'web'), 'worktree', 'add', '-q', '-b', 'side', tree);
  await open(page, folder);

  await page.getByTestId('changes-repo-toggle-unstaged-web').hover();
  await page.getByTestId('changes-repo-menu-button-unstaged-web').click();
  await page.getByRole('menuitem', { name: /Open worktree web-side/ }).click();

  await expect(page.getByTestId('branch-name')).toHaveText('side');
  await expect(page.getByTestId('worktree-back-button')).toBeVisible();
  await expect(page.getByTestId('worktree-delete-button')).toBeVisible();
  await page.getByTestId('worktree-back-button').click();
  await expect(page.getByTestId('changes-repo-toggle-unstaged-web')).toBeVisible();
  await expect(page.getByTestId('worktree-back-button')).toHaveCount(0);
});

test('deletes a worktree opened from a folder holding several repositories', async ({ page }) => {
  const folder = folderOfRepositories();
  const web = join(folder, 'web');
  const tree = join(temporaryFolder(), 'web-side');
  git(web, 'worktree', 'add', '-q', '-b', 'side', tree);
  write(tree, 'side.txt', 'side\n');
  await open(page, folder);

  await page.getByTestId('changes-repo-toggle-unstaged-web').hover();
  await page.getByTestId('changes-repo-menu-button-unstaged-web').click();
  await page.getByRole('menuitem', { name: /Open worktree web-side/ }).click();
  await expect(page.getByTestId('branch-name')).toHaveText('side');

  await page.getByTestId('worktree-delete-button').click();
  const dialog = page.getByTestId('worktree-delete-dialog');
  await expect(dialog).toContainText(tree);
  await expect(dialog).toContainText('1 file with uncommitted changes will be lost.');
  await expect(page.getByTestId('dialog-files')).toContainText('side.txt');
  await page.getByTestId('worktree-delete-dialog-confirm').getByRole('button').click();

  await expect(page.getByTestId('changes-repo-toggle-unstaged-web')).toBeVisible();
  await expect(page.getByTestId('worktree-back-button')).toHaveCount(0);
  expect(existsSync(tree)).toBe(false);
  expect(git(web, 'branch', '--list', 'side').trim()).toBe('side');
  await expect.poll(() => page.evaluate(() => window.harness.toasts)).toContain('Deleted worktree web-side');

  await page.getByTestId('changes-repo-toggle-unstaged-web').hover();
  await page.getByTestId('changes-repo-menu-button-unstaged-web').click();
  await expect(page.getByRole('menuitem', { name: /Open worktree web-side/ })).toHaveCount(0);
});

test('deletes a non-main worktree after naming its folder and uncommitted files', async ({ page }) => {
  const repo = changedRepository();
  const tree = join(temporaryFolder(), 'side-tree');
  git(repo, 'worktree', 'add', '-qb', 'side', tree);
  write(tree, 'side.txt', 'side\n');
  write(tree, 'untracked.txt', 'untracked\n');
  await open(page, repo);
  await expect(page.getByTestId('worktree-delete-button')).toHaveCount(0);

  await page.getByTestId('worktree-select').getByRole('button').click();
  await page.getByRole('option', { name: /side-tree/ }).click();
  await expect(page.getByTestId('branch-name')).toHaveText('side');
  await page.getByTestId('worktree-delete-button').click();

  const dialog = page.getByTestId('worktree-delete-dialog');
  await expect(dialog).toContainText(tree);
  await expect(dialog).toContainText('2 files with uncommitted changes will be lost.');
  await expect(page.getByTestId('dialog-files')).toContainText('side.txt');
  await expect(page.getByTestId('dialog-files')).toContainText('untracked.txt');
  await page.getByTestId('worktree-delete-dialog-cancel').getByRole('button').click();
  await expect(dialog).toHaveCount(0);
  expect(existsSync(tree)).toBe(true);

  await page.getByTestId('worktree-delete-button').click();
  await page.getByTestId('worktree-delete-dialog-confirm').getByRole('button').click();

  await expect(page.getByTestId('branch-name')).toHaveText('main');
  expect(existsSync(tree)).toBe(false);
  expect(git(repo, 'branch', '--list', 'side').trim()).toBe('side');
  await expect.poll(() => page.evaluate(() => window.harness.toasts)).toContain('Deleted worktree side-tree');
});

test('a clean worktree is deleted after a confirmation with no changes listed', async ({ page }) => {
  const repo = repository({ 'a.txt': 'a\n' });
  const tree = join(temporaryFolder(), 'side-tree');
  git(repo, 'worktree', 'add', '-q', '-b', 'side', tree);
  await open(page, repo);

  await page.getByTestId('worktree-select').getByRole('button').click();
  await page.getByRole('option', { name: /side-tree/ }).click();
  await page.getByTestId('worktree-delete-button').click();

  const dialog = page.getByTestId('worktree-delete-dialog');
  await expect(dialog).toContainText('It has no uncommitted changes.');
  await expect(page.getByTestId('dialog-files')).toHaveCount(0);
  await page.getByTestId('worktree-delete-dialog-cancel').getByRole('button').click();
  await expect(dialog).toHaveCount(0);
});

test('the worktree holding the open chat cannot be deleted here', async ({ page }) => {
  const repo = repository({ 'a.txt': 'a\n' });
  const tree = join(temporaryFolder(), 'side-tree');
  git(repo, 'worktree', 'add', '-q', '-b', 'side', tree);
  await open(page, tree);

  await expect(page.getByTestId('branch-name')).toHaveText('side');
  await expect(page.getByTestId('worktree-delete-button')).toHaveCount(0);
  await page.getByTestId('worktree-select').getByRole('button').click();
  await page.getByRole('option', { name: new RegExp(basename(repo)) }).click();
  await expect(page.getByTestId('branch-name')).toHaveText('main');
  await expect(page.getByTestId('worktree-delete-button')).toHaveCount(0);
});

test('initializes a folder that has no repository', async ({ page }) => {
  await open(page, temporaryFolder());

  await expect(page.getByTestId('repo-none')).toContainText('Not a Git repository');
  await page.getByTestId('repo-initialize-button').getByRole('button').click();

  await expect(page.getByTestId('changes-clean')).toBeVisible();
});

test('asks before initializing inside another repository', async ({ page }) => {
  const repo = repository({ 'sub/a.txt': 'a\n' });
  await open(page, join(repo, 'sub'));
  await expect(page.getByTestId('changes-clean')).toBeVisible();

  await page.getByTestId('header-menu').getByRole('button').click();
  await page.getByRole('menuitem', { name: 'Initialize repository' }).click();
  await expect(page.getByTestId('init-dialog')).toContainText(repo);
  await page.getByTestId('init-dialog-confirm').getByRole('button').click();

  // The folder is now its own repository, where `a.txt` is new.
  await expect(page.getByTestId('changes-file-row-unstaged-a.txt')).toBeVisible();
});

test('says when no folder is open', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByTestId('repo-no-folder')).toContainText('Open a project or chat to see its changes.');
});

test('stops reading the repository while the host hides the frame', async ({ page }) => {
  let reads = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/service/state')) reads += 1;
  });
  await page.goto(`/framed?dir=${encodeURIComponent(changedRepository())}`);
  await expect.poll(() => reads, { timeout: 10_000 }).toBeGreaterThan(1);

  await page.getByTestId('host-pane').evaluate((pane) => (pane.style.display = 'none'));
  // A request already scheduled may still go out, so wait for one full quiet period.
  let quietAt = -1;
  await expect
    .poll(() => {
      const isQuiet = reads === quietAt;
      quietAt = reads;
      return isQuiet;
    }, { intervals: [4000], timeout: 15_000 })
    .toBe(true);

  await page.getByTestId('host-pane').evaluate((pane) => (pane.style.display = ''));
  const hidden = reads;
  await expect.poll(() => reads, { timeout: 10_000 }).toBeGreaterThan(hidden);
});

test('shows a change made on disk under the see-through layer the host draws over a panel', async ({ page }) => {
  const repo = changedRepository();
  await page.goto(`/framed?dir=${encodeURIComponent(repo)}`);
  await page.getByTestId('host-pane').evaluate((pane) => {
    const layer = document.createElement('div');
    layer.style.cssText = 'position: fixed; inset: 0; z-index: 1; pointer-events: none';
    pane.append(layer);
  });
  const panel = page.frameLocator('iframe');
  await expect(panel.getByTestId('changes-file-row-unstaged-notes.txt')).toBeVisible();
  // Past the first reads, so only the regular ones are left.
  await page.waitForTimeout(4000);

  write(repo, 'late.txt', 'late\n');

  await expect(panel.getByTestId('changes-file-row-unstaged-late.txt')).toBeVisible({ timeout: 8000 });
});

test('the initialize question does not follow the chat to another folder', async ({ page }) => {
  const repo = repository({ 'sub/a.txt': 'a\n' });
  await open(page, join(repo, 'sub'));
  await page.getByTestId('header-menu').getByRole('button').click();
  await page.getByRole('menuitem', { name: 'Initialize repository' }).click();
  await expect(page.getByTestId('init-dialog')).toBeVisible();

  const other = changedRepository();
  await page.evaluate((folder) => window.harness.setDirectory(folder), other);

  await expect(page.getByTestId('init-dialog')).toHaveCount(0);
});

test('keeps reading the repository while its own question is open', async ({ page }) => {
  const repo = repository({ 'sub/a.txt': 'a\n' });
  let reads = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/service/state')) reads += 1;
  });
  await open(page, join(repo, 'sub'));
  await page.getByTestId('header-menu').getByRole('button').click();
  await page.getByRole('menuitem', { name: 'Initialize repository' }).click();
  await expect(page.getByTestId('init-dialog')).toBeVisible();
  const before = reads;

  await expect.poll(() => reads, { timeout: 12_000 }).toBeGreaterThan(before + 1);
});

test('a filter keeps its box when the list gets short', async ({ page }) => {
  const repo = repository({ 'a.txt': 'a\n' });
  for (let index = 0; index < 51; index += 1) write(repo, `file-${index}.txt`, 'x\n');
  await open(page, repo);
  const box = page.getByTestId('changes-filter').getByRole('searchbox');
  await box.fill('file-1');

  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'all');
  write(repo, 'a.txt', 'b\n');

  await expect(page.getByTestId('changes-no-match')).toBeVisible();
  await expect(box).toHaveValue('file-1');
});

test('a diff does not carry over to another folder', async ({ page }) => {
  await open(page, changedRepository());
  await page.getByTestId('changes-file-row-unstaged-notes.txt').click();
  await expect(page.getByTestId('diff-view-unified')).toBeVisible();

  const other = changedRepository();
  git(other, 'checkout', '-qb', 'topic');
  await page.evaluate((folder) => window.harness.setDirectory(folder), other);

  await expect(page.getByTestId('branch-name')).toHaveText('topic');
  await expect(page.getByTestId('diff-view-unified')).toHaveCount(0);
});

test('a diff that closed with its file does not reopen by itself', async ({ page }) => {
  const repo = changedRepository();
  await open(page, repo);
  await page.getByTestId('changes-file-row-unstaged-src/util.ts').click();
  await expect(page.getByTestId('diff-view-unified')).toBeVisible();

  git(repo, 'checkout', '--', 'src/util.ts');
  await expect(page.getByTestId('changes-file-row-unstaged-src/util.ts')).toHaveCount(0);
  write(repo, 'src/util.ts', 'export const one = 4;\n');

  await expect(page.getByTestId('changes-file-row-unstaged-src/util.ts')).toBeVisible();
  await expect(page.getByTestId('diff-view-unified')).toHaveCount(0);
});

test('the group header stays pinned when rows above it go away', async ({ page }) => {
  const repo = repository({ 'base.txt': 'a\n' });
  for (let index = 0; index < 10; index += 1) write(repo, `a${index}.txt`, 'x\n');
  git(repo, 'add', '-A');
  for (let index = 0; index < 40; index += 1) write(repo, `u${String(index).padStart(2, '0')}.txt`, 'x\n');
  await open(page, repo);
  // Well inside Changes.
  await page.getByTestId('changes-list').evaluate((list) => list.scrollTo(0, 800));
  await expect(page.getByTestId('changes-group-toggle-unstaged')).toBeInViewport();

  git(repo, 'reset', '-q', '--', 'a0.txt', 'a1.txt', 'a2.txt');

  // The row count stays the same, so nothing scrolls, but the Changes header moves up by three rows.
  await expect(page.getByTestId('changes-group-toggle-unstaged')).toContainText('43');
  await expect(page.getByTestId('changes-group-toggle-unstaged')).toBeInViewport();
});

test('clicking Refresh during a slow read keeps one request at a time', async ({ page }) => {
  let running = 0;
  let most = 0;
  let reads = 0;
  await page.route('**/service/state', async (route) => {
    running += 1;
    reads += 1;
    most = Math.max(most, running);
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    running -= 1;
    await route.fulfill({ response });
  });
  await open(page, changedRepository());

  for (let click = 0; click < 5; click += 1) await page.getByTestId('header-refresh-button').click();

  await expect.poll(() => reads, { timeout: 10_000 }).toBeGreaterThan(1);
  expect(most).toBe(1);
});

test('closing the folder during a read leaves no refreshing note', async ({ page }) => {
  await page.route('**/service/state', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await route.continue();
  });
  await open(page, changedRepository());
  await expect(page.getByTestId('repo-loading')).toBeVisible();

  await page.evaluate(() => window.harness.setDirectory(null));
  await expect(page.getByTestId('repo-no-folder')).toBeVisible();
  // Past the delay after which a slow read is announced.
  await page.waitForTimeout(1500);

  await expect(page.getByText('Refreshing status')).toHaveCount(0);
});

test('a submodule with edits and a change of line endings are named', async ({ page }) => {
  const inner = repository({ 'i.txt': 'one\n' });
  const repo = repository({ 'a.txt': 'one\r\n' });
  git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner, 'vendor');
  git(repo, 'commit', '-qm', 'submodule');
  write(repo, 'vendor/i.txt', 'edited\n');
  write(repo, 'a.txt', 'one\n');
  await open(page, repo);

  await page.getByTestId('changes-file-row-unstaged-a.txt').click();
  await expect(page.getByTestId('diff-line-endings')).toHaveText('Line endings changed from CRLF to LF.');
  if (await page.getByTestId('diff-back-button').isVisible()) await page.getByTestId('diff-back-button').click();

  await page.getByTestId('changes-file-row-unstaged-vendor').click();
  await expect(page.getByTestId('diff-submodule')).toContainText('vendor has uncommitted changes');
});

test('opens with the saved view and saves a change to it', async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 600, 'a narrow diff is always unified');
  const view = encodeURIComponent(JSON.stringify({ mode: 'split', isTree: true, sort: 'path' }));
  await page.goto(`/?view=${view}&dir=${encodeURIComponent(changedRepository())}`);
  await expect(page.getByTestId('changes-folder-toggle-unstaged-src')).toBeVisible();
  await page.getByTestId('changes-file-row-unstaged-src/util.ts').click();
  await expect(page.getByTestId('diff-view-split')).toBeVisible();

  await page.getByTestId('diff-split-button').click();

  await expect.poll(() => page.evaluate(() => window.harness.stored.get('view'))).toMatchObject({ mode: 'unified', isTree: true });
});

test('a diff opens at its first change and steps between changes', async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 600, 'a narrow diff is always unified');
  const body = Array.from({ length: 200 }, (_, index) => `  const value${index} = ${index};`).join('\n');
  const repo = repository({ 'long.ts': `export function long() {\n${body}\n}\n` });
  const edited = body.replace('value60 = 60;', 'value60 = 0;').replace('value150 = 150;', 'value150 = 0;');
  write(repo, 'long.ts', `export function long() {\n${edited}\n}\n`);
  await open(page, repo);
  await page.getByTestId('changes-file-row-unstaged-long.ts').click();
  await expect(page.getByTestId('diff-view-unified')).toContainText('58 unmodified lines');

  await page.getByTestId('diff-split-button').click();
  const split = page.getByTestId('diff-view-split');
  const count = page.getByTestId('diff-change-count');
  await expect(split.getByText('value60 = 60;')).toBeInViewport();
  await expect(count).toHaveText('1/2');
  await expect(page.getByTestId('diff-previous-change-button')).toBeDisabled();

  await page.getByTestId('diff-next-change-button').click();
  await expect(split.getByText('value150 = 150;')).toBeInViewport();
  await expect(count).toHaveText('2/2');
  await expect(page.getByTestId('diff-next-change-button')).toBeDisabled();

  await page.getByTestId('diff-previous-change-button').click();
  await expect(split.getByText('value60 = 60;')).toBeInViewport();
  await expect(count).toHaveText('1/2');
});

test('arrow keys step through the files', async ({ page, viewport }) => {
  await open(page, changedRepository());
  // The last file of Changes leads on to the first staged one, and back.
  await page.getByTestId('changes-file-row-unstaged-src/util.ts').focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('changes-file-row-staged-src/app.ts')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(page.getByTestId('changes-file-row-unstaged-src/util.ts')).toBeFocused();
  await page.getByTestId('changes-file-row-unstaged-src/app.ts').focus();
  await page.keyboard.press('ArrowUp');

  await expect(page.getByTestId('changes-file-row-unstaged-notes.txt')).toBeFocused();
  // Beside the list the diff follows. On a narrow frame it would cover the list, so it waits for Enter.
  const isWide = (viewport?.width ?? 0) >= 600;
  await expect(page.getByTestId('changes-file-row-unstaged-notes.txt')).toHaveAttribute('aria-current', String(isWide));
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('diff-title')).toHaveText('notes.txt');
});

test('the list resizes, stays within limits and keeps its width', async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 600, 'a narrow frame has one column');
  await open(page, changedRepository());
  const edge = page.getByTestId('list-resizer');
  // The grab area is centred on the edge, so the list ends at its middle.
  const listWidth = async () => {
    const box = await edge.boundingBox();
    return box ? Math.round(box.x + box.width / 2) : 0;
  };
  const dragTo = async (x: number) => {
    await edge.hover();
    await page.mouse.down();
    await page.mouse.move(x, 400, { steps: 5 });
    await page.mouse.up();
  };
  const stored = () => page.evaluate(() => window.harness.stored.get('view'));
  await expect(edge).toBeVisible();
  const initial = await listWidth();

  await dragTo(500);
  await expect.poll(listWidth).toBe(500);
  await expect.poll(stored).toMatchObject({ listWidth: 500 });

  await edge.press('ArrowLeft');
  await expect.poll(listWidth).toBe(484);

  await dragTo(20);
  await expect.poll(listWidth).toBe(200);
  await dragTo(1270);
  await expect.poll(listWidth).toBe(560);

  await edge.dblclick();
  await expect.poll(listWidth).toBe(initial);
  await expect.poll(stored).toMatchObject({ listWidth: null });
});

test('opens with the saved list width', async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 600, 'a narrow frame has one column');
  const view = encodeURIComponent(JSON.stringify({ listWidth: 500 }));
  await page.goto(`/?view=${view}&dir=${encodeURIComponent(changedRepository())}`);

  await expect(page.getByTestId('list-resizer')).toBeVisible();
  await expect.poll(async () => (await page.getByTestId('list-resizer').boundingBox())?.x).toBe(496);
});

// The frame OpenChamber gives its side panel: at its smallest, as it opens, and expanded beside the chat.
for (const { width, columns, hasSplit } of [
  { width: 320, columns: 1, hasSplit: false },
  { width: 626, columns: 2, hasSplit: false },
  { width: 906, columns: 2, hasSplit: true },
]) {
  test(`everything fits a ${width} px panel`, async ({ page, viewport }) => {
    test.skip((viewport?.width ?? 0) < 600, 'the width is set here, so one project is enough');
    await page.setViewportSize({ width, height: 700 });
    const repo = changedRepository();
    const long = 'packages/web/src/components/settings/OrganizationMemberInvitations.tsx';
    const content = (word: string) => `${word}\n${'same\n'.repeat(20)}${word}\n`;
    write(repo, long, content('old'));
    git(repo, 'add', long);
    git(repo, 'commit', '-qm', 'long', '--', long);
    // Two changes, so the diff header has its steps too.
    write(repo, long, content('new'));
    git(repo, 'checkout', '-qb', 'feature/a-long-branch-name-that-has-to-shorten-somewhere');
    await open(page, repo);
    const fits = async (testId: string) => {
      const box = await page.getByTestId(testId).boundingBox();
      expect(box && box.width > 0 && box.x >= 0 && box.x + box.width <= width, testId).toBe(true);
    };
    for (const id of ['branch-name', 'changes-filter-button', 'header-menu']) await fits(id);
    await page.getByTestId('header-menu').getByRole('button').click();
    await fits('header-menu');
    await expect(page.getByRole('menuitem', { name: 'Sort by status' })).toBeInViewport({ ratio: 1 });
    await page.getByRole('menuitem', { name: 'Keyboard shortcuts' }).click();
    const shortcuts = await page.getByTestId('shortcuts-dialog').boundingBox();
    expect(shortcuts && shortcuts.x >= 0 && shortcuts.x + shortcuts.width <= width && shortcuts.y >= 0 && shortcuts.y + shortcuts.height <= 700, 'shortcuts-dialog').toBe(true);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('shortcuts-dialog')).toHaveCount(0);

    await page.getByTestId(`changes-file-row-unstaged-${long}`).click();
    await expect(page.getByTestId('changes-list')).toBeVisible();
    for (const id of ['diff-title', 'diff-previous-change-button', 'diff-next-change-button', 'diff-wrap-button']) await fits(id);
    // Enough for the start of the file name.
    expect((await page.getByTestId('diff-title').boundingBox())?.width).toBeGreaterThan(80);
    await expect(page.getByTestId('diff-back-button')).toHaveCount(columns === 1 ? 1 : 0);
    await expect(page.getByTestId('diff-split-button')).toHaveCount(hasSplit ? 1 : 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });
}

test('side by side gives way to unified while the panel is narrow', async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 600, 'the width is set here, so one project is enough');
  await page.setViewportSize({ width: 906, height: 700 });
  await open(page, changedRepository());
  await page.getByTestId('changes-file-row-unstaged-src/util.ts').click();
  await page.getByTestId('diff-split-button').click();
  await expect(page.getByTestId('diff-view-split')).toBeVisible();

  await page.setViewportSize({ width: 626, height: 700 });
  await expect(page.getByTestId('diff-view-unified')).toBeVisible();

  await page.setViewportSize({ width: 906, height: 700 });
  await expect(page.getByTestId('diff-view-split')).toBeVisible();
});

test('code is coloured from the theme, also when a comment starts above the shown lines', async ({ page }) => {
  const words = Array.from({ length: 20 }, (_, index) => `word ${index}`).join('\n');
  const repo = repository({ 'a.ts': `/*\n${words}\n*/\nconst a = 1;\n`, 'a.unknown': 'const a = 1;\n' });
  write(repo, 'a.ts', `/*\n${words.replace('word 15', 'edited 15')}\n*/\nconst a = 1;\n`);
  write(repo, 'a.unknown', 'const a = 2;\n');
  await open(page, repo);
  const diff = page.getByTestId('diff-view-unified');

  await page.getByTestId('changes-file-row-unstaged-a.ts').click();
  await expect(diff).not.toContainText('/*');
  await expect(diff.getByText('edited 15')).toHaveCSS('color', 'rgb(125, 145, 125)');
  await expect(diff.getByText('word 15')).toHaveCSS('color', 'rgb(125, 145, 125)');
  if (await page.getByTestId('diff-back-button').isVisible()) await page.getByTestId('diff-back-button').click();

  // A language it does not know stays plain.
  await page.getByTestId('changes-file-row-unstaged-a.unknown').click();
  await expect(diff.getByText('const a = 2;')).toHaveCSS('color', 'rgb(219, 215, 204)');
});

/** A one-colour picture of the given size, as the browser itself draws it. */
async function picture(page: Page, width: number, height: number): Promise<Buffer> {
  const url = await page.evaluate(([w = 0, h = 0]) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
    canvas.getContext('2d')?.fillRect(0, 0, w / 2, h);
    return canvas.toDataURL('image/png');
  }, [width, height]);
  return Buffer.from(url.split(',')[1] ?? '', 'base64');
}

test('a changed picture shows both versions, a new one shows one, and a damaged one says so', async ({ page, viewport }) => {
  const repo = repository({ 'logo.png': await picture(page, 40, 20) });
  write(repo, 'logo.png', await picture(page, 60, 30));
  write(repo, 'new.png', await picture(page, 10, 10));
  write(repo, 'bad.png', Buffer.from([0, 1, 2]));
  await open(page, repo);
  const show = async (path: string) => {
    if (await page.getByTestId('diff-back-button').isVisible()) await page.getByTestId('diff-back-button').click();
    await page.getByTestId(`changes-file-row-unstaged-${path}`).click();
  };

  await show('logo.png');
  const [before, after] = [page.getByTestId('diff-image-old'), page.getByTestId('diff-image-new')];
  await expect(before).toContainText('Last commit40 × 20');
  await expect(after).toContainText('Your file60 × 30');
  const [left, right] = [await before.boundingBox(), await after.boundingBox()];
  if (!left || !right) throw new Error('a side is not drawn');
  if (viewport && viewport.width > 600) expect(right.x).toBeGreaterThan(left.x);
  else expect(right.y).toBeGreaterThan(left.y);

  await show('new.png');
  await expect(after).toContainText('10 × 10');
  await expect(before).toHaveCount(0);

  await show('bad.png');
  await expect(page.getByTestId('diff-image-error-new')).toBeVisible();
});

test('the rail icon counts each changed file once and clears when none is left', async ({ page }) => {
  const repo = changedRepository();
  await open(page, repo);
  const badge = () => page.evaluate(() => window.harness.badge);

  await expect.poll(badge).toBe(3);

  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'all');
  await expect.poll(badge).toBe(null);
});

test('the rail icon comes back after it is cleared when an already changed file is edited again', async ({ page }) => {
  const folder = folderOfRepositories();
  await open(page, folder);
  const badge = () => page.evaluate(() => window.harness.badge);
  await expect.poll(badge).toBe(3);

  // OpenChamber clears the count when the panel opens, while the panel keeps running in the background.
  await page.evaluate(() => {
    window.harness.badge = null;
  });
  // Editing a file that is already changed leaves the count at 3.
  write(join(folder, 'web'), 'app.ts', "export const name = 'web edited again';\n");

  await expect.poll(badge).toBe(3);
});

test('groups several repositories by staging or by repository, and keeps the choice', async ({ page }) => {
  const folder = folderOfRepositories();
  await open(page, folder);
  await expect(page.getByTestId('changes-repo-toggle-staged-web')).toBeVisible();

  await headerMenu(page, 'Group by repository');

  // `web` is listed once, with what is staged and what is not inside.
  await expect(page.getByTestId('changes-repo-toggle-all-web')).toHaveCount(1);
  await expect(page.getByTestId('changes-group-toggle-staged-web')).toContainText('1');
  await expect(page.getByTestId('changes-group-toggle-unstaged-web')).toContainText('1');
  await expect(page.getByTestId('staged-list')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.harness.stored.get('view'))).toMatchObject({ grouping: 'repository' });
  await page.getByTestId('changes-group-stage-button-web').click();
  await expect(page.getByTestId('changes-group-toggle-unstaged-web')).toHaveCount(0);
  await expect(page.getByTestId('changes-group-toggle-staged-web')).toContainText('2');

  await page.goto(`/?dir=${encodeURIComponent(folder)}&view=${encodeURIComponent('{"grouping":"repository"}')}`);
  await expect(page.getByTestId('changes-repo-toggle-all-web')).toBeVisible();
  await headerMenu(page, 'Group by staging');
  await expect(page.getByTestId('changes-repo-toggle-staged-web')).toBeVisible();
  await expect(page.getByTestId('changes-repo-toggle-all-web')).toHaveCount(0);
});

test('plus and minus stage and unstage from a heading and a repository row', async ({ page }) => {
  const folder = folderOfRepositories();
  const staged = (name: string) => git(join(folder, name), 'diff', '--cached', '--name-only').split('\n').filter(Boolean);
  await open(page, folder);

  await page.getByTestId('changes-repo-toggle-unstaged-api').hover();
  await page.getByTestId('changes-repo-stage-button-unstaged-api').click();
  await expect.poll(() => staged('api')).toEqual(['app.ts']);
  // A heading's button shows without the pointer on it.
  const stageAll = page.getByTestId('changes-group-stage-button');
  await expect(stageAll).toHaveCSS('opacity', '1');
  await stageAll.click();
  await expect.poll(() => staged('web')).toEqual(['app.ts', 'new.ts']);
  // Unstage all acts on the rows shown, so it waits until they hold all three.
  await expect(page.getByTestId('changes-group-toggle-staged')).toContainText('3 in 2 repositories');

  await page.getByTestId('changes-group-unstage-button').click();
  await expect.poll(() => [...staged('web'), ...staged('api')]).toEqual([]);
});

test('staged changes have a list of their own, except in a low frame', async ({ page }) => {
  await open(page, changedRepository());

  await expect(page.getByTestId('staged-list').getByTestId('changes-file-row-staged-src/app.ts')).toBeVisible();
  await expect(page.getByTestId('changes-list').getByTestId('changes-file-row-unstaged-notes.txt')).toBeVisible();
  await expect(page.getByTestId('changes-list').getByTestId('changes-group-toggle-staged')).toHaveCount(0);

  await page.setViewportSize({ width: 392, height: 420 });
  await expect(page.getByTestId('staged-list')).toHaveCount(0);
  await expect(page.getByTestId('changes-list').getByTestId('changes-group-toggle-staged')).toBeAttached();
});

// One change leaves the staged list more than its half, which the first step has to start from.
for (const changes of [30, 1]) {
  test(`the staged list is sized by its divider and keeps the height, beside ${changes} ${changes === 1 ? 'change' : 'changes'}`, async ({ page }) => {
    const repo = repository({ 'a.txt': 'a\n' });
    for (let index = 0; index < 30; index += 1) write(repo, `file-${index}.txt`, 'x\n');
    git(repo, 'add', '-A');
    for (let index = 0; index < changes; index += 1) write(repo, `other-${index}.txt`, 'x\n');
    await open(page, repo);
    const list = page.getByTestId('staged-list');
    const height = async () => Math.round((await list.boundingBox())?.height ?? 0);
    await expect(list).toBeVisible();
    const initial = await height();

    await page.getByTestId('staged-resizer').press('ArrowDown');

    await expect.poll(height).toBe(initial - 16);
    await expect.poll(() => page.evaluate(() => window.harness.stored.get('view'))).toMatchObject({ stagedHeight: initial - 16 });
  });
}

test('a long folder keeps its last part', async ({ page }) => {
  const path = 'packages/application/source/very/deeply/nested/settings/components/Form.tsx';
  const repo = repository({ 'a.txt': 'a\n' });
  write(repo, path, 'x\n');
  await page.setViewportSize({ width: 320, height: 700 });
  await open(page, repo);
  const row = page.getByTestId(`changes-file-row-unstaged-${path}`);
  const cut = (selector: string) => row.locator(selector).evaluate((element) => element.scrollWidth - element.clientWidth);

  await expect(row.locator('.path-end')).toHaveText('/components');
  expect(await cut('.path-end')).toBe(0);
  expect(await cut('.path-start')).toBeGreaterThan(0);
});

test('file names in the light theme can be read', async ({ page }) => {
  const repo = repository({ 'changed.txt': 'a\n', 'gone.txt': 'a\n' });
  write(repo, 'changed.txt', 'b\n');
  write(repo, 'added.txt', 'x\n');
  git(repo, 'add', 'added.txt');
  write(repo, 'new.txt', 'x\n');
  git(repo, 'rm', '-q', 'gone.txt');
  await open(page, repo, '&theme=light');

  for (const id of ['unstaged-changed.txt', 'unstaged-new.txt', 'staged-added.txt', 'staged-gone.txt']) {
    const name = page.getByTestId(`changes-file-row-${id}`).locator('.path-name');
    await expect(name).toBeVisible();
    const contrast = await name.evaluate((element) => {
      const context = document.createElement('canvas').getContext('2d');
      // The canvas turns any CSS colour into the red, green and blue it draws.
      const luminance = (colors: string[]) => {
        if (!context) return 0;
        for (const color of colors) {
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
        }
        const [r = 0, g = 0, b = 0] = [...context.getImageData(0, 0, 1, 1).data].map((value) => {
          const part = value / 255;
          return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      // What is behind the name: the page, then the surface of its list.
      const list = element.closest('.list');
      const behind = [getComputedStyle(document.body).backgroundColor, ...(list ? [getComputedStyle(list).backgroundColor] : [])];
      const [light, dark] = [luminance(behind), luminance([getComputedStyle(element).color])].sort((a, b) => b - a);
      return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
    });
    // A deleted name is muted and struck through, the others carry their status colour.
    expect(contrast, id).toBeGreaterThanOrEqual(4.5);
  }
});

test('files can be picked in one list while the diff of the other is open', async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 600, 'a narrow diff covers both lists');
  const repo = repository({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n', 'd.txt': 'd\n' });
  for (const name of ['a', 'b', 'c', 'd']) write(repo, `${name}.txt`, 'changed\n');
  git(repo, 'add', 'a.txt', 'b.txt');
  await open(page, repo);
  const row = (id: string) => page.getByTestId(`changes-file-row-${id}`);

  await row('unstaged-c.txt').click();
  await row('staged-a.txt').click({ modifiers: ['ControlOrMeta'] });
  await row('staged-b.txt').click({ modifiers: ['ControlOrMeta'] });
  await expect(page.getByTestId('changes-group-unstage-selected-button')).toHaveText('Unstage 2');

  await row('staged-a.txt').click();
  await row('unstaged-c.txt').click({ modifiers: ['ControlOrMeta'] });
  await row('unstaged-d.txt').click({ modifiers: ['Shift'] });
  await expect(page.getByTestId('changes-group-stage-selected-button')).toHaveText('Stage 2');
});

test('arrow keys cross between the lists only where they meet, and the diff follows', async ({ page, viewport }) => {
  const repo = repository({ 'a.txt': 'a\n' });
  const name = (prefix: string, index: number) => `${prefix}${String(index).padStart(2, '0')}.txt`;
  for (let index = 0; index < 40; index += 1) write(repo, name('s', index), 'x\n');
  git(repo, 'add', '-A');
  for (let index = 0; index < 40; index += 1) write(repo, name('u', index), 'x\n');
  await open(page, repo);
  const isWide = (viewport?.width ?? 0) >= 600;
  const changes = page.getByTestId('changes-list');
  const staged = page.getByTestId('staged-list');
  const arrivesAt = async (id: string) => {
    await expect(page.getByTestId(`changes-file-row-${id}`)).toBeFocused();
    await expect(page.getByTestId(`changes-file-row-${id}`)).toHaveAttribute('aria-current', String(isWide));
    if (isWide) await expect(page.getByTestId('diff-title')).toHaveText(id.replace(/^\w+-/, ''));
  };
  await page.getByTestId('changes-file-row-unstaged-u00.txt').focus();
  await page.keyboard.press('End');
  await arrivesAt('unstaged-u39.txt');

  // The first staged file is not drawn while its list is scrolled to the end.
  await staged.evaluate((list) => list.scrollTo(0, list.scrollHeight));
  await expect(page.getByTestId('changes-file-row-staged-s00.txt')).toHaveCount(0);
  await page.keyboard.press('ArrowDown');
  await arrivesAt('staged-s00.txt');

  await changes.evaluate((list) => list.scrollTo(0, 0));
  await expect(page.getByTestId('changes-file-row-unstaged-u39.txt')).toHaveCount(0);
  await page.keyboard.press('ArrowUp');
  await arrivesAt('unstaged-u39.txt');

  // The outer ends lead nowhere.
  await page.keyboard.press('Home');
  await arrivesAt('unstaged-u00.txt');
  await page.keyboard.press('ArrowUp');
  await arrivesAt('unstaged-u00.txt');
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  await arrivesAt('staged-s39.txt');
  await page.keyboard.press('ArrowDown');
  await arrivesAt('staged-s39.txt');
});

test('grouped by repository, a choice over two repositories is staged heading by heading', async ({ page }) => {
  const folder = folderOfRepositories();
  const staged = (name: string) => git(join(folder, name), 'diff', '--cached', '--name-only').split('\n').filter(Boolean);
  await page.goto(`/?dir=${encodeURIComponent(folder)}&view=${encodeURIComponent('{"grouping":"repository"}')}`);
  for (const name of ['api', 'web']) await page.getByTestId(`changes-file-row-unstaged-${name}/app.ts`).click({ modifiers: ['ControlOrMeta'] });

  await expect(page.getByTestId('changes-group-stage-selected-button-web')).toHaveText('Stage 1');
  await page.getByTestId('changes-group-stage-selected-button-api').click();

  await expect.poll(() => staged('api')).toEqual(['app.ts']);
  expect(staged('web')).toEqual(['new.ts']);
});
