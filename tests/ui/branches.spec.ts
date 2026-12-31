import type { Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, repository, setAuthor, temporaryFolder, write } from '../service/harness.ts';
import { commitFile, expect, head, headerMenu, open, press, test, withRemote, writeCommitMessage } from './fixtures.ts';

const current = (repo: string) => git(repo, 'branch', '--show-current').trim();
const branches = (repo: string) => git(repo, 'branch', '--format=%(refname:short)').split('\n').filter(Boolean).sort();
const read = (repo: string, path: string) => readFileSync(join(repo, path), 'utf8');
const stashes = (repo: string) => git(repo, 'stash', 'list').split('\n').filter(Boolean);
const openMenu = (page: Page) => page.getByTestId('branch-menu-button').click();
const item = (page: Page, name: string) => page.getByTestId(`branch-menu-item-${name}`);
const more = (page: Page, name: string) => page.getByTestId(`branch-menu-more-button-${name}`).click();

function simple(): string {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  return repo;
}

/** `main`, and `side` where `a.txt` differs. */
function twoBranches(): string {
  const repo = simple();
  git(repo, 'switch', '-qc', 'side');
  commitFile(repo, 'a.txt', 'side\n');
  git(repo, 'switch', '-q', 'main');
  return repo;
}

test('creates, renames, switches and deletes a branch', async ({ page }) => {
  const repo = simple();
  await open(page, repo);

  await openMenu(page);
  await expect(item(page, 'main')).toHaveAttribute('aria-current', 'true');
  await page.getByTestId('branch-menu-create-button').click();
  await page.getByTestId('create-branch-dialog-field-name').fill('topic');
  await page.getByTestId('create-branch-dialog-field-name').press('Enter');
  await expect(page.getByTestId('branch-name')).toHaveText('topic');
  expect(current(repo)).toBe('topic');

  await openMenu(page);
  await more(page, 'topic');
  await page.getByTestId('branch-menu-rename-button-topic').click();
  await page.getByTestId('rename-branch-dialog-field-to').fill('renamed');
  await press(page, 'rename-branch-dialog-confirm');
  await expect(page.getByTestId('branch-name')).toHaveText('renamed');

  await openMenu(page);
  const search = page.getByTestId('branch-menu-search').getByRole('searchbox');
  await search.fill('mai');
  await expect(item(page, 'main')).toBeEnabled();
  await search.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('branch-name')).toHaveText('main');

  await openMenu(page);
  await more(page, 'renamed');
  await page.getByTestId('branch-menu-delete-button-renamed').click();
  expect(branches(repo)).toEqual(['main', 'renamed']);
  await press(page, 'delete-branch-dialog-confirm');
  await expect.poll(() => branches(repo)).toEqual(['main']);
});

test('deleting a branch with commits of its own names the count and asks again', async ({ page }) => {
  const repo = twoBranches();
  await open(page, repo);

  await openMenu(page);
  await more(page, 'side');
  await page.getByTestId('branch-menu-delete-button-side').click();
  await press(page, 'delete-branch-dialog-confirm');
  await expect(page.getByTestId('unmerged-dialog')).toContainText('1 commit is on no other branch.');
  expect(branches(repo)).toEqual(['main', 'side']);
  await press(page, 'unmerged-dialog-confirm');

  await expect.poll(() => branches(repo)).toEqual(['main']);
});

test('checks out a remote branch, and deletes one on the remote after asking', async ({ page }) => {
  const { repo, remote } = withRemote();
  git(repo, 'push', '-q', 'origin', 'main:shared', 'main:old');
  await open(page, repo);

  await openMenu(page);
  await item(page, 'origin/shared').click();
  await expect(page.getByTestId('branch-name')).toHaveText('shared');
  expect(git(repo, 'rev-parse', '--abbrev-ref', '@{upstream}').trim()).toBe('origin/shared');

  await openMenu(page);
  await more(page, 'origin/old');
  await page.getByTestId('branch-menu-delete-remote-button-origin/old').click();
  await expect(page.getByTestId('delete-remote-dialog')).toContainText('removed from the remote origin');
  await press(page, 'delete-remote-dialog-confirm');
  await expect.poll(() => git(remote, 'branch', '--list', 'old')).toBe('');
});

