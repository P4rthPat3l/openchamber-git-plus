import type { Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { git, repository, setAuthor, temporaryFolder, write } from '../service/harness.ts';
import { commitFile, expect, head, headerMenu, open, press, test, withRemote } from './fixtures.ts';

const short = (repo: string, ref = 'HEAD') => head(repo, ref).slice(0, 7);
const row = (page: Page, oid: string) => page.getByTestId(`history-commit-row-${oid}`);
const history = (page: Page) => page.getByTestId('view-tab-history').click();
const act = async (page: Page, oid: string, action: string) => {
  await row(page, oid).click({ button: 'right' });
  await page.getByTestId(`history-menu-${action}-button`).click();
};
const status = (repo: string) => git(repo, 'status', '--porcelain').trimEnd();

/** `main` with three commits, each changing its own file. */
function simple(): string {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  commitFile(repo, 'b.txt', 'b\n', 'add b');
  commitFile(repo, 'c.txt', 'c\n', 'add c');
  return repo;
}

/** Adds commits that change no file, without a commit command for each one. */
function addSteps(repo: string, count: number): void {
  const tree = git(repo, 'rev-parse', 'HEAD^{tree}').trim();
  let parent = head(repo);
  for (let index = 0; index < count; index += 1) parent = git(repo, 'commit-tree', tree, '-p', parent, '-m', `step ${index}`).trim();
  git(repo, 'reset', '-q', '--hard', parent);
}

function withMerge(): string {
  const repo = simple();
  git(repo, 'switch', '-qc', 'side');
  commitFile(repo, 'side.txt', 's\n', 'side work');
  git(repo, 'switch', '-q', 'main');
  commitFile(repo, 'main.txt', 'm\n', 'main work');
  git(repo, 'merge', '-q', '--no-edit', 'side');
  return repo;
}

test('shows the commits of the branch, and a commit with its files and diff', async ({ page, viewport }) => {
  const repo = simple();
  git(repo, 'commit', '-q', '--allow-empty', '--amend', '-m', 'add c\n\nWhy it was added');
  await open(page, repo);

  await history(page);

  await expect(page.getByTestId('commit-box')).toBeHidden();
  await expect(page.locator('.commit-subject')).toHaveText(['add c', 'add b', 'base']);
  await expect(page.locator('.history-day')).toHaveText(['Today']);
  await row(page, short(repo)).click();
  await expect(page.getByTestId('commit-subject')).toHaveText('add c');
  await expect(page.getByTestId('commit-body')).toHaveText('Why it was added');
  await expect(page.getByTestId('commit-file-count')).toContainText('1 file changed');
  const isNarrow = (viewport?.width ?? 0) < 600;
  if (isNarrow) await page.getByTestId('commit-file-row-c.txt').click();
  await expect(page.getByTestId('diff-view-unified')).toContainText('c');
  await expect(page.getByTestId('diff-stage-button')).toHaveCount(0);
  await expect(page.getByTestId('diff-block-stage-button-0')).toHaveCount(0);

  if (isNarrow) {
    await page.getByTestId('diff-back-button').click();
    await expect(page.getByTestId('commit-files')).toBeVisible();
    await page.getByTestId('commit-back-button').click();
  }
  await page.getByTestId('view-tab-changes').click();
  await expect(page.getByTestId('commit-expand-button')).toBeVisible();
});

test('the commit stands under the history, and the diff has the whole other side', async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 600, 'a narrow frame shows one part at a time');
  const repo = simple();
  git(repo, 'commit', '-q', '--allow-empty', '-m', `empty\n\n${'A long line of the message.\n'.repeat(60)}`);
  commitFile(repo, 'd.txt', 'd\n', `add d\n\n${'A long line of the message.\n'.repeat(60)}`);
  await open(page, repo);
  await history(page);
  await row(page, short(repo)).click();
  await expect(page.getByTestId('diff-view-unified')).toBeVisible();

  const box = async (testId: string) => (await page.getByTestId(testId).boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
  const [list, commit, diff] = [await box('history-list'), await box('commit-pane'), await box('diff-pane')];
  expect(commit.y).toBeGreaterThanOrEqual(list.y + list.height);
  expect(diff.x).toBeGreaterThanOrEqual(commit.x + commit.width);
  expect([diff.y, diff.height]).toEqual([0, viewport?.height]);
  await expect(row(page, short(repo))).toBeInViewport({ ratio: 1 });
  // The message and the files share one scroll on the pane.
  const scrolls = await page.locator('.commit-details').evaluate((details) => {
    const about = details.querySelector('.commit-about')!;
    return {
      pane: details.scrollHeight > details.clientHeight,
      about: about.scrollHeight > about.clientHeight,
    };
  });
  expect(scrolls).toEqual({ pane: true, about: false });
  await page.getByTestId('commit-file-row-d.txt').scrollIntoViewIfNeeded();
  await expect(page.getByTestId('commit-file-row-d.txt')).toBeInViewport({ ratio: 1 });

  const edge = await box('commit-details-resizer');
  await page.mouse.move(edge.x + 50, edge.y + 4);
  await page.mouse.down();
  await page.mouse.move(edge.x + 50, edge.y - 60);
  await page.mouse.up();
  expect((await box('commit-pane')).height).toBeGreaterThan(commit.height + 50);

  await row(page, short(repo, 'HEAD~1')).click();
  await expect(page.getByTestId('commit-pane')).toContainText('This commit changes no files.');
  await expect(page.getByTestId('diff-empty')).toBeVisible();
});

test('loads older commits while scrolling, until the first one', async ({ page }) => {
  const repo = simple();
  addSteps(repo, 250);
  await open(page, repo);
  await history(page);
  await expect(async () => {
    await page.getByTestId('history-list').evaluate((list) => list.scrollTo({ top: list.scrollHeight }));
    await expect(page.getByTestId('history-end')).toBeInViewport({ timeout: 200 });
  }).toPass();

  await expect(page.locator('.commit-subject').last()).toHaveText('base');

  // Further down, a new commit is offered instead of moving the rows.
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'brand new');
  await page.getByTestId('history-newest-button').click();
  await expect(page.locator('.commit-subject').first()).toHaveText('brand new');
});

