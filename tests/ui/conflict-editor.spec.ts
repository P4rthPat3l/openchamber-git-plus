import type { Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, repository, setAuthor, write } from '../service/harness.ts';
import { commitFile, expect, open, press, test } from './fixtures.ts';

const read = (repo: string, path = 'merge.ts') => readFileSync(join(repo, path), 'utf8');
const isNarrow = (page: Page) => (page.viewportSize()?.width ?? 0) < 600;
/** Lines `const line1` onwards, with some of them changed. */
const file = (changed: Record<number, string> = {}, length = 30) =>
  `${Array.from({ length }, (_, index) => changed[index + 1] ?? `const line${index + 1} = ${index + 1};`).join('\n')}\n`;

/** `main` and `side` changed lines 3 and `second` of `merge.ts`, and each added `other.txt` its own way. */
function merging({ second = 20, length = 30, style = 'merge' } = {}): string {
  const repo = repository({ 'merge.ts': file({}, length) });
  setAuthor(repo);
  git(repo, 'config', 'merge.conflictStyle', style);
  git(repo, 'switch', '-qc', 'side');
  write(repo, 'other.txt', 'side\n');
  commitFile(repo, 'merge.ts', file({ 3: '// side one', [second]: '// side two' }, length), 'on side');
  git(repo, 'switch', '-q', 'main');
  write(repo, 'other.txt', 'main\n');
  commitFile(repo, 'merge.ts', file({ 3: '// main one', [second]: '// main two' }, length), 'on main');
  git(repo, 'merge', 'side');
  return repo;
}

const id = (page: Page, testId: string) => page.getByTestId(testId);
const pick = (page: Page, choice: 'current' | 'incoming' | 'both', conflict: number) => id(page, `conflict-pick-${choice}-button-${conflict}`);
const result = (page: Page, conflict: number) => id(page, `conflict-result-${conflict}`);
const textarea = (page: Page, conflict: number) => id(page, `conflict-textarea-${conflict}`);
const apply = (page: Page) => id(page, 'conflict-apply-button');
const reason = (page: Page) => id(page, 'conflict-reason');

async function openFile(page: Page, repo: string, path = 'merge.ts') {
  await open(page, repo);
  await id(page, `changes-file-row-conflicted-${path}`).click();
}
async function switchTo(page: Page, path: string) {
  if (isNarrow(page)) await id(page, 'conflict-back-button').click();
  await id(page, `changes-file-row-conflicted-${path}`).click();
  await expect(id(page, 'conflict-title')).toHaveText(path);
}

test('takes a result for each conflict, and Apply writes the file and stages it', async ({ page }) => {
  const repo = merging({ style: 'diff3' });
  await openFile(page, repo);

  await expect(id(page, 'conflict-count')).toHaveText('2 conflicts');
  await expect(result(page, 1)).toContainText('Not chosen yet');
  await expect(id(page, 'conflict-current-side-1')).toContainText('Current · main');
  await expect(id(page, 'conflict-incoming-side-1')).toContainText('Incoming · side');
  await expect(id(page, 'conflict-original-1')).toContainText('const line3 = 3;');
  await expect(apply(page)).toBeDisabled();
  await expect(reason(page)).toHaveText('Choose 2 more results.');
  await expect(id(page, 'conflict-mark-button')).toHaveCount(0);

  await pick(page, 'both', 1).press('Enter');
  await expect(pick(page, 'both', 1)).toHaveAttribute('aria-pressed', 'true');
  await expect(result(page, 1).locator('.text')).toHaveText(['// main one', '// side one']);
  await expect(id(page, 'conflict-count')).toHaveText('1 of 2 left');
  await expect(reason(page)).toHaveText('Choose 1 more result.');

  await id(page, 'diff-next-change-button').click();
  await pick(page, 'current', 2).click();
  await pick(page, 'incoming', 2).click();
  await expect(pick(page, 'current', 2)).toHaveAttribute('aria-pressed', 'false');
  await expect(result(page, 2).locator('.text')).toHaveText(['// side two']);
  await expect(id(page, 'conflict-count')).toHaveText('All 2 chosen');
  await expect(reason(page)).toHaveText('');
  expect(read(repo)).toContain('<<<<<<<');
  await apply(page).click();

  await expect(id(page, 'changes-file-row-staged-merge.ts')).toBeAttached();
  expect(read(repo)).toBe(file({ 3: '// main one\n// side one', 20: '// side two' }));
  expect(git(repo, 'show', ':merge.ts')).toBe(read(repo));
});