test('branch actions open in a popup that leaves the list in place', async ({ page }) => {
  const repo = twoBranches();
  await open(page, repo);

  await openMenu(page);
  expect(await page.locator('.branch-list').evaluate((element) => element.scrollHeight)).toBe(
    await page.locator('.branch-list').evaluate((element) => element.clientHeight),
  );
  const row = await item(page, 'main').boundingBox();
  await more(page, 'side');
  await expect(page.getByTestId('branch-actions')).toBeVisible();
  expect(await item(page, 'main').boundingBox()).toEqual(row);

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('branch-actions')).toHaveCount(0);
  await expect(page.getByTestId('branch-menu')).toBeVisible();
  await expect(page.getByTestId('branch-menu-more-button-side')).toBeFocused();
});

test('branch actions open on the last branch of a scrollable list', async ({ page }) => {
  const repo = simple();
  for (let index = 0; index < 40; index += 1) git(repo, 'branch', `topic-${String(index).padStart(2, '0')}`);
  await open(page, repo);

  await openMenu(page);
  await page.locator('.branch-list').evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await more(page, 'topic-39');

  await expect(page.getByTestId('branch-actions')).toBeVisible();
  await expect(page.getByTestId('branch-menu-delete-button-topic-39')).toBeVisible();
});

test('branch actions follow their row while the branch list scrolls, and close when it leaves view', async ({ page }) => {
  const repo = simple();
  for (let index = 0; index < 40; index += 1) git(repo, 'branch', `topic-${String(index).padStart(2, '0')}`);
  await open(page, repo);

  await openMenu(page);
  await more(page, 'topic-00');
  const list = page.locator('.branch-list');
  await list.evaluate((element) => {
    element.scrollTop = 10;
  });

  const popup = page.getByTestId('branch-actions');
  await expect(popup).toBeVisible();
  const origin = await page.getByTestId('branch-menu-more-button-topic-00').boundingBox();
  const placed = await popup.boundingBox();
  expect(placed!.y).toBeCloseTo(origin!.y, 0);

  await list.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(popup).toHaveCount(0);
});

test('branch actions keep a long branch name whole and offer it on hover', async ({ page }) => {
  const repo = simple();
  const branch = 'feat/12860-admin-configured-feature-with-a-long-name';
  git(repo, 'branch', '-m', 'main', branch);
  git(repo, 'branch', 'side');
  await open(page, repo);

  await openMenu(page);
  await more(page, 'side');
  const actions = page.getByTestId('branch-actions');
  const merge = page.getByTestId('branch-menu-merge-button-side');
  const rebase = page.getByTestId('branch-menu-rebase-button-side');
  await expect(merge).toHaveText(`Merge into ${branch}`);
  await expect(rebase).toHaveText(`Rebase ${branch} onto it`);
  await expect(merge).toHaveAttribute('title', `Merge into ${branch}`);

  const viewport = page.viewportSize();
  const box = await actions.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(4);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width - 4);
  for (const label of [merge.locator('.oc-sdk-option-label'), rebase.locator('.oc-sdk-option-label')]) {
    expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
});

test('a branch held by another worktree says where it is', async ({ page }) => {
  const repo = twoBranches();
  const tree = join(temporaryFolder(), 'side-tree');
  git(repo, 'worktree', 'add', '-q', tree, 'side');
  await open(page, repo);

  await openMenu(page);

  await expect(item(page, 'side')).toBeDisabled();
  await expect(item(page, 'side')).toContainText(tree);
});

test('a remote branch whose local copy is in another worktree says where it is', async ({ page }) => {
  const { repo } = withRemote();
  git(repo, 'branch', 'side', 'main');
  git(repo, 'push', '-q', 'origin', 'side');
  const tree = join(temporaryFolder(), 'side-tree');
  git(repo, 'worktree', 'add', '-q', tree, 'side');
  await open(page, repo);

  await openMenu(page);

  await expect(item(page, 'origin/side')).toBeDisabled();
  await expect(item(page, 'origin/side')).toContainText(tree);
});

test('hundreds of branches ask for a narrower search', async ({ page }) => {
  const repo = simple();
  for (let index = 0; index < 130; index += 1) git(repo, 'branch', `topic-${index}`);
  await open(page, repo);

  await openMenu(page);

  await expect(page.getByTestId('branch-menu-more')).toHaveText('31 more branches. Refine your search.');
  await page.getByTestId('branch-menu-search').getByRole('searchbox').fill('topic-129');
  await expect(item(page, 'topic-129')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('branch-menu')).toHaveCount(0);
  await expect(page.getByTestId('branch-menu-button')).toBeFocused();
});

