import { afterAll, beforeAll, expect, setSystemTime, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Job } from '../../src/contract.ts';
// The waits that a test cannot sit through are reached through the module itself.
import { autoFetchPause, startAutoFetch } from '../../src/service/auto-fetch.ts';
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

const head = (repo: string, ref = 'HEAD') => git(repo, 'rev-parse', ref).trim();
function commit(repo: string, path: string, content: string): string {
  write(repo, path, content);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', `change ${path}`);
  return head(repo);
}

/**
 * A repository on `main` that follows a bare remote, and a second clone of that remote. Each fetch from the
 * remote is counted, and waits for as long as the file `hold` exists.
 */
function withRemote() {
  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  git(repo, 'config', 'core.hooksPath', join(repo, '.git/hooks'));
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  const other = temporaryFolder();
  git(other, 'clone', '-q', remote, '.');
  const pushFromOther = (path: string, content: string) => {
    const oid = commit(other, path, content);
    git(other, 'push', '-q', 'origin', 'main');
    return oid;
  };
  const tools = temporaryFolder();
  const log = join(tools, 'log');
  const hold = join(tools, 'hold');
  write(tools, 'upload-pack', `#!/bin/sh\necho $$ >> '${log}'\nwhile [ -e '${hold}' ]; do sleep 0.05; done\nexec git-upload-pack "$@"\n`, 0o755);
  git(repo, 'config', 'remote.origin.uploadpack', join(tools, 'upload-pack'));
  /** The process of each fetch so far. */
  const fetches = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map(Number) : []);
  return { repo, remote, pushFromOther, fetches, hold: () => write(tools, 'hold', ''), release: () => rmSync(hold) };
}

const autoFetch = (repo: string, isResumed?: boolean, running = service) => running.post('/auto-fetch', { repo, isResumed });
async function until(isTrue: () => boolean | Promise<boolean>): Promise<void> {
  while (!(await isTrue())) await Bun.sleep(20);
}
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
/** Repositories take turns, so once this one has fetched, nothing asked for earlier is still waiting. */
async function otherTurnDone(): Promise<void> {
  const last = withRemote();
  const theirs = last.pushFromOther('last.txt', 'last\n');
  await autoFetch(last.repo);
  await until(() => head(last.repo, 'origin/main') === theirs);
}
async function sync(repo: string, action: Record<string, unknown>): Promise<Job> {
  const { status, body } = await service.post<Job>('/sync', { repo, jobId: crypto.randomUUID(), ...action });
  if (status !== 200) throw new Error(JSON.stringify(body));
  return service.finishedJob(repo);
}
const pushMain = { action: 'push', branch: 'main', remote: 'origin', target: 'main' };
const behind = async (repo: string) => (await service.repoState(repo)).upstream?.behind;

posix('moves only remote-tracking branches, and is not a job', async () => {
  const { repo, pushFromOther, hold, release } = withRemote();
  const theirs = pushFromOther('b.txt', 'b\n');
  const other = temporaryFolder();
  git(other, 'clone', '-q', git(repo, 'remote', 'get-url', 'origin').trim(), '.');
  git(other, 'tag', 'v1');
  git(other, 'push', '-q', 'origin', 'v1', 'main:gone');
  git(repo, 'fetch', '-q', '--no-tags');
  git(repo, 'update-ref', 'refs/remotes/origin/main', head(repo));
  git(other, 'push', '-q', 'origin', ':gone');
  // Settings under which a plain fetch would also prune and write FETCH_HEAD.
  git(repo, 'config', 'fetch.prune', 'true');
  rmSync(join(repo, '.git/FETCH_HEAD'));
  const before = head(repo);
  write(repo, 'a.txt', 'edited\n');
  hold();

  expect(await autoFetch(repo)).toMatchObject({ status: 200, body: { ok: true } });
  expect(await service.repoState(repo)).toMatchObject({ job: null });
  release();
  await until(async () => (await behind(repo)) === 1);

  expect(head(repo, 'origin/main')).toBe(theirs);
  expect(head(repo)).toBe(before);
  expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('edited\n');
  expect(existsSync(join(repo, 'b.txt'))).toBe(false);
  expect(git(repo, 'tag')).toBe('');
  expect(git(repo, 'branch', '-r')).toContain('origin/gone');
  expect(existsSync(join(repo, '.git/FETCH_HEAD'))).toBe(false);
});