test('searches and filters, and hides the branch lines meanwhile', async ({ page }) => {
  const repo = withMerge();
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'by riya', '--author=Riya Shah <r@example.invalid>');
  await open(page, repo);
  await history(page);
  await expect(page.locator('.commit-row > .graph')).toHaveCount(7);

  await page.getByTestId('history-search').locator('input').fill('SIDE WORK');
  await expect(page.locator('.commit-subject')).toHaveText(['side work']);
  await expect(page.locator('.graph')).toHaveCount(0);
  await expect(page.getByTestId('history-footer')).toContainText('1 matching commit');

  await page.getByTestId('history-search').locator('input').fill('nothing like it');
  await page.getByTestId('history-clear-button').click();
  await expect(page.locator('.commit-subject')).toHaveCount(7);

  await page.getByTestId('history-author-select').getByRole('button').first().click();
  await expect(page.getByRole('option', { name: 'Riya Shah' })).toBeInViewport({ ratio: 1 });
  await page.getByRole('option', { name: 'Riya Shah' }).click();
  await expect(page.locator('.commit-subject')).toHaveText(['by riya']);
});

test('all branches and one branch can be chosen', async ({ page }) => {
  const repo = simple();
  git(repo, 'switch', '-qc', 'side', 'HEAD~1');
  commitFile(repo, 'side.txt', 's\n', 'side work');
  git(repo, 'switch', '-q', 'main');
  await open(page, repo);
  await history(page);
  await expect(page.locator('.commit-subject')).toHaveText(['add c', 'add b', 'base']);
  const choose = async (name: string) => {
    await page.getByTestId('history-scope-select').getByRole('button').first().click();
    await page.getByRole('option', { name, exact: true }).click();
  };

  await choose('All branches');
  await expect(row(page, short(repo, 'side'))).toBeVisible();
  await act(page, short(repo, 'side'), 'cherry-pick');
  await expect(page.getByTestId('cherry-pick-dialog')).toContainText('Copies “side work” onto main.');
  await press(page, 'cherry-pick-dialog-confirm');
  await expect.poll(() => git(repo, 'log', '-1', '--format=%s', 'main').trim()).toBe('side work');

  await choose('side');
  await expect(row(page, short(repo, 'side'))).toBeVisible();
  await expect(row(page, short(repo, 'main'))).toHaveCount(0);
});