test('a blocked switch can stash and switch', async ({ page }) => {
  const repo = twoBranches();
  write(repo, 'a.txt', 'mine\n');
  await open(page, repo);

  await openMenu(page);
  await item(page, 'side').click();
  await expect(page.getByTestId('dialog-files')).toHaveText('a.txt');
  await expect(page.getByTestId('overwrite-dialog-other').getByRole('button')).toBeDisabled();
  await press(page, 'overwrite-dialog-confirm');

  await expect(page.getByTestId('branch-name')).toHaveText('side');
  expect(stashes(repo)).toHaveLength(1);
  expect(read(repo, 'a.txt')).toBe('side\n');
});

test('an ignored file in the way is named, and nothing is stashed or committed for it', async ({ page }) => {
  const repo = twoBranches();
  git(repo, 'switch', '-q', 'side');
  commitFile(repo, '.env', 'theirs\n');
  git(repo, 'switch', '-q', 'main');
  commitFile(repo, '.gitignore', '.env\n');
  write(repo, '.env', 'mine\n');
  await open(page, repo);

  await openMenu(page);
  await item(page, 'side').click();

  await expect.poll(() => page.evaluate(() => window.harness.toasts.join())).toContain('.env. Move them away first');
  await expect(page.locator('dialog')).toHaveCount(0);
  expect([current(repo), read(repo, '.env'), stashes(repo).length]).toEqual(['main', 'mine\n', 0]);
});

test('a blocked switch can commit with the message in the box and switch', async ({ page }) => {
  const repo = twoBranches();
  write(repo, 'a.txt', 'mine\n');
  await open(page, repo);
  await writeCommitMessage(page, 'my work');

  await openMenu(page);
  await item(page, 'side').click();
  await press(page, 'overwrite-dialog-other');

  await expect(page.getByTestId('branch-name')).toHaveText('side');
  expect(git(repo, 'log', '-1', '--format=%s', 'main').trim()).toBe('my work');
  await expect(page.getByTestId('commit-message')).toHaveValue('');
});

test('a detached HEAD offers a new branch and the way back', async ({ page }) => {
  const repo = twoBranches();
  git(repo, 'switch', '-q', '--detach', 'side');
  await open(page, repo);
  await expect(page.getByTestId('detached-banner')).toContainText('Not on a branch');

  await page.getByTestId('detached-checkout-button').click();
  await expect(page.getByTestId('branch-name')).toHaveText('main');
  await expect(page.getByTestId('detached-banner')).toHaveCount(0);

  git(repo, 'switch', '-q', '--detach', 'side');
  await page.getByTestId('detached-create-button').click();
  await page.getByTestId('create-branch-dialog-field-name').fill('rescued');
  await press(page, 'create-branch-dialog-confirm');
  await expect(page.getByTestId('branch-name')).toHaveText('rescued');
  expect(head(repo)).toBe(head(repo, 'side'));
});

/** A pull that stops on `a.txt`. */
function divergedRepository(): string {
  const { repo, pushFromOther } = withRemote();
  pushFromOther('a.txt', 'theirs\n');
  commitFile(repo, 'a.txt', 'mine\n');
  // The header offers Pull once a fetch has found the other commit.
  git(repo, 'fetch', '-q');
  return repo;
}

test('a conflicting pull shows the banner, blocks switching and can be aborted', async ({ page }) => {
  const repo = divergedRepository();
  const before = head(repo);
  await open(page, repo);

  await page.getByTestId('sync-pull-button').click();

  const banner = page.getByTestId('operation-banner');
  await expect(banner).toContainText('Merging main');
  await expect(page.getByTestId('changes-group-toggle-conflicted')).toContainText('1');
  await expect(page.locator('dialog')).toHaveCount(0);
  await expect(page.getByTestId('sync-pull-button')).toBeDisabled();
  await openMenu(page);
  await expect(page.getByTestId('branch-menu')).toContainText('Finish or abort the merge first.');
  await expect(page.getByTestId('branch-menu-create-button')).toBeDisabled();
  await page.keyboard.press('Escape');

  await page.getByTestId('operation-abort-button').click();
  await press(page, 'abort-dialog-confirm');
  await expect(banner).toHaveCount(0);
  expect(head(repo)).toBe(before);
  expect(read(repo, 'a.txt')).toBe('mine\n');
});

