import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { git, repository, setAuthor, temporaryFolder, write } from '../service/harness.ts';
import { commitMenu, expect, open, press, test, withRemote } from './fixtures.ts';

const read = (repo: string, path: string) => readFileSync(join(repo, path), 'utf8');
const current = (repo: string) => git(repo, 'branch', '--show-current').trim();
const subject = (repo: string, ref = 'HEAD') => git(repo, 'log', '-1', '--format=%s', ref).trim();
const hasBranch = (repo: string, name: string) => git(repo, 'branch', '--list', name).trim() !== '';
const toasts = (page: Page) => page.evaluate(() => window.harness.toasts);
const prompts = (page: Page) => page.evaluate(() => window.harness.prompts);
const stage = (repo: string, content = 'changed\n') => {
  write(repo, 'a.txt', content);
  git(repo, 'add', 'a.txt');
};
const hook = (repo: string, name: string, script: string) => write(repo, `.git/hooks/${name}`, `#!/bin/sh\n${script}\n`, 0o755);

/** A repository with no remote. */
function localRepository(): string {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  git(repo, 'config', 'commit.gpgsign', 'false');
  git(repo, 'config', 'core.hooksPath', join(repo, '.git', 'hooks'));
  return repo;
}

test('generates the message, commits on a new branch, pushes and returns to base', async ({ page }) => {
  const { repo, remote } = withRemote();
  const base = git(repo, 'rev-parse', 'main').trim();
  stage(repo);
  write(repo, 'untracked.txt', 'keep\n');
  await open(page, repo);
  await page.evaluate(() => (window.harness.generated = 'feat(oauth): add Google login\n\nWhy it changed.'));

  await commitMenu(page, 'commit-menu-new-branch-button');

  const toast = page.getByTestId('new-branch-toast');
  await expect(toast).toContainText('Committed on feat/oauth-add-google-login and pushed to origin. Back on main.');
  await expect(page.getByTestId('new-branch-open-pr-button')).toHaveCount(0);
  expect(current(repo)).toBe('main');
  expect(git(repo, 'rev-parse', 'main').trim()).toBe(base);
  const tip = git(repo, 'rev-parse', 'feat/oauth-add-google-login').trim();
  expect(git(remote, 'rev-parse', 'refs/heads/feat/oauth-add-google-login').trim()).toBe(tip);
  expect(subject(repo, 'feat/oauth-add-google-login')).toBe('feat(oauth): add Google login');
  expect(git(repo, 'log', '-1', '--format=%B', 'feat/oauth-add-google-login').trim()).toBe(
    'feat(oauth): add Google login\n\nWhy it changed.',
  );
  expect(git(repo, 'show', 'feat/oauth-add-google-login:a.txt')).toBe('changed\n');
  expect(read(repo, 'a.txt')).toBe('a\n');
  expect(read(repo, 'untracked.txt')).toBe('keep\n');
  expect(git(repo, 'diff', '--cached', '--name-only')).toBe('');
  expect(await prompts(page)).toHaveLength(1);

  const expand = page.getByTestId('commit-expand-button');
  if (await expand.isVisible()) await expand.click();
  await expect(page.getByTestId('commit-message')).toHaveValue('');
  await page.getByTestId('new-branch-dismiss-button').click();
  await expect(toast).toHaveCount(0);
});

test('opens the pull request link the remote printed', async ({ page }) => {
  const { repo, remote } = withRemote();
  write(
    remote,
    'hooks/post-receive',
    '#!/bin/sh\necho "Create a pull request for this branch by visiting:" >&2\necho "     https://github.com/example/repo/pull/new/fix/ui-link" >&2\n',
    0o755,
  );
  stage(repo);
  await open(page, repo);
  await page.evaluate(() => (window.harness.generated = 'fix(ui): link'));

  await commitMenu(page, 'commit-menu-new-branch-button');

  await expect(page.getByTestId('new-branch-toast')).toContainText('Committed on fix/ui-link and pushed to origin. Back on main.');
  const openPr = page.getByTestId('new-branch-open-pr-button');
  await expect(openPr).toBeVisible();
  await openPr.click();
  expect(await page.evaluate(() => window.harness.opened)).toEqual(['https://github.com/example/repo/pull/new/fix/ui-link']);
});

