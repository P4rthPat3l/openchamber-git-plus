import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, repository, setAuthor, write } from '../service/harness.ts';
import { expect, open, test } from './fixtures.ts';

test.skip(({ viewport }) => (viewport?.width ?? 0) < 600, 'a narrow diff is always unified');

const LONG = `const long = [${Array.from({ length: 40 }, (_, index) => `'item ${index}'`).join(', ')}];`;
const OLD = ['first', 'changed before', 'same 1', 'removed only', 'same 2', 'same 3', LONG, 'last'];
const NEW = ['first', 'changed after', 'added below', 'same 1', 'same 2', 'added only', 'same 3', LONG.replace('item 7', 'item seven'), 'last'];
const text = (lines: string[]) => `${lines.join('\n')}\n`;
const indexed = (repo: string) => git(repo, 'show', ':f.ts');
const onDisk = (repo: string) => readFileSync(join(repo, 'f.ts'), 'utf8');

async function openSplit(page: Page, group: 'unstaged' | 'staged' = 'unstaged', [old, next] = [OLD, NEW]): Promise<string> {
  const repo = repository({ 'f.ts': text(old) });
  setAuthor(repo);
  write(repo, 'f.ts', text(next));
  if (group === 'staged') git(repo, 'add', 'f.ts');
  await open(page, repo);
  await page.getByTestId(`changes-file-row-${group}-f.ts`).click();
  await page.getByTestId('diff-split-button').click();
  await expect(page.getByTestId('diff-view-split')).toBeVisible();
  return repo;
}

/** What a reader sees in each row of the wrapped view, by where it is drawn: the text left and right of the line numbers, and its colour. */
const readRows = (page: Page) =>
  page.getByTestId('diff-view-split').evaluate((view) => {
    const middle = view.getBoundingClientRect();
    const centre = middle.left + (middle.width - 6) / 2;
    return [...view.querySelectorAll('.code-line')]
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
      .map((row) => {
        const cells = [...row.children].map((cell) => ({ cell, box: cell.getBoundingClientRect() }));
        const sides = cells.filter(({ cell }) => cell.classList.contains('side'));
        const left = sides.find(({ box }) => box.right <= centre);
        const right = sides.find(({ box }) => box.left >= centre);
        return {
          left: left?.cell.textContent ?? 'NOT ON THE LEFT',
          right: right?.cell.textContent ?? 'NOT ON THE RIGHT',
          numbers: cells.filter(({ cell }) => cell.classList.contains('line-no')).map(({ cell }) => cell.textContent),
          tone: right?.cell.getAttribute('data-type') ?? left?.cell.getAttribute('data-type'),
          columns: cells.map(({ box }) => `${Math.round(box.left)}+${Math.round(box.width)}`).join(' '),
          height: Math.round(row.getBoundingClientRect().height),
        };
      });
  });

for (const group of ['unstaged', 'staged'] as const) {
  test(`wrapped, every ${group} row draws the old line on the left and the new one on the right`, async ({ page }) => {
    await openSplit(page, group);
    await wrapButton(page).click();
    await expect(page.locator('.code-line').first()).toBeVisible();

    const rows = await readRows(page);

    expect(rows.map(({ left, right, numbers, tone }) => [left, ...numbers, right, tone])).toEqual([
      ['first', '1', '1', 'first', 'same'],
      ['changed before', '2', '2', 'changed after', 'changed'],
      ['', '', '3', 'added below', 'new'],
      ['same 1', '3', '4', 'same 1', 'same'],
      ['removed only', '4', '', '', 'old'],
      ['same 2', '5', '5', 'same 2', 'same'],
      ['', '', '6', 'added only', 'new'],
      ['same 3', '6', '7', 'same 3', 'same'],
      [LONG, '7', '8', LONG.replace('item 7', 'item seven'), 'changed'],
      ['last', '8', '9', 'last', 'same'],
    ]);
    // A row with arrows has the same columns and height as one without.
    expect(new Set(rows.map(({ columns }) => columns)).size).toBe(1);
    expect(new Set(rows.filter(({ left }) => left !== LONG).map(({ height }) => height)).size).toBe(1);
    expect(await page.locator('.split .code').evaluate((code) => code.scrollWidth - code.clientWidth)).toBe(0);
  });
}