posix('fetches a repository once in ten minutes, unless it is resumed', async () => {
  const { repo, fetches } = withRemote();
  await autoFetch(repo);
  await otherTurnDone();
  await autoFetch(repo);
  await otherTurnDone();
  expect(fetches()).toHaveLength(1);

  await autoFetch(repo, true);
  await otherTurnDone();
  expect(fetches()).toHaveLength(2);
});

posix('shares one fetch cooldown across the worktrees of a repository', async () => {
  const { repo, fetches } = withRemote();
  const worktree = join(temporaryFolder(), 'side');
  git(repo, 'worktree', 'add', '-q', '-b', 'side', worktree);

  await autoFetch(repo);
  await otherTurnDone();
  await autoFetch(worktree);
  await otherTurnDone();

  expect(fetches()).toHaveLength(1);
});

posix('fetches repositories one after another, and each only once however often it is asked', async () => {
  const first = withRemote();
  const second = withRemote();
  first.hold();
  await autoFetch(first.repo);
  await autoFetch(second.repo);
  await autoFetch(second.repo);
  await until(() => first.fetches().length === 1);
  await autoFetch(first.repo, true);
  expect(second.fetches()).toEqual([]);

  first.release();
  await otherTurnDone();

  expect(first.fetches()).toHaveLength(1);
  expect(second.fetches()).toHaveLength(1);
});

posix('a push or fetch stops a background fetch that is holding branch locks, and succeeds', async () => {
  for (const action of [{ action: 'fetch' }, pushMain]) {
    const { repo, remote, pushFromOther } = withRemote();
    if (action === pushMain) {
      // The push has to win, so the other side is a branch of its own.
      git(remote, 'branch', 'side', 'main');
      commit(repo, 'mine.txt', 'mine\n');
    } else {
      pushFromOther('b.txt', 'b\n');
    }
    // Holds the first change of a ref at the point where Git has locked it.
    write(
      repo,
      '.git/hooks/reference-transaction',
      '#!/bin/sh\n[ "$1" = prepared ] || exit 0\n[ -e .git/pid ] && exit 0\nsleep 60 &\necho $! > .git/pid.tmp\nmv .git/pid.tmp .git/pid\nwait\n',
      0o755,
    );
    await autoFetch(repo);
    await until(() => existsSync(join(repo, '.git/pid')));
    const pid = Number(readFileSync(join(repo, '.git/pid'), 'utf8'));
    expect(readdirSync(join(repo, '.git/refs/remotes/origin')).some((name) => name.endsWith('.lock'))).toBe(true);

    expect(await sync(repo, action)).toMatchObject({ status: 'done' });

    await until(() => !isAlive(pid));
    expect(head(repo, 'origin/main')).toBe(head(remote, 'main'));
  }
});

posix('fetches every remote, but not one that is left out of fetch --all', async () => {
  const { repo, remote, pushFromOther } = withRemote();
  const theirs = pushFromOther('b.txt', 'b\n');
  git(repo, 'remote', 'add', 'second', remote);
  git(repo, 'remote', 'add', 'left.out', remote);
  git(repo, 'config', 'remote.left.out.skipFetchAll', 'true');

  await autoFetch(repo);
  await otherTurnDone();

  expect(head(repo, 'origin/main')).toBe(theirs);
  expect(head(repo, 'second/main')).toBe(theirs);
  expect(git(repo, 'branch', '-r')).not.toContain('left.out/');
});

posix('does not start while a push is running', async () => {
  const { repo, fetches } = withRemote();
  write(repo, '.git/hooks/pre-push', '#!/bin/sh\nsleep 60\n', 0o755);
  commit(repo, 'c.txt', 'c\n');
  const { body: job } = await service.post<Job>('/sync', { repo, jobId: crypto.randomUUID(), ...pushMain });

  await autoFetch(repo, true);

  await service.post('/job/cancel', { repo, id: job.id });
  await service.finishedJob(repo);
  await otherTurnDone();
  expect(fetches()).toEqual([]);
});

