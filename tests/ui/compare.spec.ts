import type { Page } from '@playwright/test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { git, repository, setAuthor, temporaryFolder, write } from '../service/harness.ts';
import { commitFile, expect, head, headerMenu, open, test } from './fixtures.ts';

const tab = (page: Page) => page.getByTestId('view-tab-branch').click();
const fileRow = (page: Page, path: string) => page.getByTestId(`compare-file-row-${path}`);
const isNarrow = (page: Page) => (page.viewportSize()?.width ?? 0) < 600;
const lines = (items: string[]) => `${items.join('\n')}\n`;
const numbered = (count: number, word = 'line') => Array.from({ length: count }, (_, index) => `${word} ${index + 1}`);

/** `feature` with a committed, a staged, an unstaged and a new file, while `main` has moved on. */
function branch(): string {
  const repo = repository({ 'staged.txt': 's\n', 'unstaged.txt': 'u\n', 'gone.txt': 'g\n' });
  setAuthor(repo);
  git(repo, 'switch', '-qc', 'feature');
  commitFile(repo, 'committed.txt', 'one\ntwo\n', 'feature work');
  git(repo, 'switch', '-q', 'main');
  commitFile(repo, 'main-only.txt', 'm\n', 'main moves on');
  git(repo, 'switch', '-q', 'feature');
  write(repo, 'staged.txt', 'staged change\n');
  git(repo, 'add', 'staged.txt');
  write(repo, 'unstaged.txt', 'unstaged change\n');
  write(repo, 'new.txt', 'brand new\n');
  rmSync(join(repo, 'gone.txt'));
  return repo;
}

async function choose(page: Page, label: string) {
  await page.getByTestId('compare-base-select').getByRole('button').click();
  await page.getByRole('option', { name: label, exact: true }).click();
}

test('lists everything the branch changed, with read only diffs', async ({ page }) => {
  const repo = branch();
  await open(page, repo);

  await tab(page);

  await expect(page.getByTestId('compare-summary')).toContainText('1 commit · 5 files');
  await expect(page.getByTestId('compare-files').locator('.path-name')).toHaveText(['committed.txt', 'gone.txt', 'new.txt', 'staged.txt', 'unstaged.txt']);
  await expect(page.getByTestId('compare-base-select')).toContainText('main');
  await expect(page.getByTestId('commit-box')).toBeHidden();
  await fileRow(page, 'unstaged.txt').click();
  await expect(page.getByTestId('diff-view-unified')).toContainText('unstaged change');
  for (const id of ['diff-stage-button', 'diff-discard-button']) await expect(page.getByTestId(id)).toHaveCount(0);
  await expect(page.locator('[data-testid^="diff-block-"]')).toHaveCount(0);
});

test('keeps the choice of base for the repository', async ({ page }) => {
  const repo = branch();
  git(repo, 'branch', 'older', 'HEAD~1');
  await open(page, repo);
  await tab(page);

  await choose(page, 'feature');
  await expect(page.getByTestId('compare-summary')).toContainText('0 commits · 4 files');
  await page.getByTestId('view-tab-changes').click();
  await tab(page);

  await expect(page.getByTestId('compare-base-select')).toContainText('feature');
  await expect(page.getByTestId('compare-summary')).toContainText('0 commits');
});

test('follows the files without losing the open diff or its place', async ({ page }) => {
  const repo = repository({ 'long.txt': lines(numbered(200)), 'other.txt': 'o\n' });
  setAuthor(repo);
  git(repo, 'switch', '-qc', 'feature');
  write(repo, 'long.txt', lines(numbered(200, 'changed')));
  await open(page, repo);
  await tab(page);
  await fileRow(page, 'long.txt').click();
  const code = page.getByTestId('diff-view-unified');
  await expect(code).toContainText('line 1');
  await code.evaluate((element) => (element.scrollTop = 1500));

  write(repo, 'other.txt', 'now changed\n');

  await expect(page.getByTestId('compare-summary')).toContainText('2 files');
  await expect(fileRow(page, 'long.txt')).toHaveAttribute('aria-current', 'true');
  expect(await code.evaluate((element) => element.scrollTop)).toBe(1500);
  // The open file goes back to what the base has.
  git(repo, 'checkout', '-q', '--', 'long.txt');
  await expect(fileRow(page, 'long.txt')).toHaveCount(0);
  await expect(code).toHaveCount(0);
});

