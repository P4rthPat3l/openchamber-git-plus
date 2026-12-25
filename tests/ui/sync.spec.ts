import type { Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, repository, setAuthor, temporaryFolder, write } from '../service/harness.ts';
import { commitFile, commitMenu, expect, head, headerMenu, open, press, pull, test, withRemote, writeCommitMessage } from './fixtures.ts';

const message = (page: Page) => page.getByTestId('commit-message');
const commitAndPush = (page: Page) => commitMenu(page, 'commit-menu-push-button');
const subject = (repo: string, ref = 'HEAD') => git(repo, 'log', '-1', '--format=%s', ref).trim();
const upstream = (repo: string) => git(repo, 'rev-parse', '--abbrev-ref', '@{upstream}').trim();
/** A remote whose sign-in always fails, without a network. */
function refuseSignIn(repo: string) {
  git(repo, 'config', 'core.sshCommand', 'echo "git@host: Permission denied (publickey)." >&2; exit 255;');
  git(repo, 'remote', 'set-url', 'origin', 'git@example.invalid:me/project.git');
}

test('publishes a new branch to the only remote, then pushes to it', async ({ page }) => {
  const { repo, remote } = withRemote();
  git(repo, 'switch', '-qc', 'feature');
  commitFile(repo, 'b.txt', 'b\n');
  await open(page, repo);

  await page.getByTestId('sync-publish-button').click();
  // Level with its new upstream, the branch can only be fetched.
  await expect(page.getByTestId('sync-fetch-button')).toBeVisible();
  expect(upstream(repo)).toBe('origin/feature');
  expect(head(remote, 'feature')).toBe(head(repo));

  commitFile(repo, 'c.txt', 'c\n');
  await expect(page.getByTestId('sync-push-button')).toHaveText('1');
  await page.getByTestId('sync-push-button').click();
  await expect.poll(() => head(remote, 'feature')).toBe(head(repo));
});

test('Commit and push can skip the commit hooks', async ({ page }) => {
  const { repo, remote } = withRemote();
  git(repo, 'config', 'core.hooksPath', join(repo, '.git', 'hooks'));
  write(repo, '.git/hooks/pre-commit', '#!/bin/sh\nexit 1\n', 0o755);
  write(repo, 'a.txt', 'changed\n');
  git(repo, 'add', 'a.txt');
  await open(page, repo);
  await message(page).fill('unchecked');
  await page.getByRole('checkbox', { name: 'Skip hooks' }).check();
  await commitAndPush(page);
  await expect.poll(() => subject(remote, 'main')).toBe('unchecked');
});

test('asks which remote to publish to when there are several, and for one when there is none', async ({ page }) => {
  const { repo, remote } = withRemote();
  const second = temporaryFolder();
  git(second, 'init', '-q', '--bare');
  git(repo, 'remote', 'add', 'backup', second);
  git(repo, 'switch', '-qc', 'feature');
  await open(page, repo);
  await page.getByTestId('sync-publish-button').click();
  await page.getByTestId('publish-dialog-field-remote').selectOption('origin');
  await press(page, 'publish-dialog-confirm');
  await expect.poll(() => git(remote, 'branch', '--list', 'feature')).toContain('feature');
  expect(git(second, 'branch', '--list')).toBe('');

  const lonely = repository({ 'a.txt': 'a\n' });
  await open(page, lonely);
  await page.getByTestId('sync-publish-button').click();
  await page.getByTestId('remote-dialog-field-url').fill(second);
  await press(page, 'remote-dialog-confirm');
  await expect.poll(() => git(second, 'branch', '--list', 'main')).toContain('main');
  expect(upstream(lonely)).toBe('origin/main');
});

