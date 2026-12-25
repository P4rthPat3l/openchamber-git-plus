import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ErrorCode, Job, SyncRequest, WebAnswer } from '../../src/contract.ts';
import { git, removeTemporaryFolders, repository, setAuthor, startService, temporaryFolder, write, type Service } from './harness.ts';

let service: Service;
beforeAll(async () => {
  service = await startService();
});
afterAll(() => {
  service.stop();
  removeTemporaryFolders();
});

const posix = test.skipIf(process.platform === 'win32');
const failed = (code: ErrorCode) => ({ status: 400, body: { error: { code } } });
type Action = SyncRequest extends infer Each ? (Each extends SyncRequest ? Omit<Each, 'repo' | 'jobId'> : never) : never;

const start = (repo: string, action: Action) =>
  service.post<Job>('/sync', { repo, jobId: crypto.randomUUID(), ...action });
const onMain = { branch: 'main', remote: 'origin', target: 'main' };
async function sync(repo: string, action: Action): Promise<Job> {
  const { status, body } = await start(repo, action);
  if (status !== 200) throw new Error(JSON.stringify(body));
  return service.finishedJob(repo);
}

const head = (repo: string, ref = 'HEAD') => git(repo, 'rev-parse', ref).trim();
function commit(repo: string, path: string, content: string): string {
  write(repo, path, content);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', `change ${path}`);
  return head(repo);
}

/** A repository on `main` that follows a bare remote, and a second clone of that remote. */
function withRemote() {
  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  const other = temporaryFolder();
  git(other, 'clone', '-q', remote, '.');
  const pushFromOther = (path: string, content: string) => {
    const oid = commit(other, path, content);
    git(other, 'push', '-q', 'origin', 'main');
    return oid;
  };
  return { repo, remote, other, pushFromOther };
}

/** A repository on `main` and a `feature` branch tracking `origin/feature`, with a clone that can push to it. */
function withFeature() {
  const base = withRemote();
  const { repo, other, pushFromOther } = base;
  git(repo, 'branch', 'feature');
  git(repo, 'push', '-q', '-u', 'origin', 'feature');
  const pushFeature = (path: string, content: string) => {
    git(other, 'fetch', '-q', 'origin');
    if (git(other, 'branch', '--list', 'feature').trim()) git(other, 'switch', '-q', 'feature');
    else git(other, 'switch', '-qc', 'feature', '--track', 'origin/feature');
    const oid = commit(other, path, content);
    git(other, 'push', '-q', 'origin', 'feature');
    git(other, 'switch', '-q', 'main');
    return oid;
  };
  return { ...base, pushFeature, pushMain: pushFromOther };
}

const update = (repo: string, branch: string, remote = 'origin', upstream = branch) =>
  sync(repo, { action: 'update', branch, remote, upstream });

test('publishes a new branch, then pushes to it', async () => {
  const { repo, remote } = withRemote();
  git(repo, 'switch', '-qc', 'feature');
  commit(repo, 'b.txt', 'b\n');

  expect(await sync(repo, { action: 'publish', branch: 'feature', remote: 'origin' })).toMatchObject({ kind: 'publish', status: 'done' });
  expect((await service.repoState(repo)).upstream).toEqual({ remote: 'origin', branch: 'feature', ahead: 0, behind: 0 });

  const oid = commit(repo, 'c.txt', 'c\n');
  expect(await sync(repo, { action: 'push', branch: 'feature', remote: 'origin', target: 'feature' })).toMatchObject({ status: 'done' });
  expect(head(remote, 'feature')).toBe(oid);
});

test('a push to a branch with another name waits for a confirmation', async () => {
  const { repo, remote } = withRemote();
  const before = head(remote, 'main');
  git(repo, 'switch', '-qc', 'feature');
  const oid = commit(repo, 'b.txt', 'b\n');

  expect(await start(repo, { action: 'push', branch: 'feature', remote: 'origin', target: 'main' })).toMatchObject(failed('NEEDS_CONFIRM'));
  expect(head(remote, 'main')).toBe(before);

  await sync(repo, { action: 'push', branch: 'feature', remote: 'origin', target: 'main', confirmed: true });
  expect(head(remote, 'main')).toBe(oid);
});