test('steps through the files with the arrow keys', async ({ page }) => {
  const repo = branch();
  await open(page, repo);
  await tab(page);

  if (isNarrow(page)) {
    await fileRow(page, 'committed.txt').focus();
    await page.keyboard.press('ArrowDown');
    await expect(fileRow(page, 'gone.txt')).toBeFocused();
    await page.keyboard.press('Enter');
  } else {
    await fileRow(page, 'committed.txt').click();
    await page.keyboard.press('ArrowDown');
    await expect(fileRow(page, 'gone.txt')).toBeFocused();
  }

  await expect(page.getByTestId('diff-title')).toHaveText('gone.txt');
});

test('filters the list and shows 200 files at a time', async ({ page }) => {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  git(repo, 'switch', '-qc', 'feature');
  for (let index = 0; index < 205; index += 1) write(repo, `file-${String(index).padStart(3, '0')}.txt`, 'x\n');
  await open(page, repo);
  await tab(page);

  await expect(page.getByTestId('compare-more-files')).toContainText('200 of 205 are listed');
  await page.getByTestId('compare-more-files-button').click();
  await expect(fileRow(page, 'file-204.txt')).toBeVisible();
  await page.getByTestId('compare-filter').getByRole('searchbox').fill('file-20');
  await expect(page.getByTestId('compare-files').locator('li')).toHaveCount(5);
  await page.getByTestId('compare-filter').getByRole('searchbox').fill('nothing');
  await expect(page.getByTestId('compare-no-match')).toBeVisible();
});

test('says when there is nothing to compare', async ({ page }) => {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  await open(page, repo);
  await tab(page);

  await expect(page.getByTestId('compare-no-base')).toBeVisible();
  git(repo, 'switch', '-q', '--orphan', 'island');
  commitFile(repo, 'b.txt', 'b\n');
  await expect(page.getByTestId('compare-unrelated')).toContainText('island and main share no history');
  git(repo, 'switch', '-qc', 'level', 'main');
  await expect(page.getByTestId('compare-empty')).toContainText('Nothing differs from main.');
});

test('shows a repository without commits', async ({ page }) => {
  const repo = repository();
  write(repo, 'a.txt', 'a\n');
  await open(page, repo);

  await tab(page);

  await expect(page.getByTestId('compare-no-commits')).toBeVisible();
});

test('a chosen base that was deleted can be replaced', async ({ page }) => {
  const repo = branch();
  git(repo, 'branch', 'short-lived', 'main');
  await open(page, repo);
  await tab(page);
  await choose(page, 'short-lived');
  await expect(page.getByTestId('compare-base-select')).toContainText('short-lived');

  git(repo, 'branch', '-qD', 'short-lived');

  await expect(page.getByTestId('compare-error')).toContainText('refs/heads/short-lived is not a commit');
  await choose(page, 'main');
  await expect(page.getByTestId('compare-summary')).toContainText('5 files');
});

test('with several repositories the menu of one opens its branch', async ({ page }) => {
  const folder = temporaryFolder();
  for (const name of ['one', 'two']) {
    const repo = join(folder, name);
    mkdirSync(repo);
    git(repo, 'init', '-q');
    git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    setAuthor(repo);
    commitFile(repo, 'a.txt', 'a\n');
    git(repo, 'switch', '-qc', 'feature');
    write(repo, `${name}.txt`, 'x\n');
  }
  await open(page, folder);

  await page.getByTestId('changes-repo-toggle-unstaged-two').click({ button: 'right' });
  await page.getByTestId('repo-menu-branch-button').click();

  await expect(page.getByTestId('view-repo-select')).toContainText('two');
  await expect(fileRow(page, 'two.txt')).toBeVisible();
  await expect(fileRow(page, 'one.txt')).toHaveCount(0);
});

