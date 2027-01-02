import type { Locator, Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { git, repository, setAuthor, temporaryFolder, write } from '../service/harness.ts';
import { commitFile, expect, open, test } from './fixtures.ts';

const SIZES = [
  [320, 568],
  [360, 740],
  [390, 844],
] as const;

/** `src/app.ts` is partly staged, `src/util.ts` and `notes.txt` only changed on disk. */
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

/** `main` and `side` changed the same lines of `merge.ts`, so `main` is stopped on a conflict. */
function mergingRepository(): string {
  const lines = (changed: Record<number, string> = {}) =>
    `${Array.from({ length: 30 }, (_, index) => changed[index + 1] ?? `const line${index + 1} = ${index + 1};`).join('\n')}\n`;
  const repo = repository({ 'merge.ts': lines() });
  setAuthor(repo);
  git(repo, 'switch', '-qc', 'side');
  commitFile(repo, 'merge.ts', lines({ 3: '// side one', 20: '// side two' }), 'on side');
  git(repo, 'switch', '-q', 'main');
  commitFile(repo, 'merge.ts', lines({ 3: '// main one', 20: '// main two' }), 'on main');
  git(repo, 'merge', 'side');
  return repo;
}

async function sizeOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('the control is not visible');
  return box;
}

async function fontSize(locator: Locator) {
  return locator.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
}

/** No sideways scrolling, and no control outside the frame except inside a diff that scrolls sideways. */
async function expectFits(page: Page, width: number) {
  const layout = await page.evaluate((expected) => {
    const outside: string[] = [];
    for (const element of document.querySelectorAll<HTMLElement>(
      'button, [role="button"], input, select, textarea, [role="menuitem"], [role="menuitemcheckbox"], [role="option"], [role="tab"]',
    )) {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      if (rect.width === 0 || rect.height === 0 || style.visibility === 'hidden' || style.display === 'none') continue;
      if (rect.right <= expected + 1 && rect.left >= -1) continue;
      if (element.closest('.code, .conflict-code, .side-scroll, .conflict-rows')) continue;
      const name = element.dataset.testid || element.getAttribute('aria-label') || element.textContent?.trim().slice(0, 30) || element.tagName;
      outside.push(`${name} ${Math.round(rect.left)}..${Math.round(rect.right)}`);
    }
    return {
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      visualWidth: Math.round(window.visualViewport?.width ?? window.innerWidth),
      outside: outside.slice(0, 8),
    };
  }, width);
  expect(layout.innerWidth).toBeLessThanOrEqual(width);
  expect(layout.scrollWidth).toBeLessThanOrEqual(width);
  expect(layout.visualWidth).toBeLessThanOrEqual(width);
  expect(layout.outside).toEqual([]);
}

async function dialogInside(page: Page, testId: string, width: number, height: number) {
  const box = await sizeOf(page.getByTestId(testId));
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(height + 1);
}

async function longPress(page: Page, locator: Locator) {
  const point = await locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  const touch = { pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: point.x, clientY: point.y };
  await locator.dispatchEvent('pointerdown', { ...touch, button: 0, buttons: 1 });
  await page.waitForTimeout(600);
  await locator.dispatchEvent('pointerup', { ...touch, button: 0, buttons: 0 });
  return point;
}

