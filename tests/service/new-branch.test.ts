import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ErrorCode, Job, NewBranchRequest } from '../../src/contract.ts';
import { git, removeTemporaryFolders, repository, setAuthor, startService, temporaryFolder, write, type Service } from './harness.ts';

let service: Service;
beforeAll(async () => {
  service = await startService();
});
afterAll(() => {
  service.stop();
  removeTemporaryFolders();
});

const head = (repo: string, ref = 'HEAD') => git(repo, 'rev-parse', ref).trim();
const subject = (repo: string, ref = 'HEAD') => git(repo, 'log', '-1', '--format=%s', ref).trim();
const message = (repo: string, ref = 'HEAD') => git(repo, 'log', '-1', '--format=%B', ref).trim();
const current = (repo: string) => git(repo, 'branch', '--show-current').trim();
const staged = (repo: string) => git(repo, 'diff', '--cached', '--name-only').trim();
const read = (repo: string, path: string) => readFileSync(join(repo, path), 'utf8');
const hasBranch = (repo: string, name: string) => git(repo, 'branch', '--list', name).trim() !== '';

function withRemote(): { repo: string; remote: string } {
  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  const repo = repository({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
  setAuthor(repo);
  git(repo, 'config', 'commit.gpgsign', 'false');
  git(repo, 'config', 'core.hooksPath', join(repo, '.git', 'hooks'));
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  return { repo, remote };
}

function request(repo: string, request: Partial<NewBranchRequest> = {}): NewBranchRequest {
  return {
    repo,
    jobId: crypto.randomUUID(),
    base: 'main',
    expectedHead: head(repo),
    branch: 'feat/demo',
    remote: 'origin',
    message: 'feat(app): demo\n\nWhy it changed.',
    noVerify: false,
    ...request,
  };
}

async function start(repo: string, overrides: Partial<NewBranchRequest> = {}) {
  const body = request(repo, overrides);
  return { body, answer: await service.post<Job>('/new-branch', body) };
}

async function run(repo: string, overrides: Partial<NewBranchRequest> = {}): Promise<Job> {
  const { answer } = await start(repo, overrides);
  if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
  return service.finishedJob(repo);
}

async function refused(repo: string, overrides: Partial<NewBranchRequest>, code: ErrorCode) {
  const { answer } = await start(repo, overrides);
  expect(answer).toMatchObject({ status: 400, body: { error: { code } } });
  return answer.body as unknown as { error: { code: ErrorCode; message: string } };
}

async function waitFor(check: () => boolean) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (check()) return;
    await Bun.sleep(25);
  }
  throw new Error('the expected state did not arrive');
}

function hook(repo: string, name: string, script: string): void {
  write(repo, `.git/hooks/${name}`, `#!/bin/sh\n${script}\n`, 0o755);
}

test('commits the staged files on a new branch, publishes it and returns to base', async () => {
  const { repo, remote } = withRemote();
  const base = head(repo);
  write(repo, 'a.txt', 'staged change\n');
  git(repo, 'add', 'a.txt');
  write(repo, 'b.txt', 'unstaged change\n');
  write(repo, 'new.txt', 'untracked\n');

  const job = await run(repo);

  expect(job).toMatchObject({ kind: 'new-branch', branch: 'feat/demo', status: 'done' });
  expect(job.newBranch).toEqual({ base: 'main', remote: 'origin', isPushed: true, isReturned: true });
  const tip = head(repo, 'feat/demo');
  expect(job.committed).toBe(tip);
  expect(head(repo, 'HEAD')).toBe(base);
  expect(current(repo)).toBe('main');
  expect(head(remote, 'refs/heads/feat/demo')).toBe(tip);
  expect(head(remote, 'refs/heads/main')).toBe(base);
  expect(subject(repo, 'feat/demo')).toBe('feat(app): demo');
  expect(message(repo, 'feat/demo')).toBe('feat(app): demo\n\nWhy it changed.');
  expect(git(repo, 'rev-parse', '--abbrev-ref', 'feat/demo@{upstream}').trim()).toBe('origin/feat/demo');
  expect(git(repo, 'show', 'feat/demo:a.txt')).toBe('staged change\n');
  expect(staged(repo)).toBe('');
  expect(read(repo, 'a.txt')).toBe('a\n');
  expect(read(repo, 'b.txt')).toBe('unstaged change\n');
  expect(read(repo, 'new.txt')).toBe('untracked\n');
  expect(job.newBranch?.pullRequestUrl).toBeUndefined();
});