posix('a failed sign-in pauses until it is resumed or a fetch works', async () => {
  for (const resume of [(repo: string) => autoFetch(repo, true), (repo: string) => sync(repo, { action: 'fetch' })]) {
    const { repo, fetches } = withRemote();
    const address = git(repo, 'remote', 'get-url', 'origin').trim();
    const attempts = join(repo, '.git/attempts');
    // Without it Git first runs the command once more, to find out which kind of SSH it is.
    git(repo, 'config', 'ssh.variant', 'ssh');
    git(repo, 'config', 'core.sshCommand', `echo x >> '${attempts}'; echo "git@host: Permission denied (publickey)." >&2; exit 255;`);
    git(repo, 'remote', 'set-url', 'origin', 'git@example.invalid:me/project.git');
    const tries = () => readFileSync(attempts, 'utf8').length / 2;

    await autoFetch(repo);
    await until(async () => (await service.repoState(repo)).autoFetchPause === 'sign-in');
    await autoFetch(repo);
    await otherTurnDone();
    expect(tries()).toBe(1);

    git(repo, 'remote', 'set-url', 'origin', address);
    await resume(repo);
    await otherTurnDone();
    expect((await service.repoState(repo)).autoFetchPause).toBeUndefined();
    expect(fetches()).toHaveLength(1);
  }
});

test('a remote that cannot be reached does not pause', async () => {
  const repo = repository({ 'a.txt': 'a\n' });
  git(repo, 'remote', 'add', 'origin', join(temporaryFolder(), 'missing'));

  await autoFetch(repo);
  const other = repository({ 'a.txt': 'a\n' });
  git(other, 'remote', 'add', 'origin', repo);
  await autoFetch(other);
  await until(() => git(other, 'branch', '-r').includes('origin/main'));

  expect((await service.repoState(repo)).autoFetchPause).toBeUndefined();
});

posix('never asks the password program of the user', async () => {
  const { repo } = withRemote();
  const asked = join(repo, '.git/asked');
  write(repo, '.git/askpass', `#!/bin/sh\necho x >> '${asked}'\necho secret\n`, 0o755);
  git(repo, 'config', 'core.askPass', join(repo, '.git/askpass'));
  git(repo, 'config', 'credential.helper', '');
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () => new Response('', { status: 401, headers: { 'www-authenticate': 'Basic realm="x"' } }),
  });
  git(repo, 'remote', 'set-url', 'origin', `http://127.0.0.1:${server.port}/project.git`);

  await autoFetch(repo);
  await until(async () => (await service.repoState(repo)).autoFetchPause === 'sign-in');
  server.stop(true);

  expect(existsSync(asked)).toBe(false);
});

posix('stopping the service stops a background fetch, and a new one starts over', async () => {
  const { repo, fetches, hold, release } = withRemote();
  const own = await startService();
  hold();
  await autoFetch(repo, false, own);
  await until(() => fetches().length === 1);
  const [pid = 0] = fetches();

  own.stop();
  await until(() => !isAlive(pid));

  release();
  await autoFetch(repo);
  await until(() => fetches().length === 2);
});

/** A job that stays running until it is cancelled. */
async function commitThatWaits(repo: string) {
  setAuthor(repo);
  write(repo, '.git/hooks/pre-push', '#!/bin/sh\nsleep 60\n', 0o755);
  commit(repo, 'c.txt', 'c\n');
  const { body: job } = await service.post<Job>('/sync', { repo, jobId: crypto.randomUUID(), ...pushMain });
  return async () => {
    await service.post('/job/cancel', { repo, id: job.id });
    await service.finishedJob(repo);
  };
}