test('a typed result starts from what is there, can be cancelled, and Tab leaves it', async ({ page }) => {
  const repo = merging();
  await openFile(page, repo);

  // Without a choice the text starts with both sides.
  await id(page, 'conflict-edit-button-1').click();
  await expect(textarea(page, 1)).toHaveValue('// main one\n// side one');
  await expect(textarea(page, 1)).toBeFocused();
  await id(page, 'conflict-cancel-edit-button-1').click();
  await expect(result(page, 1)).toContainText('Not chosen yet');
  await expect(id(page, 'conflict-edit-button-1')).toBeFocused();

  await pick(page, 'incoming', 1).click();
  await id(page, 'conflict-edit-button-1').click();
  await expect(textarea(page, 1)).toHaveValue('// side one');
  const box = async () => (await textarea(page, 1).boundingBox())?.height ?? 0;
  const before = await box();
  await textarea(page, 1).press('End');
  await textarea(page, 1).pressSequentially('\nsecond\nthird\nfourth');
  expect(await box()).toBeGreaterThan(before);
  await textarea(page, 1).press('Tab');
  await expect(textarea(page, 1)).not.toBeFocused();
  await id(page, 'conflict-cancel-edit-button-1').click();
  await expect(pick(page, 'incoming', 1)).toHaveAttribute('aria-pressed', 'true');

  await id(page, 'conflict-edit-button-1').click();
  await textarea(page, 1).fill('');
  await expect(result(page, 1)).toContainText('Empty, so this conflict leaves nothing.');
  await id(page, 'diff-next-change-button').click();
  await id(page, 'conflict-edit-button-2').click();
  await textarea(page, 2).fill('<<<<<<< mine');
  await expect(reason(page)).toHaveText('Remove the conflict marker line from the typed text.');
  await expect(apply(page)).toBeDisabled();
  await textarea(page, 2).fill('x'.repeat(61_000));
  await expect(reason(page)).toHaveText('The typed text is too long to send. Edit the file instead.');
  await expect(apply(page)).toBeDisabled();
  await textarea(page, 2).fill('typed by hand');
  await apply(page).click();

  await expect(id(page, 'changes-file-row-staged-merge.ts')).toBeAttached();
  expect(read(repo)).toBe(file({ 3: 'x', 20: 'typed by hand' }).replace('x\n', ''));
});

test('keeps the choices of each file while it is in conflict', async ({ page }) => {
  const repo = merging();
  await openFile(page, repo);
  await pick(page, 'current', 1).click();
  await id(page, 'conflict-edit-button-1').click();
  await textarea(page, 1).fill('kept text');

  await switchTo(page, 'other.txt');
  await expect(apply(page)).toBeDisabled();
  await switchTo(page, 'merge.ts');

  await expect(textarea(page, 1)).toHaveValue('kept text');
  await expect(id(page, 'conflict-count')).toHaveText('1 of 2 left');

  git(repo, 'merge', '--abort');
  await expect(id(page, 'conflict-pane')).toHaveCount(0);
  git(repo, 'merge', 'side');
  await id(page, 'changes-file-row-conflicted-merge.ts').click();

  await expect(id(page, 'conflict-count')).toHaveText('2 conflicts');
});

test('the next commit of a rebase starts without the choices of the last one', async ({ page }) => {
  const repo = repository({ 'merge.ts': file() });
  setAuthor(repo);
  git(repo, 'switch', '-qc', 'topic');
  commitFile(repo, 'merge.ts', file({ 3: '// first' }), 'first');
  commitFile(repo, 'merge.ts', file({ 3: '// second' }), 'second');
  git(repo, 'switch', '-q', 'main');
  commitFile(repo, 'merge.ts', file({ 3: '// main' }), 'on main');
  git(repo, 'switch', '-q', 'topic');
  expect(() => git(repo, 'rebase', 'main')).toThrow();
  await openFile(page, repo);
  await pick(page, 'current', 1).click();

  // The first commit is left out, and the next one stops on the same file.
  // A narrow diff covers the list, where the banner stands.
  const isCovered = await id(page, 'conflict-back-button').isVisible();
  if (isCovered) await id(page, 'conflict-back-button').click();
  await id(page, 'operation-skip-button').click();
  await press(page, 'skip-dialog-confirm');
  if (isCovered) await id(page, 'changes-file-row-conflicted-merge.ts').filter({ hasText: '1 conflict' }).click();

  await expect(id(page, 'conflict-incoming-side-1')).toContainText('// second');
  await expect(pick(page, 'current', 1)).toHaveAttribute('aria-pressed', 'false');
  await expect(id(page, 'conflict-stale')).toHaveCount(0);
});