test('keeps the pull or merge request link the remote printed', async () => {
  const { repo, remote } = withRemote();
  write(
    remote,
    'hooks/post-receive',
    '#!/bin/sh\necho "Create a pull request for this branch by visiting:" >&2\necho "     https://github.com/example/repo/pull/new/feat/link" >&2\n',
    0o755,
  );
  write(repo, 'a.txt', 'one\n');
  git(repo, 'add', 'a.txt');

  const pull = await run(repo, { branch: 'feat/link', message: 'feat: link' });
  expect(pull.status).toBe('done');
  expect(pull.newBranch?.pullRequestUrl).toBe('https://github.com/example/repo/pull/new/feat/link');

  write(
    remote,
    'hooks/post-receive',
    '#!/bin/sh\necho "To create a merge request for feat/mr, visit:" >&2\necho "https://gitlab.example.com/group/project/-/merge_requests/new?merge_request%5Bsource_branch%5D=feat/mr" >&2\n',
    0o755,
  );
  write(repo, 'a.txt', 'two\n');
  git(repo, 'add', 'a.txt');

  const merge = await run(repo, { branch: 'feat/mr', message: 'feat: mr' });
  expect(merge.status).toBe('done');
  expect(merge.newBranch?.pullRequestUrl).toBe(
    'https://gitlab.example.com/group/project/-/merge_requests/new?merge_request%5Bsource_branch%5D=feat/mr',
  );
});

test('a failed commit removes the empty branch and keeps the staged change for a retry without hooks', async () => {
  const { repo } = withRemote();
  write(repo, 'a.txt', 'changed\n');
  git(repo, 'add', 'a.txt');
  hook(repo, 'pre-commit', 'echo "lint says no" >&2\nexit 1');

  const failed = await run(repo, { branch: 'feat/hook', message: 'feat: hook' });

  expect(failed.status).toBe('failed');
  expect(failed.committed).toBeUndefined();
  expect(failed.newBranch).toBeUndefined();
  expect(failed.error?.message).toBe('nothing was committed');
  expect(failed.error?.output).toContain('lint says no');
  expect(current(repo)).toBe('main');
  expect(hasBranch(repo, 'feat/hook')).toBe(false);
  expect(staged(repo)).toBe('a.txt');
  expect(read(repo, 'a.txt')).toBe('changed\n');

  const retried = await run(repo, { branch: 'feat/hook', message: 'feat: hook', noVerify: true });
  expect(retried).toMatchObject({ status: 'done', committed: head(repo, 'feat/hook') });
  expect(read(repo, 'a.txt')).toBe('a\n');
});

test('refuses before anything changes when the branch exists, nothing is staged, the head moved or a merge is stopped', async () => {
  const { repo } = withRemote();
  write(repo, 'a.txt', 'staged\n');
  git(repo, 'add', 'a.txt');
  git(repo, 'branch', 'feat/exists');

  const branchExists = await refused(repo, { branch: 'feat/exists' }, 'BAD_REQUEST');
  expect(branchExists.error.message).toContain('feat/exists already exists');
  expect(current(repo)).toBe('main');
  expect(staged(repo)).toBe('a.txt');

  const moved = head(repo);
  git(repo, 'commit', '--allow-empty', '-qm', 'move');
  await refused(repo, { expectedHead: moved }, 'STALE');
  expect(hasBranch(repo, 'feat/demo')).toBe(false);

  git(repo, 'reset', '-q', '--hard', moved);
  git(repo, 'switch', '-qc', 'other');
  await refused(repo, {}, 'STALE');
  expect(hasBranch(repo, 'feat/demo')).toBe(false);
  git(repo, 'switch', '-q', 'main');

  expect(await refused(repo, { branch: 'bad name' }, 'BAD_REQUEST')).toMatchObject({ error: { code: 'BAD_REQUEST' } });
  expect(await refused(repo, { remote: 'missing' }, 'BAD_REQUEST')).toMatchObject({ error: { code: 'BAD_REQUEST' } });

  const clean = withRemote().repo;
  const nothing = await refused(clean, { branch: 'feat/empty' }, 'BAD_REQUEST');
  expect(nothing.error.message).toContain('nothing staged');
  expect(hasBranch(clean, 'feat/empty')).toBe(false);

  const conflict = repository({ 'a.txt': 'base\n' });
  setAuthor(conflict);
  git(conflict, 'config', 'commit.gpgsign', 'false');
  git(conflict, 'switch', '-qc', 'side');
  write(conflict, 'a.txt', 'side\n');
  git(conflict, 'add', '-A');
  git(conflict, 'commit', '-qm', 'side');
  git(conflict, 'switch', '-q', 'main');
  write(conflict, 'a.txt', 'main\n');
  git(conflict, 'add', '-A');
  git(conflict, 'commit', '-qm', 'main');
  git(conflict, 'merge', 'side');
  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  git(conflict, 'remote', 'add', 'origin', remote);
  await refused(conflict, { branch: 'feat/merge' }, 'BUSY');
  expect(hasBranch(conflict, 'feat/merge')).toBe(false);
});