test('phone sizes fit, with touch-sized rows, controls and text fields', async ({ page }) => {
  const repo = changedRepository();
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await open(page, repo);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe('16px');

    const utilRow = page.getByTestId('changes-file-row-unstaged-src/util.ts');
    await expect(utilRow).toBeVisible();
    await expectFits(page, width);
    const fileRows = page.locator('[data-testid="changes-list"] .file-row');
    const rowTop = (await sizeOf(fileRows.nth(0))).y;
    expect((await sizeOf(utilRow)).height).toBeCloseTo(44, 0);
    expect((await sizeOf(fileRows.nth(1))).y - rowTop).toBeCloseTo(44, 0);
    expect((await sizeOf(page.getByTestId('changes-file-stage-button-src/util.ts'))).height).toBeCloseTo(36, 0);
    expect((await sizeOf(page.getByTestId('changes-file-discard-button-src/util.ts'))).height).toBeCloseTo(36, 0);

    for (const control of [page.getByTestId('branch-menu-button'), page.getByTestId('changes-filter-button'), page.getByTestId('header-menu').getByRole('button')]) {
      const box = await sizeOf(control);
      expect(box.height).toBeCloseTo(36, 0);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
    }

    const message = page.getByTestId('commit-message');
    await expect(message).toBeVisible();
    expect(await fontSize(message)).toBeGreaterThanOrEqual(16);
    expect((await sizeOf(message)).height).toBeGreaterThanOrEqual(44);
    expect((await sizeOf(page.getByTestId('commit-button'))).height).toBeCloseTo(36, 0);

    await utilRow.tap();
    await expect(page.getByTestId('diff-view-unified')).toBeVisible();
    await expectFits(page, width);
    expect((await sizeOf(page.getByTestId('diff-back-button'))).height).toBeGreaterThanOrEqual(36);
    expect((await sizeOf(page.getByTestId('diff-stage-button'))).height).toBeGreaterThanOrEqual(36);
    await expect(page.locator('.block-actions').first()).toHaveCSS('opacity', '1');
    expect((await sizeOf(page.locator('[data-testid^="diff-block-stage-button-"]').first())).height).toBeGreaterThanOrEqual(36);

    await page.locator('[data-testid="diff-view-unified"] [data-testid^="diff-line-old-"]').first().tap();
    await expect(page.getByTestId('diff-line-bar')).toBeVisible();
    await expectFits(page, width);
    for (const id of ['diff-line-stage-button', 'diff-line-discard-button', 'diff-line-clear-button']) {
      const box = await sizeOf(page.getByTestId(id));
      expect(box.height).toBeGreaterThanOrEqual(36);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
    }
    await page.getByTestId('diff-line-clear-button').tap();
    await page.getByTestId('diff-back-button').tap();
    await expect(utilRow).toBeVisible();

    await page.getByTestId('changes-file-discard-button-src/util.ts').tap();
    await expect(page.getByTestId('discard-dialog')).toBeVisible();
    await expectFits(page, width);
    await dialogInside(page, 'discard-dialog', width, height);
    for (const id of ['discard-dialog-cancel', 'discard-dialog-confirm']) {
      expect((await sizeOf(page.getByTestId(id).getByRole('button'))).height).toBeCloseTo(36, 0);
    }
    await page.getByTestId('discard-dialog-cancel').getByRole('button').tap();

    await page.getByTestId('header-menu').getByRole('button').tap();
    const menuItem = page.getByRole('menuitem').first();
    await expect(menuItem).toBeVisible();
    expect((await sizeOf(menuItem)).height).toBeCloseTo(44, 0);
    await expectFits(page, width);
    await page.keyboard.press('Escape');

    await page.getByTestId('branch-menu-button').tap();
    await expect(page.getByTestId('branch-menu')).toBeVisible();
    await expectFits(page, width);
    const branchSearch = page.getByTestId('branch-menu-search').getByRole('searchbox');
    await expect(branchSearch).not.toBeFocused();
    expect(await fontSize(branchSearch)).toBeGreaterThanOrEqual(16);
    expect((await sizeOf(page.getByTestId('branch-menu-item-main'))).height).toBeCloseTo(44, 0);
    expect((await sizeOf(page.getByTestId('branch-menu-more-button-main'))).height).toBeCloseTo(36, 0);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('branch-menu')).toHaveCount(0);
  }
});