test('a file that changes on disk keeps the choices in view, and Reload starts from it', async ({ page }) => {
  const repo = merging();
  await openFile(page, repo);
  await pick(page, 'current', 1).click();

  write(repo, 'merge.ts', read(repo).replace('const line1 = 1;', 'const line1 = 100;'));

  await expect(id(page, 'conflict-stale')).toContainText('This file changed on disk.');
  await expect(pick(page, 'current', 1)).toHaveAttribute('aria-pressed', 'true');
  await expect(id(page, 'conflict-view')).toContainText('const line1 = 1;');
  await expect(apply(page)).toBeDisabled();
  await expect(reason(page)).toHaveText('Reload the file to continue.');
  await press(page, 'conflict-reload-button');

  await expect(pick(page, 'current', 1)).toBeFocused();
  await expect(id(page, 'conflict-view')).toContainText('const line1 = 100;');
  await expect(id(page, 'conflict-count')).toHaveText('2 conflicts');
  await expect(id(page, 'conflict-stale')).toHaveCount(0);
});

test('an unchosen file follows what is on disk, and markers that do not pair up are left to the file', async ({ page }) => {
  const repo = merging();
  await openFile(page, repo);
  await expect(pick(page, 'current', 1)).toBeVisible();

  write(repo, 'merge.ts', read(repo).replace('>>>>>>> side\n', ''));

  await expect(id(page, 'conflict-broken')).toContainText('do not pair up');
  await expect(id(page, 'conflict-view')).toContainText('<<<<<<< HEAD');
  await expect(apply(page)).toHaveCount(0);
  await expect(id(page, 'conflict-mark-button')).toBeDisabled();
  await expect(id(page, 'conflict-current-button')).toBeVisible();
});

test('a long file keeps the choices of conflicts that are not drawn', async ({ page }) => {
  const repo = merging({ second: 2500, length: 3000 });
  await openFile(page, repo);
  await id(page, 'conflict-edit-button-1').click();
  await textarea(page, 1).fill('first, typed');
  expect(await id(page, 'conflict-view').locator('.code-line').count()).toBeLessThan(200);

  await id(page, 'diff-next-change-button').click();
  await pick(page, 'current', 2).click();
  // The typed conflict stays drawn out of view, so that it keeps what an unmounted box would lose.
  await expect(textarea(page, 1)).not.toBeInViewport();
  await id(page, 'diff-previous-change-button').click();
  await expect(textarea(page, 1)).toHaveValue('first, typed');
  // Coming back into view does not take the focus.
  await expect(textarea(page, 1)).not.toBeFocused();
  await apply(page).click();

  await expect(id(page, 'changes-file-row-staged-merge.ts')).toBeAttached();
  expect(read(repo)).toBe(file({ 3: 'first, typed', 2500: '// main two' }, 3000));
});

test('a file both added is settled by conflict too, and one that is not UTF-8 takes no typed text', async ({ page }) => {
  const repo = merging();
  await openFile(page, repo, 'other.txt');
  await expect(apply(page)).toHaveText('Save and stage');
  // Its one conflict has the choices itself, so there is no row for the whole file.
  await expect(id(page, 'conflict-current-button')).toHaveCount(0);
  await expect(pick(page, 'current', 1)).toBeVisible();
  await pick(page, 'both', 1).click();
  await apply(page).click();
  await expect(id(page, 'changes-file-row-staged-other.txt')).toBeAttached();
  expect(read(repo, 'other.txt')).toBe('main\nside\n');

  write(repo, 'merge.ts', Buffer.concat([Buffer.from('caf\xe9\n', 'latin1'), Buffer.from(read(repo))]));
  await id(page, 'changes-file-row-conflicted-merge.ts').click();
  await expect(id(page, 'conflict-edit-button-1')).toBeDisabled();
  await expect(pick(page, 'current', 1)).toBeEnabled();
});