test('uses typed text as written and derives a work branch when it has no conventional prefix', async ({ page }) => {
  const { repo, remote } = withRemote();
  stage(repo);
  await open(page, repo);
  await page.getByTestId('commit-message').fill('Update the docs');

  await commitMenu(page, 'commit-menu-new-branch-button');

  await expect(page.getByTestId('new-branch-toast')).toContainText('Committed on work/update-the-docs and pushed to origin. Back on main.');
  expect(await prompts(page)).toEqual([]);
  expect(subject(repo, 'work/update-the-docs')).toBe('Update the docs');
  expect(git(remote, 'branch', '--list', 'work/update-the-docs')).toContain('work/update-the-docs');
});

test('shows the disabled reason for no staged file, Amend, detached HEAD and the first commit', async ({ page }) => {
  const { repo } = withRemote();
  await open(page, repo);
  await page.getByTestId('commit-expand-button').click();
  await page.getByTestId('commit-menu').click();
  const item = page.getByTestId('commit-menu-new-branch-button');
  await expect(item).toBeDisabled();
  await expect(item).toContainText('Nothing staged');
  await page.mouse.click(2, 2);
  await expect(item).toHaveCount(0);

  stage(repo);
  await expect(page.getByTestId('changes-file-row-staged-a.txt')).toBeVisible();
  await expect(page.getByTestId('commit-message')).toBeVisible();
  const amend = page.getByRole('checkbox', { name: 'Amend last commit' });
  await amend.click();
  await expect(amend).toBeChecked();
  await page.getByTestId('commit-menu').click();
  await expect(item).toBeDisabled();
  await expect(item).toContainText('Turn off Amend last commit');
  await page.mouse.click(2, 2);
  await expect(item).toHaveCount(0);
  await amend.click();
  await expect(amend).not.toBeChecked();

  git(repo, 'switch', '-q', '--detach');
  await expect(page.getByTestId('branch-name')).toContainText('detached at');
  await page.getByTestId('commit-menu').click();
  await expect(item).toBeDisabled();
  await expect(item).toContainText('Check out a branch first');
  await page.mouse.click(2, 2);
  await expect(item).toHaveCount(0);

  const unborn = repository();
  setAuthor(unborn);
  write(unborn, 'new.txt', 'new\n');
  git(unborn, 'add', 'new.txt');
  await open(page, unborn);
  await page.getByTestId('commit-menu').click();
  await expect(item).toBeDisabled();
  await expect(item).toContainText('Make the first commit first');
});

test('with several repositories the menu offers no new-branch action', async ({ page }) => {
  const folder = temporaryFolder();
  for (const name of ['web', 'api']) {
    const repo = join(folder, name);
    mkdirSync(repo);
    git(repo, 'init', '-q');
    setAuthor(repo);
    git(repo, 'config', 'commit.gpgsign', 'false');
    write(repo, 'a.txt', 'a\n');
    git(repo, 'add', 'a.txt');
    git(repo, 'commit', '-qm', 'base');
    write(repo, 'a.txt', 'changed\n');
    git(repo, 'add', 'a.txt');
  }
  await open(page, folder);
  await page.getByTestId('commit-menu').click();
  await expect(page.getByTestId('commit-menu-push-button')).toBeVisible();
  await expect(page.getByTestId('commit-menu-new-branch-button')).toHaveCount(0);
});