test('a phone file row shows the whole name above its folder, in Changes and Compare', async ({ page }) => {
  const path = 'src/components/notification/notification-destination.tsx';
  const repo = repository({ [path]: 'one\n' });
  setAuthor(repo);
  git(repo, 'switch', '-qc', 'feature/notifications');
  commitFile(repo, path, 'two\n', 'notification change');
  write(repo, path, 'three\n');
  await page.setViewportSize({ width: 360, height: 740 });
  await open(page, repo);

  const row = page.getByTestId(`changes-file-row-unstaged-${path}`);
  await expect(row).toBeVisible();
  const layoutOf = (locator: Locator) =>
    locator.evaluate((element) => {
      const name = element.querySelector<HTMLElement>('.path-name');
      const folder = element.querySelector<HTMLElement>('.path-folder');
      const counts = element.querySelector<HTMLElement>('.row-count, .counts');
      if (!name || !folder || !counts) throw new Error('the file row is missing its name, folder or counts');
      const rect = (node: HTMLElement) => {
        const box = node.getBoundingClientRect();
        return { left: box.left, top: box.top, bottom: box.bottom, width: box.width };
      };
      return {
        height: element.getBoundingClientRect().height,
        name: { ...rect(name), text: name.textContent, scrollWidth: name.scrollWidth, clientWidth: name.clientWidth },
        folder: { ...rect(folder), text: folder.textContent },
        counts: rect(counts),
      };
    });
  const changes = await layoutOf(row);
  expect(changes.height).toBeCloseTo(44, 0);
  expect(changes.name.text).toBe('notification-destination.tsx');
  expect(changes.name.scrollWidth).toBeLessThanOrEqual(changes.name.clientWidth + 1);
  expect(changes.folder.left).toBeCloseTo(changes.name.left, 0);
  expect(changes.folder.top).toBeGreaterThanOrEqual(changes.name.bottom - 1);
  expect(changes.folder.width).toBeGreaterThan(80);
  expect(changes.counts.top).toBeGreaterThanOrEqual(changes.name.bottom - 1);
  await expectFits(page, 360);

  await page.getByTestId('view-tab-branch').tap();
  await expect(page.getByTestId('compare-files')).toBeVisible();
  const compareRow = page.getByTestId(`compare-file-row-${path}`);
  await expect(compareRow).toBeVisible();
  const compare = await layoutOf(compareRow);
  expect(compare.height).toBeCloseTo(44, 0);
  expect(compare.name.scrollWidth).toBeLessThanOrEqual(compare.name.clientWidth + 1);
  expect(compare.folder.left).toBeCloseTo(compare.name.left, 0);
  expect(compare.folder.top).toBeGreaterThanOrEqual(compare.name.bottom - 1);
  expect(compare.folder.width).toBeGreaterThan(80);
  await expectFits(page, 360);
});