test('keeps the commit on the new branch when the push is rejected or sign-in fails', async () => {
  for (const kind of ['rejected', 'auth'] as const) {
    const { repo, remote } = withRemote();
    if (kind === 'rejected') {
      git(repo, 'switch', '-qc', 'feat/demo');
      write(repo, 'a.txt', 'earlier\n');
      git(repo, 'add', '-A');
      git(repo, 'commit', '-qm', 'earlier');
      git(repo, 'push', '-q', 'origin', 'feat/demo');
      const earlier = head(remote, 'refs/heads/feat/demo');
      git(repo, 'switch', '-q', 'main');
      git(repo, 'branch', '-D', 'feat/demo');
      write(repo, 'a.txt', 'new\n');
      git(repo, 'add', 'a.txt');

      const job = await run(repo, { message: 'feat: new' });

      expect(job).toMatchObject({ status: 'failed', error: { code: 'GIT_FAILED' } });
      expect(job.committed).toBe(head(repo, 'feat/demo'));
      expect(job.newBranch).toMatchObject({ base: 'main', remote: 'origin', isPushed: false, isReturned: true });
      expect(current(repo)).toBe('main');
      expect(staged(repo)).toBe('');
      expect(head(remote, 'refs/heads/feat/demo')).toBe(earlier);
    } else {
      git(repo, 'remote', 'set-url', 'origin', 'git@example.invalid:me/project.git');
      git(repo, 'config', 'core.sshCommand', 'echo "git@host: Permission denied (publickey)." >&2; exit 255;');
      write(repo, 'a.txt', 'new\n');
      git(repo, 'add', 'a.txt');

      const job = await run(repo, { message: 'feat: auth' });

      expect(job).toMatchObject({ status: 'failed', error: { code: 'AUTH' } });
      expect(job.committed).toBe(head(repo, 'feat/demo'));
      expect(job.newBranch).toMatchObject({ isPushed: false, isReturned: true });
      expect(current(repo)).toBe('main');
      expect(hasBranch(repo, 'feat/demo')).toBe(true);
      expect(git(remote, 'branch', '--list', 'feat/demo')).toBe('');
    }
  }
});

test('reports a failed return to base, after a push and after a failed push', async () => {
  const pushed = withRemote();
  write(pushed.repo, 'a.txt', 'staged\n');
  git(pushed.repo, 'add', 'a.txt');
  write(pushed.repo, 'a.txt', 'unstaged edit\n');

  const afterPush = await run(pushed.repo, { branch: 'feat/partial', message: 'feat: partial' });

  expect(afterPush.status).toBe('failed');
  expect(afterPush.committed).toBe(head(pushed.repo, 'feat/partial'));
  expect(afterPush.newBranch).toMatchObject({ isPushed: true, isReturned: false });
  expect(afterPush.newBranch?.returnOutput).toContain('would be overwritten by checkout');
  expect(current(pushed.repo)).toBe('feat/partial');
  expect(head(pushed.remote, 'refs/heads/feat/partial')).toBe(head(pushed.repo, 'feat/partial'));

  const failed = withRemote();
  git(failed.repo, 'remote', 'set-url', 'origin', 'git@example.invalid:me/project.git');
  git(failed.repo, 'config', 'core.sshCommand', 'echo "git@host: Permission denied (publickey)." >&2; exit 255;');
  write(failed.repo, 'a.txt', 'staged\n');
  git(failed.repo, 'add', 'a.txt');
  write(failed.repo, 'a.txt', 'unstaged edit\n');

  const both = await run(failed.repo, { branch: 'feat/both', message: 'feat: both' });

  expect(both).toMatchObject({ status: 'failed', error: { code: 'AUTH' } });
  expect(both.committed).toBe(head(failed.repo, 'feat/both'));
  expect(both.newBranch).toMatchObject({ isPushed: false, isReturned: false });
  expect(both.newBranch?.returnOutput).toContain('would be overwritten by checkout');
  expect(current(failed.repo)).toBe('feat/both');
  expect(git(failed.repo, 'branch', '--list', 'feat/both')).toContain('feat/both');
});