test('generation failure and an empty answer stop before any branch is made', async ({ page }) => {
  const { repo } = withRemote();
  stage(repo);
  await open(page, repo);
  await page.evaluate(() => (window.harness.generated = new Error('No Small Model is set')));

  await commitMenu(page, 'commit-menu-new-branch-button');

  await expect.poll(() => toasts(page)).toContain('Could not generate a message: No Small Model is set');
  expect(current(repo)).toBe('main');
  expect(hasBranch(repo, 'feat/generated-message')).toBe(false);
  expect(git(repo, 'diff', '--cached', '--name-only').trim()).toBe('a.txt');
  await expect(page.getByTestId('commit-message')).toHaveValue('');

  await page.evaluate(() => (window.harness.generated = ''));
  await commitMenu(page, 'commit-menu-new-branch-button');

  await expect.poll(() => toasts(page)).toContain('The model returned an empty message.');
  expect(current(repo)).toBe('main');
  expect(git(repo, 'branch', '--format=%(refname:short)').trim()).toBe('main');
  expect(git(repo, 'diff', '--cached', '--name-only').trim()).toBe('a.txt');
});

test('chooses a remote when several exist and none is tracked', async ({ page }) => {
  const { repo, remote } = withRemote();
  const backup = temporaryFolder();
  git(backup, 'init', '-q', '--bare');
  git(repo, 'remote', 'add', 'backup', backup);
  git(repo, 'switch', '-qc', 'local');
  stage(repo);
  await open(page, repo);
  await page.evaluate(() => (window.harness.generated = 'feat: chosen remote'));

  await commitMenu(page, 'commit-menu-new-branch-button');

  await expect(page.getByTestId('new-branch-remote-dialog')).toBeVisible();
  await page.getByTestId('new-branch-remote-dialog-field-remote').selectOption('backup');
  await press(page, 'new-branch-remote-dialog-confirm');
  await expect(page.getByTestId('new-branch-toast')).toContainText('Committed on feat/chosen-remote and pushed to backup. Back on local.');
  expect(current(repo)).toBe('local');
  expect(git(backup, 'branch', '--list', 'feat/chosen-remote')).toContain('feat/chosen-remote');
  expect(git(remote, 'branch', '--list', 'feat/chosen-remote')).toBe('');
});

test('offers Add remote first when the repository has no remote', async ({ page }) => {
  const repo = localRepository();
  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  stage(repo);
  await open(page, repo);
  await page.evaluate(() => (window.harness.generated = 'feat: added remote'));

  await commitMenu(page, 'commit-menu-new-branch-button');

  await expect(page.getByTestId('remote-dialog')).toBeVisible();
  await page.getByTestId('remote-dialog-field-url').fill(remote);
  await press(page, 'remote-dialog-confirm');
  await expect(page.getByTestId('new-branch-toast')).toContainText('Committed on feat/added-remote and pushed to origin. Back on main.');
  expect(git(remote, 'branch', '--list', 'feat/added-remote')).toContain('feat/added-remote');
});

test('an existing local branch stops the action and keeps the message and staged file', async ({ page }) => {
  const { repo } = withRemote();
  git(repo, 'branch', 'work/update-the-docs');
  stage(repo);
  await open(page, repo);
  await page.getByTestId('commit-message').fill('Update the docs');

  await commitMenu(page, 'commit-menu-new-branch-button');

  await expect.poll(() => toasts(page)).toContain('Branch work/update-the-docs already exists. Nothing was changed.');
  expect(current(repo)).toBe('main');
  expect(subject(repo)).toBe('base');
  expect(git(repo, 'diff', '--cached', '--name-only').trim()).toBe('a.txt');
  await expect(page.getByTestId('commit-message')).toHaveValue('Update the docs');
  expect(await prompts(page)).toEqual([]);
});