type Rect = { top: number; bottom: number; left: number; right: number };

/** What is drawn on the two sides and between them, in page coordinates. */
const readStage = (page: Page) =>
  page.locator('.stage').evaluate((stage) => {
    const rect = (element: Element): Rect => {
      const { top, bottom, left, right } = element.getBoundingClientRect();
      return { top, bottom, left, right };
    };
    const side = (name: string) =>
      [...stage.querySelectorAll(`.stage-side[data-side="${name}"] .stage-line`)].map((line) => ({
        number: line.querySelector('.line-no')?.textContent ?? '',
        text: line.querySelector('.side')?.textContent ?? '',
        box: rect(line),
      }));
    const gap = rect(stage.querySelector('.bands') ?? stage);
    // The corners of each band, from its path: down the right edge, then the left one.
    const bands = [...stage.querySelectorAll('.bands path')].map((path) => {
      const n = (path.getAttribute('d') ?? '').match(/-?[\d.]+/g)?.map(Number) ?? [];
      const at = (index: number) => Math.round((n[index] ?? Number.NaN) + gap.top);
      return { tone: path.getAttribute('data-type'), left: [at(1), at(14)], right: [at(7), at(8)] };
    });
    return { left: side('left'), right: side('right'), bands, gap, stage: rect(stage) };
  });

test('each side shows its own lines without gaps, and bands join every change with its other side', async ({ page }) => {
  await openSplit(page);

  const { left, right, bands, gap } = await readStage(page);

  expect(left.map(({ number, text: line }) => [number, line])).toEqual(OLD.map((line, index) => [String(index + 1), line]));
  expect(right.map(({ number, text: line }) => [number, line])).toEqual(NEW.map((line, index) => [String(index + 1), line]));
  for (const side of [left, right]) {
    side.slice(1).forEach(({ box }, index) => expect(Math.round(box.top)).toBe(Math.round(side[index]?.box.bottom ?? 0)));
  }
  expect(Math.max(...left.map(({ box }) => box.right))).toBeLessThanOrEqual(gap.left + 0.5);
  expect(Math.min(...right.map(({ box }) => box.left))).toBeGreaterThanOrEqual(gap.right - 0.5);

  const span = (side: typeof left, from: number, to: number) => [Math.round(side[from]?.box.top ?? 0), Math.round(side[to]?.box.bottom ?? 0)];
  const none = (side: typeof left, before: number) => {
    const y = Math.round(side[before]?.box.top ?? 0);
    return [y, y + 1];
  };
  expect(bands).toEqual([
    { tone: 'changed', left: span(left, 1, 1), right: span(right, 1, 2) },
    { tone: 'old', left: span(left, 3, 3), right: none(right, 4) },
    { tone: 'new', left: none(left, 5), right: span(right, 5, 5) },
    { tone: 'changed', left: span(left, 6, 6), right: span(right, 7, 7) },
  ]);
});

test('the arrows need no hover, stand by the numbers of their own block, and say what they do', async ({ page }) => {
  await openSplit(page);
  const { left, right } = await readStage(page);
  // Where a side has no lines, the arrow stands on the hairline above the line that follows.
  const above = (line: (typeof left)[number] | undefined) => line && { box: { ...line.box, top: line.box.top - 12, bottom: line.box.bottom - 12 } };
  const rows = { discard: [left[1], left[3], above(left[5]), left[6]], stage: [right[1], above(right[4]), right[5], right[7]] };

  for (const action of ['discard', 'stage'] as const) {
    await expect(page.getByTestId(new RegExp(`^diff-block-${action}-button-`))).toHaveCount(4);
    for (const [block, line] of rows[action].entries()) {
      const box = await page.getByTestId(`diff-block-${action}-button-${block}`).boundingBox();
      expect(box && line && box.y >= line.box.top - 1 && box.y + box.height <= line.box.bottom + 1, `${action} ${block}`).toBe(true);
    }
  }
  await expect(page.getByTestId('diff-block-discard-button-0')).toHaveAccessibleName('Discard block');
  await expect(page.getByTestId('diff-block-stage-button-0')).toHaveAccessibleName('Stage block');
  // Outside in: the code, the arrow, the number.
  const [arrow, number] = [await page.getByTestId('diff-block-discard-button-0').boundingBox(), await page.locator('.stage-side[data-side="left"] .line-no').first().boundingBox()];
  expect(arrow && number && arrow.x >= number.x - 1).toBe(true);
});

