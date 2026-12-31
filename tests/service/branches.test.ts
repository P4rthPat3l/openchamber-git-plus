import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BranchesAnswer, BranchRequest, ErrorCode } from '../../src/contract.ts';
import { git, removeTemporaryFolders, repository, setAuthor, startService, temporaryFolder, write, type Service } from './harness.ts';

let service: Service;
beforeAll(async () => {
  service = await startService();
});
afterAll(() => {
  service.stop();
  removeTemporaryFolders();
});

const OK = { status: 200, body: { ok: true } };
const failed = (code: ErrorCode, output?: string) => ({ status: 400, body: { error: { code, ...(output === undefined ? {} : { output }) } } });
type Change = BranchRequest extends infer Each ? (Each extends BranchRequest ? Omit<Each, 'repo'> : never) : never;
const branch = (repo: string, change: Change) => service.post<{ ok?: boolean }>('/branch', { repo, ...change });
const current = (repo: string) => git(repo, 'branch', '--show-current').trim();
const read = (repo: string, path: string) => readFileSync(join(repo, path), 'utf8');

/** `main` and `side`, whose `a.txt` differ. `side` also adds `new.txt`. */
function twoBranches(): string {
  const repo = repository({ 'a.txt': 'main\n' });
  setAuthor(repo);
  git(repo, 'switch', '-qc', 'side');
  write(repo, 'a.txt', 'side\n');
  write(repo, 'new.txt', 'side\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'side');
  git(repo, 'switch', '-q', 'main');
  return repo;
}

test('a branch made from a remote branch does not track it', async () => {
  const repo = twoBranches();
  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', 'origin', 'main', 'side');
  git(repo, 'config', 'branch.autoSetupMerge', 'always');

  expect(await branch(repo, { action: 'create', name: 'feature/x', from: 'origin/main' })).toEqual(OK);

  expect(current(repo)).toBe('feature/x');
  expect((await service.repoState(repo)).upstream).toBeNull();
});

test('a branch made from another is logged under that name, not under its commit', async () => {
  const repo = twoBranches();

  expect(await branch(repo, { action: 'create', name: 'feature/x', from: 'side' })).toEqual(OK);

  expect(git(repo, 'log', '-g', '--format=%gs', 'feature/x').trim()).toBe('branch: Created from refs/heads/side');
});

test('lists local and remote branches, and switches to a remote one with tracking', async () => {
  const repo = twoBranches();
  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  git(repo, 'remote', 'add', 'team/origin', remote);
  git(repo, 'push', '-q', '-u', 'team/origin', 'main', 'side');
  git(repo, 'branch', '-qD', 'side');
  git(repo, 'branch', 'local-track', 'main');
  git(repo, 'config', 'branch.local-track.remote', '.');
  git(repo, 'config', 'branch.local-track.merge', 'refs/heads/main');

  const { body } = await service.post<BranchesAnswer>('/branches', { repo });
  expect(body.local.find(({ name }) => name === 'main')).toMatchObject({
    upstream: { remote: 'team/origin', branch: 'main' },
    worktree: repo,
  });
  expect(body.local.find(({ name }) => name === 'local-track')?.upstream).toBeUndefined();
  expect(body.remote.map(({ name, remote: of }) => `${of} ${name}`).sort()).toEqual(['team/origin main', 'team/origin side']);

  expect(await branch(repo, { action: 'switch', name: 'side', remote: 'team/origin' })).toEqual(OK);
  expect((await service.repoState(repo)).upstream).toMatchObject({ remote: 'team/origin', branch: 'side' });
});

test('lists how far each local branch is from its upstream', async () => {
  const repo = repository({ 'a.txt': 'base\n' });
  setAuthor(repo);
  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', '-u', 'origin', 'main');

  git(repo, 'switch', '-qc', 'ahead');
  git(repo, 'push', '-q', '-u', 'origin', 'ahead');
  write(repo, 'ahead.txt', 'ahead\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'ahead');
  git(repo, 'switch', '-q', 'main');

  git(repo, 'switch', '-qc', 'behind');
  git(repo, 'push', '-q', '-u', 'origin', 'behind');
  git(repo, 'switch', '-q', 'main');

  git(repo, 'switch', '-qc', 'diverged');
  git(repo, 'push', '-q', '-u', 'origin', 'diverged');
  write(repo, 'local.txt', 'local\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'local');
  git(repo, 'switch', '-q', 'main');

  const other = temporaryFolder();
  git(other, 'clone', '-q', '-b', 'behind', remote, '.');
  setAuthor(other);
  write(other, 'behind.txt', 'behind\n');
  git(other, 'add', '-A');
  git(other, 'commit', '-qm', 'behind remote');
  git(other, 'push', '-q', 'origin', 'behind');
  git(other, 'switch', '-qc', 'diverged', 'origin/diverged');
  write(other, 'remote.txt', 'remote\n');
  git(other, 'add', '-A');
  git(other, 'commit', '-qm', 'diverged remote');
  git(other, 'push', '-q', 'origin', 'diverged');
  git(repo, 'fetch', '-q', 'origin');

  git(repo, 'branch', 'local-track', 'main');
  git(repo, 'config', 'branch.local-track.remote', '.');
  git(repo, 'config', 'branch.local-track.merge', 'refs/heads/main');

  const { body } = await service.post<BranchesAnswer>('/branches', { repo });
  const local = (name: string) => body.local.find((branch) => branch.name === name);
  expect(local('main')?.upstream).toEqual({ remote: 'origin', branch: 'main', ahead: 0, behind: 0 });
  expect(local('ahead')?.upstream).toEqual({ remote: 'origin', branch: 'ahead', ahead: 1, behind: 0 });
  expect(local('behind')?.upstream).toEqual({ remote: 'origin', branch: 'behind', ahead: 0, behind: 1 });
  expect(local('diverged')?.upstream).toEqual({ remote: 'origin', branch: 'diverged', ahead: 1, behind: 1 });
  expect(local('local-track')?.upstream).toBeUndefined();
});

test('a switch that would overwrite work names the files, and stash and switch keeps them', async () => {
  const repo = twoBranches();
  write(repo, 'a.txt', 'edited\n');
  write(repo, 'new.txt', 'mine\n');

  expect(await branch(repo, { action: 'switch', name: 'side' })).toMatchObject(failed('WOULD_OVERWRITE'));
  git(repo, 'checkout', '-q', 'a.txt');
  expect(await branch(repo, { action: 'switch', name: 'side' })).toMatchObject(failed('WOULD_OVERWRITE', 'new.txt'));
  expect(current(repo)).toBe('main');
  expect(read(repo, 'new.txt')).toBe('mine\n');

  expect(await branch(repo, { action: 'switch', name: 'side', stash: true })).toEqual(OK);
  expect(current(repo)).toBe('side');
  expect(git(repo, 'show', 'stash@{0}^3:new.txt')).toBe('mine\n');
});

test('stash and switch puts everything back when the branch cannot be checked out', async () => {
  const repo = twoBranches();
  git(repo, 'worktree', 'add', '-q', join(temporaryFolder(), 'tree'), 'side');
  write(repo, 'a.txt', 'staged\n');
  git(repo, 'add', 'a.txt');
  write(repo, 'mine.txt', 'mine\n');

  expect(await branch(repo, { action: 'switch', name: 'side', stash: true })).toMatchObject(failed('GIT_FAILED'));

  expect(git(repo, 'status', '--porcelain').trimEnd()).toBe('M  a.txt\n?? mine.txt');
  expect(git(repo, 'stash', 'list')).toBe('');
});

test.skipIf(process.platform === 'win32')('putting the work back after a failed switch keeps what a hook staged meanwhile', async () => {
  const repo = twoBranches();
  git(repo, 'config', 'core.hooksPath', join(repo, '.git', 'hooks'));
  write(repo, '.git/hooks/post-checkout', '#!/bin/sh\necho hooked > hooked.txt\ngit add hooked.txt\nexit 1\n', 0o755);
  write(repo, 'other.txt', 'staged\n');
  git(repo, 'add', 'other.txt');

  expect(await branch(repo, { action: 'switch', name: 'side', stash: true })).toMatchObject(failed('GIT_FAILED'));

  expect(git(repo, 'show', ':hooked.txt')).toBe('hooked\n');
  expect(read(repo, 'other.txt')).toBe('staged\n');
});

test('a switch keeps changes that are not in the way', async () => {
  const repo = twoBranches();
  write(repo, 'other.txt', 'mine\n');

  expect(await branch(repo, { action: 'switch', name: 'side' })).toEqual(OK);

  expect(read(repo, 'other.txt')).toBe('mine\n');
});

test('renames a branch', async () => {
  const repo = twoBranches();

  expect(await branch(repo, { action: 'rename', name: 'side', to: 'better' })).toEqual(OK);

  expect(git(repo, 'branch', '--format=%(refname:short)').trim().split('\n')).toEqual(['better', 'main']);
});

test('deleting a branch asks again only when its commits exist nowhere else', async () => {
  const repo = twoBranches();
  git(repo, 'branch', 'copy', 'side');

  expect(await branch(repo, { action: 'delete', name: 'copy' })).toEqual(OK);
  expect(await branch(repo, { action: 'delete', name: 'side' })).toMatchObject(failed('NOT_MERGED', '1'));
  expect(git(repo, 'branch', '--list', 'side')).not.toBe('');

  expect(await branch(repo, { action: 'delete', name: 'side', confirmed: true })).toEqual(OK);
  expect(git(repo, 'branch', '--list', 'side')).toBe('');
});

test('the current branch cannot be deleted', async () => {
  const repo = twoBranches();

  expect(await branch(repo, { action: 'delete', name: 'main', confirmed: true })).toMatchObject(failed('GIT_FAILED'));

  expect(current(repo)).toBe('main');
});

test('names that are not branch names are refused', async () => {
  const repo = twoBranches();

  for (const name of ['-', '--detach', 'a..b', 'with space', 'HEAD']) {
    expect(await branch(repo, { action: 'switch', name })).toMatchObject(failed('BAD_REQUEST'));
  }
  expect(await branch(repo, { action: 'create', name: 'x', from: '--orphan' })).toMatchObject(failed('BAD_REQUEST'));
  expect(existsSync(join(repo, '.git/refs/heads/x'))).toBe(false);
});

test('switching is refused while a merge is open', async () => {
  const repo = twoBranches();
  write(repo, 'a.txt', 'again\n');
  git(repo, 'commit', '-qam', 'again');
  git(repo, 'merge', 'side');

  expect(await branch(repo, { action: 'switch', name: 'side', stash: true })).toMatchObject(failed('BUSY'));
});