test('marks what is not pushed, and offers undo only for that', async ({ page }) => {
  const { repo } = withRemote();
  const base = short(repo);
  commitFile(repo, 'b.txt', 'b\n', 'add b');
  const top = short(repo);
  await open(page, repo);
  await history(page);

  await expect(page.getByTestId(`history-unpushed-${top}`)).toBeVisible();
  await expect(page.getByTestId(`history-unpushed-${base}`)).toHaveCount(0);
  await row(page, base).click({ button: 'right' });
  // Only the newest commit offers Undo.
  await expect(page.getByTestId('history-menu-reset-button')).toBeVisible();
  await expect(page.getByTestId('history-menu-undo-button')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await act(page, top, 'undo');
  await press(page, 'undo-commit-dialog-confirm');

  await expect(row(page, top)).toHaveCount(0);
  expect([short(repo), status(repo)]).toEqual([base, 'A  b.txt']);
  await row(page, base).click({ button: 'right' });
  await expect(page.getByTestId('history-menu-undo-button')).toBeDisabled();
});

test('a mixed reset keeps the changes', async ({ page }) => {
  const repo = simple();
  const base = short(repo, 'HEAD~2');
  await open(page, repo);
  await history(page);

  await act(page, base, 'reset');
  await expect(page.getByTestId('reset-dialog')).toContainText('2 commits leave this branch.');
  await press(page, 'reset-dialog-confirm');

  await expect(page.locator('.commit-subject')).toHaveText(['base']);
  expect(status(repo)).toBe('?? b.txt\n?? c.txt');
});

test('a hard reset names the files it destroys and stashes them unless told not to', async ({ page }) => {
  const repo = simple();
  const base = short(repo, 'HEAD~2');
  write(repo, 'a.txt', 'mine\n');
  await open(page, repo);
  await history(page);

  await act(page, base, 'reset');
  await page.getByTestId('reset-dialog-field-mode-hard').check();
  await press(page, 'reset-dialog-confirm');
  await expect(page.getByTestId('dialog-files')).toHaveText('a.txt');
  expect(short(repo)).not.toBe(base);
  await press(page, 'reset-hard-dialog-confirm');

  await expect.poll(() => [short(repo), status(repo)]).toEqual([base, '']);
  expect(git(repo, 'show', 'stash@{0}:a.txt')).toBe('mine\n');
});

test('reverts a commit from the Actions menu, and one that conflicts shows the banner', async ({ page, viewport }) => {
  const repo = simple();
  await open(page, repo);
  await history(page);
  await row(page, short(repo)).click();
  await page.getByTestId('commit-actions-menu').getByRole('button').first().click();
  await page.getByRole('menuitem', { name: 'Revert commit' }).click();
  await press(page, 'revert-dialog-confirm');
  await expect.poll(() => git(repo, 'log', '-1', '--format=%s').trim()).toBe('Revert "add c"');

  commitFile(repo, 'a.txt', 'second\n', 'second');
  const second = short(repo);
  commitFile(repo, 'a.txt', 'third\n', 'third');
  if ((viewport?.width ?? 0) < 600) await page.getByTestId('commit-back-button').click();
  await act(page, second, 'revert');
  await press(page, 'revert-dialog-confirm');
  await expect(page.getByTestId('operation-banner')).toContainText(`Reverting ${second}`);
  await expect(page.locator('dialog')).toHaveCount(0);
});

test('checks out a commit, and makes a branch from one', async ({ page }) => {
  const repo = simple();
  const middle = short(repo, 'HEAD~1');
  await open(page, repo);
  await history(page);

  await act(page, middle, 'checkout');
  await press(page, 'checkout-dialog-confirm');
  await expect(page.getByTestId('detached-banner')).toContainText(middle);

  await act(page, middle, 'branch');
  await expect(page.getByTestId('create-branch-dialog')).toContainText(`It starts at ${middle}`);
  await page.getByTestId('create-branch-dialog-field-name').fill('fix');
  await press(page, 'create-branch-dialog-confirm');
  await expect(page.getByTestId('branch-name')).toHaveText('fix');
  expect(short(repo, 'fix')).toBe(middle);

  await act(page, middle, 'copy-message');
  await expect.poll(() => page.evaluate(() => window.harness.clipboard)).toEqual(['add b']);
});

test('a merge is compared with either parent', async ({ page }) => {
  const repo = withMerge();
  await open(page, repo);
  await history(page);
  await row(page, short(repo)).click();
  await expect(page.getByTestId('commit-file-row-side.txt')).toBeVisible();

  await page.getByTestId('commit-parent-select').getByRole('button').first().click();
  await page.getByRole('option', { name: `Against ${short(repo, 'side')}` }).click();

  await expect(page.getByTestId('commit-file-row-main.txt')).toBeVisible();
  await expect(page.getByTestId('commit-file-row-side.txt')).toHaveCount(0);
});

test('a commit with many files shows 200, more on request, and filters them', async ({ page }) => {
  const repo = simple();
  for (let index = 0; index < 230; index += 1) write(repo, `f/${String(index).padStart(3, '0')}.txt`, 'x\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'many');
  await open(page, repo);
  await history(page);
  await row(page, short(repo)).click();
  await expect(page.getByTestId('commit-more-files')).toContainText('200 of 230 are listed.');

  await page.getByTestId('commit-more-files-button').click();
  await expect(page.getByTestId('commit-file-row-f/229.txt')).toBeAttached();
  await page.getByTestId('commit-file-filter').locator('input').fill('22');
  await expect(page.getByTestId('commit-files').getByRole('button')).toHaveCount(12);
});

test('a truncated history can be fetched in full', async ({ page }) => {
  const source = simple();
  const clone = temporaryFolder();
  git(clone, 'clone', '-q', '--depth', '1', `file://${source}`, '.');
  await open(page, clone);
  await history(page);

  await page.getByTestId('history-fetch-all-button').getByRole('button').click();

  await expect(page.locator('.commit-subject')).toHaveText(['add c', 'add b', 'base']);
});

test('arrow keys step through the commits', async ({ page, viewport }) => {
  const repo = simple();
  await open(page, repo);
  await history(page);
  await row(page, short(repo)).focus();

  await page.keyboard.press('ArrowDown');

  await expect(row(page, short(repo, 'HEAD~1'))).toBeFocused();
  // Beside the list the commit follows. On a narrow frame Enter opens it.
  if ((viewport?.width ?? 0) < 600) await page.keyboard.press('Enter');
  await expect(page.getByTestId('commit-subject')).toHaveText('add b');
});

test('with several repositories, the tabs follow the picked repository and keep its controls', async ({ page }) => {
  const folder = temporaryFolder();
  for (const name of ['web', 'api']) {
    const repo = join(folder, name);
    mkdirSync(repo);
    git(repo, 'init', '-q');
    setAuthor(repo);
    commitFile(repo, 'app.txt', `${name}\n`, `start ${name}`);
    write(repo, 'app.txt', `${name} changed\n`);
  }
  await open(page, folder);
  await expect(page.getByTestId('changes-list')).toBeVisible();
  await expect(page.getByTestId('view-tab-history')).toBeVisible();
  const picker = page.getByTestId('view-repo-select');
  // The list of changes shows every repository, so it has no picker.
  await expect(picker).toHaveCount(0);

  await page.getByTestId('changes-repo-toggle-unstaged-api').click({ button: 'right' });
  await page.getByTestId('repo-menu-history-button').click();

  await expect(picker).toContainText('api');
  await expect(picker.getByRole('button')).toHaveAccessibleName('Repository: api');
  await expect(page.locator('.commit-subject')).toHaveText(['start api']);
  await expect(page.getByTestId('view-tab-history')).toBeFocused();
  await expect(page.getByTestId('branch-menu-button')).toBeVisible();
  await press(page, 'header-menu');
  await expect(page.getByRole('menuitem', { name: 'Fetch all remotes' })).toBeVisible();
  await page.keyboard.press('Escape');

  await picker.getByRole('button').click();
  await page.getByRole('option', { name: /^web/ }).click();
  await expect(picker).toContainText('web');
  await expect(picker.getByRole('button')).toHaveAccessibleName('Repository: web');
  await expect(page.locator('.commit-subject')).toHaveText(['start web']);
  await expect(page.getByTestId('view-tab-history')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('sync-publish-button')).toBeVisible();

  await page.getByTestId('view-tab-changes').click();
  await expect(page.getByTestId('changes-repo-toggle-unstaged-web')).toBeVisible();
  await page.getByTestId('header-menu').getByRole('button').click();
  // With every repository in view, each one's row holds its actions.
  await expect(page.getByRole('menuitem', { name: 'Fetch all remotes' })).toHaveCount(0);
  await page.keyboard.press('Escape');
});

test('a failed read keeps the loaded commits and can be retried', async ({ page }) => {
  await open(page, simple());
  let isBroken = true;
  await page.route('**/service/log', (route) =>
    isBroken ? route.fulfill({ json: { status: 400, body: JSON.stringify({ error: { code: 'GIT_FAILED', message: 'git log was stopped' } }) } }) : route.continue(),
  );
  await history(page);
  await expect(page.getByTestId('history-error')).toContainText('git log was stopped');

  isBroken = false;
  await press(page, 'history-retry-button');

  await expect(page.locator('.commit-subject')).toHaveCount(3);
});

test('a filter that failed is asked for again, and is never added to the commits before it', async ({ page }) => {
  const repo = simple();
  addSteps(repo, 120);
  await open(page, repo);
  await history(page);
  await expect(page.locator('.commit-row').first()).toBeVisible();
  let isBroken = true;
  await page.route('**/service/log', (route) =>
    isBroken ? route.fulfill({ json: { status: 400, body: JSON.stringify({ error: { code: 'GIT_FAILED', message: 'too slow' } }) } }) : route.continue(),
  );
  await page.getByTestId('history-search').locator('input').fill('add c');
  await expect(page.getByTestId('history-error')).toBeAttached();
  isBroken = false;
  await page.getByTestId('history-retry-button').scrollIntoViewIfNeeded();
  await press(page, 'history-retry-button');

  await expect(page.locator('.commit-subject')).toHaveText(['add c']);
  await expect(page.getByTestId('history-footer')).toContainText('1 matching commit');
});

test('a branch that moves elsewhere shows, and an open commit follows a push', async ({ page }) => {
  const { repo } = withRemote();
  commitFile(repo, 'b.txt', 'b\n', 'add b');
  const top = short(repo);
  await open(page, repo);
  await history(page);
  await row(page, top).click();
  const undo = page.getByRole('menuitem', { name: 'Undo last commit' });
  await page.getByTestId('commit-actions-menu').getByRole('button').first().click();
  await expect(undo).toBeEnabled();
  await page.keyboard.press('Escape');

  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'branch', 'made-elsewhere');

  await expect(page.locator('.commit-row .refs').first()).toHaveAttribute('title', /made-elsewhere/, { timeout: 8000 });
  await page.getByTestId('commit-actions-menu').getByRole('button').first().click();
  await expect(undo).toBeDisabled();
});

for (const [width, height] of [[320, 700], [626, 700], [626, 160]] as const) {
  test(`the history fits a ${width} by ${height} px frame`, async ({ page, viewport }) => {
    test.skip((viewport?.width ?? 0) < 600, 'the size is set here, so one project is enough');
    await page.setViewportSize({ width, height });
    const repo = withMerge();
    git(repo, 'branch', 'a-very-long-branch-name-that-has-to-shorten-somewhere-in-the-row');
    await open(page, repo);
    const inside = (testId: string) => expect(page.getByTestId(testId)).toBeInViewport({ ratio: 1 });
    if (height > 300) await history(page);
    else await headerMenu(page, 'History');
    for (const id of ['view-tab-changes', 'view-tab-stashes']) await inside(id);
    // A low dock leaves the room to the commits.
    if (height > 300) await inside('history-search');
    await inside(`history-commit-row-${short(repo)}`);

    await row(page, short(repo)).click();
    await inside('commit-actions-menu');
    await page.getByTestId('commit-file-row-side.txt').scrollIntoViewIfNeeded();
    await page.getByTestId('commit-file-row-side.txt').click();
    await expect(page.getByTestId('diff-view-unified')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });
}

test('a soft reset leaves the changes staged', async ({ page }) => {
  const repo = simple();
  const base = short(repo, 'HEAD~2');
  await open(page, repo);
  await history(page);

  await act(page, base, 'reset');
  await expect(page.getByTestId('reset-dialog-field-mode-mixed')).toBeChecked();
  await page.getByTestId('reset-dialog-field-mode-soft').check();
  await press(page, 'reset-dialog-confirm');

  await expect(page.locator('.commit-subject')).toHaveText(['base']);
  expect(status(repo)).toBe('A  b.txt\nA  c.txt');
});

test('branch lines run on through the headings', async ({ page }) => {
  const committed = (date: string, run: () => void) => {
    process.env.GIT_COMMITTER_DATE = date;
    try {
      run();
    } finally {
      delete process.env.GIT_COMMITTER_DATE;
    }
  };
  const repo = repository();
  setAuthor(repo);
  committed('2020-01-10T12:00:00', () => {
    commitFile(repo, 'a.txt', 'a\n', 'base');
    git(repo, 'switch', '-qc', 'side');
    commitFile(repo, 'side.txt', 's\n', 'side work');
    git(repo, 'switch', '-q', 'main');
  });
  committed('2020-03-10T12:00:00', () => {
    commitFile(repo, 'main.txt', 'm\n', 'main work');
    git(repo, 'merge', '-q', '--no-edit', 'side');
  });
  await open(page, repo);
  await history(page);
  await expect(page.locator('.commit-row')).toHaveCount(4);

  // The side branch is still open where January begins, beside the line of `main`.
  const headings = page.locator('.history-day');
  await expect(headings).toHaveText(['March 2020', 'January 2020']);
  await expect(headings.nth(1).locator('.graph path')).toHaveCount(2);
});

test('a commit message shows as it was written', async ({ page }) => {
  const repo = simple();
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'trailers', '-m', 'Signed-off-by: A <a@example.invalid>\nReviewed-by: B <b@example.invalid>');
  await open(page, repo);
  await history(page);

  await row(page, short(repo)).click();

  await expect.poll(() => page.getByTestId('commit-body').innerText()).toBe('Signed-off-by: A <a@example.invalid>\nReviewed-by: B <b@example.invalid>');
});

test('a reset to the newest commit says that only uncommitted changes are affected', async ({ page }) => {
  const repo = simple();
  write(repo, 'a.txt', 'mine\n');
  git(repo, 'add', 'a.txt');
  await open(page, repo);
  await history(page);

  await act(page, short(repo), 'reset');

  const dialog = page.getByTestId('reset-dialog');
  await expect(dialog).toContainText('No commit leaves this branch. Only uncommitted changes are affected.');
  await expect(dialog).toContainText('Leave them as they are');
  await press(page, 'reset-dialog-confirm');
  await expect.poll(() => status(repo)).toBe(' M a.txt');
});

const since = async (page: Page) => {
  await page.getByTestId('history-scope-select').getByRole('button').first().click();
  await page.getByRole('option', { name: 'This branch since base' }).click();
};
const base = async (page: Page, name: string) => {
  await page.getByTestId('history-base-select').getByRole('button').first().click();
  await page.getByRole('option', { name, exact: true }).click();
};

test('lists commits since the base and shares that base with Compare', async ({ page }) => {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  commitFile(repo, 'before.txt', 'b\n', 'main before');
  git(repo, 'switch', '-qc', 'feature');
  commitFile(repo, 'one.txt', '1\n', 'one');
  commitFile(repo, 'two.txt', '2\n', 'two');
  git(repo, 'switch', '-q', 'main');
  commitFile(repo, 'after.txt', 'a\n', 'main after');
  git(repo, 'switch', '-q', 'feature');
  git(repo, 'branch', 'side', head(repo, 'main~1'));
  await open(page, repo);
  await history(page);
  await expect(page.locator('.commit-subject')).toHaveText(['two', 'one', 'main before', 'base']);
  await since(page);
  await expect(page.locator('.commit-subject')).toHaveText(['two', 'one']);
  await expect(page.getByTestId('history-base-select')).toContainText('main');
  await expect(page.getByTestId('history-end')).toHaveCount(0);
  await expect(page.getByTestId('history-since-end')).toContainText('Oldest commit since main');
  await base(page, 'side');
  await expect(page.getByTestId('history-base-select')).toContainText('side');
  await page.getByTestId('view-tab-branch').click();
  await expect(page.getByTestId('compare-base-select')).toContainText('side');
  await page.getByTestId('compare-base-select').getByRole('button').first().click();
  await page.getByRole('option', { name: 'main', exact: true }).click();
  await expect(page.getByTestId('compare-base-select')).toContainText('main');
  await history(page);
  await since(page);
  await expect(page.getByTestId('history-base-select')).toContainText('main');
  await expect(page.locator('.commit-subject')).toHaveText(['two', 'one']);
});

test('starts from the parent branch, and keeps a chosen base for its own branch only', async ({ page }) => {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  git(repo, 'switch', '-qc', 'development');
  commitFile(repo, 'd.txt', 'd\n', 'dev work');
  git(repo, 'switch', '-qc', 'first');
  commitFile(repo, 'one.txt', '1\n', 'one');
  git(repo, 'switch', '-qc', 'second', 'development');
  commitFile(repo, 'two.txt', '2\n', 'two');
  git(repo, 'switch', '-q', 'first');
  await open(page, repo);
  await history(page);
  await since(page);
  await expect(page.getByTestId('history-base-select')).toContainText('development');
  await expect(page.locator('.commit-subject')).toHaveText(['one']);

  await base(page, 'main');
  await expect(page.locator('.commit-subject')).toHaveText(['one', 'dev work']);

  git(repo, 'switch', '-q', 'second');
  await expect(page.getByTestId('history-base-select')).toContainText('development', { timeout: 8000 });
  await expect(page.locator('.commit-subject')).toHaveText(['two']);

  git(repo, 'switch', '-q', 'first');
  await expect(page.getByTestId('history-base-select')).toContainText('main', { timeout: 8000 });
});

test('says no base, unrelated history, no commits since base, and a deleted base', async ({ page }) => {
  const trunk = repository({ 'a.txt': 'a\n' });
  setAuthor(trunk);
  git(trunk, 'branch', '-m', 'trunk');
  await open(page, trunk);
  await history(page);
  await since(page);
  await expect(page.getByTestId('history-no-base')).toBeVisible();
  await expect(page.getByTestId('history-base-select')).toBeVisible();

  const apart = repository({ 'a.txt': 'a\n' });
  setAuthor(apart);
  git(apart, 'switch', '-q', '--orphan', 'island');
  commitFile(apart, 'b.txt', 'b\n', 'island');
  await open(page, apart);
  await history(page);
  await since(page);
  await expect(page.getByTestId('history-unrelated')).toContainText('island and main share no history');

  const level = repository({ 'a.txt': 'a\n' });
  setAuthor(level);
  git(level, 'switch', '-qc', 'feature');
  await open(page, level);
  await history(page);
  await since(page);
  await expect(page.getByTestId('history-since-empty')).toContainText('No commits since main');
  await expect(page.getByTestId('history-squash-button')).toHaveCount(0);

  const deleted = repository({ 'a.txt': 'a\n' });
  setAuthor(deleted);
  git(deleted, 'switch', '-qc', 'feature');
  commitFile(deleted, 'b.txt', 'b\n', 'one');
  git(deleted, 'branch', 'short-lived');
  await open(page, deleted);
  await history(page);
  await since(page);
  await base(page, 'short-lived');
  await expect(page.getByTestId('history-base-select')).toContainText('short-lived');
  git(deleted, 'branch', '-D', 'short-lived');
  await expect(page.getByTestId('history-error')).toContainText('refs/heads/short-lived is not a commit', { timeout: 8000 });
  await expect(page.getByTestId('history-base-select')).toBeVisible();
  await base(page, 'main');
  await expect(page.locator('.commit-subject')).toHaveText(['one']);
});

test('squashes all commits since the base with a joined editable message and Undo', async ({ page }) => {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  const fork = head(repo);
  git(repo, 'switch', '-qc', 'feature');
  commitFile(repo, 'one.txt', '1\n', 'one');
  commitFile(repo, 'two.txt', '2\n', 'two');
  commitFile(repo, 'three.txt', '3\n', 'three');
  const three = head(repo);
  git(repo, 'switch', '-q', 'main');
  commitFile(repo, 'main.txt', 'm\n', 'main after');
  git(repo, 'switch', '-q', 'feature');
  await open(page, repo);
  await history(page);
  await since(page);
  const button = page.getByTestId('history-squash-button');
  await expect(button).toContainText('Squash all 3 commits into one…');
  await page.getByTestId('history-search').locator('input').fill('two');
  await expect(page.locator('.commit-subject')).toHaveText(['two']);
  await expect(button).toContainText('Squash all 3 commits into one…');
  await expect(page.getByTestId('history-since-end')).toHaveCount(0);
  await page.getByTestId('history-search').locator('input').fill('');
  await expect(page.locator('.commit-subject')).toHaveText(['three', 'two', 'one']);
  await expect(page.getByTestId('history-since-end')).toContainText('Oldest commit since main');

  await button.click();
  const dialog = page.getByTestId('squash-dialog');
  await expect(dialog).toContainText('Squash feature into one commit?');
  await expect(dialog).toContainText('3 commits become 1.');
  const included = dialog.getByTestId('dialog-commits');
  await expect(included.locator('li')).toHaveCount(3);
  await expect(included.locator('li').first()).toContainText('three');
  await expect(included.locator('li').last()).toContainText('one');
  const field = page.getByTestId('squash-dialog-field-message');
  await expect(field).toHaveValue('one\n\ntwo\n\nthree');
  await field.fill('All three\n\n# kept  ');
  await press(page, 'squash-dialog-confirm');

  await expect(page.getByTestId('edited-banner')).toBeVisible();
  await expect(page.locator('.commit-subject')).toHaveText(['All three']);
  await expect(page.getByTestId('history-squash-button')).toHaveCount(0);
  expect(head(repo, 'HEAD~1')).toBe(fork);
  expect(git(repo, 'show', '-s', '--format=%B', 'HEAD').trim()).toBe('All three\n\n# kept');

  await page.getByTestId('edited-undo-button').click();
  await expect(page.locator('.commit-subject')).toHaveText(['three', 'two', 'one']);
  expect(head(repo)).toBe(three);
});

test('refuses a squash over a merge commit or over 100 commits', async ({ page }) => {
  const merged = repository({ 'a.txt': 'a\n' });
  setAuthor(merged);
  git(merged, 'switch', '-qc', 'feature');
  commitFile(merged, 'f.txt', 'f\n', 'feature');
  git(merged, 'switch', '-q', 'main');
  commitFile(merged, 'm.txt', 'm\n', 'main');
  git(merged, 'switch', '-q', 'feature');
  git(merged, 'merge', '-q', '--no-edit', 'main');
  const merge = head(merged);
  await open(page, merged);
  await history(page);
  await since(page);
  await page.getByTestId('history-squash-button').click();
  const error = page.getByTestId('squash-error-dialog');
  await expect(error).toContainText('Cannot squash these commits');
  await expect(error).toContainText(merge.slice(0, 7));
  await press(page, 'squash-error-dialog-confirm');
  expect(head(merged)).toBe(merge);

  const many = repository({ 'a.txt': 'a\n' });
  setAuthor(many);
  git(many, 'switch', '-qc', 'feature');
  const sameTree = git(many, 'rev-parse', 'HEAD^{tree}').trim();
  let parent = head(many);
  for (let index = 0; index < 101; index += 1) parent = git(many, 'commit-tree', sameTree, '-p', parent, '-m', `step ${index}`).trim();
  git(many, 'update-ref', 'refs/heads/feature', parent);
  await open(page, many);
  await history(page);
  await since(page);
  const button = page.getByTestId('history-squash-button');
  await expect(button).toContainText('Squash all 101 commits into one…');
  await button.click();
  const over = page.getByTestId('squash-error-dialog');
  await expect(over).toContainText('101');
  await expect(over).toContainText('100');
  await press(page, 'squash-error-dialog-confirm');
  expect(head(many)).toBe(parent);
});

test('one-click squash on a rebased branch offers force push for the old remote commits', async ({ page }) => {
  const { repo, remote, pushFromOther } = withRemote();
  git(repo, 'switch', '-qc', 'feature');
  commitFile(repo, 'f1.txt', '1\n', 'f one');
  commitFile(repo, 'f2.txt', '2\n', 'f two');
  git(repo, 'push', '-q', '-u', 'origin', 'feature');
  pushFromOther('main.txt', 'm\n');
  git(repo, 'fetch', '-q', 'origin');
  git(repo, 'rebase', '-q', 'origin/main');
  await open(page, repo);
  await history(page);
  await since(page);
  const button = page.getByTestId('history-squash-button');
  await expect(button).toContainText('Squash all 2 commits into one…');
  await button.click();
  const dialog = page.getByTestId('squash-dialog');
  await expect(dialog).toContainText('2 commits become 1.');
  await expect(dialog).not.toContainText('already on a remote');
  await expect(dialog.getByTestId('dialog-commits').locator('li')).toHaveCount(2);
  await page.getByTestId('squash-dialog-field-message').fill('f1 and f2');
  await press(page, 'squash-dialog-confirm');
  await expect(page.getByTestId('edited-banner')).toBeVisible();
  await page.getByTestId('edited-force-push-button').click();
  const force = page.getByTestId('force-dialog');
  await expect(force).toContainText('This removes 2 commits from origin/feature.');
  await press(page, 'force-dialog-confirm');
  await expect.poll(() => git(remote, 'rev-parse', 'refs/heads/feature').trim()).toBe(head(repo));
  await expect(page.locator('.commit-subject')).toHaveText(['f1 and f2']);
});

const openSquash = async (page: Page, oid: string) => {
  await page.getByTestId(`history-commit-row-${oid.slice(0, 7)}`).click({ button: 'right' });
  await page.getByTestId('history-menu-squash-button').click();
};

test('squashes a commit into the older one from its menu, and keeps the newer ones', async ({ page }) => {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  const root = head(repo);
  commitFile(repo, 'one.txt', '1\n', 'one');
  commitFile(repo, 'two.txt', '2\n', 'two');
  const two = head(repo);
  commitFile(repo, 'three.txt', '3\n', 'three');
  await open(page, repo);
  await history(page);

  // The first commit has none before it.
  await page.getByTestId(`history-commit-row-${root.slice(0, 7)}`).click({ button: 'right' });
  await expect(page.getByTestId('history-menu-edit-button')).toBeVisible();
  await expect(page.getByTestId('history-menu-squash-button')).toHaveCount(0);
  await page.keyboard.press('Escape');

  await openSquash(page, two);
  const dialog = page.getByTestId('squash-dialog');
  await expect(dialog).toContainText(`Squash ${two.slice(0, 7)} into the older commit?`);
  await expect(dialog).toContainText('2 commits become 1.');
  await expect(dialog.getByTestId('dialog-commits').locator('li')).toHaveCount(2);
  await expect(page.getByTestId('squash-dialog-field-message')).toHaveValue('one\n\ntwo');
  await page.getByTestId('squash-dialog-field-message').fill('one and two');
  await press(page, 'squash-dialog-confirm');

  await expect(page.getByTestId('edited-banner')).toBeVisible();
  expect(git(repo, 'log', '--format=%s').trim().split('\n').slice(0, 2)).toEqual(['three', 'one and two']);
  expect(git(repo, 'ls-files').trim().split('\n')).toEqual(['a.txt', 'one.txt', 'three.txt', 'two.txt']);
});

test('refuses to squash a commit of another branch into its parent on this one', async ({ page }) => {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  commitFile(repo, 'one.txt', '1\n', 'one');
  git(repo, 'switch', '-qc', 'other');
  commitFile(repo, 'side.txt', 's\n', 'side');
  const side = head(repo);
  git(repo, 'switch', '-q', 'main');
  commitFile(repo, 'two.txt', '2\n', 'two');
  const before = head(repo);
  await open(page, repo);
  await history(page);
  await page.getByTestId('history-scope-select').click();
  await page.getByRole('option', { name: 'All branches' }).click();

  await openSquash(page, side);

  await expect(page.getByTestId('squash-error-dialog')).toContainText(`${side.slice(0, 7)} is not a commit of main.`);
  expect(head(repo)).toBe(before);
});

/** `main` with `base` and one commit for each name, which adds a file of that name. */
function named(...names: string[]): string {
  const repo = repository({ 'base.txt': 'base\n' });
  setAuthor(repo);
  for (const name of names) commitFile(repo, `${name}.txt`, `${name}\n`, name);
  return repo;
}

const subjects = (repo: string) => git(repo, 'log', '--format=%s').trim().split('\n');
const mark = (page: Page, oid: string) => row(page, oid).click({ modifiers: ['Control'] });
const marked = (page: Page) => page.locator('.commit-row[aria-pressed="true"] .commit-subject');

test('squashes the commits chosen with Ctrl click, keeps the newer ones, and Undo puts them back', async ({ page }) => {
  const repo = named('one', 'two', 'three');
  const before = head(repo);
  await open(page, repo);
  await history(page);

  await mark(page, short(repo, 'HEAD~2'));
  await expect(page.getByTestId('history-squash-selected-button')).toHaveCount(0);
  const top = await row(page, short(repo)).boundingBox();
  await mark(page, short(repo, 'HEAD~1'));
  // The buttons take the place of the filters, so the rows stay under the pointer.
  expect(await row(page, short(repo)).boundingBox()).toEqual(top);
  await expect(page.getByTestId('history-search')).toBeHidden();
  await expect(page.getByTestId('history-squash-selected-button')).toContainText('Squash 2 commits…');

  await press(page, 'history-squash-selected-button');
  const dialog = page.getByTestId('squash-dialog');
  await expect(dialog).toContainText('Squash 2 commits into one?');
  await expect(dialog).not.toContainText('in between');
  await expect(dialog.getByTestId('dialog-commits').locator('li')).toHaveCount(2);
  await expect(page.getByTestId('squash-dialog-field-message')).toHaveValue('one\n\ntwo');
  await press(page, 'squash-dialog-confirm');

  await expect(page.getByTestId('edited-banner')).toBeVisible();
  expect(subjects(repo)).toEqual(['three', 'one', 'base']);
  await expect(page.getByTestId('history-squash-selected-button')).toHaveCount(0);
  await page.getByTestId('edited-undo-button').click();
  await expect.poll(() => head(repo)).toBe(before);
});

test('says how many commits in between move above the new one', async ({ page, viewport }) => {
  const repo = named('one', 'two', 'three', 'four');
  const tree = head(repo, 'HEAD^{tree}');
  await open(page, repo);
  await history(page);

  // Beside the list the open commit is the first one picked. A narrow frame shows it instead of the list.
  if ((viewport?.width ?? 0) < 600) await mark(page, short(repo));
  else await row(page, short(repo)).click();
  await mark(page, short(repo, 'HEAD~2'));
  await row(page, short(repo, 'HEAD~2')).click({ button: 'right' });
  await expect(page.getByRole('menuitem')).toHaveText(['Squash 2 commits…']);
  await page.getByTestId('history-menu-squash-selected-button').click();
  await expect(page.getByTestId('squash-dialog')).toContainText('1 commit in between moves above the new commit. This can cause conflicts.');
  await press(page, 'squash-dialog-confirm');

  await expect(page.getByTestId('edited-banner')).toBeVisible();
  expect(subjects(repo)).toEqual(['three', 'two', 'one', 'base']);
  expect(git(repo, 'log', '-1', '--skip=1', '--format=%B').trim()).toBe('two\n\nfour');
  expect(head(repo, 'HEAD^{tree}')).toBe(tree);
});

test('a conflict from moving a commit can be aborted, which also brings back uncommitted work', async ({ page }) => {
  const repo = named();
  for (const text of ['start', 'one', 'two', 'three']) commitFile(repo, 'f.txt', `${text}\n`, text);
  const before = head(repo);
  write(repo, 'base.txt', 'not committed\n');
  await open(page, repo);
  await history(page);

  await mark(page, short(repo, 'HEAD~2'));
  await mark(page, short(repo));
  await press(page, 'history-squash-selected-button');
  await press(page, 'squash-dialog-confirm');

  await expect(page.getByTestId('changes-file-row-conflicted-f.txt')).toBeVisible();
  await page.getByTestId('operation-abort-button').click();
  await press(page, 'abort-dialog-confirm');
  await expect.poll(() => head(repo)).toBe(before);
  await expect.poll(() => status(repo)).toBe(' M base.txt');
  expect(git(repo, 'stash', 'list')).toBe('');
});

test('selects a range with Shift, and ends the choice on Escape, a plain click, Clear or a new commit', async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 600, 'a narrow frame leaves the list when a commit opens');
  const repo = named('one', 'two', 'three', 'four');
  const [four, three, two] = [short(repo), short(repo, 'HEAD~1'), short(repo, 'HEAD~2')];
  await open(page, repo);
  await history(page);

  await mark(page, four);
  await row(page, two).click({ modifiers: ['Shift'] });
  await expect(marked(page)).toHaveText(['four', 'three', 'two']);
  await page.keyboard.press('Escape');
  await expect(marked(page)).toHaveCount(0);

  await row(page, four).click();
  await row(page, four).focus();
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(marked(page)).toHaveText(['four', 'three', 'two']);
  await press(page, 'history-selection-clear-button');
  await expect(marked(page)).toHaveCount(0);
  await expect(page.getByTestId('history-search')).toBeVisible();

  await mark(page, three);
  await mark(page, two);
  await row(page, short(repo, 'HEAD~3')).click({ button: 'right' });
  await expect(page.getByTestId('history-menu-squash-button')).toBeVisible();
  await expect(marked(page)).toHaveCount(0);
  await page.keyboard.press('Escape');

  await mark(page, three);
  await mark(page, two);
  await row(page, four).click();
  await expect(marked(page)).toHaveCount(0);

  await mark(page, three);
  await expect(marked(page)).toHaveText(['four', 'three']);
  commitFile(repo, 'late.txt', 'l\n', 'late');
  await expect(marked(page)).toHaveCount(0, { timeout: 8000 });
});