test('a low frame reaches the branch through the header menu', async ({ page }) => {
  const repo = branch();
  await page.setViewportSize({ width: 626, height: 200 });
  await open(page, repo);
  await expect(page.getByTestId('view-tab-branch')).toBeHidden();

  await headerMenu(page, 'Compare');

  await expect(page.getByTestId('compare-base-select')).toBeVisible();
  await expect(fileRow(page, 'committed.txt')).toBeInViewport();
});

// 626 px is how wide OpenChamber opens its side panel, and there the list is 266 px.
for (const width of [320, 626]) {
  test(`four tabs and the branch fit a ${width} px frame`, async ({ page }) => {
    const repo = branch();
    // The tab of the stashes is widest with their count.
    write(repo, 'a-rather-long-folder-name/stashed.txt', 'x\n');
    git(repo, 'stash', 'push', '-q', '--include-untracked');
    write(repo, 'a-rather-long-folder-name/and-a-long-file-name-to-clip.txt', 'x\n');
    await page.setViewportSize({ width, height: 700 });
    await open(page, repo);
    await tab(page);
    await expect(page.getByTestId('compare-summary')).toBeVisible();

    const list = await page.getByTestId('compare-list').boundingBox();
    const right = (list?.x ?? 0) + (list?.width ?? 0);
    for (const id of ['view-tab-changes', 'view-tab-history', 'view-tab-stashes', 'view-tab-branch', 'compare-base-select', 'compare-summary']) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= right, id).toBe(true);
    }
    for (const selector of ['.view-tabs', '.compare']) {
      expect(await page.locator(selector).evaluate((element) => element.scrollWidth - element.clientWidth), selector).toBe(0);
    }
  });
}

test.describe('hide whitespace', () => {
  function indented(): string {
    const repo = repository({ 'code.ts': lines(['const a = 1;', 'const b = 2;', 'const c = 3;']), 'indent.ts': 'x\n' });
    setAuthor(repo);
    write(repo, 'code.ts', lines(['  const a = 1;', 'const b = 20;', 'const c = 3;']));
    write(repo, 'indent.ts', '    x\n');
    return repo;
  }

  test('leaves out whitespace changes and block buttons, and is remembered', async ({ page }) => {
    const repo = indented();
    await open(page, repo);
    await page.getByTestId('changes-file-row-unstaged-code.ts').click();
    await expect(page.getByTestId('diff-view-unified').locator('.text[data-type="new"]')).toHaveCount(2);
    await expect(page.getByTestId('diff-block-stage-button-0')).toHaveCount(1);

    await page.getByTestId('diff-whitespace-button').click();

    await expect(page.getByTestId('diff-view-unified').locator('.text[data-type="new"]')).toHaveCount(1);
    await expect(page.getByTestId('diff-whitespace-button')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-testid^="diff-block-"]')).toHaveCount(0);
    if (isNarrow(page)) await page.getByTestId('diff-back-button').click();
    await page.getByTestId('changes-file-row-unstaged-indent.ts').click();
    await expect(page.getByTestId('diff-whitespace-only')).toContainText('Only whitespace changed');

    await page.getByTestId('diff-show-whitespace-button').getByRole('button').click();
    await expect(page.getByTestId('diff-view-unified').locator('.text[data-type="new"]')).toHaveCount(1);
    expect(await page.evaluate(() => window.harness.stored.get('view'))).toMatchObject({ isSpaceHidden: false });
  });

  test('applies to a branch diff', async ({ page }) => {
    const repo = indented();
    git(repo, 'switch', '-qc', 'feature');
    await open(page, repo, `&view=${encodeURIComponent('{"isSpaceHidden":true}')}`);
    await tab(page);

    await fileRow(page, 'indent.ts').click();

    await expect(page.getByTestId('diff-whitespace-only')).toBeVisible();
  });
});