test('a phone repository row shows the whole branch under its name', async ({ page }) => {
  const folder = temporaryFolder();
  const makeRepo = (name: string, file: string) => {
    const dir = join(folder, name);
    mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q');
    git(dir, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    write(dir, file, 'one\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'base');
    return dir;
  };
  const ui = makeRepo('swittch.app.ui', 'src/app.ts');
  makeRepo('api-service', 'src/server.ts');
  git(ui, 'switch', '-qc', 'feature/notifications-redesign');
  write(ui, 'src/app.ts', 'two\n');
  await page.setViewportSize({ width: 360, height: 740 });
  await open(page, folder);
  await expectFits(page, 360);

  const toggle = page.getByTestId('changes-repo-toggle-unstaged-swittch.app.ui');
  await expect(toggle).toBeVisible();
  const layout = await toggle.evaluate((element) => {
    const row = element.closest<HTMLElement>('.repo-row');
    const name = row?.querySelector<HTMLElement>('.repo-name');
    const branchButton = row?.querySelector<HTMLElement>('.repo-branch-button');
    const branch = row?.querySelector<HTMLElement>('.repo-branch');
    if (!row || !name || !branchButton || !branch) throw new Error('the repository row is missing its name or branch');
    const rect = (node: Element) => {
      const box = node.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom };
    };
    return {
      row: rect(row),
      toggle: rect(element),
      name: { ...rect(name), text: name.textContent, scrollWidth: name.scrollWidth, clientWidth: name.clientWidth },
      branch: { ...rect(branch), text: branch.textContent, scrollWidth: branch.scrollWidth, clientWidth: branch.clientWidth },
      branchButton: rect(branchButton),
      actions: [...row.querySelectorAll<HTMLElement>('.row-actions button')].map(rect),
    };
  });
  expect(layout.name.text).toBe('swittch.app.ui');
  expect(layout.name.scrollWidth).toBeLessThanOrEqual(layout.name.clientWidth + 1);
  expect(layout.branch.text).toBe('feature/notifications-redesign');
  expect(layout.branch.scrollWidth).toBeLessThanOrEqual(layout.branch.clientWidth + 1);
  expect(layout.row.height).toBeCloseTo(72, 0);
  expect(layout.toggle.height).toBeGreaterThanOrEqual(36);
  expect(layout.branchButton.height).toBeGreaterThanOrEqual(36);
  expect(layout.branchButton.width).toBeGreaterThan(300);
  expect(layout.branchButton.y).toBeGreaterThanOrEqual(layout.toggle.bottom - 1);
  expect(layout.actions).toHaveLength(3);
  for (const action of layout.actions) {
    expect(action.height).toBeGreaterThanOrEqual(36);
    expect(action.right).toBeLessThanOrEqual(layout.row.right + 1);
    const overlapsToggle = action.right > layout.toggle.x && action.x < layout.toggle.right && action.bottom > layout.toggle.y && action.y < layout.toggle.bottom;
    expect(overlapsToggle).toBe(false);
  }

  await page.getByTestId('changes-repo-branches-button-unstaged-swittch.app.ui').tap();
  await expect(page.getByTestId('branch-menu')).toBeVisible();
  await page.keyboard.press('Escape');
});

test('selects a line, stages a block and commits with taps on a phone', async ({ page }) => {
  const repo = repository({ 'src/app.ts': 'one\ntwo\nthree\n' });
  write(repo, 'src/app.ts', 'one\nTWO\nthree\n');
  write(repo, 'notes.txt', 'remember\n');
  await open(page, repo);

  await page.getByTestId('changes-file-row-unstaged-src/app.ts').tap();
  await expect(page.getByTestId('diff-view-unified')).toContainText('TWO');

  await page.locator('[data-testid="diff-view-unified"] [data-testid^="diff-line-old-"]').first().tap();
  await expect(page.getByTestId('diff-line-stage-button')).toBeVisible();
  await page.getByTestId('diff-line-clear-button').tap();
  await expect(page.getByTestId('diff-line-bar')).toHaveCount(0);

  await page.locator('[data-testid^="diff-block-stage-button-"]').first().tap();
  await expect(page.getByTestId('changes-file-row-staged-src/app.ts')).toBeVisible();
  expect(git(repo, 'diff', '--cached', '--name-only').trim()).toBe('src/app.ts');

  const message = page.getByTestId('commit-message');
  await expect(message).toBeVisible();
  expect(await fontSize(message)).toBeGreaterThanOrEqual(16);
  await message.fill('phone commit');
  await page.getByTestId('commit-button').tap();
  await expect.poll(() => git(repo, 'log', '-1', '--pretty=%s').trim()).toBe('phone commit');

  await page.getByTestId('changes-file-stage-button-notes.txt').tap();
  await expect(page.getByTestId('changes-file-row-staged-notes.txt')).toBeVisible();
  expect(git(repo, 'diff', '--cached', '--name-only').trim()).toBe('notes.txt');
});

test('a conflict can be chosen and typed in a 320 px phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await open(page, mergingRepository());

  await page.getByTestId('changes-file-row-conflicted-merge.ts').tap();
  await expect(page.getByTestId('conflict-pane')).toBeVisible();
  await expectFits(page, 320);

  const choice = page.getByTestId('conflict-pick-current-button-1');
  expect((await sizeOf(choice)).height).toBeGreaterThanOrEqual(36);
  await choice.tap();
  await expect(page.getByTestId('conflict-result-1')).toContainText('// main one');

  await page.getByTestId('conflict-edit-button-1').tap();
  const textarea = page.getByTestId('conflict-textarea-1');
  await expect(textarea).toBeVisible();
  expect(await fontSize(textarea)).toBeGreaterThanOrEqual(16);
  await expectFits(page, 320);

  await page.getByTestId('conflict-back-button').tap();
  await expect(page.getByTestId('changes-file-row-conflicted-merge.ts')).toBeVisible();
});