const numbered = (from: number, to: number, name = 'line') => Array.from({ length: to - from + 1 }, (_, index) => `${name} ${from + index}`);

test('both sides scroll together through changes of different length, from the first line to the last', async ({ page }) => {
  const old = [...numbered(1, 100), ...numbered(1, 60, 'removed'), ...numbered(101, 200)];
  const next = [...numbered(1, 50), ...numbered(1, 80, 'added'), ...numbered(51, 200)];
  await openSplit(page, 'unstaged', [old, next]);
  const scroller = page.getByTestId('diff-split-scroller');
  const scrollTo = async (part: number) => {
    await scroller.evaluate((view, share) => view.scrollTo(0, (view.scrollHeight - view.clientHeight) * share), part);
    await page.waitForTimeout(50);
  };

  await scrollTo(0);
  let seen = await readStage(page);
  expect([seen.left[0]?.text, seen.right[0]?.text]).toEqual(['line 1', 'line 1']);

  let compared = 0;
  for (const part of [0.05, 0.2, 0.35, 0.5, 0.65, 0.8, 0.95]) {
    await scrollTo(part);
    seen = await readStage(page);
    const { stage } = seen;
    // The sides fill the view, and an unchanged line at the reading height stands level on both.
    for (const side of [seen.left, seen.right]) {
      expect(side[0]?.box.top).toBeLessThanOrEqual(stage.top + 0.5);
      expect(side.at(-1)?.box.bottom).toBeGreaterThanOrEqual(stage.bottom - 0.5);
    }
    const level = stage.top + 4.5 * 24;
    const [at, other] = [seen.left, seen.right].map((side) => side.find(({ box }) => box.top <= level && box.bottom > level));
    if (!at?.text.startsWith('line') || !other?.text.startsWith('line')) continue;
    compared += 1;
    expect(other.text, `at ${part}`).toBe(at.text);
    expect(Math.abs(at.box.top - other.box.top), `at ${part}`).toBeLessThanOrEqual(2);
  }

  expect(compared).toBeGreaterThan(3);

  await scrollTo(1);
  seen = await readStage(page);
  for (const side of [seen.left, seen.right]) {
    const last = side.find(({ text: line }) => line === 'line 200');
    expect(Math.round(last?.box.bottom ?? 0)).toBe(Math.round(seen.stage.bottom));
  }
});

test('the arrow of a long block stays in view while the block scrolls past', async ({ page }) => {
  await openSplit(page, 'unstaged', [numbered(1, 100), [...numbered(1, 50), ...numbered(1, 200, 'added'), ...numbered(51, 100)]]);
  await page.getByTestId('diff-split-scroller').evaluate((view) => view.scrollTo(0, view.scrollHeight / 2));

  await expect(page.getByTestId('diff-block-stage-button-0')).toBeInViewport({ ratio: 1 });
});

test('next and previous change bring each change into view', async ({ page }) => {
  const old = numbered(1, 300);
  await openSplit(page, 'unstaged', [old, old.flatMap((line, index) => (index === 40 ? ['new a', 'new b'] : index === 160 ? [`${line} changed`] : index === 280 ? [] : [line]))]);
  await expect(page.getByTestId('diff-change-count')).toHaveText('1/3');
  await expect(page.getByTestId('diff-block-stage-button-0')).toBeInViewport({ ratio: 1 });

  await page.getByTestId('diff-next-change-button').click();
  await expect(page.getByTestId('diff-change-count')).toHaveText('2/3');
  await expect(page.locator('.side', { hasText: 'line 161 changed' })).toBeInViewport({ ratio: 1 });
  await page.getByTestId('diff-next-change-button').click();
  await expect(page.locator('.stage-side[data-side="left"] .side', { hasText: 'line 281' })).toBeInViewport({ ratio: 1 });
  await page.getByTestId('diff-previous-change-button').click();
  await expect(page.locator('.side', { hasText: 'line 161 changed' })).toBeInViewport({ ratio: 1 });
});