test('fetches all remotes, shows the incoming count and pulls', async ({ page }) => {
  const { repo, pushFromOther } = withRemote();
  const oid = pushFromOther('b.txt', 'b\n');
  await open(page, repo);
  await expect(page.getByTestId('sync-fetch-button')).toBeVisible();
  await expect(page.getByTestId('sync-pull-button')).toHaveCount(0);

  await headerMenu(page, 'Fetch all remotes');
  await expect(page.getByTestId('sync-pull-button')).toHaveText('1');
  await page.getByTestId('sync-pull-button').click();

  await expect.poll(() => head(repo)).toBe(oid);
  await expect(page.getByTestId('sync-pull-button')).toHaveCount(0);
});

test('pulls with rebase from the menu', async ({ page }) => {
  const { repo, pushFromOther } = withRemote();
  const oid = pushFromOther('b.txt', 'b\n');
  commitFile(repo, 'c.txt', 'c\n');
  await open(page, repo);

  await headerMenu(page, 'Pull with rebase');

  await expect.poll(() => head(repo, 'HEAD^')).toBe(oid);
});

test('asks before pushing to an upstream with another name', async ({ page }) => {
  const { repo, remote } = withRemote();
  const before = head(remote, 'main');
  git(repo, 'switch', '-qc', 'feature', '--track', 'origin/main');
  commitFile(repo, 'b.txt', 'b\n');
  await open(page, repo);

  await page.getByTestId('sync-push-button').click();
  await expect(page.getByTestId('other-name-dialog')).toContainText('feature tracks origin/main.');
  await press(page, 'other-name-dialog-other');
  await expect.poll(() => git(remote, 'branch', '--list', 'feature')).toContain('feature');
  expect(head(remote, 'main')).toBe(before);

  git(repo, 'branch', '-q', '--set-upstream-to=origin/main');
  commitFile(repo, 'c.txt', 'c\n');
  await expect(page.getByTestId('sync-push-button')).toHaveText('2');
  await page.getByTestId('sync-push-button').click();
  await expect(page.getByTestId('other-name-dialog-confirm')).toHaveText('Push to main');
  await press(page, 'other-name-dialog-confirm');
  await expect.poll(() => head(remote, 'main')).toBe(head(repo));
});

test('pushes to a chosen remote and branch', async ({ page }) => {
  const { repo, remote } = withRemote();
  await open(page, repo);

  await headerMenu(page, 'Push to…');
  await page.getByTestId('push-to-dialog-field-target').fill('review/one');
  await press(page, 'push-to-dialog-confirm');

  await expect.poll(() => git(remote, 'branch', '--list', 'review/one')).toContain('review/one');
});

test('a rejected push offers to pull and push', async ({ page }) => {
  const { repo, remote, pushFromOther } = withRemote();
  const theirs = pushFromOther('b.txt', 'b\n');
  commitFile(repo, 'c.txt', 'c\n');
  await open(page, repo);

  await page.getByTestId('sync-push-button').click();
  await expect(page.getByTestId('rejected-dialog')).toContainText('origin/main has commits that you do not have.');
  await press(page, 'rejected-dialog-confirm');

  await expect.poll(() => head(remote, 'main') === head(repo) && head(repo, 'HEAD^2') === theirs).toBe(true);
  expect(git(repo, 'branch', '--contains', theirs)).toContain('main');
});

test('a force push lists what it replaces first', async ({ page }) => {
  const { repo, remote, pushFromOther } = withRemote();
  const theirs = pushFromOther('b.txt', 'b\n');
  commitFile(repo, 'c.txt', 'c\n');
  await open(page, repo);

  await page.getByTestId('sync-push-button').click();
  await press(page, 'rejected-dialog-other');
  await expect(page.getByTestId('force-dialog')).toContainText('This removes 1 commit from origin/main.');
  await expect(page.getByTestId('dialog-commits')).toContainText('change b.txt');
  expect(head(remote, 'main')).toBe(theirs);
  await press(page, 'force-dialog-confirm');

  await expect.poll(() => head(remote, 'main')).toBe(head(repo));
});