posix('does not start while a job runs in a linked worktree or any other repository', async () => {
  const { repo, fetches } = withRemote();
  const worktree = join(temporaryFolder(), 'wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'side', worktree);
  const stop = await commitThatWaits(repo);

  await autoFetch(worktree);
  await Bun.sleep(300);
  expect(fetches()).toEqual([]);

  await stop();
  await autoFetch(worktree);
  await until(() => fetches().length === 1);
});

posix('a queued repository does not take its turn while a job runs', async () => {
  const first = withRemote();
  const second = withRemote();
  const busy = withRemote();
  write(busy.repo, 'd.txt', 'd\n');
  write(busy.repo, '.git/hooks/pre-commit', '#!/bin/sh\nsleep 60\n', 0o755);
  git(busy.repo, 'add', '-A');
  first.hold();
  await autoFetch(first.repo);
  await autoFetch(second.repo);
  await until(() => first.fetches().length === 1);
  const state = await service.repoState(busy.repo);
  const { body: job } = await service.post<Job>('/commit', {
    repo: busy.repo,
    jobId: crypto.randomUUID(),
    message: 'wait',
    amend: false,
    noVerify: false,
    expectedHead: state.head.oid,
  });
  expect(job.status).toBe('running');

  first.release();
  await Bun.sleep(500);
  expect(second.fetches()).toEqual([]);

  await service.post('/job/cancel', { repo: busy.repo, id: job.id });
  await service.finishedJob(busy.repo);
});

posix('stopping empties the queue and stops the running fetch', async () => {
  const first = withRemote();
  const second = withRemote();
  first.hold();
  await autoFetch(first.repo);
  await autoFetch(second.repo);
  await until(() => first.fetches().length === 1);
  const [pid = 0] = first.fetches();

  expect(await service.post('/auto-fetch/stop', {})).toMatchObject({ status: 200 });

  await until(() => !isAlive(pid));
  await otherTurnDone();
  expect(second.fetches()).toEqual([]);
});

posix('a repository that is not asked for again within 90 seconds loses its turn', async () => {
  const first = withRemote();
  const second = withRemote();
  const third = withRemote();
  first.hold();
  startAutoFetch(first.repo);
  startAutoFetch(second.repo);
  await until(() => first.fetches().length === 1);
  try {
    setSystemTime(Date.now() + 91_000);
    startAutoFetch(third.repo);
    first.release();
    await until(() => third.fetches().length === 1);
  } finally {
    setSystemTime();
  }
  expect(second.fetches()).toEqual([]);
});

posix('stops a remote that takes too long, goes on with the next, and pauses', async () => {
  const { repo, remote, pushFromOther, fetches } = withRemote();
  const theirs = pushFromOther('b.txt', 'b\n');
  const tools = temporaryFolder();
  write(tools, 'hang', '#!/bin/sh\nsleep 60\n', 0o755);
  // Its name sorts before `origin`.
  git(repo, 'remote', 'add', 'backup', remote);
  git(repo, 'config', 'remote.backup.uploadpack', join(tools, 'hang'));

  startAutoFetch(repo, { limitMs: 1000 });
  await until(() => head(repo, 'origin/main') === theirs);

  expect(autoFetchPause(repo)).toBe('too-long');
  startAutoFetch(repo, { limitMs: 1000 });
  expect(fetches()).toHaveLength(1);
});

posix('leaves out a remote whose fetch would move a local branch', async () => {
  const { repo, pushFromOther, fetches } = withRemote();
  git(repo, 'branch', 'mirror-main');
  git(repo, 'config', '--add', 'remote.origin.fetch', '+refs/heads/main:refs/heads/mirror-main');
  const before = head(repo, 'mirror-main');
  pushFromOther('b.txt', 'b\n');

  await autoFetch(repo);
  await otherTurnDone();

  expect(head(repo, 'mirror-main')).toBe(before);
  expect(fetches()).toEqual([]);
});

posix('pauses when the server refuses a password or keyboard sign-in', async () => {
  for (const methods of ['password', 'keyboard-interactive', 'publickey,password']) {
    const { repo } = withRemote();
    git(repo, 'config', 'ssh.variant', 'ssh');
    git(repo, 'config', 'core.sshCommand', `echo "git@host: Permission denied (${methods})." >&2; exit 255;`);
    git(repo, 'remote', 'set-url', 'origin', 'git@example.invalid:me/project.git');

    await autoFetch(repo);
    await until(async () => (await service.repoState(repo)).autoFetchPause === 'sign-in');
  }
});