test('a held tap opens a file menu, and the next tap still opens the diff', async ({ page }) => {
  const repo = repository({ 'a.txt': 'a\n' });
  write(repo, 'a.txt', 'b\n');
  write(repo, 'new.txt', 'n\n');
  await open(page, repo);

  const row = page.getByTestId('changes-file-row-unstaged-new.txt');
  await expect(row).toBeVisible();
  const point = await longPress(page, row);
  // A browser fires a click after lifting the finger; it must not also open the diff.
  await row.dispatchEvent('click', { button: 0, clientX: point.x, clientY: point.y });
  await expect(page.getByTestId('context-menu')).toBeVisible();
  await expect(page.getByTestId('diff-view-unified')).toHaveCount(0);
  await expectFits(page, 360);

  await page.getByTestId('context-menu-copy-button').tap();
  await expect.poll(() => page.evaluate(() => window.harness.clipboard)).toEqual(['new.txt']);
  await expect(page.getByTestId('context-menu')).toHaveCount(0);

  await row.tap();
  await expect(page.getByTestId('diff-view-unified')).toContainText('n');
});

test('dialogs and fields fit a 320 px phone with 16 px text', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await open(page, repository({ 'a.txt': 'a\n' }));

  await page.getByTestId('branch-menu-button').tap();
  await expect(page.getByTestId('branch-menu')).toBeVisible();
  const search = page.getByTestId('branch-menu-search').getByRole('searchbox');
  await expect(search).not.toBeFocused();
  expect(await fontSize(search)).toBeGreaterThanOrEqual(16);
  await page.getByTestId('branch-menu-create-button').tap();

  await expect(page.getByTestId('create-branch-dialog')).toBeVisible();
  await expectFits(page, 320);
  await dialogInside(page, 'create-branch-dialog', 320, 568);
  expect(await fontSize(page.getByTestId('create-branch-dialog-field-name'))).toBeGreaterThanOrEqual(16);
  expect((await sizeOf(page.getByTestId('create-branch-dialog-confirm').getByRole('button'))).height).toBeGreaterThanOrEqual(36);
  await page.getByTestId('create-branch-dialog-cancel').getByRole('button').tap();

  await page.getByTestId('header-menu').getByRole('button').tap();
  await page.getByRole('menuitem', { name: 'Keyboard shortcuts' }).tap();
  await expect(page.getByTestId('shortcuts-dialog')).toBeVisible();
  await expectFits(page, 320);
  await dialogInside(page, 'shortcuts-dialog', 320, 568);
  expect((await sizeOf(page.getByTestId('shortcuts-dialog-confirm').getByRole('button'))).height).toBeGreaterThanOrEqual(36);
  await page.getByTestId('shortcuts-dialog-confirm').getByRole('button').tap();
});

