import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, repository, setAuthor, write } from '../service/harness.ts';
import { expect, open, test } from './fixtures.ts';

const text = (...lines: string[]) => `${lines.join('\n')}\n`;
const OLD = text('one', 'two', 'three', 'four', 'five');
// One block of two changed and three added lines, and another at the end.
const NEW = text('one', 'TWO', 'THREE', 'extra a', 'extra b', 'extra c', 'four', 'five', 'six');
const BLOCK_OLD = text('one', 'two', 'three', 'four', 'five');

const indexed = (repo: string, path = 'f.txt') => git(repo, 'show', `:${path}`);
const onDisk = (repo: string) => readFileSync(join(repo, 'f.txt'), 'utf8');
const line = (page: Page, side: 'old' | 'new', no: number) => page.getByTestId(`diff-line-${side}-${no}`);
const bar = (page: Page) => page.getByTestId('diff-line-bar');
const row = (page: Page, group = 'unstaged', path = 'f.txt') => page.getByTestId(`changes-file-row-${group}-${path}`);
const isWide = (page: Page) => (page.viewportSize()?.width ?? 0) >= 600;

async function openDiff(page: Page, { group = 'unstaged', before = OLD, after = NEW, query = '' } = {}): Promise<string> {
  const repo = repository({ 'f.txt': before, 'other.txt': 'a\n' });
  setAuthor(repo);
  write(repo, 'f.txt', after);
  write(repo, 'other.txt', 'b\n');
  if (group === 'staged') git(repo, 'add', '-A');
  await open(page, repo, query);
  await row(page, group).click();
  await expect(line(page, 'new', 2)).toBeVisible();
  return repo;
}

test('stages the chosen added lines, and leaves out the rest', async ({ page }) => {
  const repo = await openDiff(page);
  await expect(bar(page)).toHaveCount(0);

  await line(page, 'new', 4).click();
  await expect(page.getByTestId('diff-line-stage-button')).toHaveText('Stage 1 line');
  await line(page, 'new', 6).click();
  await expect(line(page, 'new', 4)).toHaveAttribute('aria-pressed', 'true');
  await expect(line(page, 'new', 5)).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('[data-picked]')).toHaveText(['extra a', 'extra c']);
  await page.getByTestId('diff-line-stage-button').click();

  await expect.poll(() => indexed(repo)).toBe(text('one', 'two', 'three', 'extra a', 'extra c', 'four', 'five'));
  expect(onDisk(repo)).toBe(NEW);
  await expect(bar(page)).toHaveCount(0);
});

test('a second click takes a line out again, and a line of another block starts over', async ({ page }) => {
  await openDiff(page);

  await line(page, 'old', 2).click();
  await line(page, 'new', 2).click();
  await line(page, 'old', 2).click();
  await expect(page.getByTestId('diff-line-stage-button')).toHaveText('Stage 1 line');
  await line(page, 'new', 9).click();
  await expect(line(page, 'new', 2)).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('diff-line-stage-button')).toHaveText('Stage 1 line');
  await line(page, 'new', 9).click();

  await expect(bar(page)).toHaveCount(0);
});

test('Shift click takes every line in between, and Discard can be undone', async ({ page }) => {
  const repo = await openDiff(page);

  await line(page, 'new', 3).click();
  await line(page, 'new', 5).click({ modifiers: ['Shift'] });
  await expect(page.getByTestId('diff-line-discard-button')).toHaveText('Discard 3 lines');
  await page.getByTestId('diff-line-discard-button').click();

  await expect.poll(() => onDisk(repo)).toBe(text('one', 'TWO', 'extra c', 'four', 'five', 'six'));
  await expect(page.getByTestId('discard-dialog')).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
  await page.getByTestId('undo-toast-undo-button').click();
  await expect.poll(() => onDisk(repo)).toBe(NEW);
});

test('unstages the chosen lines of a staged file', async ({ page }) => {
  const repo = await openDiff(page, { group: 'staged' });

  await line(page, 'old', 2).click();
  await line(page, 'new', 2).click();
  await expect(page.getByTestId('diff-line-discard-button')).toHaveCount(0);
  await page.getByTestId('diff-line-unstage-button').click();

  await expect.poll(() => indexed(repo)).toBe(text('one', 'two', 'THREE', 'extra a', 'extra b', 'extra c', 'four', 'five', 'six'));
  expect(onDisk(repo)).toBe(NEW);
});