test('refuses a selection that holds a commit of another branch', async ({ page }) => {
  const repo = named('one');
  git(repo, 'switch', '-qc', 'other');
  commitFile(repo, 'side.txt', 's\n', 'side');
  const side = short(repo);
  git(repo, 'switch', '-q', 'main');
  commitFile(repo, 'two.txt', '2\n', 'two');
  const before = head(repo);
  await open(page, repo);
  await history(page);
  await page.getByTestId('history-scope-select').click();
  await page.getByRole('option', { name: 'All branches' }).click();

  await mark(page, side);
  await mark(page, short(repo, 'HEAD~1'));
  await press(page, 'history-squash-selected-button');

  await expect(page.getByTestId('squash-error-dialog')).toContainText(`${side} is not a commit of main.`);
  expect(head(repo)).toBe(before);
});

test('the selection buttons stay inside a narrow frame', async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 600, 'the size is set here, so one project is enough');
  await page.setViewportSize({ width: 320, height: 700 });
  const repo = named('one', 'two');
  await open(page, repo);
  await history(page);
  await mark(page, short(repo));
  await mark(page, short(repo, 'HEAD~1'));

  await expect(page.getByTestId('history-squash-selected-button')).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId('history-selection-clear-button')).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

for (const [width, height] of [[320, 700], [392, 700], [626, 700]] as const) {
  test(`the since controls and squash dialog fit a ${width} by ${height} px frame`, async ({ page, viewport }) => {
    test.skip((viewport?.width ?? 0) < 600, 'the size is set here, so one project is enough');
    await page.setViewportSize({ width, height });
    const repo = repository({ 'a.txt': 'a\n' });
    setAuthor(repo);
    git(repo, 'switch', '-qc', 'feature');
    commitFile(repo, 'one.txt', '1\n', 'one');
    commitFile(repo, 'two.txt', '2\n', 'two');
    await open(page, repo);
    if (height <= 300) await headerMenu(page, 'History');
    else await history(page);
    await since(page);
    const button = page.getByTestId('history-squash-button');
    await expect(button).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('history-base-select')).toBeInViewport({ ratio: 1 });
    await button.click();
    const dialog = page.getByTestId('squash-dialog');
    await expect(dialog).toBeVisible();
    const box = await dialog.boundingBox();
    expect(box && box.x).toBeGreaterThanOrEqual(0);
    expect(box && box.x + box.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.getByTestId('squash-dialog-field-message').fill('a long message '.repeat(80));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await press(page, 'squash-dialog-cancel');
  });
}

test('the squash dialog stays in reach in a low dock', async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 600, 'the size is set here, so one project is enough');
  await page.setViewportSize({ width: 626, height: 700 });
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  git(repo, 'switch', '-qc', 'feature');
  commitFile(repo, 'one.txt', '1\n', 'one');
  commitFile(repo, 'two.txt', '2\n', 'two');
  await open(page, repo);
  await history(page);
  await since(page);
  await page.getByTestId('history-squash-button').click();
  const dialog = page.getByTestId('squash-dialog');
  await expect(dialog).toBeVisible();
  await page.setViewportSize({ width: 626, height: 160 });
  const box = await dialog.boundingBox();
  expect(box && box.y).toBeGreaterThanOrEqual(0);
  expect(box && box.y + box.height).toBeLessThanOrEqual(160);
  await page.getByTestId('squash-dialog-field-message').fill('a long message '.repeat(80));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(626);
  await press(page, 'squash-dialog-cancel');
});