test('skipping a commit of a rebase asks first, and aborting one names the files at risk', async ({ page }) => {
  const { repo, pushFromOther } = withRemote();
  const theirs = pushFromOther('a.txt', 'theirs\n');
  commitFile(repo, 'a.txt', 'mine\n');
  const mine = head(repo);
  await open(page, repo);
  await headerMenu(page, 'Pull with rebase');
  await expect(page.getByTestId('operation-banner')).toContainText('Rebasing main onto origin/main · 1 of 1');

  await page.getByTestId('operation-abort-button').click();
  await expect(page.getByTestId('abort-dialog')).toContainText('a.txt');
  await press(page, 'abort-dialog-cancel');

  await page.getByTestId('operation-skip-button').click();
  await expect(page.getByTestId('skip-dialog')).toBeVisible();
  expect(git(repo, 'rev-parse', 'ORIG_HEAD').trim()).toBe(mine);
  await press(page, 'skip-dialog-confirm');

  await expect(page.getByTestId('operation-banner')).toHaveCount(0);
  expect(head(repo)).toBe(theirs);
});

test('a merge with nothing left in conflict is finished by committing', async ({ page }) => {
  const repo = divergedRepository();
  git(repo, 'fetch', '-q');
  git(repo, 'merge', 'origin/main');
  write(repo, 'a.txt', 'mine\n');
  git(repo, 'add', 'a.txt');
  await open(page, repo);
  await expect(page.getByTestId('operation-banner')).toContainText('Commit to finish the merge.');
  await expect(page.getByTestId('commit-message')).toHaveValue("Merge remote-tracking branch 'origin/main'");

  await page.getByTestId('commit-message').fill('merged');
  await page.getByTestId('commit-button').click();

  await expect(page.getByTestId('operation-banner')).toHaveCount(0);
  expect(git(repo, 'log', '-1', '--format=%P').trim().split(' ')).toHaveLength(2);
});

test('stashes all changes and one file, reads a stash diff, pops and drops', async ({ page }) => {
  const repo = simple();
  write(repo, 'a.txt', 'changed\n');
  write(repo, 'new.txt', 'new\n');
  await open(page, repo);

  await page.getByTestId('changes-file-row-unstaged-new.txt').click({ button: 'right' });
  await page.getByTestId('context-menu-stash-button').click();
  await page.getByTestId('stash-dialog-field-message').fill('just the new one');
  await press(page, 'stash-dialog-confirm');
  await expect(page.getByTestId('changes-file-row-unstaged-new.txt')).toHaveCount(0);
  expect(existsSync(join(repo, 'new.txt'))).toBe(false);
  expect(read(repo, 'a.txt')).toBe('changed\n');

  await headerMenu(page, 'Stash changes…');
  await press(page, 'stash-dialog-confirm');
  await expect(page.getByTestId('changes-clean')).toBeVisible();
  expect(stashes(repo)).toHaveLength(2);

  await page.getByTestId('view-tab-stashes').click();
  await expect(page.getByTestId('stash-toggle-1')).toContainText('just the new one');
  await page.getByTestId('stash-toggle-0').click();
  await page.getByTestId('stash-file-row-a.txt').click();
  await expect(page.getByTestId('diff-view-unified')).toContainText('changed');
  await expect(page.getByTestId('diff-stage-button')).toHaveCount(0);
  await expect(page.getByTestId('diff-block-stage-button-0')).toHaveCount(0);
  if (await page.getByTestId('diff-back-button').isVisible()) await page.getByTestId('diff-back-button').click();

  await expect(page.getByTestId('stash-pop-button-0')).toHaveCount(0);
  await page.getByTestId('stash-toggle-0').click({ button: 'right' });
  await page.getByTestId('stash-pop-button-0').click();
  await expect.poll(() => stashes(repo)).toHaveLength(1);
  expect(read(repo, 'a.txt')).toBe('changed\n');
  // The list is read again once the state shows the pop.
  await expect(page.getByTestId('stash-toggle-1')).toHaveCount(0);
  await page.getByTestId('stash-toggle-0').click({ button: 'right' });
  await page.getByTestId('stash-drop-button-0').click();
  await press(page, 'drop-stash-dialog-confirm');
  await expect(page.getByTestId('stash-empty')).toBeVisible();
  expect(stashes(repo)).toEqual([]);

  await page.getByTestId('view-tab-changes').click();
  await expect(page.getByTestId('changes-file-row-unstaged-a.txt')).toBeVisible();
});