test('asks before discarding lines while an agent is at work', async ({ page }) => {
  const repo = await openDiff(page, { query: '&agent=running' });

  await line(page, 'new', 9).click();
  await page.getByTestId('diff-line-discard-button').click();

  await expect(page.getByTestId('discard-dialog')).toContainText('Discard 1 line?');
  expect(onDisk(repo)).toBe(NEW);
  await page.getByTestId('discard-dialog').getByRole('button', { name: 'Discard' }).click();
  await expect.poll(() => onDisk(repo)).toBe(NEW.replace('six\n', ''));
});

test('the keyboard selects, extends, acts and clears', async ({ page }) => {
  const repo = await openDiff(page);

  await line(page, 'new', 4).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(line(page, 'new', 5)).toBeFocused();
  await expect(page.getByTestId('diff-line-stage-button')).toHaveText('Stage 2 lines');
  await page.keyboard.press('Escape');
  await expect(bar(page)).toHaveCount(0);

  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Shift+Enter');
  await expect(page.getByTestId('diff-line-stage-button')).toHaveText('Stage 3 lines');
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('diff-line-stage-button')).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('diff-line-clear-button')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(bar(page)).toHaveCount(0);

  await line(page, 'new', 5).press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect.poll(() => indexed(repo)).toBe(text('one', 'two', 'three', 'extra b', 'four', 'five'));
});

test('arrow keys in the file list still step through the files', async ({ page }) => {
  test.skip(!isWide(page), 'a narrow frame shows the list or the diff');
  await openDiff(page);
  await line(page, 'new', 4).click();

  await row(page).focus();
  await page.keyboard.press('ArrowDown');

  await expect(page.getByTestId('diff-title')).toHaveText('other.txt');
  await expect(bar(page)).toHaveCount(0);
});

test('keeps the choice over a reread of the same content, and drops it for other content', async ({ page }) => {
  const repo = await openDiff(page);
  await line(page, 'new', 4).click();

  const polled = () => page.waitForResponse((response) => response.url().endsWith('/service/state'));
  await polled();
  await polled();
  await expect(line(page, 'new', 4)).toHaveAttribute('aria-pressed', 'true');

  write(repo, 'f.txt', `${NEW}seven\n`);
  await expect(line(page, 'new', 10)).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  await expect(line(page, 'new', 4)).toHaveAttribute('aria-pressed', 'false');
});

test('a file that changed before the click is refused, and nothing changes', async ({ page }) => {
  const repo = await openDiff(page);
  await line(page, 'new', 4).click();
  // Before the panel has read it again.
  await page.route('**/service/state', () => {});
  write(repo, 'f.txt', `${NEW}seven\n`);

  await page.getByTestId('diff-line-stage-button').click();

  await expect(page.getByTestId('diff-stale')).toBeVisible();
  expect(indexed(repo)).toBe(BLOCK_OLD);
});

test('line numbers choose nothing where lines cannot be staged', async ({ page }) => {
  const repo = repository({ 'f.txt': OLD, 'gone.txt': 'a\nb\n' });
  setAuthor(repo);
  write(repo, 'f.txt', NEW);
  write(repo, 'new.txt', 'a\nb\n');
  git(repo, 'rm', '-q', 'gone.txt');
  await open(page, repo);
  const buttons = page.locator('[data-line]');
  const code = page.locator('.code .line-no').first();

  for (const [group, path] of [['unstaged', 'new.txt'], ['staged', 'gone.txt']] as const) {
    await row(page, group, path).click();
    await expect(page.getByTestId('diff-title')).toHaveText(path);
    await expect(code).toBeVisible();
    await expect(buttons).toHaveCount(0);
    if (!isWide(page)) await page.getByTestId('diff-back-button').click();
  }

  await row(page).click();
  await page.getByTestId('diff-whitespace-button').click();
  await expect(buttons).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
  await page.getByTestId('diff-whitespace-button').click();
  await expect(line(page, 'new', 4)).toBeVisible();

  await page.getByTestId('diff-blame-button').click();
  await expect(page.locator('.blame')).toBeVisible();
  await expect(buttons).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
});

test('text can still be selected by dragging across lines', async ({ page }) => {
  await openDiff(page);
  const from = await page.getByText('extra a').boundingBox();
  const to = await page.getByText('extra c').boundingBox();
  if (!from || !to) throw new Error('no lines');

  await page.mouse.move(from.x + 1, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width - 1, to.y + to.height / 2, { steps: 5 });
  await page.mouse.up();

  const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '');
  expect(selected).toContain('extra b');
  expect(selected).not.toMatch(/\d/);
  await expect(bar(page)).toHaveCount(0);
});