test('the stage arrow stages its block alone, and the discard arrow puts the old lines back', async ({ page }) => {
  const repo = await openSplit(page);

  await page.getByTestId('diff-block-stage-button-1').click();
  await expect.poll(() => indexed(repo)).toBe(text(OLD.filter((line) => line !== 'removed only')));
  expect(onDisk(repo)).toBe(text(NEW));

  await expect(page.getByTestId(/^diff-block-stage-button-/)).toHaveCount(3);
  await page.getByTestId('diff-block-discard-button-0').click();
  await expect.poll(() => onDisk(repo)).toBe(text(['first', 'changed before', ...NEW.slice(3)]));
  await expect(page.getByTestId('undo-toast')).toBeVisible();
  await page.getByTestId('undo-toast-undo-button').click();
  await expect.poll(() => onDisk(repo)).toBe(text(NEW));
});

test('the unstage arrow takes one block out of the index', async ({ page }) => {
  const repo = await openSplit(page, 'staged');
  await expect(page.getByTestId(/^diff-block-stage-button-/)).toHaveCount(0);

  await page.getByTestId('diff-block-unstage-button-2').click();

  await expect.poll(() => indexed(repo)).toBe(text(NEW.filter((line) => line !== 'added only')));
  expect(onDisk(repo)).toBe(text(NEW));
});

test('marks at the edge show where the changes are', async ({ page }) => {
  await openSplit(page);

  const tones = await page.locator('.overview > span').evaluateAll((marks) => marks.map((mark) => mark.getAttribute('data-type')));

  expect(tones).toEqual(['changed', 'new', 'old', 'new', 'changed']);
});

for (const mode of ['connected', 'wrapped'] as const) {
  test(`${mode}, the marks lie on the scrollbar, which gets their clicks, and the columns stand under their titles`, async ({ page }) => {
    await openSplit(page, 'unstaged', [numbered(1, 600), numbered(1, 600).map((line, index) => (index % 100 === 50 ? `${line} changed` : line))]);
    if (mode === 'wrapped') await wrapButton(page).click();
    const code = page.locator('.split-body > .code');
    const bar = await code.evaluate((view) => ({ left: view.getBoundingClientRect().left + view.clientWidth, right: view.getBoundingClientRect().right }));
    const marks = await page.locator('.overview > span').evaluateAll((all) => all.map((mark) => mark.getBoundingClientRect()).map(({ left, right }) => ({ left, right })));
    expect(marks).toHaveLength(6);
    for (const mark of marks) {
      expect(mark.left).toBeGreaterThan(bar.left);
      expect(mark.right).toBeLessThan(bar.right);
    }

    const last = await page.locator('.overview > span').last().boundingBox();
    const at = [(last?.x ?? 0) + 4, (last?.y ?? 0) + 2] as const;
    expect(await code.evaluate((view, [x, y]) => document.elementFromPoint(x, y) === view, at)).toBe(true);

    const title = await page.locator('.split-title').last().boundingBox();
    const side = await page.locator('.side[data-side="right"]').first().boundingBox();
    expect(Math.abs((title?.x ?? 0) - (side?.x ?? 99))).toBeLessThanOrEqual(1);
  });
}

const wrapButton = (page: Page) => page.getByTestId('diff-wrap-button');
const longText = (page: Page, side: 'left' | 'right') => page.locator(`.side[data-side="${side}"] .side-text`, { hasText: 'const long' });
const heightOf = async (page: Page) => Math.round((await longText(page, 'left').locator('..').boundingBox())?.height ?? 0);