test('a stash that conflicts stays in the list and has no Abort', async ({ page }) => {
  const repo = simple();
  write(repo, 'a.txt', 'stashed\n');
  git(repo, 'stash', 'push', '-q');
  commitFile(repo, 'a.txt', 'committed\n');
  await open(page, repo);
  await page.getByTestId('view-tab-stashes').click();

  await page.getByTestId('stash-toggle-0').click({ button: 'right' });
  await page.getByTestId('stash-apply-button-0').click();

  await expect(page.getByTestId('operation-banner')).toContainText('Stash applied with conflicts');
  await expect(page.getByTestId('operation-abort-button')).toHaveCount(0);
  await expect(page.getByTestId('operation-stashes-button')).toBeVisible();
  expect(await page.evaluate(() => window.harness.toasts)).toEqual(['The stash was applied with conflicts. It stays in the list.']);
  expect(stashes(repo)).toHaveLength(1);
});

test('popping a stash whose staged version no longer fits says so and keeps the stash', async ({ page }) => {
  const lines = (first: string, last: string) => `${first}\n2\n3\n4\n5\n6\n7\n8\n${last}\n`;
  const repo = repository({ 'a.txt': lines('1', '9') });
  setAuthor(repo);
  write(repo, 'a.txt', lines('1', 'staged'));
  git(repo, 'add', 'a.txt');
  write(repo, 'a.txt', lines('1', 'nine'));
  git(repo, 'stash', 'push', '-q');
  commitFile(repo, 'a.txt', lines('1', 'nine'));
  await open(page, repo);
  await page.getByTestId('view-tab-stashes').click();

  await page.getByTestId('stash-toggle-0').click({ button: 'right' });
  await page.getByTestId('stash-pop-button-0').click();

  await expect
    .poll(() => page.evaluate(() => window.harness.toasts))
    .toEqual(['The files are back, but what was staged could not be restored. The stash stays in the list.']);
  await expect(page.getByTestId('stash-toggle-0')).toBeVisible();
  expect(stashes(repo)).toHaveLength(1);
});

test('menus, dialogs and the stash view do not follow the chat to another folder', async ({ page }) => {
  const first = twoBranches();
  write(first, 'a.txt', 'mine\n');
  const second = simple();
  write(second, 'b.txt', 'b\n');
  await open(page, first);
  const move = (folder: string) => page.evaluate((next) => window.harness.setDirectory(next), folder);

  await openMenu(page);
  await expect(page.getByTestId('branch-menu')).toBeVisible();
  await move(second);
  await expect(page.getByTestId('changes-file-row-unstaged-b.txt')).toBeVisible();
  await expect(page.getByTestId('branch-menu')).toHaveCount(0);

  await move(first);
  await openMenu(page);
  await item(page, 'side').click();
  await expect(page.getByTestId('overwrite-dialog')).toBeVisible();
  await move(second);
  await expect(page.getByTestId('overwrite-dialog')).toHaveCount(0);

  // An answered-later question could act on a repository that has changed since, so it does not come back.
  await move(first);
  await expect(page.getByTestId('branch-name')).toHaveText('main');
  await expect(page.getByTestId('overwrite-dialog')).toHaveCount(0);
  await page.getByTestId('view-tab-stashes').click();
  await expect(page.getByTestId('stash-list')).toBeVisible();
  await move(second);
  await expect(page.getByTestId('stash-list')).toHaveCount(0);
});

test('asks before switching while an agent is at work', async ({ page }) => {
  const repo = twoBranches();
  await open(page, repo, '&agent=running');
  await expect(page.getByTestId('agent-banner')).toBeVisible();

  await openMenu(page);
  await item(page, 'side').click();
  await expect(page.getByTestId('agent-dialog')).toContainText('An agent is working');
  expect(current(repo)).toBe('main');
  await press(page, 'agent-dialog-confirm');

  await expect.poll(() => current(repo)).toBe('side');
});