test('a force push replaces nothing when the remote moved after the list was read', async ({ page }) => {
  const { repo, remote, pushFromOther } = withRemote();
  pushFromOther('b.txt', 'b\n');
  commitFile(repo, 'c.txt', 'c\n');
  await open(page, repo);
  await page.getByTestId('sync-push-button').click();
  await press(page, 'rejected-dialog-other');
  await expect(page.getByTestId('force-dialog')).toBeVisible();
  const moved = pushFromOther('d.txt', 'd\n');

  await press(page, 'force-dialog-confirm');

  await expect(page.getByTestId('moved-dialog')).toContainText('Nothing was replaced.');
  expect(head(remote, 'main')).toBe(moved);
  await press(page, 'moved-dialog-confirm');
  await expect(page.getByTestId('force-dialog')).toContainText('This removes 2 commits');
});

test('a failed sign-in offers the command to run', async ({ page }) => {
  const { repo } = withRemote();
  refuseSignIn(repo);
  await open(page, repo);

  await pull(page);

  await expect(page.getByTestId('auth-dialog')).toContainText('Signing in to the remote failed.');
  // The command to run is in view, and only what Git said waits to be opened.
  await expect(page.getByTestId('dialog-command')).toBeVisible();
  await expect(page.getByTestId('dialog-command')).toHaveText(`git -C ${repo} pull`);
  await expect(page.getByTestId('dialog-output')).toBeHidden();
  await press(page, 'auth-dialog-confirm');
  expect(await page.evaluate(() => window.harness.clipboard)).toEqual([`git -C ${repo} pull`]);
});

test('commit and push takes one press', async ({ page }) => {
  const { repo, remote } = withRemote();
  write(repo, 'a.txt', 'changed\n');
  git(repo, 'add', 'a.txt');
  await open(page, repo);
  await message(page).fill('one press');

  await commitAndPush(page);

  await expect.poll(() => subject(remote, 'main')).toBe('one press');
  await expect(message(page)).toHaveValue('');
});

test('commit and push keeps the commit when the push fails, and offers the same ways on', async ({ page }) => {
  const { repo, remote, pushFromOther } = withRemote();
  const theirs = pushFromOther('b.txt', 'b\n');
  write(repo, 'a.txt', 'changed\n');
  await open(page, repo);
  await writeCommitMessage(page, 'kept');

  await commitAndPush(page);
  await press(page, 'stage-commit-dialog-confirm');

  await expect(page.getByTestId('rejected-dialog')).toBeVisible();
  expect(subject(repo)).toBe('kept');
  expect(head(remote, 'main')).toBe(theirs);
  await press(page, 'rejected-dialog-cancel');
  await expect(message(page)).toHaveValue('');
});

test('commit and push settles an upstream with another name before committing', async ({ page }) => {
  const { repo, remote } = withRemote();
  git(repo, 'switch', '-qc', 'feature', '--track', 'origin/main');
  write(repo, 'a.txt', 'changed\n');
  git(repo, 'add', 'a.txt');
  await open(page, repo);
  await message(page).fill('to feature');

  await commitAndPush(page);
  await expect(page.getByTestId('other-name-dialog')).toBeVisible();
  expect(subject(repo)).toBe('base');
  await press(page, 'other-name-dialog-other');

  await expect.poll(() => git(remote, 'log', '--all', '--format=%s')).toContain('to feature');
  expect(upstream(repo)).toBe('origin/feature');
});

test('a running push shows its name and can be cancelled, also after reopening', async ({ page }) => {
  const { repo, remote } = withRemote();
  const before = head(remote, 'main');
  write(repo, '.git/hooks/pre-push', '#!/bin/sh\nsleep 20\n', 0o755);
  commitFile(repo, 'c.txt', 'c\n');
  write(repo, 'a.txt', 'changed\n');
  await open(page, repo);
  const list = page.getByTestId('changes-list');
  await expect(list).toBeVisible();
  const top = (await list.boundingBox())?.y;
  await page.getByTestId('sync-push-button').click();
  await expect(page.getByTestId('job-bar')).toContainText('Pushing…');
  await expect(page.getByTestId('sync-push-button')).toHaveCount(0);
  // The job stands in the header, so the list stays where it was.
  expect((await list.boundingBox())?.y).toBe(top);

  await page.reload();
  await expect(page.getByTestId('job-bar')).toContainText('Pushing…');
  await page.getByTestId('job-cancel-button').click();

  await expect(page.getByTestId('job-bar')).toHaveCount(0);
  expect(head(remote, 'main')).toBe(before);
});