test('long lines scroll sideways on both sides together, and the numbers stay', async ({ page }) => {
  await openSplit(page);
  const at = async (side: 'left' | 'right') => Math.round((await longText(page, side).boundingBox())?.x ?? 0);
  const start = [await at('left'), await at('right')];
  const gap = (await readStage(page)).gap;
  expect(await heightOf(page)).toBeLessThan(30);

  await page.getByTestId('diff-view-split').hover();
  await page.mouse.wheel(120, 0);
  await expect.poll(async () => [await at('left'), await at('right')]).toEqual(start.map((x) => x - 120));

  await page.getByTestId('diff-split-right-scroll').evaluate((bar) => bar.scrollTo({ left: 100_000 }));
  // The end of the longest line can be reached.
  await expect
    .poll(async () => {
      const text = await longText(page, 'right').evaluate((line) => {
        const range = document.createRange();
        range.selectNodeContents(line);
        return range.getBoundingClientRect().right;
      });
      const side = await longText(page, 'right').locator('..').boundingBox();
      return side !== null && text <= side.x + side.width;
    })
    .toBe(true);
  expect(await at('left')).toBeLessThan((start[0] ?? 0) - 120);
  expect((await readStage(page)).gap).toEqual(gap);
});

test('Wrap lines shows long lines whole in both views, and is remembered', async ({ page }) => {
  await openSplit(page);
  await wrapButton(page).click();

  await expect(wrapButton(page)).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => heightOf(page)).toBeGreaterThan(40);
  await expect(page.getByTestId('diff-split-left-scroll')).toHaveCount(0);
  // The rows below move down instead of being drawn over.
  const boxes = await page.locator('.code-line').evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect()).sort((a, b) => a.top - b.top));
  boxes.slice(1).forEach((box, index) => expect(Math.round(box.top)).toBe(Math.round(boxes[index]?.bottom ?? 0)));
  await expect.poll(() => page.evaluate(() => window.harness.stored.get('view'))).toMatchObject({ isWrapped: true });

  await page.getByTestId('diff-split-button').click();
  const unified = page.getByTestId('diff-view-unified');
  expect(await unified.evaluate((code) => code.scrollWidth - code.clientWidth)).toBe(0);
  await wrapButton(page).click();
  await expect.poll(() => unified.evaluate((code) => code.scrollWidth - code.clientWidth)).toBeGreaterThan(100);
});

test('a new file uses the whole width, and side by side comes back for the next one', async ({ page }) => {
  const repo = await openSplit(page);
  write(repo, 'new.ts', 'fresh\n');

  await page.getByTestId('changes-file-row-unstaged-new.ts').click();
  await expect(page.getByTestId('diff-view-unified')).toContainText('fresh');
  await expect(page.getByTestId('diff-split-button')).toHaveCount(0);

  await page.getByTestId('changes-file-row-unstaged-f.ts').click();
  await expect(page.getByTestId('diff-view-split')).toBeVisible();
});

test('a large file in a commit leaves the message and the file list in view', async ({ page }) => {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  write(repo, 'big.txt', 'line\n'.repeat(1500));
  write(repo, 'other.txt', 'other\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'add a big file');
  await open(page, repo);
  await page.getByTestId('view-tab-history').click();
  await page.locator('.commit-row').first().click();
  await expect(page.getByTestId('diff-view-unified')).toBeVisible();

  for (const id of ['commit-subject', 'commit-file-row-other.txt']) await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 });
  await page.getByTestId('commit-file-row-other.txt').click();
  await expect(page.getByTestId('diff-view-unified')).toContainText('other');
});

test('unified line numbers stay while long lines scroll sideways', async ({ page }) => {
  await openSplit(page);
  await page.getByTestId('diff-split-button').click();
  const unified = page.getByTestId('diff-view-unified');
  const number = unified.locator('.line-no').first();
  const before = (await number.boundingBox())?.x;

  await unified.evaluate((code) => code.scrollTo({ left: 300 }));

  expect((await number.boundingBox())?.x).toBe(before);
  // The number is on top of the code that passes under it.
  expect(await number.evaluate((cell) => {
    const box = cell.getBoundingClientRect();
    return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === cell;
  })).toBe(true);
});

const top = (page: Page) => page.getByTestId('diff-split-scroller').evaluate((view) => view.scrollTop);

test('scrolling down with a little sideways drift still scrolls down', async ({ page }) => {
  await openSplit(page, 'unstaged', [numbered(1, 200), ['new', ...numbered(1, 200)]]);
  await page.getByTestId('diff-view-split').hover();
  const before = await top(page);

  await page.mouse.wheel(3, 300);

  await expect.poll(() => top(page)).toBe(before + 300);
});