for (const isWrapped of [false, true]) {
  test(`side by side${isWrapped ? ', wrapped,' : ''} stages lines chosen on both sides`, async ({ page }) => {
    test.skip(!isWide(page), 'a narrow diff is always unified');
    const repo = await openDiff(page);
    await page.getByTestId('diff-split-button').click();
    if (isWrapped) await page.getByTestId('diff-wrap-button').click();
    await expect(page.getByTestId('diff-view-split')).toBeVisible();

    await line(page, 'old', 3).click();
    await line(page, 'new', 3).click();
    await expect(page.locator('[data-picked]')).toHaveText(['three', 'THREE']);
    await line(page, 'new', 3).press('ArrowUp');
    await expect(line(page, 'new', 2)).toBeFocused();
    await page.getByTestId('diff-line-stage-button').click();

    await expect.poll(() => indexed(repo)).toBe(text('one', 'two', 'THREE', 'four', 'five'));
  });
}

test('keeps the choice while the diff scrolls, and arrows reach lines that are not drawn yet', async ({ page }) => {
  const added = Array.from({ length: 200 }, (_, index) => `added ${index + 1}`);
  await openDiff(page, { before: text('one', 'two'), after: text('one', ...added, 'two') });
  const views = isWide(page) ? ['unified', 'split'] : ['unified'];

  for (const view of views) {
    if (view === 'split') await page.getByTestId('diff-split-button').click();
    const scroller = page.locator('.code');
    await scroller.evaluate((element) => (element.scrollTop = 0));
    await line(page, 'new', 2).click();
    await scroller.evaluate((element) => (element.scrollTop = element.scrollHeight));
    await expect(line(page, 'new', 2)).toHaveCount(0);
    await expect(bar(page)).toBeVisible();
    await scroller.evaluate((element) => (element.scrollTop = 0));
    await expect(line(page, 'new', 2)).toHaveAttribute('aria-pressed', 'true');

    await line(page, 'new', 2).focus();
    for (let step = 0; step < 60; step += 1) {
      await page.keyboard.press('Shift+ArrowDown');
      await expect(line(page, 'new', step + 3)).toBeFocused();
    }
    await expect(page.getByTestId('diff-line-stage-button')).toHaveText('Stage 61 lines');
    await expect(line(page, 'new', 62)).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
  }
});

const SIZES = [[320, 420], [392, 800], [626, 600], [1280, 800]] as const;

test('the line actions stand where the header tools were, and nothing in the diff moves', async ({ page }) => {
  await openDiff(page);
  // A discard leaves the Undo message open, which must not cover the actions.
  await line(page, 'new', 9).click();
  await page.getByTestId('diff-line-discard-button').click();
  await expect(page.getByTestId('undo-toast')).toBeVisible();
  await expect(line(page, 'new', 9)).toHaveCount(0);

  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    const measure = () =>
      page.getByTestId('diff-pane').evaluate((pane) => {
        const box = (selector: string) => pane.querySelector(selector)?.getBoundingClientRect() ?? new DOMRect();
        return { header: box('.pane-header').height, code: box('.pane-body').top, bottom: box('.pane-body').bottom };
      });
    await expect(line(page, 'new', 4)).toBeVisible();
    const before = await measure();

    await line(page, 'new', 4).click();
    await line(page, 'new', 5).click();
    await expect(page.getByTestId('diff-line-stage-button')).toHaveText('Stage 2 lines');
    expect(await measure()).toEqual(before);
    const reachable = await bar(page).evaluate((element) =>
      [...element.querySelectorAll('button')].map((button) => {
        const { left, right, top, bottom } = button.getBoundingClientRect();
        const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
        const header = element.parentElement?.getBoundingClientRect() ?? new DOMRect();
        return button.contains(hit) && left >= header.left && right <= header.right && top >= header.top && bottom <= header.bottom;
      }),
    );
    expect(reachable, `${width}x${height}`).toEqual([true, true, true]);
    await expect(page.getByTestId('diff-stage-button')).toBeHidden();

    await page.getByTestId('diff-line-clear-button').click();
    expect(await measure()).toEqual(before);
    await expect(page.getByTestId('diff-stage-button')).toBeVisible();
  }
});

test('a second click on the lowest line in view takes it out again, and stages nothing', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 420 });
  const added = Array.from({ length: 60 }, (_, index) => `added ${index + 1}`);
  const repo = await openDiff(page, { before: text('one', 'two'), after: text('one', ...added, 'two') });
  const at = await page.locator('.code').evaluate((view) => {
    const frame = view.getBoundingClientRect();
    const lowest = [...view.querySelectorAll('[data-line]')].map((button) => button.getBoundingClientRect()).filter((box) => box.bottom <= frame.bottom).at(-1);
    return lowest && { x: lowest.left + lowest.width / 2, y: lowest.top + lowest.height / 2 };
  });
  if (!at) throw new Error('no line in view');

  await page.mouse.click(at.x, at.y);
  await expect(bar(page)).toBeVisible();
  await page.mouse.click(at.x, at.y);

  await expect(bar(page)).toHaveCount(0);
  expect(indexed(repo)).toBe(text('one', 'two'));
});