test('the columns stand side by side in a wide pane, and under each other in a narrow one', async ({ page }) => {
  const repo = merging();
  await openFile(page, repo);
  await pick(page, 'current', 1).click();
  const at = async (testId: string) => (await id(page, testId).boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
  const [current, middle, incoming] = [await at('conflict-current-side-1'), await at('conflict-result-1'), await at('conflict-incoming-side-1')];
  const pane = await at('conflict-pane');

  if (pane.width >= 720) {
    expect([middle.y, incoming.y]).toEqual([current.y, current.y]);
    expect(middle.x).toBeGreaterThan(current.x);
    expect(incoming.x).toBeGreaterThan(middle.x);
  } else {
    expect([middle.x, incoming.x]).toEqual([current.x, current.x]);
    expect(middle.y).toBeGreaterThan(current.y);
    expect(incoming.y).toBeGreaterThan(middle.y);
  }
});

test('scrolled out of view, the text box keeps the focus, what is typed and its undo', async ({ page }) => {
  const repo = merging({ second: 2500, length: 3000 });
  await openFile(page, repo);
  await id(page, 'conflict-edit-button-1').click();
  await textarea(page, 1).press('End');
  await page.keyboard.type(' typed');
  const scrollTo = (top: number) => id(page, 'conflict-view').evaluate((view, to) => view.scrollTo(0, to), top);

  await scrollTo(30_000);
  await expect(textarea(page, 1)).not.toBeInViewport();
  await expect(textarea(page, 1)).toBeFocused();
  await scrollTo(0);
  await page.keyboard.press('ControlOrMeta+z');

  await expect(textarea(page, 1)).not.toHaveValue(/typed/);
});

test('a side chosen after typing keeps the typed text, and Cancel edit drops it', async ({ page }) => {
  const repo = merging();
  await openFile(page, repo);
  await id(page, 'conflict-edit-button-1').click();
  await textarea(page, 1).fill('typed by hand');

  await pick(page, 'current', 1).click();
  await expect(result(page, 1).locator('.text')).toHaveText(['// main one']);
  await pick(page, 'incoming', 1).click();
  await id(page, 'conflict-edit-button-1').click();
  await expect(textarea(page, 1)).toHaveValue('typed by hand');

  await id(page, 'conflict-cancel-edit-button-1').click();
  await expect(pick(page, 'incoming', 1)).toHaveAttribute('aria-pressed', 'true');
  await id(page, 'conflict-edit-button-1').click();
  await expect(textarea(page, 1)).toHaveValue('// side one');
});

test('a heading underlined with equals signs can be typed', async ({ page }) => {
  const repo = merging();
  await openFile(page, repo);
  await pick(page, 'current', 2).click();
  await id(page, 'conflict-edit-button-1').click();
  await textarea(page, 1).fill('// Title\n=======');

  await expect(reason(page)).toHaveText('');
  await apply(page).click();

  await expect(id(page, 'changes-file-row-staged-merge.ts')).toBeAttached();
  expect(read(repo)).toBe(file({ 3: '// Title\n=======', 20: '// main two' }));
});

// Taking a side that leaves a file as it was before the merge leaves no row, and with no rows there is no list.
for (const [side, then, last] of [
  ['incoming', 'the list', '.content > .list .row-open'],
  ['current', 'the commit box', '[data-testid="commit-message"]'],
] as const) {
  test(`after Apply the focus moves to the next file in conflict, and then to ${then}`, async ({ page }) => {
    const repo = merging();
    await openFile(page, repo);
    await pick(page, side, 1).click();
    await pick(page, side, 2).click();
    await apply(page).press('Enter');
    await expect(id(page, 'changes-file-row-conflicted-other.txt')).toBeFocused();

    await page.keyboard.press('Enter');
    await pick(page, 'current', 1).click();
    await apply(page).press('Enter');

    await expect(id(page, 'conflict-pane')).toHaveCount(0);
    await expect(page.locator(last).first()).toBeFocused();
  });
}

test('a file with sample markers of its own says so, and can be marked resolved', async ({ page }) => {
  const page_ = (word: string) => `how to\n<<<<<<< HEAD\nyours\n=======\ntheirs\n>>>>>>> side\nend\n1\n2\n3\n${word}\n`;
  const repo = repository({ 'docs.md': page_('base') });
  setAuthor(repo);
  git(repo, 'switch', '-qc', 'side');
  commitFile(repo, 'docs.md', page_('side'), 'on side');
  git(repo, 'switch', '-q', 'main');
  commitFile(repo, 'docs.md', page_('main'), 'on main');
  git(repo, 'merge', 'side');
  await openFile(page, repo, 'docs.md');

  await expect(id(page, 'conflict-broken')).toContainText('holds marker lines of its own');
  await expect(id(page, 'conflict-mark-button')).toBeDisabled();
  write(repo, 'docs.md', page_('by hand'));
  await id(page, 'conflict-mark-button').click();

  await expect(id(page, 'changes-file-row-staged-docs.md')).toBeAttached();
  expect(git(repo, 'show', ':docs.md')).toBe(page_('by hand'));
});

test('typing stays quick in a conflict of thousands of lines', async ({ page }, testInfo) => {
  const long = (word: string) => Array.from({ length: 2400 }, (_, index) => `const ${word}${index} = ${index};`).join('\n');
  const repo = repository({ 'merge.ts': 'base\n' });
  setAuthor(repo);
  git(repo, 'switch', '-qc', 'side');
  commitFile(repo, 'merge.ts', `${long('side')}\n`, 'on side');
  git(repo, 'switch', '-q', 'main');
  commitFile(repo, 'merge.ts', `${long('main')}\n`, 'on main');
  git(repo, 'merge', 'side');
  await openFile(page, repo);
  await pick(page, 'current', 1).click();
  await id(page, 'conflict-edit-button-1').click();
  await textarea(page, 1).fill('one line');

  // What React does for one key, without the time the browser takes to lay the page out.
  const millis = await textarea(page, 1).evaluate((box) => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    const times = Array.from({ length: 15 }, (_, index) => {
      const start = performance.now();
      set?.call(box, `one line ${index}`);
      box.dispatchEvent(new Event('input', { bubbles: true }));
      return performance.now() - start;
    });
    return times.sort((x, y) => x - y)[7] ?? 0;
  });

  testInfo.annotations.push({ type: 'keystroke', description: `${millis.toFixed(1)} ms` });
  console.log(`keystroke ${millis.toFixed(1)} ms`);
  expect(millis).toBeLessThan(40);
});