test('no side moves backwards while the view scrolls down, however long a block is', async ({ page }) => {
  await openSplit(page, 'unstaged', [numbered(1, 200), [...numbered(1, 50), ...numbered(151, 200), ...numbered(1, 60, 'added')]]);
  await page.getByTestId('diff-split-scroller').evaluate((view) => view.scrollTo(0, 0));
  await expect(page.locator('.stage-side[data-side="left"] .side').first()).toHaveText('line 1');

  const firsts: { left: number; right: number }[] = [];
  for (let step = 0; step < 60; step += 1) {
    const { left, right } = await readStage(page);
    firsts.push({ left: Number(left[0]?.number), right: Number(right[0]?.number) });
    await page.getByTestId('diff-split-scroller').evaluate((view) => view.scrollBy(0, 120));
  }

  for (const side of ['left', 'right'] as const) {
    const numbers = firsts.map((first) => first[side]);
    expect(numbers).toEqual(numbers.toSorted((a, b) => a - b));
  }
  const { left, right } = await readStage(page);
  expect([left.at(-1)?.text, right.at(-1)?.text]).toEqual(['line 200', 'added 60']);
});

test('focusing an arrow at the edge does not shift the lines', async ({ page }) => {
  await openSplit(page, 'unstaged', [numbered(1, 100), numbered(1, 100).map((line, index) => (index % 3 === 0 ? `${line} changed` : line))]);
  const scroller = page.getByTestId('diff-split-scroller');
  await scroller.evaluate((view) => view.scrollTo(0, 7));
  await page.locator('.stage-side[data-side="left"] .split-action button').last().focus();
  await scroller.evaluate((view) => view.scrollTo(0, 0));

  await expect(page.locator('.stage-side[data-side="left"] .side').first()).toBeInViewport({ ratio: 1 });
  expect(await page.locator('.stage').evaluate((stage) => stage.scrollTop)).toBe(0);
});

for (const [name, line] of [
  ['Japanese', `// ${'あ'.repeat(200)}END`],
  ['emoji', `// ${'🚀'.repeat(100)}END`],
  ['tabs', `${'a\t'.repeat(150)}END`],
] as const) {
  test(`the end of a long line with ${name} is what a full scroll sideways shows`, async ({ page }) => {
    await openSplit(page, 'unstaged', [['one', line], ['two', line]]);
    await page.getByTestId('diff-split-right-scroll').evaluate((bar) => bar.scrollTo({ left: 100_000 }));

    const gap = () =>
      page.locator('.side[data-side="right"]', { hasText: 'END' }).evaluate((side) => {
        const range = document.createRange();
        range.selectNodeContents(side);
        return side.getBoundingClientRect().right - range.getBoundingClientRect().right;
      });
    await expect.poll(gap).toBeGreaterThanOrEqual(0);
    // Room to spare, but not a blank side.
    expect(await gap()).toBeLessThan(60);
  });
}

test('changing the view keeps the line that was at the top', async ({ page }) => {
  await openSplit(page, 'unstaged', [numbered(1, 600), numbered(1, 600).map((line, index) => (index % 100 === 50 ? `${line} changed` : line))]);
  await page.getByTestId('diff-split-scroller').evaluate((view) => view.scrollTo(0, 24 * 290));
  await expect(page.locator('.stage-side[data-side="right"] .side').first()).toHaveText('line 291');

  await wrapButton(page).click();
  await expect(page.locator('.side[data-side="right"]', { hasText: /^line 291$/ })).toBeInViewport();
  await wrapButton(page).click();
  await expect(page.locator('.stage-side[data-side="right"] .side').first()).toHaveText('line 291');
  // Unified leaves that line out, so it opens at the next change.
  await page.getByTestId('diff-split-button').click();
  await expect(page.getByTestId('diff-view-unified').getByText('line 351 changed')).toBeInViewport();
});