test('the focus stays on a line through Escape and through staging', async ({ page }) => {
  const repo = await openDiff(page);

  await line(page, 'new', 4).press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Escape');
  await expect(bar(page)).toHaveCount(0);
  await expect(line(page, 'new', 4)).toBeFocused();

  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect.poll(() => indexed(repo)).toContain('extra a');
  await expect(line(page, 'new', 5)).toBeFocused();
});

test('side by side, an arrow key reaches a block far away', async ({ page }) => {
  test.skip(!isWide(page), 'a narrow diff is always unified');
  const lines = Array.from({ length: 400 }, (_, index) => `line ${index + 1}`);
  const after = lines.with(1, 'changed 2').with(379, 'changed 380');
  await openDiff(page, { before: text(...lines), after: text(...after) });
  await page.getByTestId('diff-split-button').click();

  for (const isWrapped of [false, true]) {
    if (isWrapped) await page.getByTestId('diff-wrap-button').click();
    await line(page, 'new', 2).focus();
    await page.keyboard.press('ArrowDown');
    await expect(line(page, 'new', 380)).toBeFocused();
    await expect(line(page, 'new', 380)).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('ArrowUp');
    await expect(line(page, 'new', 2)).toBeFocused();
    await expect(line(page, 'new', 2)).toBeInViewport({ ratio: 1 });
  }
});

test('side by side, Shift click takes the lines by the rows as they stand', async ({ page }) => {
  test.skip(!isWide(page), 'a narrow diff is always unified');
  await openDiff(page);
  await page.getByTestId('diff-split-button').click();
  const picked = page.locator('[data-picked]');
  const choose = async (from: ['old' | 'new', number], to: ['old' | 'new', number]) => {
    await line(page, ...from).click();
    await line(page, ...to).click({ modifiers: ['Shift'] });
    const texts = (await picked.allTextContents()).sort();
    await page.getByTestId('diff-line-clear-button').click();
    return texts;
  };

  expect(await choose(['old', 2], ['new', 2])).toEqual(['TWO', 'two']);
  expect(await choose(['old', 2], ['new', 3])).toEqual(['THREE', 'TWO', 'three', 'two']);
  expect(await choose(['new', 2], ['new', 5])).toEqual(['THREE', 'TWO', 'extra a', 'extra b']);
  expect(await choose(['new', 5], ['old', 3])).toEqual(['THREE', 'extra a', 'extra b', 'three']);
});

test('more lines than one request holds are named with the limit, and nothing changes', async ({ page }) => {
  const added = Array.from({ length: 12_000 }, (_, index) => `added ${index + 1}`);
  const repo = repository({ 'f.txt': text('one', 'two') });
  setAuthor(repo);
  write(repo, 'f.txt', text('one', ...added, 'two'));
  await open(page, repo);
  await row(page).click();
  await page.getByTestId('diff-load-button').getByRole('button').click();

  await line(page, 'new', 2).click();
  await page.locator('.code').evaluate((element) => (element.scrollTop = element.scrollHeight));
  await line(page, 'new', 12_000).click({ modifiers: ['Shift'] });
  await expect(page.getByTestId('diff-line-stage-button')).toHaveText('Stage 11,999 lines');
  await page.getByTestId('diff-line-stage-button').click();

  await expect(page.getByTestId('diff-too-long')).toContainText('60,000 characters');
  await expect(bar(page)).toBeVisible();
  expect(indexed(repo)).toBe(text('one', 'two'));
});

test.describe('by touch', () => {
  test.use({ hasTouch: true });

  test('a tap chooses a line, and more taps in the block add and take out lines', async ({ page }) => {
    await openDiff(page);

    await line(page, 'new', 4).tap();
    await line(page, 'new', 6).tap();
    await expect(page.getByTestId('diff-line-stage-button')).toHaveText('Stage 2 lines');
    await line(page, 'new', 4).tap();

    await expect(page.getByTestId('diff-line-stage-button')).toHaveText('Stage 1 line');
  });
});

test('after the last changed lines are staged, the list has the focus', async ({ page }) => {
  await openDiff(page, { after: text('one', 'TWO', 'three', 'four', 'five') });

  await line(page, 'old', 2).click();
  await line(page, 'new', 2).click();
  await page.getByTestId('diff-line-stage-button').click();

  await expect(row(page, 'staged')).toBeFocused();
});
