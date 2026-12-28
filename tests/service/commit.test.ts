import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CommitRequest, HeadAnswer, Job, PromptAnswer } from '../../src/contract.ts';
import { git, removeTemporaryFolders, repository, setAuthor, startService, temporaryFolder, write, type Service } from './harness.ts';

let service: Service;
beforeAll(async () => {
  service = await startService();
});
afterAll(() => {
  service.stop();
  removeTemporaryFolders();
});

/** A repository with one staged change and its own author, as the service uses the user's settings. */
function stagedRepository(): string {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  write(repo, 'a.txt', 'b\n');
  git(repo, 'add', 'a.txt');
  return repo;
}

function hook(repo: string, name: string, script: string): void {
  git(repo, 'config', 'core.hooksPath', join(repo, '.git/hooks'));
  write(repo, `.git/hooks/${name}`, `#!/bin/sh\n${script}\n`, 0o755);
}

const start = (repo: string, request: Partial<CommitRequest> = {}) =>
  service.post<Job>('/commit', {
    repo,
    jobId: crypto.randomUUID(),
    message: 'message',
    amend: false,
    noVerify: false,
    expectedHead: null,
    ...request,
  });

const finished = (repo: string) => service.finishedJob(repo);

const head = (repo: string) => git(repo, 'rev-parse', 'HEAD').trim();
const count = (repo: string) => git(repo, 'rev-list', '--count', 'HEAD').trim();

test('commits the staged files with the message as typed', async () => {
  const repo = stagedRepository();
  write(repo, 'a.txt', 'not staged\n');

  await start(repo, { message: 'Title é "quoted"\n\n# not a comment\n' });

  expect(await finished(repo)).toMatchObject({ kind: 'commit', status: 'done', committed: head(repo) });
  expect(git(repo, 'log', '-1', '--format=%B').trim()).toBe('Title é "quoted"\n\n# not a comment');
  expect(git(repo, 'show', 'HEAD:a.txt')).toBe('b\n');
});

test('makes the first commit of a repository', async () => {
  const repo = repository();
  setAuthor(repo);
  write(repo, 'a.txt', 'a\n');
  git(repo, 'add', 'a.txt');

  await start(repo);

  expect(await finished(repo)).toMatchObject({ status: 'done', committed: head(repo) });
});

test('a failing hook commits nothing, returns its output and sees no service variable', async () => {
  const repo = stagedRepository();
  hook(repo, 'pre-commit', 'env > .git/hook-env\necho "lint failed" >&2\nexit 1');
  const before = head(repo);

  await start(repo);

  const job = await finished(repo);
  expect(job).toMatchObject({ status: 'failed', error: { output: 'lint failed' } });
  expect(job.committed).toBeUndefined();
  expect(head(repo)).toBe(before);
  const env = readFileSync(join(repo, '.git/hook-env'), 'utf8');
  expect(env).not.toContain('OPENCHAMBER_');
  // This one would make a hook's own `git add '*.ts'` match nothing.
  expect(env).not.toContain('GIT_LITERAL_PATHSPECS');

  await start(repo, { noVerify: true });
  expect(await finished(repo)).toMatchObject({ status: 'done' });
});

test('with nothing staged the commit fails with what Git says', async () => {
  const repo = stagedRepository();
  git(repo, 'reset', '-q', '--hard');

  await start(repo);

  const job = await finished(repo);
  expect(job.status).toBe('failed');
  expect(job.error?.output).toContain('nothing to commit');
});

test('a second change during a slow hook is refused, and cancelling releases it', async () => {
  const repo = stagedRepository();
  hook(repo, 'pre-commit', 'touch .git/started\nsleep 60');
  const before = head(repo);
  const { body: job } = await start(repo);
  while (!existsSync(join(repo, '.git/started'))) await Bun.sleep(20);

  expect(await service.post('/unstage', { repo, paths: ['a.txt'] })).toMatchObject({ status: 400, body: { error: { code: 'BUSY' } } });
  expect(await start(repo)).toMatchObject({ status: 400, body: { error: { code: 'BUSY' } } });

  await service.post('/job/cancel', { repo, id: job.id });
  expect(await finished(repo)).toMatchObject({ id: job.id, status: 'cancelled' });
  expect(head(repo)).toBe(before);
  for (;;) {
    const { status } = await service.post('/unstage', { repo, paths: ['a.txt'] });
    if (status === 200) break;
    await Bun.sleep(20);
  }
  expect(git(repo, 'diff', '--cached', '--name-only')).toBe('');
});

