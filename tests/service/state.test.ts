import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { git, removeTemporaryFolders, repository, startService, temporaryFolder, write, type Service } from './harness.ts';

let service: Service;
beforeAll(async () => {
  service = await startService();
});
afterAll(() => {
  service.stop();
  removeTemporaryFolders();
});

const posix = test.skipIf(process.platform === 'win32');
const windows = test.skipIf(process.platform !== 'win32');

const summary = (entries: { path: string; status: string }[]) => entries.map((entry) => `${entry.status} ${entry.path}`);

describe('change groups', () => {
  test('a file staged and then edited appears in both groups', async () => {
    const repo = repository({ 'a.txt': 'one\n' });
    write(repo, 'a.txt', 'two\n');
    git(repo, 'add', 'a.txt');
    write(repo, 'a.txt', 'two\nthree\n');

    const state = await service.repoState(repo);

    expect(summary(state.staged)).toEqual(['M a.txt']);
    expect(summary(state.unstaged)).toEqual(['M a.txt']);
    expect(state.staged[0]).toMatchObject({ additions: 1, deletions: 1 });
    expect(state.unstaged[0]).toMatchObject({ additions: 1, deletions: 0 });
  });

  test('untracked, deleted, renamed, added and nested entries carry their status and counts', async () => {
    const repo = repository({ 'gone.txt': 'x\ny\n', 'old name.txt': 'a\nb\nc\nd\n', 'keep.txt': 'k\n' });
    rmSync(join(repo, 'gone.txt'));
    git(repo, 'mv', 'old name.txt', 'new name.txt');
    write(repo, 'added.txt', 'n\n');
    git(repo, 'add', 'added.txt');
    write(repo, 'dir/untracked ä.txt', '1\n2\n3');
    write(repo, 'blob.bin', Buffer.from([0, 1, 2]));
    mkdirSync(join(repo, 'inner'));
    git(join(repo, 'inner'), 'init', '-q');
    write(repo, 'inner/file.txt', 'x\n');
    git(repo, 'config', 'status.renames', 'copies');

    const state = await service.repoState(repo);

    expect(state.staged).toContainEqual(expect.objectContaining({ path: 'added.txt', status: 'A', additions: 1 }));
    expect(state.staged).toContainEqual(
      expect.objectContaining({ path: 'new name.txt', origPath: 'old name.txt', status: 'R', additions: 0 }),
    );
    expect(state.unstaged).toContainEqual(expect.objectContaining({ path: 'gone.txt', status: 'D', deletions: 2 }));
    expect(state.unstaged).toContainEqual(expect.objectContaining({ path: 'dir/untracked ä.txt', status: '?', additions: 3 }));
    expect(state.unstaged).toContainEqual(expect.objectContaining({ path: 'blob.bin', additions: null }));
    expect(state.unstaged).toContainEqual(expect.objectContaining({ path: 'inner', kind: 'nested', additions: null }));
  });

  test('a conflicted file appears only in conflicted', async () => {
    const repo = repository({ 'a.txt': 'base\n' });
    git(repo, 'checkout', '-qb', 'other');
    write(repo, 'a.txt', 'theirs\n');
    git(repo, 'commit', '-qam', 'theirs');
    git(repo, 'checkout', '-q', 'main');
    write(repo, 'a.txt', 'ours\n');
    git(repo, 'commit', '-qam', 'ours');
    git(repo, 'merge', 'other');

    const state = await service.repoState(repo);

    expect(state.conflicted).toMatchObject([{ path: 'a.txt', code: 'UU', markers: 1 }]);
    expect(state.staged).toEqual([]);
    expect(state.unstaged).toEqual([]);
  });

  test('the fingerprint and revision change when a file changes and not otherwise', async () => {
    const repo = repository({ 'a.txt': 'one\n' });
    write(repo, 'a.txt', 'two\n');

    const first = await service.repoState(repo);
    const same = await service.repoState(repo);
    write(repo, 'a.txt', 'three!\n');
    const changed = await service.repoState(repo);

    expect(same.revision).toBe(first.revision);
    expect(changed.revision).not.toBe(first.revision);
    expect(changed.unstaged[0]?.fingerprint).not.toBe(first.unstaged[0]?.fingerprint);
  });

  // Root reads anything, so the files stay readable there.
  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('an unreadable file is listed without counts', async () => {
    const repo = repository({ 'tracked.txt': 'a\n' });
    write(repo, 'tracked.txt', 'b\n', 0o000);
    write(repo, 'untracked.txt', 'x\n', 0o000);

    const state = await service.repoState(repo);

    expect(summary(state.unstaged)).toEqual(['M tracked.txt', '? untracked.txt']);
    expect(state.unstaged.map((entry) => entry.additions)).toEqual([null, null]);
  });

  test('a commit inside a submodule changes its fingerprint', async () => {
    const inner = repository({ 'i.txt': 'one\n' });
    const repo = repository({ 'a.txt': 'a\n' });
    git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner, 'vendor');
    git(repo, 'commit', '-qm', 'submodule');
    const vendor = join(repo, 'vendor');
    git(vendor, 'commit', '-qm', 'two', '--allow-empty');
    const first = await service.repoState(repo);

    git(vendor, 'commit', '-qm', 'three', '--allow-empty');

    expect((await service.repoState(repo)).unstaged[0]?.fingerprint).not.toBe(first.unstaged[0]?.fingerprint);
  });

  test('reading the state never writes the index', async () => {
    const repo = repository({ 'a.txt': 'a\n' });
    // A new time with the same content is what makes Git want to refresh the index.
    utimesSync(join(repo, 'a.txt'), new Date(0), new Date(0));
    const before = readFileSync(join(repo, '.git/index'));

    await service.repoState(repo);

    expect(readFileSync(join(repo, '.git/index'))).toEqual(before);
  });

  windows('a git.exe inside the repository is not run', async () => {
    const repo = repository({ 'a.txt': 'a\n' });
    copyFileSync(process.execPath, join(repo, 'git.exe'));

    expect((await service.repoState(repo)).root).toBe(repo);
  });

  test('10,001 untracked files give 10,000 entries and one hidden', async () => {
    const repo = repository({ 'a.txt': 'a\n' });
    for (let index = 0; index < 10_001; index += 1) write(repo, `many/${index}.txt`, '');

    const state = await service.repoState(repo);

    expect(state.unstaged).toHaveLength(10_000);
    expect(state.hidden).toBe(1);
  }, 30_000);
});