/** The text of the marked matches, and whether the current one can be seen where it is drawn. */
const highlighted = (page: Page) =>
  page.evaluate(() => {
    const [range] = [...(CSS.highlights.get('diff-find-current') ?? [])];
    if (!(range instanceof Range)) return null;
    const rect = range.getBoundingClientRect();
    const element = range.startContainer.parentElement;
    const clip = (element?.closest('.connected .side') ?? element?.closest('.code'))?.getBoundingClientRect();
    const code = element?.closest('.code')?.getBoundingClientRect();
    // What is on top there shows that nothing else covers the match.
    const top = document.elementFromPoint(rect.left + 2, rect.top + rect.height / 2);
    return {
      text: range.toString(),
      line: element?.closest('[data-row]')?.textContent,
      isSeen: Boolean(clip && code && top && element?.closest('[data-row]')?.contains(top) && rect.left >= clip.left && rect.right <= clip.right && rect.top >= code.top && rect.bottom <= code.bottom),
      others: CSS.highlights.get('diff-find')?.size ?? 0,
    };
  });

const LONG = `const long = '${'x'.repeat(400)} needle at the far end';`;
const OLD = numbered(300);
const NEW = [...OLD.slice(0, 5), 'first Needle', ...OLD.slice(5, 150), 'changed middle', ...OLD.slice(151, 250), LONG, ...OLD.slice(250), 'last NEEDLE here'];

/** A file with three matches far apart, one of them far to the right. */
async function openNeedles(page: Page, view: { mode?: 'split'; isWrapped?: boolean }) {
  const repo = repository({ 'f.ts': lines(OLD) });
  setAuthor(repo);
  write(repo, 'f.ts', lines(NEW));
  await open(page, repo, `&view=${encodeURIComponent(JSON.stringify(view))}`);
  await page.getByTestId('changes-file-row-unstaged-f.ts').click();
  await expect(page.locator('[data-row]').first()).toBeVisible();
  await page.keyboard.press('Control+f');
  await page.getByTestId('diff-find-input').getByRole('searchbox').fill('needle');
  return repo;
}

const MODES = [
  { name: 'unified', view: {} },
  { name: 'unified wrapped', view: { isWrapped: true } },
  { name: 'side by side', view: { mode: 'split' as const } },
  { name: 'side by side wrapped', view: { mode: 'split' as const, isWrapped: true } },
];

for (const { name, view } of MODES) {
  test(`find brings each match into view, ${name}`, async ({ page }) => {
    test.skip(view.mode === 'split' && isNarrow(page), 'a narrow diff is always unified');
    await openNeedles(page, view);
    const count = page.getByTestId('diff-find-count');
    const input = page.getByTestId('diff-find-input').getByRole('searchbox');

    await expect(count).toHaveText('1 of 3');
    await expect.poll(() => highlighted(page)).toMatchObject({ text: 'Needle', isSeen: true });
    await input.press('Enter');
    await expect(count).toHaveText('2 of 3');
    await expect.poll(() => highlighted(page)).toMatchObject({ text: 'needle', isSeen: true });
    await input.press('Enter');
    await expect(count).toHaveText('3 of 3');
    await expect.poll(() => highlighted(page)).toMatchObject({ text: 'NEEDLE', isSeen: true });
    await input.press('Enter');
    await expect(count).toHaveText('1 of 3');
    await expect.poll(() => highlighted(page)).toMatchObject({ text: 'Needle', isSeen: true });
    await input.press('Shift+Enter');
    await expect(count).toHaveText('3 of 3');
    await expect.poll(() => highlighted(page)).toMatchObject({ text: 'NEEDLE', isSeen: true });
    await page.getByTestId('diff-find-previous-button').click();
    await expect.poll(() => highlighted(page)).toMatchObject({ text: 'needle', isSeen: true });

    await input.press('Escape');
    await expect(page.getByTestId('diff-find')).toHaveCount(0);
    expect(await page.evaluate(() => CSS.highlights.size)).toBe(0);
  });
}

