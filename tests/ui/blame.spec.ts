import type { Page } from '@playwright/test';
import { git, repository, setAuthor, write } from '../service/harness.ts';
import { commitFile, expect, head, open, test } from './fixtures.ts';

const isNarrow = (page: Page) => (page.viewportSize()?.width ?? 0) < 600;
const view = (page: Page) => page.getByTestId('diff-view-blame');
const blameButton = (page: Page) => page.getByTestId('diff-blame-button');
const lines = (items: string[]) => `${items.join('\n')}\n`;
const numbered = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1}`);

/** `code.ts` with lines from two commits and one that is not committed. */
function edited(): string {
  const repo = repository({ 'code.ts': lines(['const a = 1;', 'const b = 2;']) });
  setAuthor(repo);
  commitFile(repo, 'code.ts', lines(['const a = 1;', 'const b = 20;', 'const c = 3;']), 'change b and add c');
  write(repo, 'code.ts', lines(['const a = 1;', 'const b = 20;', 'const c = 3;', 'const d = 4;']));
  return repo;
}

async function blame(page: Page, path: string) {
  await page.getByTestId(`changes-file-row-unstaged-${path}`).click();
  await blameButton(page).click();
  await expect(view(page)).toBeVisible();
}

test('names who wrote each run of lines, and opens its commit', async ({ page }) => {
  const repo = edited();
  // A second change, so that the diff has steps for Blame to take away.
  write(repo, 'code.ts', lines(['const a = 10;', 'const b = 20;', 'const c = 3;', 'const d = 4;']));
  await open(page, repo);
  await page.getByTestId('changes-file-row-unstaged-code.ts').click();
  await expect(page.getByTestId('diff-change-count')).toBeVisible();

  await blameButton(page).click();

  await expect(blameButton(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(view(page).locator('.text')).toHaveText(['const a = 10;', 'const b = 20;', 'const c = 3;', 'const d = 4;']);
  // The third line goes on with the run of the second.
  await expect(view(page).locator('.blame-run')).toHaveText(['Not committed', 'Testnow', '', 'Not committed']);
  await expect(view(page).locator('.text .hljs-keyword').first()).toHaveText('const');
  await expect(view(page).locator('.blame-gutter').nth(2)).toHaveAttribute('title', new RegExp(`^${head(repo).slice(0, 7)} · .* · change b and add c$`));
  await expect(page.getByTestId('diff-change-count')).toHaveCount(0);
  await expect(page.getByTestId('diff-whitespace-button')).toBeDisabled();
  if (!isNarrow(page)) await expect(page.getByTestId('diff-split-button')).toBeDisabled();
  for (const id of ['diff-stage-button', 'diff-discard-button']) await expect(page.getByTestId(id)).toBeVisible();

  await page.getByTestId('diff-blame-run-2').click();

  await expect(page.getByTestId('view-tab-history')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('diff-title')).toHaveText('code.ts');
  await expect(page.getByTestId('diff-view-unified')).toContainText('const b = 20;');
  if (isNarrow(page)) await page.getByTestId('diff-back-button').click();
  await expect(page.getByTestId('commit-subject')).toHaveText('change b and add c');
});

test('follows the file, and a commit that takes its lines', async ({ page }) => {
  const repo = edited();
  await open(page, repo);
  await blame(page, 'code.ts');

  write(repo, 'code.ts', lines(['const a = 10;', 'const b = 20;', 'const c = 3;', 'const d = 4;']));
  await expect(view(page).locator('.text').first()).toHaveText('const a = 10;');
  await expect(view(page).locator('.blame-run').first()).toHaveText('Not committed');

  // Staged in part, so the entry keeps its place in the list while the commit takes the other lines.
  git(repo, 'add', 'code.ts');
  write(repo, 'code.ts', lines(['const a = 10;', 'const b = 20;', 'const c = 3;', 'const d = 4;', 'e']));
  await expect(view(page).locator('.text')).toHaveCount(5);
  git(repo, 'commit', '-qm', 'take them');

  await expect(view(page).locator('.blame-run').first()).toHaveText('Testnow');
  await page.getByTestId('diff-blame-button').click();
  await expect(page.getByTestId('diff-view-unified')).toBeVisible();
});

test('a long file opens at the line in view, and finds text in lines not drawn', async ({ page }) => {
  const repo = repository({ 'long.txt': lines(numbered(3000)) });
  setAuthor(repo);
  const changed = numbered(3000);
  changed[1999] = 'changed here';
  changed[2998] = `${'x'.repeat(300)} needle far right`;
  write(repo, 'long.txt', lines(changed));
  await open(page, repo);
  await page.getByTestId('changes-file-row-unstaged-long.txt').click();
  await expect(page.getByTestId('diff-view-unified')).toContainText('changed here');

  await blameButton(page).click();

  await expect(view(page)).toContainText('changed here');
  expect(await view(page).locator('.code-line').count()).toBeLessThan(200);
  await page.keyboard.press('Control+f');
  await page.getByTestId('diff-find-input').getByRole('searchbox').fill('needle');
  await expect(page.getByTestId('diff-find-count')).toHaveText('1 of 1');
  await expect(view(page).getByText('needle far right')).toBeInViewport();
  await expect.poll(() => view(page).evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  await page.getByTestId('diff-find-close-button').click();

  await page.getByTestId('diff-wrap-button').click();
  await expect.poll(() => view(page).evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  // Wrapping and going back to the diff keep the place that was being read.
  await expect(view(page).getByText('needle far right')).toBeInViewport();
  await blameButton(page).click();
  await expect(page.getByTestId('diff-view-unified').getByText('needle far right')).toBeInViewport();
});

test('is not offered for new, deleted or staged files', async ({ page }) => {
  const repo = edited();
  write(repo, 'fresh.txt', 'f\n');
  commitFile(repo, 'gone.txt', 'g\n');
  git(repo, 'rm', '-q', 'gone.txt');
  write(repo, 'code.ts', 'staged\n');
  git(repo, 'add', 'code.ts');
  await open(page, repo);

  for (const id of ['changes-file-row-staged-code.ts', 'changes-file-row-staged-gone.txt']) {
    await page.getByTestId(id).click();
    await expect(page.getByTestId('diff-view-unified')).toBeVisible();
    await expect(page.getByTestId('diff-unstage-button')).toBeVisible();
    await expect(page.getByTestId('diff-blame-button')).toHaveCount(0);
    if (isNarrow(page)) await page.getByTestId('diff-back-button').click();
  }
});

test('blames a commit and a renamed file of the branch', async ({ page }) => {
  const repo = repository({ 'old.txt': lines(numbered(6)) });
  setAuthor(repo);
  git(repo, 'switch', '-qc', 'feature');
  git(repo, 'mv', 'old.txt', 'new.txt');
  git(repo, 'commit', '-qm', 'rename');
  commitFile(repo, 'new.txt', lines([...numbered(6), 'seven']), 'add seven');
  commitFile(repo, 'new.txt', lines([...numbered(6), 'seven', 'eight']), 'add eight');
  await open(page, repo);
  await page.getByTestId('view-tab-branch').click();
  await page.getByTestId('compare-file-row-new.txt').click();

  await blameButton(page).click();
  await expect(view(page).locator('.text')).toHaveCount(8);
  await page.getByTestId('diff-blame-run-1').click();

  // The lines from before the rename open the commit under the name of that time.
  await expect(page.getByTestId('diff-title')).toHaveText('old.txt');
  if (isNarrow(page)) {
    await page.getByTestId('diff-back-button').click();
    await page.getByTestId('commit-back-button').click();
  }
  await page.getByTestId(`history-commit-row-${head(repo, 'HEAD~1').slice(0, 7)}`).click();
  if (isNarrow(page)) await page.getByTestId('commit-file-row-new.txt').click();
  await blameButton(page).click();
  await expect(view(page).locator('.text')).toHaveCount(7);

  // A run of the commit that is open starts it again, without the lines of blame.
  await page.getByTestId('diff-blame-run-7').click();
  await expect(page.getByTestId('diff-view-unified')).toContainText('seven');
  await expect(view(page)).toHaveCount(0);
});

test('blames a file of the branch that was renamed again and not committed', async ({ page }) => {
  const repo = repository({ 'old.txt': lines(numbered(6)) });
  setAuthor(repo);
  git(repo, 'switch', '-qc', 'feature');
  git(repo, 'mv', 'old.txt', 'mid.txt');
  git(repo, 'commit', '-qm', 'rename');
  git(repo, 'mv', 'mid.txt', 'new.txt');
  await open(page, repo);
  await page.getByTestId('view-tab-branch').click();
  await page.getByTestId('compare-file-row-new.txt').click();

  await blameButton(page).click();

  await expect(view(page).locator('.text')).toHaveCount(6);
});

test('Enter on a run of lines moves the focus to the commit', async ({ page }) => {
  const repo = edited();
  await open(page, repo);
  await blame(page, 'code.ts');

  await page.getByTestId('diff-blame-run-2').press('Enter');

  await expect(page.getByTestId('view-tab-history')).toHaveAttribute('aria-selected', 'true');
  const isLow = (page.viewportSize()?.width ?? 0) < 600;
  await expect(page.getByTestId(isLow ? 'diff-back-button' : 'commit-pane')).toBeFocused();
});

test('a commit that is slow to open does not pull the user back', async ({ page }) => {
  const repo = edited();
  await open(page, repo);
  await blame(page, 'code.ts');
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    '**/service/log',
    async (route) => {
      await held;
      await route.continue();
    },
    { times: 1 },
  );
  const asked = page.waitForRequest('**/service/log');
  await page.getByTestId('diff-blame-run-2').click();
  await asked;
  if (isNarrow(page)) await page.getByTestId('diff-back-button').click();
  await page.getByTestId('view-tab-stashes').click();

  const answered = page.waitForResponse('**/service/log');
  release();
  await answered;
  // The answer is handled once the page has had a turn to draw it.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

  await expect(page.getByTestId('view-tab-stashes')).toHaveAttribute('aria-selected', 'true');
});

test('a commit opened from blame closes once a reset removed it', async ({ page }) => {
  const repo = edited();
  await open(page, repo);
  await blame(page, 'code.ts');
  await page.getByTestId('diff-blame-run-2').click();
  if (isNarrow(page)) await page.getByTestId('diff-back-button').click();
  await expect(page.getByTestId('commit-subject')).toHaveText('change b and add c');
  await expect(page.getByTestId('history-list').locator('.commit-subject')).toHaveCount(2);

  git(repo, 'reset', '-q', '--hard', 'HEAD~1');

  await expect(page.getByTestId('commit-pane')).toHaveCount(0);
});

test('says why Git cannot blame, and tries again', async ({ page }) => {
  const repo = edited();
  git(repo, 'config', 'blame.ignoreRevsFile', 'no-such-file');
  await open(page, repo);
  await page.getByTestId('changes-file-row-unstaged-code.ts').click();

  await blameButton(page).click();
  await expect(page.getByTestId('blame-error')).toContainText('no-such-file');
  git(repo, 'config', '--unset', 'blame.ignoreRevsFile');
  await page.getByTestId('blame-retry-button').getByRole('button').click();

  await expect(view(page)).toBeVisible();
});

test('the header of a file fits a 320 px frame, with and without blame', async ({ page }) => {
  const numbers = numbered(30);
  const repo = repository({ 'code.ts': lines(numbers) });
  setAuthor(repo);
  // Two changes far apart, so the header has its steps too.
  write(repo, 'code.ts', lines(numbers.map((line, index) => (index === 2 || index === 25 ? `${line} // edited` : line))));
  await page.setViewportSize({ width: 320, height: 600 });
  await open(page, repo);
  await page.getByTestId('changes-file-row-unstaged-code.ts').click();
  const fits = async (ids: string[]) => {
    for (const id of ids) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= 320, id).toBe(true);
    }
    expect(await page.locator('.pane-header').evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  };

  await expect(page.getByTestId('diff-change-count')).toBeVisible();
  await fits(['diff-back-button', 'diff-change-count', 'diff-wrap-button', 'diff-whitespace-button', 'diff-blame-button', 'diff-zoom-out-button', 'diff-zoom-reset-button', 'diff-zoom-in-button', 'diff-discard-button', 'diff-stage-button']);
  await blameButton(page).click();
  await expect(view(page)).toBeVisible();
  await fits(['diff-back-button', 'diff-wrap-button', 'diff-blame-button', 'diff-zoom-out-button', 'diff-zoom-reset-button', 'diff-zoom-in-button']);
});

test('the Blame button stays where it is while Blame is on', async ({ page }) => {
  const repo = edited();
  await open(page, repo);
  await page.getByTestId('changes-file-row-unstaged-code.ts').click();
  await expect(page.getByTestId('diff-view-unified')).toBeVisible();
  const before = await blameButton(page).boundingBox();

  await blameButton(page).click();
  await expect(view(page)).toBeVisible();

  expect(await blameButton(page).boundingBox()).toEqual(before);
});
