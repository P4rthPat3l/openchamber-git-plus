import type { Page } from '@playwright/test';
import { git, repository, setAuthor, write } from '../service/harness.ts';
import { commitFile, expect, head, open, test } from './fixtures.ts';

const isNarrow = (page: Page) => (page.viewportSize()?.width ?? 0) < 600;
const subjects = (page: Page) => page.getByTestId('history-list').locator('.commit-subject');
const chip = (page: Page) => page.getByTestId('history-file-chip');
const row = (page: Page, repo: string, ref: string) => page.getByTestId(`history-commit-row-${head(repo, ref).slice(0, 7)}`);
const showHistory = (page: Page) => page.getByTestId('context-menu-history-button').click();

/** `old.txt`, edited and renamed to `new.txt`, among commits to another file. It has a change that is not committed. */
function renamed(): string {
  const repo = repository({ 'old.txt': '1\n2\n3\n4\n5\n', 'other.txt': 'o\n' });
  setAuthor(repo);
  commitFile(repo, 'old.txt', '1\n2\n3\n4\n5\nsix\n', 'add six');
  git(repo, 'mv', 'old.txt', 'new.txt');
  git(repo, 'commit', '-qm', 'rename it');
  commitFile(repo, 'other.txt', 'changed\n', 'something else');
  write(repo, 'new.txt', '1\n2\n3\n4\n5\nsix\nseven\n');
  return repo;
}

async function fromChanges(page: Page, path: string) {
  await page.getByTestId(`changes-file-row-unstaged-${path}`).click({ button: 'right' });
  await showHistory(page);
}

test('lists the commits of a file, and opens each under the name it had', async ({ page }) => {
  const repo = renamed();
  await open(page, repo);

  await fromChanges(page, 'new.txt');

  await expect(page.getByTestId('view-tab-history')).toHaveAttribute('aria-selected', 'true');
  await expect(chip(page)).toContainText('new.txt');
  await expect(subjects(page)).toHaveText(['rename it', 'add six', 'base']);
  await expect(page.getByTestId('history-scope-select')).toHaveCount(0);
  await expect(page.getByTestId('history-footer')).toContainText('3 commits');
  await expect(page.getByTestId('history-list').locator('.graph')).toHaveCount(0);

  await row(page, repo, 'HEAD~2').click();

  await expect(page.getByTestId('diff-title')).toHaveText('old.txt');
  await expect(page.getByTestId('diff-view-unified')).toContainText('six');
  if (isNarrow(page)) {
    await page.getByTestId('diff-back-button').click();
    await expect(page.getByTestId('commit-subject')).toHaveText('add six');
    await page.getByTestId('commit-back-button').click();
  }
  await page.getByTestId('history-file-clear-button').click();
  await expect(subjects(page)).toHaveText(['something else', 'rename it', 'add six', 'base']);
  await expect(page.getByTestId('history-scope-select')).toBeVisible();
});

test('keeps the file and the search when the history moves', async ({ page }) => {
  const repo = renamed();
  await open(page, repo);
  await fromChanges(page, 'new.txt');
  await expect(subjects(page)).toHaveCount(3);
  await page.getByTestId('history-search').getByRole('searchbox').fill('add');
  await expect(subjects(page)).toHaveText(['add six']);

  git(repo, 'mv', 'new.txt', 'newest.txt');
  git(repo, 'commit', '-qam', 'add a new name');

  await expect(subjects(page)).toHaveText(['add a new name', 'add six']);
  await expect(chip(page)).toContainText('newest.txt');
});

test('names the file asked for while its history is on the way, and when it fails', async ({ page }) => {
  const repo = renamed();
  await open(page, repo);
  await fromChanges(page, 'new.txt');
  // The first commit changed both files, so the other one can be picked from within this history.
  await row(page, repo, 'HEAD~3').click();
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    '**/service/log',
    async (route) => {
      await held;
      await route.fulfill({ json: { status: 400, body: JSON.stringify({ error: { code: 'GIT_FAILED', message: 'no log' } }) } });
    },
    { times: 1 },
  );

  if (isNarrow(page)) await page.getByTestId('diff-back-button').click();
  await page.getByTestId('commit-file-row-other.txt').click({ button: 'right' });
  await showHistory(page);

  await expect(chip(page)).toContainText('other.txt');
  await expect(subjects(page)).toHaveCount(0);
  release();
  await expect(page.getByTestId('history-error')).toContainText('no log');
  await expect(chip(page)).toContainText('other.txt');
  await expect(subjects(page)).toHaveCount(0);
});

test('says that a new file has no history', async ({ page }) => {
  const repo = renamed();
  write(repo, 'fresh.txt', 'f\n');
  await open(page, repo);

  await fromChanges(page, 'fresh.txt');

  await expect(page.getByTestId('history-file-empty')).toContainText('fresh.txt has not been committed yet');
  await page.getByTestId('history-file-clear-button').click();
  await expect(subjects(page)).toHaveCount(4);
});

test('opens from a file of the branch and of a commit, by the keyboard too', async ({ page }) => {
  const repo = renamed();
  git(repo, 'switch', '-qc', 'feature');
  await open(page, repo);
  await page.getByTestId('view-tab-branch').click();
  await page.getByTestId('compare-file-row-new.txt').press('Shift+F10');
  await expect(page.getByTestId('context-menu-history-button')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(chip(page)).toContainText('new.txt');

  await page.getByTestId('history-file-clear-button').click();
  await page.getByTestId('history-search').getByRole('searchbox').fill('add six');
  await expect(subjects(page)).toHaveText(['add six']);
  await row(page, repo, 'HEAD~2').click();
  // The commit changed it under its old name, which is followed to the new one.
  await page.getByTestId('commit-file-row-old.txt').click({ button: 'right' });
  await showHistory(page);

  await expect(chip(page)).toContainText('new.txt');
  await expect(page.getByTestId('history-search').getByRole('searchbox')).toHaveValue('add six');
  await expect(subjects(page)).toHaveText(['add six']);
  await expect(page.getByTestId('commit-pane')).toHaveCount(0);
});

test('a tab leads back to the whole history', async ({ page }) => {
  const repo = renamed();
  await open(page, repo);
  await fromChanges(page, 'new.txt');

  await page.getByTestId('view-tab-changes').click();
  await page.getByTestId('view-tab-history').click();

  await expect(chip(page)).toHaveCount(0);
  await expect(subjects(page)).toHaveCount(4);
});

test('a low frame still names the file, and can leave it', async ({ page }) => {
  const repo = renamed();
  await page.setViewportSize({ width: 626, height: 200 });
  await open(page, repo);

  await fromChanges(page, 'new.txt');

  await expect(chip(page)).toBeInViewport();
  await expect(page.getByTestId('history-search')).toBeHidden();
  await page.getByTestId('history-file-clear-button').click();
  await expect(subjects(page).first()).toHaveText('something else');
});
