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
  return { repo, remote, pushFromOther };
}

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