test('the worktree selector opens a titled phone sheet', async ({ page }) => {
  const repo = repository({ 'a.txt': 'a\n' });
  write(repo, 'a.txt', 'b\n');
  const tree = join(temporaryFolder(), 'side-tree');
  git(repo, 'worktree', 'add', '-q', '-b', 'side', tree);
  await open(page, repo);

  await page.getByTestId('worktree-select').getByRole('button').tap();
  const dialog = page.getByTestId('worktree-select-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.touch-select-title')).toHaveText('Worktree');
  await expectFits(page, 360);
  const option = page.getByRole('option', { name: /side-tree/ });
  expect((await sizeOf(option)).height).toBeCloseTo(44, 0);
  await option.tap();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('branch-name')).toHaveText('side');
  const remove = page.getByTestId('worktree-delete-button');
  await expect(remove).toBeVisible();
  expect((await sizeOf(remove)).height).toBeCloseTo(36, 0);
  await expectFits(page, 360);
});

test('History and Compare selects open as a phone sheet and survive the keyboard', async ({ page }) => {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  commitFile(repo, 'b.txt', 'b\n', 'add b');
  commitFile(repo, 'c.txt', 'c\n', 'add c');
  git(repo, 'switch', '-qc', 'side', 'HEAD~1');
  commitFile(repo, 'side.txt', 's\n', 'side work');
  git(repo, 'switch', '-q', 'main');
  await open(page, repo);

  await page.getByTestId('view-tab-history').tap();
  await expect(page.getByTestId('history-list')).toBeVisible();
  const scope = page.getByTestId('history-scope-select');
  await scope.getByRole('button').first().tap();
  const dialog = page.getByTestId('history-scope-select-dialog');
  await expect(dialog).toBeVisible();
  const search = page.getByTestId('history-scope-select-search');
  await expect(search).not.toBeFocused();
  expect(await fontSize(search)).toBeGreaterThanOrEqual(16);
  await expect(page.getByTestId('history-scope-select-option-head')).toHaveAttribute('aria-selected', 'true');
  expect((await sizeOf(page.getByTestId('history-scope-select-option-all'))).height).toBeCloseTo(44, 0);

  await search.tap();
  await expect(search).toBeFocused();
  const original = page.viewportSize();
  await page.setViewportSize({ width: 360, height: 380 });
  await expect(dialog).toBeVisible();
  await page.getByTestId('history-scope-select-option-all').tap();
  await expect(dialog).toHaveCount(0);
  await expect(scope).toContainText('All branches');
  await expect(scope.getByRole('button').first()).toBeFocused();
  if (original) await page.setViewportSize(original);

  await page.getByTestId('history-author-select').getByRole('button').first().tap();
  await expect(page.getByTestId('history-author-select-dialog')).toBeVisible();
  const authorSearch = page.getByTestId('history-author-select-search');
  await expect(authorSearch).not.toBeFocused();
  await authorSearch.fill('Test');
  await expect(page.getByTestId('history-author-select-option-Test')).toBeVisible();
  await page.getByTestId('history-author-select-option-Test').tap();
  await expect(page.getByTestId('history-author-select')).toContainText('Test');

  await page.getByTestId('history-time-select').getByRole('button').first().tap();
  await expect(page.getByTestId('history-time-select-dialog')).toBeVisible();
  await expect(page.getByTestId('history-time-select-search')).toHaveCount(0);
  await page.getByTestId('history-time-select-close').tap();
  await expect(page.getByTestId('history-time-select-dialog')).toHaveCount(0);

  await page.getByTestId('view-tab-branch').tap();
  const base = page.getByTestId('compare-base-select');
  await base.getByRole('button').first().tap();
  await expect(page.getByTestId('compare-base-select-dialog')).toBeVisible();
  await expect(page.getByTestId('compare-base-select-search')).not.toBeFocused();
  await page.getByTestId('compare-base-select-close').tap();
  await expect(page.getByTestId('compare-base-select-dialog')).toHaveCount(0);
});