test('a failed hook shows its output and keeps the staged work, then Skip hooks commits', async ({ page }) => {
  const { repo, remote } = withRemote();
  stage(repo);
  hook(repo, 'pre-commit', 'echo "lint says no" >&2\nexit 1');
  await open(page, repo);
  await page.getByTestId('commit-message').fill('hook message');

  await commitMenu(page, 'commit-menu-new-branch-button');

  await expect(page.getByTestId('commit-error')).toContainText('lint says no');
  await expect(page.getByTestId('commit-error-ask-button')).toBeVisible();
  await expect(page.getByTestId('commit-error-copy-button')).toBeVisible();
  expect(current(repo)).toBe('main');
  expect(hasBranch(repo, 'work/hook-message')).toBe(false);
  expect(git(repo, 'diff', '--cached', '--name-only').trim()).toBe('a.txt');
  await expect(page.getByTestId('commit-message')).toHaveValue('hook message');

  await page.getByRole('checkbox', { name: 'Skip hooks' }).check();
  await commitMenu(page, 'commit-menu-new-branch-button');

  await expect(page.getByTestId('new-branch-toast')).toContainText('Committed on work/hook-message and pushed to origin. Back on main.');
  expect(subject(repo, 'work/hook-message')).toBe('hook message');
  expect(git(remote, 'branch', '--list', 'work/hook-message')).toContain('work/hook-message');
  const expand = page.getByTestId('commit-expand-button');
  if (await expand.isVisible()) await expand.click();
  await expect(page.getByRole('checkbox', { name: 'Skip hooks' })).not.toBeChecked();
});

test('a failed sign-in shows the push command, keeps the local commit and returns to base', async ({ page }) => {
  const { repo } = withRemote();
  git(repo, 'remote', 'set-url', 'origin', 'git@example.invalid:me/project.git');
  git(repo, 'config', 'core.sshCommand', 'echo "git@host: Permission denied (publickey)." >&2; exit 255;');
  stage(repo);
  await open(page, repo);
  await page.getByTestId('commit-message').fill('feat: auth');

  await commitMenu(page, 'commit-menu-new-branch-button');

  const dialog = page.getByTestId('new-branch-push-error-dialog');
  await expect(dialog).toContainText('Could not push feat/auth');
  await expect(dialog).toContainText('The commit is on feat/auth, but pushing to origin failed. You are back on main.');
  const command = `git -C ${repo} push -u origin feat/auth`;
  await expect(page.getByTestId('dialog-command')).toHaveText(command);
  await press(page, 'new-branch-push-error-dialog-confirm');
  expect(await page.evaluate(() => window.harness.clipboard)).toEqual([command]);
  expect(current(repo)).toBe('main');
  expect(subject(repo, 'feat/auth')).toBe('feat: auth');
  expect(git(repo, 'diff', '--cached', '--name-only')).toBe('');
  await expect(page.getByTestId('new-branch-push-error-dialog')).toHaveCount(0);
  const expand = page.getByTestId('commit-expand-button');
  if (await expand.isVisible()) await expand.click();
  await expect(page.getByTestId('commit-message')).toHaveValue('');
});