describe('repository facts', () => {
  test('a request from a subfolder returns root-relative paths', async () => {
    const repo = repository({ 'sub/a.txt': 'one\n' });
    write(repo, 'sub/a.txt', 'two\n');

    const state = await service.repoState(join(repo, 'sub'));

    expect(state.root).toBe(repo);
    expect(state.folder).toBe(join(repo, 'sub'));
    expect(summary(state.unstaged)).toEqual(['M sub/a.txt']);
  });

  test('reports upstream counts, stashes, worktrees and the default branch', async () => {
    const remote = temporaryFolder();
    git(remote, 'init', '-q', '--bare');
    const repo = repository({ 'a.txt': 'one\n' });
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'push', '-qu', 'origin', 'main');
    write(repo, 'a.txt', 'two\n');
    git(repo, 'commit', '-qam', 'ahead');
    write(repo, 'a.txt', 'three\n');
    git(repo, 'stash', '-q');
    const worktree = join(temporaryFolder(), 'tree');
    git(repo, 'worktree', 'add', '-qb', 'side', worktree);
    const deleted = join(temporaryFolder(), 'deleted');
    git(repo, 'worktree', 'add', '-qb', 'gone', deleted);
    rmSync(deleted, { recursive: true });

    const state = await service.repoState(repo);

    expect(state.head.branch).toBe('main');
    expect(state.upstream).toEqual({ remote: 'origin', branch: 'main', ahead: 1, behind: 0 });
    expect(state.remotes).toEqual(['origin']);
    expect(state.stashCount).toBe(1);
    expect(state.defaultBranch).toBe('main');
    expect(state.worktrees).toEqual([
      { path: repo, branch: 'main', isMain: true },
      { path: worktree, branch: 'side', isMain: false },
    ]);
  });

  test('omits a broken worktree whose folder remains', async () => {
    const repo = repository({ 'a.txt': 'one\n' });
    const tree = join(temporaryFolder(), 'broken');
    git(repo, 'worktree', 'add', '-q', '-b', 'side', tree);
    rmSync(join(tree, '.git'));

    expect((await service.repoState(repo)).worktrees).toEqual([{ path: repo, branch: 'main', isMain: true }]);
  });

  test('deletes a linked worktree with uncommitted changes and keeps its branch', async () => {
    const repo = repository({ 'a.txt': 'one\n' });
    const tree = join(temporaryFolder(), 'side');
    git(repo, 'worktree', 'add', '-q', '-b', 'side', tree);
    write(tree, 'a.txt', 'changed\n');
    write(tree, 'new.txt', 'new\n');

    expect(await service.post<{ ok: boolean }>('/worktree/delete', { repo: tree, path: tree })).toEqual({ status: 200, body: { ok: true } });

    expect(existsSync(tree)).toBe(false);
    expect(git(repo, 'branch', '--list', 'side').trim()).toBe('side');
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('one\n');
    expect(git(repo, 'worktree', 'list')).not.toContain(tree);
  });

  test('refuses to delete the main, an unknown or a locked worktree', async () => {
    const repo = repository({ 'a.txt': 'one\n' });
    const tree = join(temporaryFolder(), 'side');
    git(repo, 'worktree', 'add', '-q', '-b', 'side', tree);

    expect(await service.post('/worktree/delete', { repo, path: repo })).toMatchObject({ status: 400, body: { error: { code: 'BAD_REQUEST' } } });
    const other = temporaryFolder();
    write(other, 'keep.txt', 'keep\n');
    expect(await service.post('/worktree/delete', { repo, path: other })).toMatchObject({ status: 400, body: { error: { code: 'STALE' } } });
    expect(existsSync(join(other, 'keep.txt'))).toBe(true);

    git(repo, 'worktree', 'lock', tree);
    expect(await service.post('/worktree/delete', { repo, path: tree })).toMatchObject({ status: 400, body: { error: { code: 'UNSUPPORTED' } } });
    expect(existsSync(tree)).toBe(true);
    expect(existsSync(repo)).toBe(true);
  });

  test('a branch tracking a local branch has no upstream', async () => {
    const repo = repository({ 'a.txt': 'one\n' });
    git(repo, 'checkout', '-qb', 'topic', '--track', 'main');

    expect((await service.repoState(repo)).upstream).toBeNull();
  });

  test('a repository before its first commit lists staged files', async () => {
    const repo = repository();
    write(repo, 'a.txt', 'one\n');
    git(repo, 'add', 'a.txt');

    const state = await service.repoState(repo);

    expect(state.head).toEqual({ branch: 'main', oid: null });
    expect(summary(state.staged)).toEqual(['A a.txt']);
  });
});