test('with several repositories, each row switches that repository branch only', async ({ page }) => {
  const folder = temporaryFolder();
  for (const name of ['web', 'api', 'docs']) {
    const repo = join(folder, name);
    mkdirSync(repo);
    git(repo, 'init', '-q');
    git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    setAuthor(repo);
    commitFile(repo, 'app.txt', `${name}\n`, 'base');
    git(repo, 'branch', 'side');
  }
  write(join(folder, 'web'), 'app.txt', 'web changed\n');
  write(join(folder, 'api'), 'app.txt', 'api changed\n');
  await open(page, folder);

  const api = page.getByTestId('changes-repo-branches-button-unstaged-api');
  await expect(api).toContainText('main');
  await api.click();
  await item(page, 'side').click();
  await expect(page.getByTestId('changes-repo-branch-unstaged-api')).toHaveText('side');
  expect([current(join(folder, 'web')), current(join(folder, 'api')), current(join(folder, 'docs'))]).toEqual(['main', 'side', 'main']);

  await page.getByTestId('changes-group-toggle-clean').click();
  const docs = page.getByTestId('changes-repo-branches-button-clean-docs');
  await expect(docs).toContainText('main');
  await docs.click();
  await item(page, 'side').click();
  await expect(page.getByTestId('changes-repo-branch-clean-docs')).toHaveText('side');
  expect([current(join(folder, 'web')), current(join(folder, 'api')), current(join(folder, 'docs'))]).toEqual(['main', 'side', 'side']);
});

test('with several repositories, the tabs reach the stashes of the picked repository', async ({ page }) => {
  const folder = temporaryFolder();
  for (const name of ['web', 'api']) {
    const repo = join(folder, name);
    mkdirSync(repo);
    git(repo, 'init', '-q');
    git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    setAuthor(repo);
    commitFile(repo, 'app.txt', `${name}\n`, 'base');
  }
  const api = join(folder, 'api');
  write(api, 'app.txt', 'saved\n');
  git(api, 'stash', 'push', '-q', '-m', 'saved work');
  await open(page, folder);

  await page.getByTestId('view-tab-stashes').click();
  await expect(page.getByTestId('view-tab-stashes')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('view-tab-stashes')).toHaveText('Stashes 1');
  await expect(page.getByTestId('stash-toggle-0')).toContainText('saved work');
});

for (const [width, height] of [[320, 700], [626, 160]] as const) {
  test(`branches, sync and stashes fit a ${width} by ${height} px frame`, async ({ page, viewport }) => {
    test.skip((viewport?.width ?? 0) < 600, 'the size is set here, so one project is enough');
    await page.setViewportSize({ width, height });
    const { repo } = withRemote();
    git(repo, 'checkout', '-qb', 'feature/a-long-branch-name-that-has-to-shorten-somewhere');
    git(repo, 'push', '-q', '-u', 'origin', 'HEAD');
    write(repo, 'a.txt', 'stashed\n');
    git(repo, 'stash', 'push', '-q');
    write(repo, 'a.txt', 'changed\n');
    // One commit to pull and one to push, so the header has both counts.
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'theirs');
    git(repo, 'push', '-q');
    git(repo, 'reset', '-q', '--keep', 'HEAD~1');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'mine');
    await open(page, repo);
    const inside = async (testId: string) => {
      await expect(page.getByTestId(testId)).toBeInViewport({ ratio: 1 });
    };
    for (const id of ['branch-menu-button', 'sync-pull-button', 'sync-push-button', 'header-menu']) await inside(id);
    await openMenu(page);
    for (const id of ['branch-menu', 'branch-menu-search']) await inside(id);
    await expect(item(page, 'main')).toBeVisible();
    const sync = page.getByTestId('branch-menu-sync-feature/a-long-branch-name-that-has-to-shorten-somewhere');
    await sync.scrollIntoViewIfNeeded();
    await expect(sync).toBeInViewport({ ratio: 1 });
    const [menuBox, syncBox] = [await page.getByTestId('branch-menu').boundingBox(), await sync.boundingBox()];
    expect(syncBox!.x).toBeGreaterThanOrEqual(menuBox!.x);
    expect(syncBox!.x + syncBox!.width).toBeLessThanOrEqual(menuBox!.x + menuBox!.width);
    await page.keyboard.press('Escape');

    // A low frame has the views in the header menu, and a taller one has their tabs.
    if (height <= 300) await headerMenu(page, 'Stashes');
    else await page.getByTestId('view-tab-stashes').click();
    await inside('view-tab-changes');
    await page.getByTestId('stash-toggle-0').click({ button: 'right' });
    await inside('stash-pop-button-0');
    await page.keyboard.press('Escape');

    await headerMenu(page, 'Push to…');
    // A low frame scrolls the dialog.
    await page.getByTestId('push-to-dialog-field-target').scrollIntoViewIfNeeded();
    await inside('push-to-dialog-field-target');
    await page.getByTestId('push-to-dialog-confirm').scrollIntoViewIfNeeded();
    await inside('push-to-dialog-confirm');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });
}