test('a linked worktree sees the running job and is refused while it runs', async () => {
  const repo = stagedRepository();
  const linked = join(temporaryFolder(), 'linked');
  git(repo, 'worktree', 'add', '-q', '-b', 'side', linked);
  hook(repo, 'pre-commit', 'touch .git/started\nsleep 60');
  const before = head(repo);
  const { body: job } = await start(repo);
  while (!existsSync(join(repo, '.git/started'))) await Bun.sleep(20);

  expect(await service.repoState(linked)).toMatchObject({ job: { id: job.id, status: 'running' } });
  expect(await service.post('/stage', { repo: linked, paths: ['a.txt'] })).toMatchObject({ status: 400, body: { error: { code: 'BUSY' } } });
  expect(await start(linked)).toMatchObject({ status: 400, body: { error: { code: 'BUSY' } } });

  // Cancelling from either worktree stops the job of the shared repository.
  await service.post('/job/cancel', { repo: linked, id: job.id });
  expect(await finished(repo)).toMatchObject({ id: job.id, status: 'cancelled' });
  expect(head(repo)).toBe(before);
  for (;;) {
    const { status } = await service.post('/unstage', { repo, paths: ['a.txt'] });
    if (status === 200) break;
    await Bun.sleep(20);
  }
});

test.skipIf(process.platform === 'win32')('a process that a hook leaves in the background does not hold the repository', async () => {
  const repo = stagedRepository();
  hook(repo, 'post-commit', 'sleep 30 &');
  const started = Date.now();

  await start(repo);

  expect(await finished(repo)).toMatchObject({ status: 'done', committed: head(repo) });
  expect(Date.now() - started).toBeLessThan(5000);
  expect(await service.post('/unstage', { repo, paths: ['a.txt'] })).toMatchObject({ status: 200 });
});

test('a repeated job makes one commit', async () => {
  const repo = stagedRepository();
  const jobId = crypto.randomUUID();
  await Promise.all([start(repo, { jobId }), start(repo, { jobId })]);
  await finished(repo);

  expect(await start(repo, { jobId })).toMatchObject({ status: 200, body: { id: jobId, status: 'done' } });

  expect(count(repo)).toBe('2');
});

test('amends the last commit, unless it changed since', async () => {
  const repo = stagedRepository();
  const expectedHead = head(repo);

  await start(repo, { amend: true, expectedHead, message: 'amended' });
  expect(await finished(repo)).toMatchObject({ status: 'done', committed: head(repo) });
  expect(count(repo)).toBe('1');
  expect(git(repo, 'show', '-s', '--format=%s').trim()).toBe('amended');

  expect(await start(repo, { amend: true, expectedHead })).toMatchObject({ status: 400, body: { error: { code: 'STALE' } } });
});

test('names the last commit, and whether a remote branch holds it', async () => {
  const empty = repository();
  expect((await service.post<HeadAnswer>('/head', { repo: empty })).body).toBeNull();

  const repo = stagedRepository();
  expect((await service.post<HeadAnswer>('/head', { repo })).body).toEqual({ oid: head(repo), message: 'base', isPushed: false });

  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'checkout', '-qb', 'no-upstream');
  expect((await service.post<HeadAnswer>('/head', { repo })).body).toMatchObject({ isPushed: true });
});

test('the prompt holds each staged file, with a long diff cut and its size kept', async () => {
  const repo = stagedRepository();
  git(repo, 'config', 'diff.noprefix', 'true');
  write(repo, 'a.txt', 'not staged\n');
  write(repo, 'long é.txt', 'long line\n'.repeat(10_000));
  git(repo, 'add', 'long é.txt');

  const { files } = (await service.post<PromptAnswer>('/prompt', { repo })).body;

  expect(files.map(({ name }) => name)).toEqual(['a.txt', 'long é.txt']);
  expect(files[0]?.diff).toContain('+b');
  expect(files[0]?.diff).not.toContain('not staged');
  expect(files[0]?.size).toBe(files[0]?.diff.length);
  expect(files[1]?.diff).toHaveLength(60_000);
  expect(files[1]?.size).toBeGreaterThan(100_000);
});

test('the diffs of a prompt stay within what the host delivers', async () => {
  const repo = stagedRepository();
  for (let index = 0; index < 40; index += 1) write(repo, `big/${index}.txt`, 'long line\n'.repeat(8_000));
  git(repo, 'add', 'big');

  const { files } = (await service.post<PromptAnswer>('/prompt', { repo })).body;

  expect(files).toHaveLength(41);
  expect(files.reduce((total, { diff }) => total + diff.length, 0)).toBe(2_000_000);
});
