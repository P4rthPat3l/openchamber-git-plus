import type { Locator, Page } from '@playwright/test';
import { repository, setAuthor, write } from '../service/harness.ts';
import { expect, open, test } from './fixtures.ts';

const content = (edited?: number) =>
  `${Array.from({ length: 20 }, (_, index) => `const line${index + 1} = ${index === edited ? 999 : index + 1};`).join('\n')}\n`;

function changedFiles(): string {
  const repo = repository({ 'app.ts': content(), 'util.ts': 'export const one = 1;\n' });
  write(repo, 'app.ts', content(2));
  write(repo, 'util.ts', 'export const one = 2;\n');
  return repo;
}

const metrics = (locator: Locator) =>
  locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return { fontSize: Number.parseFloat(style.fontSize), lineHeight: Number.parseFloat(style.lineHeight) };
  });

const headerFontSize = (page: Page) =>
  page.locator('[data-testid="diff-pane"] > .pane-header').evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));

const wheelWithControl = async (page: Page, deltaY: number) => {
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, deltaY);
  await page.keyboard.up('Control');
};

const watchWheel = (page: Page) =>
  page.evaluate(() => {
    document.documentElement.dataset.wheelPrevented = '';
    window.addEventListener('wheel', (event) => { document.documentElement.dataset.wheelPrevented = String(event.defaultPrevented); }, { passive: true, once: true });
  });

const isNarrow = (page: Page) => (page.viewportSize()?.width ?? 0) < 600;

test('the header zoom buttons scale only the diff body, keep the level and reset', async ({ page }) => {
  await open(page, changedFiles());
  await page.getByTestId('changes-file-row-unstaged-app.ts').click();
  const view = page.getByTestId('diff-view-unified');
  await expect(view).toBeVisible();
  const label = page.getByTestId('diff-zoom-reset-button');
  const headerBefore = await headerFontSize(page);
  expect(await metrics(view)).toEqual({ fontSize: 12, lineHeight: 24 });
  await expect(label).toHaveText('100%');

  await page.getByTestId('diff-zoom-in-button').click();
  await expect(label).toHaveText('110%');
  expect(await metrics(view)).toEqual({ fontSize: 13.2, lineHeight: 26.4 });
  expect(await headerFontSize(page)).toBe(headerBefore);
  const heights = await view.locator('.code-line').evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
  expect(heights.length).toBeGreaterThan(0);
  for (const height of heights) expect(height).toBeCloseTo(26.4, 1);
  await expect.poll(() => page.evaluate(() => window.harness.stored.get('view'))).toMatchObject({ diffZoom: 1.1 });

  if (isNarrow(page)) await page.getByTestId('diff-back-button').click();
  await page.getByTestId('changes-file-row-unstaged-util.ts').click();
  const other = page.getByTestId('diff-view-unified');
  await expect(other).toContainText('one = 2');
  await expect(label).toHaveText('110%');
  expect(await metrics(other)).toEqual({ fontSize: 13.2, lineHeight: 26.4 });

  await label.click();
  await expect(label).toHaveText('100%');
  expect(await metrics(other)).toEqual({ fontSize: 12, lineHeight: 24 });
  await expect.poll(() => page.evaluate(() => window.harness.stored.get('view'))).toMatchObject({ diffZoom: 1 });

  for (let click = 0; click < 5; click += 1) await page.getByTestId('diff-zoom-in-button').click();
  await expect(label).toHaveText('200%');
  await expect(page.getByTestId('diff-zoom-in-button')).toBeDisabled();
  expect(await metrics(other)).toEqual({ fontSize: 24, lineHeight: 48 });
  expect(await headerFontSize(page)).toBe(headerBefore);
  await label.click();
  await expect(label).toHaveText('100%');
});

test('Ctrl or Cmd plus the wheel zooms the diff and leaves the app zoom alone', async ({ page }) => {
  await open(page, changedFiles());
  await page.getByTestId('changes-file-row-unstaged-app.ts').click();
  const view = page.getByTestId('diff-view-unified');
  await expect(view).toBeVisible();
  const label = page.getByTestId('diff-zoom-reset-button');
  const headerBefore = await headerFontSize(page);
  await watchWheel(page);

  await view.hover();
  await wheelWithControl(page, -100);
  await expect(label).toHaveText('110%');
  expect(await metrics(view)).toEqual({ fontSize: 13.2, lineHeight: 26.4 });
  expect(await headerFontSize(page)).toBe(headerBefore);
  await expect(page.locator('html')).toHaveAttribute('data-wheel-prevented', 'true');

  // Rolling down walks back through the levels and stops at the smallest.
  await wheelWithControl(page, 100);
  await expect(label).toHaveText('100%');
  await wheelWithControl(page, 100);
  await expect(label).toHaveText('90%');
  await wheelWithControl(page, 100);
  await expect(label).toHaveText('80%');
  await wheelWithControl(page, 100);
  await expect(label).toHaveText('80%');
  await expect(page.getByTestId('diff-zoom-out-button')).toBeDisabled();

  // Without Ctrl the wheel scrolls the diff rather than changing its zoom.
  await watchWheel(page);
  await page.mouse.wheel(0, -100);
  await expect(label).toHaveText('80%');
  await expect(page.locator('html')).toHaveAttribute('data-wheel-prevented', 'false');
});