test('a stash that names no branch shows only its age', async ({ page }) => {
  const repo = simple();
  write(repo, 'a.txt', 'changed\n');
  git(repo, 'stash', 'store', '-m', 'kept by hand', git(repo, 'stash', 'create').trim());
  await open(page, repo);

  await page.getByTestId('view-tab-stashes').click();

  await expect(page.getByTestId('stash-toggle-0')).toContainText('kept by hand');
  await expect(page.locator('.stash-from')).toHaveText('now');
});

/** A repository on `main` with `feature` tracking `origin/feature`, and a clone that can push to it. */
function withFeature() {
  const base = withRemote();
  const { repo, remote } = base;
  git(repo, 'branch', 'feature');
  git(repo, 'push', '-q', '-u', 'origin', 'feature');
  const other = temporaryFolder();
  git(other, 'clone', '-q', remote, '.');
  setAuthor(other);
  const pushFeature = (path: string, content: string) => {
    git(other, 'fetch', '-q', 'origin');
    if (git(other, 'branch', '--list', 'feature').trim()) git(other, 'switch', '-q', 'feature');
    else git(other, 'switch', '-qc', 'feature', '--track', 'origin/feature');
    commitFile(other, path, content);
    const oid = head(other);
    git(other, 'push', '-q', 'origin', 'feature');
    git(other, 'switch', '-q', 'main');
    return oid;
  };
  return { ...base, other, pushFeature };
}

test('shows incoming and outgoing counts for local branches', async ({ page }) => {
  const { repo, pushFeature } = withFeature();
  pushFeature('f.txt', 'feature\n');
  git(repo, 'switch', '-q', 'feature');
  commitFile(repo, 'local.txt', 'local\n');
  git(repo, 'switch', '-q', 'main');
  git(repo, 'fetch', '-q', 'origin');
  git(repo, 'branch', 'side');
  await open(page, repo);

  await openMenu(page);
  const feature = page.getByTestId('branch-menu-sync-feature');
  await expect(feature).toContainText('↓1');
  await expect(feature).toContainText('↑1');
  await expect(feature).toHaveAttribute('aria-label', '1 commit behind origin/feature, 1 commit ahead of origin/feature');
  await expect(feature).toHaveAttribute('title', '1 commit behind origin/feature, 1 commit ahead of origin/feature');
  await expect(page.getByTestId('branch-menu-sync-main')).toHaveCount(0);
  await expect(page.getByTestId('branch-menu-sync-side')).toHaveCount(0);
  await expect(page.getByTestId('branch-menu-sync-origin/feature')).toHaveCount(0);
});