test('opens the repository on the web', async ({ page }) => {
  const { repo } = withRemote();
  git(repo, 'remote', 'set-url', 'origin', 'https://example.com/me/project.git');
  await open(page, repo);

  await headerMenu(page, 'Open repository on web');

  await expect.poll(() => page.evaluate(() => window.harness.opened)).toEqual(['https://example.com/me/project']);
});

test('asks before pulling while an agent is at work', async ({ page }) => {
  const { repo, pushFromOther } = withRemote();
  const before = head(repo);
  const oid = pushFromOther('b.txt', 'b\n');
  await open(page, repo, '&agent=running');
  await expect(page.getByTestId('agent-banner')).toBeVisible();

  await pull(page);
  await expect(page.getByTestId('agent-dialog')).toContainText('An agent is working');
  expect(head(repo)).toBe(before);
  await press(page, 'agent-dialog-confirm');

  await expect.poll(() => head(repo)).toBe(oid);
});

/** A plain folder holding `web` and `api`, each with a remote and one commit to push. */
function folderOfRepositories() {
  const folder = temporaryFolder();
  const make = (name: string) => {
    const remote = temporaryFolder();
    git(remote, 'init', '-q', '--bare');
    git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    const repo = join(folder, name);
    mkdirSync(repo);
    git(repo, 'init', '-q');
    git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    setAuthor(repo);
    commitFile(repo, 'app.txt', `${name}\n`, 'base');
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'push', '-q', '-u', 'origin', 'main');
    commitFile(repo, 'app.txt', `${name} two\n`, 'two');
    write(repo, 'app.txt', `${name} three\n`);
    return { repo, remote };
  };
  return { folder, web: make('web'), api: make('api') };
}

test('with several repositories, a repository row acts on that one only', async ({ page }) => {
  const { folder, web, api } = folderOfRepositories();
  await open(page, folder);

  await expect(page.getByTestId('changes-repo-sync-unstaged-api')).toHaveAccessibleName('1 commit ahead of origin/main');
  await page.getByTestId('changes-repo-toggle-unstaged-api').click({ button: 'right' });
  await page.getByTestId('repo-menu-push-button').click();

  await expect.poll(() => subject(api.remote, 'main')).toBe('two');
  expect(subject(web.remote, 'main')).toBe('base');
  expect(readFileSync(join(web.repo, 'app.txt'), 'utf8')).toBe('web three\n');
});

test('with several repositories, an unpublished branch shows Publish and publishes only that one', async ({ page }) => {
  const folder = temporaryFolder();
  const make = (name: string) => {
    const remote = temporaryFolder();
    git(remote, 'init', '-q', '--bare');
    const repo = join(folder, name);
    mkdirSync(repo);
    git(repo, 'init', '-q');
    git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/feature');
    setAuthor(repo);
    commitFile(repo, 'app.txt', `${name}\n`, 'base');
    git(repo, 'remote', 'add', 'origin', remote);
    write(repo, 'app.txt', `${name} changed\n`);
    return { repo, remote };
  };
  const web = make('web');
  const api = make('api');
  await open(page, folder);

  const publish = page.getByTestId('changes-repo-publish-button-unstaged-api');
  await expect(publish).toHaveAccessibleName('Publish api');
  await expect(page.getByTestId('changes-repo-publish-button-unstaged-web')).toBeVisible();

  await publish.click();
  await expect.poll(() => git(api.remote, 'branch', '--list', 'feature')).toContain('feature');
  expect(git(web.remote, 'branch', '--list', 'feature')).toBe('');
});