test('find says when nothing matches, and searches only the lines that are shown', async ({ page }) => {
  await openNeedles(page, {});
  const input = page.getByTestId('diff-find-input').getByRole('searchbox');

  // An unchanged line far from every change is left out of the unified view.
  await input.fill('line 100');

  await expect(page.getByTestId('diff-find-count')).toHaveText('No results');
  await expect(page.getByTestId('diff-find-next-button')).toBeDisabled();
  await page.getByTestId('diff-find-close-button').click();
  await expect(page.getByTestId('diff-find')).toHaveCount(0);
});

test('find keeps the place when the file changes, and leaves typing elsewhere alone', async ({ page }) => {
  const repo = await openNeedles(page, {});
  await expect(page.getByTestId('diff-find-count')).toHaveText('1 of 3');

  write(repo, 'f.ts', lines([...NEW, 'one more needle']));
  await expect(page.getByTestId('diff-find-count')).toHaveText('1 of 4');
  await page.getByTestId('diff-find-input').getByRole('searchbox').press('Escape');

  // Over a narrow list the diff covers the commit box.
  if (!isNarrow(page)) {
    await page.getByTestId('commit-expand-button').click();
    await page.getByTestId('commit-message').focus();
    await page.keyboard.press('Control+f');
    await expect(page.getByTestId('diff-find')).toHaveCount(0);
  }
  await page.getByTestId('diff-title').click();
  await page.keyboard.press('Meta+f');
  await expect(page.getByTestId('diff-find')).toBeVisible();
});

test('a branch on its default shows what is not pushed', async ({ page }) => {
  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  commitFile(repo, 'local.txt', 'l\n');
  await open(page, repo);

  await tab(page);

  await expect(page.getByTestId('compare-base-select')).toContainText('origin/main');
  await expect(page.getByTestId('compare-summary')).toContainText('1 commit · 1 file');
  expect(head(repo)).not.toBe(head(repo, 'origin/main'));
});

/** `feature` with 12 new files and one of them open, `m.txt`, which the list then leaves out. */
async function openFile(page: Page) {
  const repo = repository({ 'base.txt': 'b\n' });
  setAuthor(repo);
  git(repo, 'switch', '-qc', 'feature');
  for (let index = 0; index < 12; index += 1) write(repo, `a-${index}.txt`, 'x\n');
  write(repo, 'm.txt', 'first text\n');
  await open(page, repo);
  await tab(page);
  await fileRow(page, 'm.txt').click();
  await expect(page.getByTestId('diff-view-unified')).toContainText('first text');
  return repo;
}

test('an open diff follows its file where the filter leaves it out', async ({ page }) => {
  test.skip(isNarrow(page), 'a narrow diff covers the filter');
  const repo = await openFile(page);
  await page.getByTestId('compare-filter').getByRole('searchbox').fill('a-1');
  await expect(fileRow(page, 'm.txt')).toHaveCount(0);

  write(repo, 'm.txt', 'second text\n');
  await expect(page.getByTestId('diff-view-unified')).toContainText('second text');
  rmSync(join(repo, 'm.txt'));

  await expect(page.getByTestId('diff-empty')).toBeVisible();
});

test('an open diff follows its file beyond the files that are listed', async ({ page }) => {
  const repo = await openFile(page);
  // They sort before it, and take it out of the first 200.
  for (let index = 0; index < 200; index += 1) write(repo, `b-${index}.txt`, 'x\n');
  await expect(page.getByTestId('compare-more-files')).toBeAttached();
  await expect(fileRow(page, 'm.txt')).toHaveCount(0);

  write(repo, 'm.txt', 'second text\n');
  await expect(page.getByTestId('diff-view-unified')).toContainText('second text');
  rmSync(join(repo, 'm.txt'));

  if (isNarrow(page)) await expect(page.getByTestId('diff-pane')).toHaveCount(0);
  else await expect(page.getByTestId('diff-empty')).toBeVisible();
});