for (const [width, height] of [[320, 260], [626, 250], [320, 700]] as const) {
  test(`the editor fits a ${width} by ${height} px frame`, async ({ page, viewport }) => {
    test.skip((viewport?.width ?? 0) < 600, 'the size is set here, so one project is enough');
    await page.setViewportSize({ width, height });
    const repo = merging();
    await openFile(page, repo);
    const inside = (testId: string) => expect(id(page, testId)).toBeInViewport({ ratio: 1 });

    await pick(page, 'current', 1).click();
    for (const testId of ['conflict-apply-button', 'conflict-reason', 'conflict-ask-button', 'diff-next-change-button', 'conflict-pick-current-button-1']) await inside(testId);
    expect((await id(page, 'conflict-view').boundingBox())?.height).toBeGreaterThan(height > 300 ? 300 : 90);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    if (height > 300) return;

    // The buttons for the whole file move into a menu.
    await expect(id(page, 'conflict-current-button')).toHaveCount(0);
    await id(page, 'conflict-sides-menu').getByRole('button').click();
    await page.getByRole('menuitem', { name: 'Accept all incoming' }).click();
    await expect.poll(() => read(repo)).toBe(file({ 3: '// side one', 20: '// side two' }));
  });
}

// Without the removal after each test, the repository would stay until the file is done, or for good.
test.describe.serial('the repositories of a test', () => {
  let left = '';
  test('are made', () => {
    left = repository();
  });
  test('are gone after it', () => {
    expect(existsSync(left)).toBe(false);
  });
});