test('two rejected pushes can both be answered', async ({ page }) => {
  const { folder, web, api } = folderOfRepositories();
  for (const { repo, remote } of [web, api]) {
    const other = temporaryFolder();
    git(other, 'clone', '-q', remote, '.');
    setAuthor(other);
    commitFile(other, 'theirs.txt', 'theirs\n', 'theirs');
    git(other, 'push', '-q', 'origin', 'HEAD:main');
    git(repo, 'config', 'pull.rebase', 'false');
    git(repo, 'add', '-A');
  }
  await open(page, folder);
  await message(page).fill('both');
  await commitAndPush(page);

  await press(page, 'rejected-dialog-confirm');
  await press(page, 'rejected-dialog-confirm');

  for (const { remote } of [web, api]) await expect.poll(() => git(remote, 'log', '--format=%s', 'main')).toContain('both');
});

test('a force push sends the commit it was asked about, whatever is checked out since', async ({ page }) => {
  const { repo, remote, pushFromOther } = withRemote();
  pushFromOther('b.txt', 'b\n');
  commitFile(repo, 'c.txt', 'c\n');
  const mine = head(repo);
  await open(page, repo);
  await page.getByTestId('sync-push-button').click();
  await press(page, 'rejected-dialog-other');
  await expect(page.getByTestId('force-dialog')).toContainText('removes 1 commit');

  git(repo, 'switch', '-qc', 'side');
  commitFile(repo, 'side.txt', 's\n');
  await press(page, 'force-dialog-confirm');

  await expect.poll(() => head(remote, 'main')).toBe(mine);
});

test('a commit that ends after another folder was opened leaves the message there alone', async ({ page }) => {
  const { repo } = withRemote();
  write(repo, 'a.txt', 'changed\n');
  git(repo, 'add', '-A');
  write(repo, '.git/hooks/pre-commit', '#!/bin/sh\ntouch .git/started\nwhile [ ! -e .git/go ]; do sleep 0.05; done\n', 0o755);
  const second = withRemote().repo;
  await open(page, repo);
  await message(page).fill('slow');
  await page.getByTestId('commit-button').click();
  await expect.poll(() => existsSync(join(repo, '.git/started'))).toBe(true);

  await page.evaluate((folder) => window.harness.setDirectory(folder), second);
  await writeCommitMessage(page, 'unfinished');
  write(repo, '.git/go', '');
  await expect.poll(() => subject(repo)).toBe('slow');

  // The first folder's draft goes once its commit is known.
  await expect.poll(() => page.evaluate(() => [...window.harness.stored].filter(([key]) => key.startsWith('draft.')).map(([, text]) => text).sort())).toEqual(['', 'unfinished']);
  await expect(message(page)).toHaveValue('unfinished');
});

test('a branch that is ahead and behind shows both counts', async ({ page }) => {
  const { repo, pushFromOther } = withRemote();
  pushFromOther('b.txt', 'b\n');
  git(repo, 'fetch', '-q');
  commitFile(repo, 'c.txt', 'c\n');
  await open(page, repo);

  await expect(page.getByTestId('sync-pull-button')).toHaveAccessibleName('Pull 1 commit');
  await expect(page.getByTestId('sync-push-button')).toHaveAccessibleName('Push 1 commit');
  await expect(page.getByTestId('sync-fetch-button')).toHaveCount(0);
});

test('with several repositories, one total in the header opens a push for each', async ({ page }) => {
  const { folder, web, api } = folderOfRepositories();
  await open(page, folder);
  const total = page.getByTestId('folder-sync-button');
  await expect(total).toHaveAccessibleName('2 commits to push');

  await total.click();
  await expect(page.getByTestId('folder-sync-push-button-web')).toContainText('Push web');
  await page.getByTestId('folder-sync-push-button-api').click();

  await expect.poll(() => subject(api.remote, 'main')).toBe('two');
  expect(subject(web.remote, 'main')).toBe('base');
  await expect(total).toHaveAccessibleName('1 commit to push');
});