test('cancel during a commit removes the empty branch and keeps the staged change', async () => {
  const { repo, remote } = withRemote();
  write(repo, 'a.txt', 'changed\n');
  git(repo, 'add', 'a.txt');
  hook(repo, 'pre-commit', 'touch .git/started\nsleep 60');
  const { body, answer } = await start(repo, { branch: 'feat/cancel' });
  expect(answer.status).toBe(200);
  await waitFor(() => existsSync(join(repo, '.git/started')));

  await service.post('/job/cancel', { repo, id: body.jobId });
  await waitFor(() => current(repo) === 'main' && !hasBranch(repo, 'feat/cancel'));
  const job = await service.finishedJob(repo);

  expect(job).toMatchObject({ id: body.jobId, status: 'cancelled' });
  expect(job.isCancelled).toBe(true);
  expect(job.committed).toBeUndefined();
  expect(job.newBranch).toBeUndefined();
  expect(staged(repo)).toBe('a.txt');
  expect(read(repo, 'a.txt')).toBe('changed\n');
  expect(git(remote, 'branch', '--list', 'feat/cancel')).toBe('');
});

test('cancel after the commit keeps it on the new branch, skips the push and returns to base', async () => {
  const { repo, remote } = withRemote();
  write(repo, 'a.txt', 'changed\n');
  git(repo, 'add', 'a.txt');
  hook(repo, 'post-commit', 'touch .git/committed\nsleep 60');
  const { body, answer } = await start(repo, { branch: 'feat/after-commit', message: 'feat: after' });
  expect(answer.status).toBe(200);
  await waitFor(() => existsSync(join(repo, '.git/committed')));

  await service.post('/job/cancel', { repo, id: body.jobId });
  await waitFor(() => current(repo) === 'main' && hasBranch(repo, 'feat/after-commit') && head(repo, 'feat/after-commit') !== head(repo, 'main'));
  const job = await service.finishedJob(repo);

  expect(job).toMatchObject({ id: body.jobId, status: 'cancelled' });
  expect(job.isCancelled).toBe(true);
  expect(job.committed).toBe(head(repo, 'feat/after-commit'));
  expect(job.newBranch).toMatchObject({ isPushed: false, isReturned: true });
  expect(job.newBranch?.isPushInterrupted).toBeUndefined();
  expect(subject(repo, 'feat/after-commit')).toBe('feat: after');
  expect(git(remote, 'branch', '--list', 'feat/after-commit')).toBe('');
});

test('cancel during the push marks it interrupted and keeps the commit local', async () => {
  const { repo, remote } = withRemote();
  write(repo, 'a.txt', 'changed\n');
  git(repo, 'add', 'a.txt');
  hook(repo, 'pre-push', 'touch .git/pushing\nsleep 60');
  const { body, answer } = await start(repo, { branch: 'feat/cancel-push', message: 'feat: cancel push' });
  expect(answer.status).toBe(200);
  await waitFor(() => existsSync(join(repo, '.git/pushing')));

  await service.post('/job/cancel', { repo, id: body.jobId });
  await waitFor(() => current(repo) === 'main' && hasBranch(repo, 'feat/cancel-push'));
  const job = await service.finishedJob(repo);

  expect(job).toMatchObject({ id: body.jobId, status: 'cancelled' });
  expect(job.isCancelled).toBe(true);
  expect(job.committed).toBe(head(repo, 'feat/cancel-push'));
  expect(job.newBranch).toMatchObject({ isPushed: false, isReturned: true, isPushInterrupted: true });
  expect(git(remote, 'branch', '--list', 'feat/cancel-push')).toBe('');
});

test('a repeated job id returns the finished job without another branch or commit', async () => {
  const { repo } = withRemote();
  write(repo, 'a.txt', 'changed\n');
  git(repo, 'add', 'a.txt');
  const overrides = { branch: 'feat/once', jobId: crypto.randomUUID(), message: 'feat: once' };
  const first = await run(repo, overrides);
  expect(first.status).toBe('done');

  const { answer } = await start(repo, overrides);
  expect(answer.status).toBe(200);
  expect(answer.body).toMatchObject({ id: overrides.jobId, status: 'done' });
  expect(git(repo, 'rev-list', '--count', 'feat/once').trim()).toBe('2');
  expect(git(repo, 'branch', '--format=%(refname:short)').trim().split('\n').sort()).toEqual(['feat/once', 'main']);
});
