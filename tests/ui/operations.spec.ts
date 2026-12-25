import type { Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, repository, setAuthor, temporaryFolder, write } from '../service/harness.ts';
import { commitFile, expect, head, open, press, test, writeCommitMessage } from './fixtures.ts';

const read = (repo: string, path: string) => readFileSync(join(repo, path), 'utf8');
const isNarrow = (page: Page) => (page.viewportSize()?.width ?? 0) < 600;
const subjects = (repo: string) => git(repo, 'log', '--format=%s').trim().split('\n');
const banner = (page: Page) => page.getByTestId('operation-banner');
const message = (page: Page) => page.getByTestId('commit-message');
const text = (...changed: [number, string][]) => {
  const lines = Array.from({ length: 80 }, (_, index) => `const line${index + 1} = ${index + 1};`);
  for (const [number, line] of changed) lines[number - 1] = line;
  return `${lines.join('\n')}\n`;
};

/** `main` and `side` changed the same lines of one file, `side` deleted another, and each has a clean change. */
function forked(repo = repository()): string {
  setAuthor(repo);
  write(repo, 'old.ts', 'old\n');
  write(repo, 'src/merge.ts', text());
  commitFile(repo, 'a.txt', 'a\n', 'base');
  git(repo, 'switch', '-qc', 'side');
  git(repo, 'rm', '-q', 'old.ts');
  write(repo, 'side.txt', 's\n');
  commitFile(repo, 'src/merge.ts', text([5, '// side one'], [60, '// side two'], [30, '// only side']), 'on side');
  git(repo, 'switch', '-q', 'main');
  write(repo, 'old.ts', 'changed\n');
  commitFile(repo, 'src/merge.ts', text([5, '// main one'], [60, '// main two'], [40, '// only main']), 'on main');
  return repo;
}
/** The branch menu's actions for one branch. */
async function act(page: Page, branch: string, action: 'merge' | 'rebase') {
  await page.getByTestId('branch-menu-button').click();
  await page.getByTestId(`branch-menu-more-button-${branch}`).click();
  await page.getByTestId(`branch-menu-${action}-button-${branch}`).click();
}
const openFile = (page: Page, path: string) => page.getByTestId(`changes-file-row-conflicted-${path}`).click();

test('merges a branch, resolves each file, and commits the merge', async ({ page }) => {
  const repo = forked();
  await open(page, repo);
  await writeCommitMessage(page, 'my own draft');
  await act(page, 'side', 'merge');
  await expect(page.getByTestId('merge-dialog')).toContainText('1 commit will be merged.');
  await press(page, 'merge-dialog-confirm');

  await expect(banner(page)).toContainText('Merging side');
  await expect(page.getByTestId('changes-group-toggle-conflicted')).toContainText('2');
  await expect(page.locator('dialog')).toHaveCount(0);
  await expect(message(page)).toHaveValue("Merge branch 'side'");
  await expect(page.getByTestId('commit-button')).toBeDisabled();
  await expect(page.getByTestId('changes-file-row-conflicted-src/merge.ts')).toContainText('both modified · 2 conflicts');
  await expect(page.getByTestId('changes-file-row-conflicted-old.ts')).toContainText('deleted in side');
  if (!isNarrow(page)) {
    const overview = page.getByTestId('conflict-overview');
    await expect(overview).toContainText('2 files need your decision');
    await expect(overview).toContainText('A file that both sides added, or a binary one, takes one whole version.');
    await press(page, 'conflict-overview-current-button-old.ts');
    await expect(overview).toContainText('1 of 2 resolved so far.');
    await press(page, 'conflict-overview-view-button-src/merge.ts');
  } else {
    await openFile(page, 'old.ts');
    await expect(page.getByTestId('conflict-one-sided')).toContainText('side deleted old.ts, and main changed it.');
    await press(page, 'conflict-current-button');
    await openFile(page, 'src/merge.ts');
  }

  await expect(page.getByTestId('conflict-count')).toHaveText('2 conflicts');
  await expect(page.getByTestId('conflict-view')).toContainText('// main one');
  await expect(page.getByTestId('conflict-view')).toContainText('Current · main');
  await expect(page.getByTestId('conflict-view')).toContainText('Incoming · side');
  await page.getByTestId('diff-next-change-button').click();
  await expect(page.getByTestId('diff-change-count')).toHaveText('2/2');
  await expect(page.getByText('// main two')).toBeInViewport();
  await expect(page.getByTestId('conflict-apply-button')).toBeDisabled();
  await expect(page.getByTestId('conflict-mark-button')).toHaveCount(0);
  await press(page, 'conflict-incoming-button');

  await expect(banner(page)).toContainText('Commit to finish the merge.');
  expect(read(repo, 'src/merge.ts')).toBe(text([5, '// side one'], [60, '// side two'], [30, '// only side'], [40, '// only main']));
  await message(page).fill('Merge side by hand');
  await page.getByTestId('commit-button').click();

  await expect(banner(page)).toHaveCount(0);
  expect(subjects(repo)[0]).toBe('Merge side by hand');
  expect(head(repo, 'HEAD^2')).toBe(head(repo, 'side'));
  // What was typed before the merge is still there.
  await expect(message(page)).toHaveValue('my own draft');
});