test('a phone in landscape keeps the list, diff and branch menu in view', async ({ page }) => {
  const repo = changedRepository();
  await page.setViewportSize({ width: 740, height: 360 });
  await open(page, repo);
  await expectFits(page, 740);

  await page.getByTestId('changes-file-row-unstaged-src/util.ts').tap();
  await expect(page.getByTestId('diff-view-unified')).toBeVisible();
  await expect(page.getByTestId('diff-back-button')).toHaveCount(0);
  await expect(page.getByTestId('changes-list')).toBeVisible();
  await expectFits(page, 740);

  await page.getByTestId('branch-menu-button').tap();
  await expect(page.getByTestId('branch-menu')).toBeVisible();
  await expectFits(page, 740);
  await page.keyboard.press('Escape');

  await page.setViewportSize({ width: 568, height: 320 });
  await open(page, repo);
  await expectFits(page, 568);
  await page.getByTestId('changes-file-row-unstaged-src/util.ts').tap();
  await expect(page.getByTestId('diff-view-unified')).toBeVisible();
  await expectFits(page, 568);
  await page.getByTestId('diff-back-button').tap();
});

test('a phone runs Git+ inside the sandboxed host frame', async ({ page }) => {
  const repo = changedRepository();
  await page.goto(`/framed?dir=${encodeURIComponent(repo)}`);
  const frame = page.frameLocator('iframe');
  const row = frame.getByTestId('changes-file-row-unstaged-src/util.ts');
  await expect(row).toBeVisible();

  const iframe = await sizeOf(page.locator('iframe'));
  expect(iframe.width).toBe(360);
  expect(iframe.height).toBe(740);
  const hostMatch = await frame.locator('html').evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    coarse: window.matchMedia('(pointer: coarse)').matches,
    noHover: window.matchMedia('(hover: none)').matches,
  }));
  expect(hostMatch.innerWidth).toBe(360);
  expect(hostMatch.scrollWidth).toBeLessThanOrEqual(360);
  expect(hostMatch.coarse).toBe(true);
  expect(hostMatch.noHover).toBe(true);
  expect((await sizeOf(row)).height).toBeGreaterThanOrEqual(44);

  await row.tap();
  await expect(frame.getByTestId('diff-view-unified')).toBeVisible();
  await frame.locator('[data-testid="diff-view-unified"] [data-testid^="diff-line-old-"]').first().tap();
  await expect(frame.getByTestId('diff-line-bar')).toBeVisible();
  await frame.getByTestId('diff-line-clear-button').tap();
  await frame.getByTestId('diff-back-button').tap();
  await expect(row).toBeVisible();

  await frame.getByTestId('branch-menu-button').tap();
  await expect(frame.getByTestId('branch-menu')).toBeVisible();
  const search = frame.getByTestId('branch-menu-search').getByRole('searchbox');
  await expect(search).not.toBeFocused();
  expect(await fontSize(search)).toBeGreaterThanOrEqual(16);
});

test('long translations keep diff tools and line actions in a 320 px phone', async ({ page }) => {
  const repo = repository({ 'src/app.ts': 'one\ntwo\nthree\n' });
  write(repo, 'src/app.ts', 'one\nTWO\nthree\n');
  await page.setViewportSize({ width: 320, height: 568 });

  for (const locale of ['de', 'it']) {
    await page.goto(`/?locale=${locale}&dir=${encodeURIComponent(repo)}`);
    await page.getByTestId('changes-file-row-unstaged-src/app.ts').tap();
    await expect(page.getByTestId('diff-view-unified')).toBeVisible();
    await expectFits(page, 320);

    await page.locator('[data-testid="diff-view-unified"] [data-testid^="diff-line-old-"]').first().tap();
    await expect(page.getByTestId('diff-line-bar')).toBeVisible();
    await expectFits(page, 320);
    for (const id of ['diff-line-stage-button', 'diff-line-discard-button', 'diff-line-clear-button']) {
      const box = await sizeOf(page.getByTestId(id));
      expect(box.height).toBeGreaterThanOrEqual(36);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(321);
    }
    await page.getByTestId('diff-line-clear-button').tap();
  }
});