test('fetch updates the incoming count and changes no file', async () => {
  const { repo, pushFromOther } = withRemote();
  pushFromOther('b.txt', 'b\n');

  expect(await sync(repo, { action: 'fetch' })).toMatchObject({ status: 'done' });

  expect((await service.repoState(repo)).upstream).toMatchObject({ ahead: 0, behind: 1 });
  expect(existsSync(join(repo, 'b.txt'))).toBe(false);
});

test('a diverged pull merges without pull settings, and follows pull.rebase', async () => {
  for (const [setting, parents] of [[null, 2], ['true', 1]] as const) {
    const { repo, pushFromOther } = withRemote();
    if (setting) git(repo, 'config', 'pull.rebase', setting);
    pushFromOther('b.txt', 'b\n');
    commit(repo, 'c.txt', 'c\n');

    expect(await sync(repo, { action: 'pull', branch: 'main' })).toMatchObject({ status: 'done' });

    expect(git(repo, 'show', '-s', '--format=%P').trim().split(' ')).toHaveLength(parents);
    expect(existsSync(join(repo, 'b.txt'))).toBe(true);
  }
});

test('pull with rebase puts local commits on top', async () => {
  const { repo, pushFromOther } = withRemote();
  const oid = pushFromOther('b.txt', 'b\n');
  commit(repo, 'c.txt', 'c\n');

  await sync(repo, { action: 'pull-rebase', branch: 'main' });

  expect(head(repo, 'HEAD^')).toBe(oid);
});

test('a rejected push names itself, and force push replaces exactly the commits that were shown', async () => {
  const { repo, remote, pushFromOther } = withRemote();
  const theirs = pushFromOther('b.txt', 'b\n');
  const mine = commit(repo, 'c.txt', 'c\n');
  const target = { remote: 'origin', target: 'main' };
  const onto = { ...target, oid: mine };

  expect(await sync(repo, { action: 'push', ...onMain })).toMatchObject({ status: 'failed', error: { code: 'REJECTED' } });

  const preview = await sync(repo, { action: 'preview', ...onMain });
  expect(preview.result).toMatchObject({ oid: mine, remoteOid: theirs, total: 1, commits: [{ oid: theirs, subject: 'change b.txt', author: 'Test' }] });

  // The remote moves after the user saw the list, and a fetch must not hide that.
  const later = pushFromOther('d.txt', 'd\n');
  await sync(repo, { action: 'fetch' });
  expect(await sync(repo, { action: 'force', ...onto, remoteOid: theirs })).toMatchObject({ status: 'failed', error: { code: 'REJECTED' } });
  expect(head(remote, 'main')).toBe(later);

  expect(await sync(repo, { action: 'force', ...onto, remoteOid: later })).toMatchObject({ status: 'done' });
  expect(head(remote, 'main')).toBe(mine);
});

test('a branch switch behind the panel changes nothing that is pushed, and stops a pull', async () => {
  const { repo, remote, pushFromOther } = withRemote();
  const mine = commit(repo, 'c.txt', 'c\n');
  git(repo, 'switch', '-qc', 'side');
  commit(repo, 'side.txt', 's\n');

  expect(await start(repo, { action: 'pull', branch: 'main' })).toMatchObject(failed('STALE'));
  expect(await sync(repo, { action: 'push', ...onMain })).toMatchObject({ status: 'done' });
  expect(head(remote, 'main')).toBe(mine);

  git(repo, 'push', '-qf', 'origin', 'main~1:main');
  const remoteOid = pushFromOther('b.txt', 'b\n');
  await sync(repo, { action: 'force', oid: mine, remote: 'origin', target: 'main', remoteOid });
  expect(head(remote, 'main')).toBe(mine);
});