test('a file edited outside follows, asks before a side replaces it, and is marked as resolved', async ({ page }) => {
  const repo = forked();
  git(repo, 'merge', 'side');
  await open(page, repo);
  await openFile(page, 'src/merge.ts');
  await expect(page.getByTestId('conflict-count')).toHaveText('2 conflicts');

  write(repo, 'src/merge.ts', 'both sides\n');
  await expect(page.getByTestId('conflict-view')).toContainText('both sides');
  await expect(page.getByTestId('conflict-count')).toHaveCount(0);
  await press(page, 'conflict-current-button');
  await expect(page.getByTestId('overwrite-edits-dialog')).toContainText('Overwrite your edits to merge.ts?');
  await press(page, 'overwrite-edits-dialog-cancel');
  await page.getByTestId('conflict-mark-button').click();

  await expect(page.getByTestId('changes-file-row-staged-src/merge.ts')).toBeAttached();
  expect(git(repo, 'show', ':src/merge.ts')).toBe('both sides\n');
});

test('takes a side from the list', async ({ page }) => {
  const repo = forked();
  git(repo, 'merge', 'side');
  await open(page, repo);

  await page.getByTestId('changes-file-row-conflicted-old.ts').hover();
  await page.getByTestId('changes-file-incoming-button-old.ts').click();
  await expect(page.getByTestId('changes-file-row-staged-old.ts')).toBeAttached();
  await page.getByTestId('changes-file-row-conflicted-src/merge.ts').click({ button: 'right' });
  await page.getByTestId('context-menu-current-button').click();

  await expect(banner(page)).toContainText('Commit to finish the merge.');
  expect(git(repo, 'status', '--porcelain').trimEnd().split('\n')).toEqual(['D  old.ts', 'A  side.txt', 'M  src/merge.ts']);
});

test('a rebase stops at each commit, keeps an edited message, and can be aborted', async ({ page }) => {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  git(repo, 'switch', '-qc', 'topic');
  commitFile(repo, 'a.txt', 'one\n', 'first');
  commitFile(repo, 'a.txt', 'two\n', 'second');
  const before = head(repo);
  git(repo, 'update-ref', 'refs/remotes/origin/topic', 'HEAD~1');
  git(repo, 'switch', '-q', 'main');
  commitFile(repo, 'a.txt', 'main\n', 'on main');
  git(repo, 'switch', '-q', 'topic');
  await open(page, repo);
  await act(page, 'main', 'rebase');
  await expect(page.getByTestId('rebase-dialog')).toContainText('2 commits are replayed. 1 commit is already pushed');
  await expect(page.getByTestId('rebase-dialog-field-autostash')).toHaveCount(0);
  await press(page, 'rebase-dialog-confirm');

  await expect(banner(page)).toContainText('Rebasing topic onto main · 1 of 2');
  await expect(banner(page)).toContainText('first');
  await expect(message(page)).toHaveValue('first');
  await message(page).fill('#1 first');
  write(repo, 'a.txt', 'one on main\n');
  await openFile(page, 'a.txt');
  await page.getByTestId('conflict-mark-button').click();
  await expect(page.getByTestId('commit-button')).toHaveText('Continue rebase');
  await page.getByTestId('commit-button').click();

  await expect(banner(page)).toContainText('2 of 2');
  // The next commit brings its own message.
  await expect(message(page)).toHaveValue('second');
  await expect(page.getByTestId('commit-error')).toHaveCount(0);
  expect(subjects(repo)[0]).toBe('#1 first');
  await page.getByTestId('operation-abort-button').click();
  await press(page, 'abort-dialog-confirm');

  await expect(banner(page)).toHaveCount(0);
  await expect(page.getByTestId('branch-name')).toHaveText('topic');
  expect(head(repo)).toBe(before);
});