test('a rejected push shows its output and keeps the commit local', async ({ page }) => {
  const { repo, remote } = withRemote();
  git(repo, 'switch', '-qc', 'feat/taken');
  write(repo, 'a.txt', 'earlier\n');
  git(repo, 'add', 'a.txt');
  git(repo, 'commit', '-qm', 'earlier');
  git(repo, 'push', '-q', 'origin', 'feat/taken');
  const earlier = git(remote, 'rev-parse', 'refs/heads/feat/taken').trim();
  git(repo, 'switch', '-q', 'main');
  git(repo, 'branch', '-D', 'feat/taken');
  stage(repo, 'new\n');
  await open(page, repo);
  await page.getByTestId('commit-message').fill('feat: taken');

  await commitMenu(page, 'commit-menu-new-branch-button');

  const dialog = page.getByTestId('new-branch-push-error-dialog');
  await expect(dialog).toContainText('Could not push feat/taken');
  await expect(dialog).toContainText('The commit is on feat/taken, but pushing to origin failed. You are back on main.');
  await expect(dialog).toContainText('rejected');
  await expect(dialog.getByRole('button', { name: 'Force push' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Pull and push' })).toHaveCount(0);
  await press(page, 'new-branch-push-error-dialog-confirm');
  expect((await page.evaluate(() => window.harness.clipboard))[0]).toContain('rejected');
  expect(current(repo)).toBe('main');
  expect(git(repo, 'rev-parse', 'feat/taken').trim()).not.toBe(earlier);
  expect(git(remote, 'rev-parse', 'refs/heads/feat/taken').trim()).toBe(earlier);
});

test('a pushed commit that cannot return shows why and still opens its pull request', async ({ page }) => {
  const { repo, remote } = withRemote();
  write(
    remote,
    'hooks/post-receive',
    '#!/bin/sh\necho "Create a pull request for this branch by visiting:" >&2\necho "     https://github.com/example/repo/pull/new/feat/partial" >&2\n',
    0o755,
  );
  stage(repo);
  write(repo, 'a.txt', 'unstaged edit\n');
  await open(page, repo);
  await page.getByTestId('commit-message').fill('feat: partial');

  await commitMenu(page, 'commit-menu-new-branch-button');

  const dialog = page.getByTestId('new-branch-return-error-dialog');
  await expect(dialog).toContainText('Could not switch back to main');
  await expect(dialog).toContainText('The commit was pushed to origin. You are still on feat/partial.');
  await expect(dialog).toContainText('would be overwritten by checkout');
  expect(current(repo)).toBe('feat/partial');
  expect(subject(repo, 'feat/partial')).toBe('feat: partial');
  expect(git(remote, 'branch', '--list', 'feat/partial')).toContain('feat/partial');
  await press(page, 'new-branch-return-error-dialog-other');
  expect(await page.evaluate(() => window.harness.opened)).toEqual(['https://github.com/example/repo/pull/new/feat/partial']);
  await expect(dialog).toHaveCount(0);
});

test('cancelling during the push reports what remains and keeps the commit local', async ({ page }) => {
  const { repo, remote } = withRemote();
  stage(repo);
  hook(repo, 'pre-push', 'touch .git/pushing\nsleep 20');
  await open(page, repo);
  await page.getByTestId('commit-message').fill('feat: slow');

  await commitMenu(page, 'commit-menu-new-branch-button');
  await expect(page.getByTestId('commit-cancel-button')).toBeVisible();
  await expect.poll(() => existsSync(join(repo, '.git/pushing'))).toBe(true);
  await page.getByTestId('commit-cancel-button').click();

  const toast = page.getByTestId('new-branch-toast');
  await expect(toast).toContainText(
    'Cancelled. The push of feat/slow did not finish and may not have reached origin. Back on main.',
  );
  expect(current(repo)).toBe('main');
  expect(subject(repo, 'feat/slow')).toBe('feat: slow');
  expect(git(remote, 'branch', '--list', 'feat/slow')).toBe('');
  const expand = page.getByTestId('commit-expand-button');
  if (await expand.isVisible()) await expand.click();
  await expect(page.getByTestId('commit-message')).toHaveValue('');
});

test('cancelling during the commit removes the empty branch and keeps the staged file', async ({ page }) => {
  const { repo } = withRemote();
  stage(repo);
  hook(repo, 'pre-commit', 'touch .git/committing\nsleep 20');
  await open(page, repo);
  await page.getByTestId('commit-message').fill('feat: stop');

  await commitMenu(page, 'commit-menu-new-branch-button');
  await expect.poll(() => existsSync(join(repo, '.git/committing'))).toBe(true);
  await page.getByTestId('commit-cancel-button').click();

  await expect.poll(() => toasts(page)).toContain('Cancelled. The staged changes were left as they were.');
  expect(current(repo)).toBe('main');
  expect(hasBranch(repo, 'feat/stop')).toBe(false);
  expect(git(repo, 'diff', '--cached', '--name-only').trim()).toBe('a.txt');
  await expect(page.getByTestId('commit-message')).toHaveValue('feat: stop');
});