describe('a Git that cannot be used', () => {
  /** Runs the service with a `git` that prints the given script's output. */
  async function stateWith(script: string) {
    const bin = temporaryFolder();
    write(bin, 'git', `#!/bin/sh\n${script}\n`, 0o755);
    const stubbed = await startService({ PATH: `${bin}:${process.env.PATH}` });
    const answer = await stubbed.state(temporaryFolder());
    stubbed.stop();
    return answer;
  }

  posix('an old version is named', async () => {
    expect(await stateWith('echo "git version 2.29.0"')).toEqual({ kind: 'old-git', version: '2.29.0' });
  });

  posix.each(['fatal: detected dubious ownership in repository', 'fatal: unsafe repository (owned by someone else)'])(
    'a folder Git does not trust is reported: %s',
    async (message) => {
      const script = `case "$*" in *--version) echo "git version 2.36.0";; *) echo "${message}" >&2; exit 128;; esac`;

      expect(await stateWith(script)).toEqual({ kind: 'unsafe-repo', message });
    },
  );
});

describe('requests', () => {
  test('a folder with no repository gives no-repo, and init creates one', async () => {
    const folder = temporaryFolder();
    expect(await service.state(folder)).toEqual({ kind: 'no-repo' });

    await service.post('/init', { folder });

    expect((await service.repoState(folder)).root).toBe(folder);
  });

  test('init inside a repository asks first', async () => {
    const repo = repository({ 'sub/a.txt': 'one\n' });
    const folder = join(repo, 'sub');

    const refused = await service.post('/init', { folder });
    expect(refused.body.error).toMatchObject({ code: 'NEEDS_CONFIRM', output: repo });
    expect((await service.repoState(folder)).root).toBe(repo);

    await service.post('/init', { folder, confirmed: true });
    expect((await service.repoState(folder)).root).toBe(folder);
  });

  test('a plain folder gives the repositories up to two levels down', async () => {
    const folder = temporaryFolder();
    for (const path of ['web', 'apps/api', '.cache/skipped', 'node_modules/skipped', 'a/b/too-deep']) {
      mkdirSync(join(folder, path), { recursive: true });
      git(join(folder, path), 'init', '-q');
    }
    write(folder, 'web/index.ts', 'one\n');
    write(folder, 'broken/.git', 'gitdir: nowhere\n');

    const answer = await service.state(folder);

    if (answer.kind !== 'repos') throw new Error(`expected repositories, got ${answer.kind}`);
    expect(answer.repos.map((repo) => repo.root)).toEqual([join(folder, 'apps/api'), join(folder, 'web')]);
    expect(answer.repos[1]?.unstaged.map((file) => file.path)).toEqual(['index.ts']);
    expect(answer.failed.map((repo) => repo.root)).toEqual([join(folder, 'broken')]);
    expect(answer.isCapped).toBe(false);

    write(folder, 'web/index.ts', 'one\ntwo\n');
    const next = await service.state(folder);
    expect(next.kind === 'repos' && next.revision).not.toBe(answer.revision);
  });

  test('a missing token gives 401', async () => {
    const response = await service.post('/state', { repo: repository() }, 'Bearer wrong');
    expect(response.status).toBe(401);
  });

  const outside = ['../secret', '/etc/passwd', 'a/../../b'];
  // Elsewhere a backslash or a drive letter is part of a file name.
  if (process.platform === 'win32') outside.push('C:\\Windows\\win.ini', '..\\secret');

  test.each(outside)('the path %s is refused', async (path) => {
    const response = await service.post('/diff', { repo: repository(), path, group: 'unstaged' });
    expect(response.body.error?.code).toBe('BAD_REQUEST');
  });
});