test('a rebase restores uncommitted work, and says when there is nothing to do', async ({ page }) => {
  const repo = repository({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
  setAuthor(repo);
  git(repo, 'branch', 'side');
  commitFile(repo, 'c.txt', 'c\n', 'on main');
  await open(page, repo);
  await act(page, 'side', 'merge');
  await expect.poll(() => page.evaluate(() => window.harness.toasts)).toEqual(['main already has every commit of side.']);

  git(repo, 'switch', '-q', 'side');
  commitFile(repo, 'd.txt', 'd\n', 'on side');
  git(repo, 'switch', '-q', 'main');
  write(repo, 'b.txt', 'uncommitted\n');
  await expect(page.getByTestId('changes-file-row-unstaged-b.txt')).toBeVisible();
  await act(page, 'side', 'rebase');
  await expect(page.getByTestId('rebase-dialog-field-autostash')).toBeChecked();
  await press(page, 'rebase-dialog-confirm');

  await expect.poll(() => subjects(repo)).toEqual(['on main', 'on side', 'base']);
  await expect.poll(() => git(repo, 'status', '--porcelain').trimEnd()).toBe(' M b.txt');
});

test('asks the open chat or a new session to resolve', async ({ page }) => {
  const repo = forked();
  git(repo, 'merge', 'side');
  await open(page, repo);
  await openFile(page, 'src/merge.ts');
  const send = async (session: string) => {
    await page.getByTestId('conflict-ask-button').click();
    await page.getByTestId('ask-agent-dialog-field-session').selectOption(session);
    await press(page, 'ask-agent-dialog-confirm');
  };

  await send('Current chat');
  await expect.poll(() => page.evaluate(() => window.harness.sent.length)).toBe(1);
  const [sent] = await page.evaluate(() => window.harness.sent);
  expect(sent?.send).toBe(true);
  for (const part of [repo, 'Merging side into main', 'current side is main', 'incoming side is side', '- src/merge.ts', '- old.ts']) expect(sent?.text).toContain(part);

  await page.evaluate(() => void (window.harness.promptFailure = 'NO_SESSION'));
  await send('Current chat');
  await expect.poll(() => page.evaluate(() => window.harness.toasts)).toEqual(['Could not ask the agent: no chat is open. Choose New session instead.']);

  let prompt = '';
  await page.route('**/service/session', (route) => {
    prompt = route.request().postDataJSON().prompt;
    return route.fulfill({ json: { status: 200, body: JSON.stringify({ sessionId: 'ses_1' }) } });
  });
  await send('New session');
  await expect.poll(() => page.evaluate(() => window.harness.sessions)).toEqual(['ses_1']);
  expect(prompt).toBe(sent?.text ?? '');
});

test('a hook that stops the commit can be handed to the agent', async ({ page }) => {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  git(repo, 'config', 'core.hooksPath', join(repo, '.git', 'hooks'));
  write(repo, '.git/hooks/pre-commit', '#!/bin/sh\necho lint failed in a.txt\nexit 1\n', 0o755);
  write(repo, 'a.txt', 'A\n');
  git(repo, 'add', 'a.txt');
  await open(page, repo);
  await message(page).fill('change');
  await page.getByTestId('commit-button').click();

  await page.getByTestId('commit-error-ask-button').click();
  await press(page, 'ask-agent-dialog-confirm');

  await expect.poll(() => page.evaluate(() => window.harness.sent[0]?.text)).toContain('lint failed in a.txt');
});

test('a file renamed two ways is kept under one name', async ({ page }) => {
  const repo = repository({ 'panel.ts': text() });
  setAuthor(repo);
  git(repo, 'switch', '-qc', 'side');
  git(repo, 'mv', 'panel.ts', 'rail.ts');
  git(repo, 'commit', '-qm', 'rail');
  git(repo, 'switch', '-q', 'main');
  git(repo, 'mv', 'panel.ts', 'sidebar.ts');
  git(repo, 'commit', '-qm', 'sidebar');
  git(repo, 'merge', 'side');
  await open(page, repo);

  await openFile(page, 'rail.ts');
  await expect(page.getByTestId('conflict-renamed')).toContainText('panel.ts became sidebar.ts in main and rail.ts in side.');
  await press(page, 'conflict-current-button');

  await expect(banner(page)).toContainText('Commit to finish the merge.');
  expect(git(repo, 'ls-files').trim()).toBe('sidebar.ts');
});

test('with several repositories, one that is stopped is left out of the commit and finished from its banner', async ({ page }) => {
  const folder = temporaryFolder();
  const [api, web] = ['api', 'web'].map((name) => {
    const repo = join(folder, name);
    mkdirSync(repo);
    git(repo, 'init', '-q');
    git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    return forked(repo);
  });
  if (!api || !web) throw new Error('two repositories were expected');
  git(api, 'merge', 'side');
  write(web, 'a.txt', 'staged\n');
  git(web, 'add', 'a.txt');
  await open(page, folder);
  for (const path of ['src/merge.ts', 'old.ts']) {
    await page.getByTestId(`changes-file-row-conflicted-api/${path}`).hover();
    await page.getByTestId(`changes-file-current-button-api/${path}`).click();
    await expect(page.getByTestId(`changes-file-row-conflicted-api/${path}`)).toHaveCount(0);
  }
  await expect(page.getByTestId('commit-hint')).toContainText('1 file in 1 repository. api is stopped part way and is left out.');

  await message(page).fill('only web');
  await page.getByTestId('commit-button').click();
  await expect.poll(() => subjects(web)[0]).toBe('only web');
  expect(subjects(api)[0]).toBe('on main');
  await page.getByTestId('operation-continue-button-api').click();

  await expect(page.getByTestId('operation-banner-api')).toHaveCount(0);
  expect(subjects(api)[0]).toBe("Merge branch 'side'");
});

for (const [width, height] of [[320, 700], [626, 700], [1280, 500]] as const) {
  test(`a conflict fits a ${width} by ${height} px frame`, async ({ page, viewport }) => {
    test.skip((viewport?.width ?? 0) < 600, 'the size is set here, so one project is enough');
    await page.setViewportSize({ width, height });
    const repo = forked();
    git(repo, 'merge', 'side');
    await open(page, repo);
    const inside = (testId: string) => expect(page.getByTestId(testId)).toBeInViewport({ ratio: 1 });
    await inside('operation-abort-button');
    const [first, second] = [await page.getByTestId('changes-file-row-conflicted-old.ts').boundingBox(), page.getByTestId('changes-file-row-conflicted-src/merge.ts')];
    await inside('changes-file-row-conflicted-src/merge.ts');
    // Each row has room for its two lines.
    const note = await page.getByText('deleted in side').first().boundingBox();
    expect((note?.y ?? 0) + (note?.height ?? 0)).toBeLessThanOrEqual((first?.y ?? 0) + (first?.height ?? 0));
    expect((await second.boundingBox())?.y).toBeGreaterThanOrEqual((first?.y ?? 0) + (first?.height ?? 0));
    const side = await page.getByTestId('commit-box').boundingBox();
    const finish = await page.getByTestId('commit-button').boundingBox();
    expect((finish?.x ?? 0) + (finish?.width ?? 0)).toBeLessThanOrEqual((side?.x ?? 0) + (side?.width ?? 0));
    await openFile(page, 'src/merge.ts');
    await expect(page.getByTestId('conflict-view')).toBeVisible();
    for (const id of ['conflict-current-button', 'conflict-incoming-button', 'conflict-ask-button', 'conflict-apply-button', 'diff-next-change-button']) await inside(id);
    expect((await page.getByTestId('conflict-view').boundingBox())?.height).toBeGreaterThan(150);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });
}

test('a rebase that was killed before it began offers Abort and no Continue, and brings the work back', async ({ page }) => {
  test.skip(process.platform === 'win32', 'needs a shell hook');
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  git(repo, 'switch', '-qc', 'side');
  commitFile(repo, 's.txt', 's\n');
  git(repo, 'switch', '-q', 'main');
  commitFile(repo, 'm.txt', 'm\n');
  write(repo, 'a.txt', 'mine\n');
  write(repo, '.git/hooks/pre-rebase', '#!/bin/sh\nkill -9 $PPID\n', 0o755);
  expect(() => git(repo, 'rebase', '--merge', '--autostash', 'side')).toThrow();

  await open(page, repo);

  await expect(page.getByTestId('operation-banner')).toContainText('Git was stopped before the rebase began.');
  await expect(page.getByTestId('commit-button')).toHaveText('Commit');
  await page.getByTestId('operation-abort-button').click();
  await expect(page.getByTestId('operation-banner')).toHaveCount(0);
  expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('mine\n');
});

test('a low dock keeps both answers of a stopped operation in view', async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 600, 'the size is set here, so one project is enough');
  await page.setViewportSize({ width: 626, height: 160 });
  const repo = forked();
  expect(() => git(repo, 'rebase', 'side')).toThrow();
  await open(page, repo);

  for (const id of ['operation-skip-button', 'operation-abort-button']) await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 });
});