posix('a refusal by a hook on the remote is not a rejected push', async () => {
  const { repo, remote } = withRemote();
  write(remote, 'hooks/pre-receive', '#!/bin/sh\necho "main is protected" >&2\nexit 1\n', 0o755);
  commit(repo, 'c.txt', 'c\n');

  const job = await sync(repo, { action: 'push', ...onMain });

  expect(job.error?.code).toBe('GIT_FAILED');
  expect(job.error?.output).toContain('main is protected');
});

posix('a failed sign-in is told apart', async () => {
  const { repo } = withRemote();
  git(repo, 'config', 'core.sshCommand', 'echo "git@host: Permission denied (publickey)." >&2; exit 255;');
  git(repo, 'remote', 'set-url', 'origin', 'git@example.invalid:me/project.git');

  expect(await sync(repo, { action: 'fetch' })).toMatchObject({ status: 'failed', error: { code: 'AUTH' } });
});

/** Starts a push that a hook holds up, and returns the process ID of the hook's own child. */
async function heldPush(running: Service) {
  const { repo, remote } = withRemote();
  git(repo, 'config', 'core.hooksPath', join(repo, '.git/hooks'));
  write(repo, '.git/hooks/pre-push', '#!/bin/sh\nsleep 60 &\necho $! > .git/pid.tmp\nmv .git/pid.tmp .git/pid\nwait\n', 0o755);
  commit(repo, 'c.txt', 'c\n');
  const { body: job } = await running.post<Job>('/sync', {
    repo,
    jobId: crypto.randomUUID(),
    action: 'push',
    branch: 'main',
    remote: 'origin',
    target: 'main',
  });
  const file = join(repo, '.git/pid');
  while (!existsSync(file)) await Bun.sleep(20);
  return { repo, remote, job, pid: Number(readFileSync(file, 'utf8')) };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

posix('cancelling a push stops its hook too', async () => {
  const { repo, remote, job, pid } = await heldPush(service);
  const before = head(remote, 'main');

  await service.post('/job/cancel', { repo, id: job.id });

  expect(await service.finishedJob(repo)).toMatchObject({ id: job.id, status: 'cancelled', isCancelled: true });
  while (isAlive(pid)) await Bun.sleep(20);
  expect(head(remote, 'main')).toBe(before);
});

posix('stopping the service stops a running push', async () => {
  const own = await startService();
  const { pid } = await heldPush(own);

  own.stop();

  while (isAlive(pid)) await Bun.sleep(20);
});

test('a conflicting pull is reported, blocks a push, and aborts back to the old commit', async () => {
  const { repo, pushFromOther } = withRemote();
  pushFromOther('a.txt', 'theirs\n');
  const mine = commit(repo, 'a.txt', 'mine\n');

  expect(await sync(repo, { action: 'pull', branch: 'main' })).toMatchObject({ status: 'failed' });
  expect(await service.repoState(repo)).toMatchObject({
    operation: { kind: 'merge', canAbort: true, canSkip: false },
    conflicted: [{ path: 'a.txt' }],
  });
  expect(await start(repo, { action: 'push', ...onMain })).toMatchObject(failed('BUSY'));

  await service.post('/operation', { repo, jobId: crypto.randomUUID(), action: 'abort' });
  expect(await service.finishedJob(repo)).toMatchObject({ kind: 'abort', status: 'done' });
  expect((await service.repoState(repo)).operation).toBeNull();
  expect(head(repo)).toBe(mine);
  expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('mine\n');
});

test('a stopped rebase can skip the commit in conflict', async () => {
  const { repo, pushFromOther } = withRemote();
  const theirs = pushFromOther('a.txt', 'theirs\n');
  commit(repo, 'a.txt', 'mine\n');
  await sync(repo, { action: 'pull-rebase', branch: 'main' });
  const { operation } = await service.repoState(repo);
  expect(operation).toMatchObject({ kind: 'rebase', canAbort: true, canSkip: true });

  await service.post('/operation', { repo, jobId: crypto.randomUUID(), action: 'skip', id: operation?.id });

  expect(await service.finishedJob(repo)).toMatchObject({ status: 'done' });
  expect(head(repo)).toBe(theirs);
});

test('a series of cherry-picks stays open between two of its commits', async () => {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  git(repo, 'switch', '-qc', 'side');
  const picks = [commit(repo, 'a.txt', 'one\n'), commit(repo, 'b.txt', 'b\n')];
  git(repo, 'switch', '-q', 'main');
  commit(repo, 'a.txt', 'main\n');
  expect(() => git(repo, 'cherry-pick', ...picks)).toThrow();
  write(repo, 'a.txt', 'resolved\n');
  git(repo, 'add', 'a.txt');
  git(repo, 'commit', '-qm', 'resolved');

  expect((await service.repoState(repo)).operation).toMatchObject({ kind: 'cherry-pick', canAbort: true, canSkip: false });

  await service.post('/operation', { repo, jobId: crypto.randomUUID(), action: 'abort' });
  expect(await service.finishedJob(repo)).toMatchObject({ status: 'done' });
  expect((await service.repoState(repo)).operation).toBeNull();
});

test('deletes a branch on the remote', async () => {
  const { repo, remote } = withRemote();
  git(repo, 'push', '-q', 'origin', 'main:old');

  const old = { action: 'delete-remote', remote: 'origin', target: 'old' } as const;
  const seen = head(repo);
  // Someone pushes to it after the user looked.
  const moved = commit(repo, 'b.txt', 'b\n');
  git(repo, 'push', '-q', 'origin', 'main:old');

  expect(await sync(repo, { ...old, remoteOid: seen })).toMatchObject({ status: 'failed', error: { code: 'REJECTED' } });
  expect(head(remote, 'old')).toBe(moved);

  expect(await sync(repo, { ...old, remoteOid: moved })).toMatchObject({ status: 'done' });
  expect(git(remote, 'branch', '--list', 'old')).toBe('');
});

test('a name that Git could read as an option is refused', async () => {
  const { repo } = withRemote();

  expect(await start(repo, { action: 'push', branch: 'main', remote: '--receive-pack=touch x', target: 'main' })).toMatchObject(failed('BAD_REQUEST'));
  expect(await start(repo, { action: 'push', branch: 'main', remote: 'origin', target: '--delete' })).toMatchObject(failed('BAD_REQUEST'));
});

test('updates another branch without switching or touching the current worktree', async () => {
  const { repo, pushFeature, pushMain } = withFeature();
  const onMain = head(repo);
  const originMain = head(repo, 'origin/main');
  write(repo, 'a.txt', 'staged\n');
  git(repo, 'add', 'a.txt');
  write(repo, 'a.txt', 'working\n');
  write(repo, 'notes.txt', 'mine\n');

  const featureTip = pushFeature('f.txt', 'feature\n');
  pushMain('m.txt', 'main\n');

  const job = await update(repo, 'feature');
  expect(job).toMatchObject({
    kind: 'update',
    branch: 'feature',
    status: 'done',
    update: { outcome: 'updated', behind: 1, ahead: 0 },
  });
  expect(head(repo, 'feature')).toBe(featureTip);
  expect(head(repo, 'origin/feature')).toBe(featureTip);
  // Only the branch that was asked for is fetched.
  expect(head(repo, 'origin/main')).toBe(originMain);
  expect(git(repo, 'branch', '--show-current').trim()).toBe('main');
  expect(head(repo, 'main')).toBe(onMain);
  expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('working\n');
  expect(git(repo, 'diff', '--cached', '--name-only').trim()).toBe('a.txt');
  expect(git(repo, 'status', '--porcelain')).toContain('?? notes.txt');
  expect(readFileSync(join(repo, 'notes.txt'), 'utf8')).toBe('mine\n');
});

test('reports a branch that is level or ahead without moving it', async () => {
  const { repo } = withFeature();
  expect(await update(repo, 'feature')).toMatchObject({
    status: 'done',
    update: { outcome: 'up-to-date', behind: 0, ahead: 0 },
  });

  const remoteTip = head(repo, 'origin/feature');
  git(repo, 'switch', '-q', 'feature');
  const local = commit(repo, 'local.txt', 'local\n');
  git(repo, 'switch', '-q', 'main');

  expect(await update(repo, 'feature')).toMatchObject({
    status: 'done',
    update: { outcome: 'up-to-date', behind: 0, ahead: 1 },
  });
  expect(head(repo, 'feature')).toBe(local);
  expect(head(repo, 'origin/feature')).toBe(remoteTip);
});

test('reports a diverged branch and leaves the local branch where it is', async () => {
  const { repo, pushFeature } = withFeature();
  git(repo, 'switch', '-q', 'feature');
  const local = commit(repo, 'local.txt', 'local\n');
  git(repo, 'switch', '-q', 'main');
  const remoteTip = pushFeature('remote.txt', 'remote\n');

  const job = await update(repo, 'feature');
  expect(job).toMatchObject({
    status: 'done',
    update: { outcome: 'diverged', behind: 1, ahead: 1 },
  });
  expect(head(repo, 'feature')).toBe(local);
  expect(head(repo, 'origin/feature')).toBe(remoteTip);
});

test('fast-forwards a clean branch in another worktree and leaves untracked files alone', async () => {
  const { repo, pushFeature } = withFeature();
  const tree = temporaryFolder();
  git(repo, 'worktree', 'add', '-q', tree, 'feature');
  write(tree, 'stray.txt', 'stray\n');
  const tip = pushFeature('f.txt', 'new\n');

  const job = await update(repo, 'feature');
  expect(job).toMatchObject({
    status: 'done',
    update: { outcome: 'updated', behind: 1, worktrees: [tree] },
  });
  expect(head(repo, 'feature')).toBe(tip);
  expect(readFileSync(join(tree, 'f.txt'), 'utf8')).toBe('new\n');
  expect(readFileSync(join(tree, 'stray.txt'), 'utf8')).toBe('stray\n');
  expect(git(repo, 'branch', '--show-current').trim()).toBe('main');
  expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('a\n');

  // An untracked file in the way makes Git refuse, and the branch does not move.
  const before = head(repo, 'feature');
  const blocking = pushFeature('stray.txt', 'theirs\n');
  const failed = await update(repo, 'feature');
  expect(failed).toMatchObject({ status: 'failed', error: { code: 'GIT_FAILED' } });
  expect(failed.error?.output).toContain('stray.txt');
  expect(head(repo, 'feature')).toBe(before);
  expect(head(repo, 'origin/feature')).toBe(blocking);
  expect(readFileSync(join(tree, 'stray.txt'), 'utf8')).toBe('stray\n');
});

test('refuses a dirty worktree holding the branch', async () => {
  const { repo, pushFeature } = withFeature();
  const tree = temporaryFolder();
  git(repo, 'worktree', 'add', '-q', tree, 'feature');
  write(tree, 'a.txt', 'mine\n');
  const before = head(repo, 'feature');
  pushFeature('remote.txt', 'remote\n');

  const dirty = await update(repo, 'feature');
  expect(dirty).toMatchObject({
    status: 'done',
    update: { outcome: 'blocked', blockedBy: 'changes', worktrees: [tree], behind: 1 },
  });
  expect(head(repo, 'feature')).toBe(before);
  expect(readFileSync(join(tree, 'a.txt'), 'utf8')).toBe('mine\n');
});

test('reports a stopped operation in another worktree before changes', async () => {
  const { repo, pushFeature } = withFeature();
  git(repo, 'switch', '-q', 'feature');
  commit(repo, 'a.txt', 'feature\n');
  git(repo, 'push', '-q', 'origin', 'feature');
  git(repo, 'switch', '-q', 'main');
  const tree = temporaryFolder();
  git(repo, 'worktree', 'add', '-q', tree, 'feature');

  git(repo, 'switch', '-qc', 'conflict', 'main');
  commit(repo, 'a.txt', 'conflict\n');
  git(repo, 'switch', '-q', 'main');
  git(tree, 'merge', 'conflict');
  pushFeature('remote.txt', 'remote\n');
  const before = head(repo, 'feature');

  const stopped = await update(repo, 'feature');
  expect(stopped).toMatchObject({
    status: 'done',
    update: { outcome: 'blocked', blockedBy: 'operation', worktrees: [tree], behind: 1 },
  });
  expect(head(repo, 'feature')).toBe(before);
});

test('refuses a branch checked out in more than one worktree', async () => {
  const { repo, pushFeature } = withFeature();
  const first = temporaryFolder();
  const second = temporaryFolder();
  git(repo, 'worktree', 'add', '-q', first, 'feature');
  git(repo, 'worktree', 'add', '-q', '--force', second, 'feature');
  const before = head(repo, 'feature');
  pushFeature('remote.txt', 'remote\n');

  const multiple = await update(repo, 'feature');
  expect(multiple).toMatchObject({
    status: 'done',
    update: { outcome: 'blocked', blockedBy: 'multiple' },
  });
  expect(multiple.update?.worktrees?.slice().sort()).toEqual([first, second].sort());
  expect(head(repo, 'feature')).toBe(before);
});

test('refuses stale update requests without changing anything', async () => {
  const { repo } = withFeature();
  const before = head(repo, 'feature');

  expect(await start(repo, { action: 'update', branch: 'main', remote: 'origin', upstream: 'main' })).toMatchObject(failed('STALE'));
  expect(await start(repo, { action: 'update', branch: 'feature', remote: 'origin', upstream: 'main' })).toMatchObject(failed('STALE'));
  expect(await start(repo, { action: 'update', branch: 'ghost', remote: 'origin', upstream: 'ghost' })).toMatchObject(failed('STALE'));

  git(repo, 'branch', '-D', 'feature');
  expect(await start(repo, { action: 'update', branch: 'feature', remote: 'origin', upstream: 'feature' })).toMatchObject(failed('STALE'));
  expect(head(repo, 'refs/remotes/origin/feature')).not.toBe('');
  expect(before).toBe(head(repo, 'main'));
});

test('a missing remote branch fails the fetch and keeps the local branch', async () => {
  const { repo } = withFeature();
  const local = head(repo, 'feature');
  git(repo, 'push', '-q', 'origin', '--delete', 'feature');

  const job = await update(repo, 'feature');
  expect(job).toMatchObject({ status: 'failed', error: { code: 'GIT_FAILED', message: 'git fetch failed' } });
  expect(job.error?.output).toContain('remote ref');
  expect(head(repo, 'feature')).toBe(local);
});

test('an update is refused while an operation is stopped', async () => {
  const { repo } = withFeature();
  git(repo, 'branch', 'side');
  write(repo, 'a.txt', 'main\n');
  git(repo, 'commit', '-qam', 'main');
  git(repo, 'switch', '-q', 'side');
  commit(repo, 'a.txt', 'side\n');
  git(repo, 'switch', '-q', 'main');
  git(repo, 'merge', 'side');

  expect(await start(repo, { action: 'update', branch: 'feature', remote: 'origin', upstream: 'feature' })).toMatchObject(failed('BUSY'));
});

test('adds a remote and finds the web page of each kind of address', async () => {
  const repo = repository({ 'a.txt': 'a\n' });
  const pages = {
    'https://user:token@example.com/me/project.git': 'https://example.com/me/project',
    'git@example.com:me/project.git': 'https://example.com/me/project',
    'ssh://git@ssh.example.com:443/me/project.git': 'https://example.com/me/project',
  };
  for (const [index, [url, page]] of Object.entries(pages).entries()) {
    const name = `remote-${index}`;
    expect(await service.post('/remote', { repo, name, url })).toMatchObject({ status: 200 });
    expect((await service.post<WebAnswer>('/web', { repo, remote: name })).body).toEqual({ url: page });
  }
  await service.post('/remote', { repo, name: 'local', url: temporaryFolder() });
  expect(await service.post('/web', { repo, remote: 'local' })).toMatchObject(failed('UNSUPPORTED'));
});