test('in a short file the marks stand beside their lines', async ({ page }) => {
  await openSplit(page);
  const lines = await page.locator('.stage-line').evaluateAll((all) => Math.max(...all.map((line) => line.getBoundingClientRect().bottom)));
  const marks = await page.locator('.overview > span').evaluateAll((all) => Math.max(...all.map((mark) => mark.getBoundingClientRect().bottom)));

  expect(marks).toBeLessThanOrEqual(lines + 48);
});

const sideWidth = async (page: Page, side: 'left' | 'right') => Math.round((await page.locator(`.side[data-side="${side}"]`).first().boundingBox())?.width ?? 0);
const widths = async (page: Page) => [await sideWidth(page, 'left'), await sideWidth(page, 'right')] as const;

for (const mode of ['connected', 'wrapped'] as const) {
  test(`${mode}, the divider gives one side more room, stays within limits and is remembered`, async ({ page }) => {
    await openSplit(page);
    if (mode === 'wrapped') await wrapButton(page).click();
    const divider = page.getByTestId('diff-split-resizer');
    const [left, right] = await widths(page);
    expect(Math.abs(left - right)).toBeLessThanOrEqual(1);
    const dragBy = async (x: number) => {
      const box = await divider.boundingBox();
      if (!box) throw new Error('the divider is not drawn');
      const [fromX, y] = [box.x + box.width / 2, box.y + box.height / 2];
      await page.mouse.move(fromX, y);
      await page.mouse.down();
      await page.mouse.move(fromX + x, y, { steps: 5 });
      // It follows the pointer before it is let go.
      const during = await divider.boundingBox();
      await page.mouse.up();
      return during ? during.x + during.width / 2 - fromX : 0;
    };

    expect(Math.abs((await dragBy(-150)) + 150)).toBeLessThanOrEqual(2);
    await expect.poll(async () => Math.abs((await sideWidth(page, 'left')) - (left - 150))).toBeLessThanOrEqual(2);
    expect(Math.abs((await sideWidth(page, 'right')) - (right + 150))).toBeLessThanOrEqual(2);
    // The titles move with their columns.
    const title = await page.getByTestId('diff-split-right-title').boundingBox();
    const code = await page.locator('.side[data-side="right"]').first().boundingBox();
    expect(Math.abs((title?.x ?? 0) - (code?.x ?? 0))).toBeLessThan(12);

    await divider.press('ArrowRight');
    await expect.poll(async () => Math.abs((await sideWidth(page, 'left')) - (left - 134))).toBeLessThanOrEqual(2);
    await dragBy(-900);
    await expect.poll(() => sideWidth(page, 'left')).toBeGreaterThan(60);
    const narrow = await widths(page);
    // Side by side comes back with the same share.
    await page.getByTestId('diff-split-button').click();
    await page.getByTestId('diff-split-button').click();
    expect(await widths(page)).toEqual(narrow);

    await divider.dblclick();
    await expect.poll(async () => Math.abs((await sideWidth(page, 'left')) - left)).toBeLessThanOrEqual(1);
  });
}

test('with sides of different width, both still scroll sideways to the end, and the wheel works over the divider', async ({ page }) => {
  await openSplit(page, 'unstaged', [[...numbered(1, 200), LONG], [...numbered(1, 200), LONG.replace('item 7', 'item seven')]]);
  const divider = page.getByTestId('diff-split-resizer');
  for (let press = 0; press < 12; press += 1) await divider.press('ArrowLeft');
  const offset = () => page.getByTestId('diff-view-split').evaluate((view) => Number.parseFloat(view.style.getPropertyValue('--scroll') || '0'));
  const end = (side: string) => page.getByTestId(`diff-split-${side}-scroll`).evaluate((bar) => bar.scrollWidth - bar.clientWidth);
  expect(await end('left')).toBeGreaterThan((await end('right')) + 100);

  await page.getByTestId('diff-split-left-scroll').evaluate((bar) => bar.scrollTo({ left: 100_000 }));
  await page.waitForTimeout(150);
  expect(Math.abs((await offset()) + (await end('left')))).toBeLessThanOrEqual(1);

  const before = await top(page);
  await divider.hover();
  await page.mouse.wheel(0, -200);
  await expect.poll(() => top(page)).toBe(before - 200);
});