test('side by side and wrapped diffs keep rows and numbers aligned while zoomed', async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 600, 'a narrow diff is always unified');
  const long = `const long = [${Array.from({ length: 40 }, (_, index) => `'item ${index}'`).join(', ')}];`;
  const repo = repository({ 'long.ts': `first\n${long}\nlast\n` });
  write(repo, 'long.ts', `first\nchanged before\n${long.replace('item 7', 'item seven')}\nadded\nlast\n`);
  await open(page, repo);
  await page.getByTestId('changes-file-row-unstaged-long.ts').click();
  await page.getByTestId('diff-split-button').click();
  const split = page.getByTestId('diff-view-split');
  await expect(split).toBeVisible();

  await page.getByTestId('diff-zoom-in-button').click();
  await page.getByTestId('diff-zoom-in-button').click();
  await expect(page.getByTestId('diff-zoom-reset-button')).toHaveText('125%');
  const code = split.locator('.code').first();
  expect(await metrics(code)).toEqual({ fontSize: 15, lineHeight: 30 });
  expect(await split.locator('.split-header').evaluate((header) => header.getBoundingClientRect().height)).toBeCloseTo(35, 1);

  for (const side of ['left', 'right'] as const) {
    const lines = await split.locator(`.stage-side[data-side="${side}"] .stage-line`).evaluateAll((all) =>
      all.map((line) => {
        const box = line.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom };
      }),
    );
    expect(lines.length).toBeGreaterThan(1);
    for (let index = 1; index < lines.length; index += 1) {
      expect(lines[index]?.top).toBeCloseTo(lines[index - 1]?.bottom ?? 0, 1);
    }
  }

  // The end of the long line can still be reached after the rows grow.
  const rightSide = split.locator('.side[data-side="right"]', { hasText: 'item seven' });
  await split.getByTestId('diff-split-right-scroll').evaluate((bar) => bar.scrollTo({ left: 100_000 }));
  await expect
    .poll(async () => {
      const end = await rightSide.evaluate((side) => {
        const range = document.createRange();
        range.selectNodeContents(side);
        return side.getBoundingClientRect().right - range.getBoundingClientRect().right;
      });
      return end >= 0;
    })
    .toBe(true);

  await page.getByTestId('diff-wrap-button').click();
  await page.getByTestId('diff-zoom-in-button').click();
  await expect(page.getByTestId('diff-zoom-reset-button')).toHaveText('150%');
  expect(await metrics(split.locator('.code').first())).toEqual({ fontSize: 18, lineHeight: 36 });
  const boxes = await split.locator('.code-line').evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect()).sort((left, top) => left.top - top.top));
  expect(boxes.length).toBeGreaterThan(1);
  boxes.slice(1).forEach((box, index) => expect(Math.round(box.top)).toBe(Math.round(boxes[index]?.bottom ?? 0)));
});

test('Blame scales with the diff zoom', async ({ page }) => {
  const repo = repository({ 'code.ts': content() });
  setAuthor(repo);
  write(repo, 'code.ts', content(2));
  await open(page, repo);
  await page.getByTestId('changes-file-row-unstaged-code.ts').click();
  await expect(page.getByTestId('diff-view-unified')).toBeVisible();
  await page.getByTestId('diff-blame-button').click();
  const blame = page.getByTestId('diff-view-blame');
  await expect(blame).toBeVisible();
  const label = page.getByTestId('diff-zoom-reset-button');
  const gutterBefore = (await blame.locator('.blame-gutter').first().boundingBox())?.width ?? 0;

  await page.getByTestId('diff-zoom-in-button').click();
  await page.getByTestId('diff-zoom-in-button').click();
  await expect(label).toHaveText('125%');
  expect(await metrics(blame)).toEqual({ fontSize: 15, lineHeight: 30 });
  const heights = await blame.locator('.code-line').evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
  expect(heights.length).toBeGreaterThan(0);
  for (const height of heights) expect(height).toBeCloseTo(30, 1);
  expect((await blame.locator('.blame-gutter').first().boundingBox())?.width ?? 0).toBeGreaterThan(gutterBefore);
});