test('updates another branch from its actions without switching', async ({ page }) => {
  const { repo, pushFeature } = withFeature();
  const tip = pushFeature('f.txt', 'feature\n');
  git(repo, 'branch', 'side');
  git(repo, 'push', '-q', 'origin', 'main:remote-only');
  await open(page, repo);

  await openMenu(page);
  await more(page, 'main');
  await expect(page.getByTestId('branch-menu-update-button-main')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await more(page, 'side');
  await expect(page.getByTestId('branch-menu-update-button-side')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await more(page, 'origin/remote-only');
  await expect(page.getByTestId('branch-menu-update-button-origin/remote-only')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await more(page, 'feature');
  await expect(page.getByTestId('branch-menu-update-button-feature')).toHaveText('Update from origin/feature');
  await page.getByTestId('branch-menu-update-button-feature').click();

  await expect.poll(() => page.evaluate(() => window.harness.toasts.join())).toContain('Updated feature to origin/feature (1 commit)');
  expect(head(repo, 'feature')).toBe(tip);
  expect(current(repo)).toBe('main');
  expect(read(repo, 'a.txt')).toBe('a\n');
});

test('a diverged update offers to switch to the branch', async ({ page }) => {
  const { repo, pushFeature } = withFeature();
  git(repo, 'switch', '-q', 'feature');
  commitFile(repo, 'local.txt', 'local\n');
  const local = head(repo);
  git(repo, 'switch', '-q', 'main');
  pushFeature('remote.txt', 'remote\n');
  await open(page, repo);

  await openMenu(page);
  await more(page, 'feature');
  await page.getByTestId('branch-menu-update-button-feature').click();

  const dialog = page.getByTestId('update-diverged-dialog');
  await expect(dialog).toContainText('feature has 1 commit that origin/feature does not');
  await expect(dialog).toContainText('origin/feature has 1 commit that feature does not');
  await expect(page.getByTestId('branch-menu')).toHaveCount(0);
  expect(head(repo, 'feature')).toBe(local);

  await press(page, 'update-diverged-dialog-confirm');
  await expect(page.getByTestId('branch-name')).toHaveText('feature');
  expect(current(repo)).toBe('feature');
});

test('a diverged branch in another worktree names it and offers no switch', async ({ page }) => {
  const { repo, pushFeature } = withFeature();
  const tree = temporaryFolder();
  git(repo, 'worktree', 'add', '-q', tree, 'feature');
  commitFile(tree, 'local.txt', 'local\n');
  const local = head(repo, 'feature');
  pushFeature('remote.txt', 'remote\n');
  await open(page, repo);

  await openMenu(page);
  await more(page, 'feature');
  await page.getByTestId('branch-menu-update-button-feature').click();

  const dialog = page.getByTestId('update-diverged-dialog');
  await expect(dialog).toContainText(tree);
  await expect(dialog).not.toContainText('Switch to feature');
  await press(page, 'update-diverged-dialog-confirm');
  expect(head(repo, 'feature')).toBe(local);
});

test('an update blocked by changes in another worktree names it', async ({ page }) => {
  const { repo, pushFeature } = withFeature();
  const tree = temporaryFolder();
  git(repo, 'worktree', 'add', '-q', tree, 'feature');
  write(tree, 'a.txt', 'mine\n');
  const before = head(repo, 'feature');
  pushFeature('remote.txt', 'remote\n');
  await open(page, repo);

  await openMenu(page);
  await more(page, 'feature');
  await page.getByTestId('branch-menu-update-button-feature').click();

  const dialog = page.getByTestId('update-blocked-dialog');
  await expect(dialog).toContainText(tree);
  await expect(dialog).toContainText('which has changes');
  expect(head(repo, 'feature')).toBe(before);
});

test('Update is disabled while an operation is stopped', async ({ page }) => {
  const { repo } = withFeature();
  git(repo, 'branch', 'side');
  write(repo, 'a.txt', 'main\n');
  git(repo, 'commit', '-qam', 'main');
  git(repo, 'switch', '-q', 'side');
  commitFile(repo, 'a.txt', 'side\n');
  git(repo, 'switch', '-q', 'main');
  git(repo, 'merge', 'side');
  await open(page, repo);

  await openMenu(page);
  await expect(page.getByTestId('branch-menu')).toContainText('Finish or abort the merge first.');
  await more(page, 'feature');
  await expect(page.getByTestId('branch-menu-update-button-feature')).toBeDisabled();
});

test('a running update names its branch and can be cancelled', async ({ page }) => {
  test.skip(process.platform === 'win32', 'needs a shell script');
  const { repo, pushFeature } = withFeature();
  const before = head(repo, 'feature');
  pushFeature('remote.txt', 'remote\n');
  write(repo, '.git/slow-upload-pack', '#!/bin/sh\nsleep 60\nexec git-upload-pack "$@"\n', 0o755);
  git(repo, 'config', 'remote.origin.uploadpack', join(repo, '.git', 'slow-upload-pack'));
  await open(page, repo);

  await openMenu(page);
  await more(page, 'feature');
  await page.getByTestId('branch-menu-update-button-feature').click();

  await expect(page.getByTestId('job-spinner')).toHaveText('Updating feature…');
  await page.getByTestId('job-cancel-button').click();
  await expect(page.getByTestId('job-spinner')).toHaveCount(0);
  expect(head(repo, 'feature')).toBe(before);
});
