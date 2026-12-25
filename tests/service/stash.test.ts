import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DiffAnswer, ErrorCode, Stash, StashFile, StashRequest } from '../../src/contract.ts';
import { git, removeTemporaryFolders, repository, setAuthor, startService, write, type Service } from './harness.ts';

let service: Service;
beforeAll(async () => {
  service = await startService();
});
afterAll(() => {
  service.stop();
  removeTemporaryFolders();
});

const OK = { status: 200, body: { ok: true } };
const failed = (code: ErrorCode) => ({ status: 400, body: { error: { code } } });
type Change = StashRequest extends infer Each ? (Each extends StashRequest ? Omit<Each, 'repo'> : never) : never;
const stash = (repo: string, change: Change) => service.post<{ ok?: boolean }>('/stash', { repo, ...change });
const stashes = async (repo: string) => (await service.post<Stash[]>('/stashes', { repo })).body;
const read = (repo: string, path: string) => readFileSync(join(repo, path), 'utf8');
const status = (repo: string) => git(repo, 'status', '--porcelain').trimEnd();

function changed(): string {
  const repo = repository({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
  setAuthor(repo);
  write(repo, 'a.txt', 'A\n');
  write(repo, 'b.txt', 'B\n');
  write(repo, 'new [1].txt', 'n\n');
  return repo;
}

test('stashes everything, lists its files and diffs, and pops it', async () => {
  const repo = changed();
  expect(await stash(repo, { action: 'push', message: 'my note', includeUntracked: true })).toEqual(OK);
  expect(status(repo)).toBe('');

  const [entry] = await stashes(repo);
  expect(entry?.message).toBe('On main: my note');
  const oid = entry?.oid ?? '';
  const { body: files } = await service.post<StashFile[]>('/stash/files', { repo, oid });
  expect(files).toEqual([
    { path: 'a.txt', status: 'M', additions: 1, deletions: 1, isUntracked: false },
    { path: 'b.txt', status: 'M', additions: 1, deletions: 1, isUntracked: false },
    { path: 'new [1].txt', status: 'A', additions: 1, deletions: 0, isUntracked: true },
  ]);
  const diff = async (path: string, isUntracked: boolean) =>
    (await service.post<DiffAnswer>('/stash/diff', { repo, oid, path, isUntracked })).body;
  expect(await diff('a.txt', false)).toMatchObject({ kind: 'text', rows: [{ type: 'old', text: 'a' }, { type: 'new', text: 'A' }] });
  expect(await diff('new [1].txt', true)).toMatchObject({ kind: 'text', rows: [{ type: 'new', text: 'n' }] });

  expect(await stash(repo, { action: 'pop', oid })).toEqual(OK);
  expect(status(repo)).toBe(' M a.txt\n M b.txt\n?? "new [1].txt"');
  expect(await stashes(repo)).toEqual([]);
});

test('stashes one file and leaves the others', async () => {
  const repo = changed();

  expect(await stash(repo, { action: 'push', includeUntracked: true, paths: ['new [1].txt'] })).toEqual(OK);

  expect(status(repo)).toBe(' M a.txt\n M b.txt');
});

test('leaves untracked files when asked to, and says when nothing is left to stash', async () => {
  const repo = changed();

  expect(await stash(repo, { action: 'push', includeUntracked: false })).toEqual(OK);
  expect(status(repo)).toBe('?? "new [1].txt"');
  expect(await stash(repo, { action: 'push', includeUntracked: false })).toMatchObject(failed('GIT_FAILED'));
  expect(await stashes(repo)).toHaveLength(1);
});

test('apply keeps the stash, and an outdated ID drops nothing', async () => {
  const repo = changed();
  await stash(repo, { action: 'push', message: 'one', includeUntracked: true });
  const [first] = await stashes(repo);
  write(repo, 'a.txt', 'second\n');
  await stash(repo, { action: 'push', message: 'two', includeUntracked: true });

  // It moved from the first place to the second, and is still the one that is applied.
  expect(await stash(repo, { action: 'apply', oid: first?.oid ?? '' })).toEqual(OK);
  expect(read(repo, 'a.txt')).toBe('A\n');
  expect(await stash(repo, { action: 'drop', oid: git(repo, 'rev-parse', 'HEAD').trim() })).toMatchObject(failed('STALE'));
  expect(await stashes(repo)).toHaveLength(2);

  expect(await stash(repo, { action: 'drop', oid: first?.oid ?? '' })).toEqual(OK);
  expect((await stashes(repo)).map(({ message }) => message)).toEqual(['On main: two']);
});

test('a pop that conflicts keeps the stash and staged work, and offers no abort', async () => {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  write(repo, 'a.txt', 'stashed\n');
  await stash(repo, { action: 'push', includeUntracked: false });
  write(repo, 'a.txt', 'committed\n');
  git(repo, 'commit', '-qam', 'other');
  write(repo, 'staged.txt', 'keep\n');
  git(repo, 'add', 'staged.txt');
  const [entry] = await stashes(repo);

  expect(await stash(repo, { action: 'pop', oid: entry?.oid ?? '' })).toMatchObject(failed('CONFLICTED'));

  expect(await service.repoState(repo)).toMatchObject({
    operation: { kind: 'stash', canAbort: false, canSkip: false },
    stashCount: 1,
    staged: [{ path: 'staged.txt' }],
  });
  expect(existsSync(join(repo, 'staged.txt'))).toBe(true);
});

const lines = (first: string, last: string) => `${first}\n2\n3\n4\n5\n6\n7\n8\n${last}\n`;
const staged = (repo: string) => git(repo, 'diff', '--cached', '--name-only').trim();

for (const action of ['apply', 'pop'] as const) {
  test(`${action} brings back what was staged as staged`, async () => {
    const repo = changed();
    git(repo, 'add', 'a.txt');
    write(repo, 'a.txt', 'A\nnot staged\n');
    const before = [status(repo), git(repo, 'diff', '--cached'), git(repo, 'diff')];
    await stash(repo, { action: 'push', includeUntracked: true });
    const [entry] = await stashes(repo);

    expect(await stash(repo, { action, oid: entry?.oid ?? '' })).toEqual(OK);

    expect([status(repo), git(repo, 'diff', '--cached'), git(repo, 'diff')]).toEqual(before);
    expect(await stashes(repo)).toHaveLength(action === 'pop' ? 0 : 1);
  });

  test(`${action} of a stash whose staged version no longer fits brings the files, says so and keeps the stash`, async () => {
    const repo = repository({ 'm.txt': lines('1', '9') });
    setAuthor(repo);
    write(repo, 'm.txt', lines('1', 'staged'));
    git(repo, 'add', 'm.txt');
    write(repo, 'm.txt', lines('1', 'nine'));
    await stash(repo, { action: 'push', includeUntracked: false });
    write(repo, 'm.txt', lines('1', 'nine'));
    git(repo, 'commit', '-qam', 'nine');
    const [entry] = await stashes(repo);

    expect(await stash(repo, { action, oid: entry?.oid ?? '' })).toMatchObject(failed('UNSTAGED'));

    expect([staged(repo), read(repo, 'm.txt')]).toEqual(['', lines('1', 'nine')]);
    expect(await stashes(repo)).toHaveLength(1);
    expect(git(repo, 'show', 'stash@{0}^2:m.txt')).toBe(lines('1', 'staged'));
  });
}

/** Index, files and status, which a refusal has to leave as they were. */
const everything = (repo: string) => [
  git(repo, 'ls-files', '-s', '-v'),
  status(repo),
  ...['f.txt', 'g.txt', 'new.txt'].map((path) => (existsSync(join(repo, path)) ? read(repo, path) : null)),
];

/** A repository with a stash that has a staged change of `f.txt`, and then the changes `dirty` makes. */
function stashedStaged(dirty: (repo: string) => void): string {
  const repo = repository({ 'f.txt': 'f\n', 'g.txt': 'g\n' });
  setAuthor(repo);
  write(repo, 'f.txt', 'stashed\n');
  git(repo, 'add', 'f.txt');
  git(repo, 'stash', 'push', '-q');
  dirty(repo);
  return repo;
}
const stage = (repo: string, path: string, content: string) => {
  write(repo, path, content);
  git(repo, 'add', path);
};

const DIRTY: Record<string, (repo: string) => void> = {
  'a staged change in another file': (repo) => stage(repo, 'g.txt', 'STAGED\n'),
  'a file staged and changed again': (repo) => {
    stage(repo, 'g.txt', 'STAGED\n');
    write(repo, 'g.txt', 'later\n');
  },
  'a staged new file': (repo) => stage(repo, 'new.txt', 'n\n'),
  'the same file staged': (repo) => stage(repo, 'f.txt', 'mine\n'),
  'the same file staged and changed again': (repo) => {
    stage(repo, 'f.txt', 'mine\n');
    write(repo, 'f.txt', 'more\n');
  },
  'the same file changed and not staged': (repo) => write(repo, 'f.txt', 'mine\n'),
  'a staged deletion': (repo) => git(repo, 'rm', '-q', 'g.txt'),
  'a file added with -N': (repo) => {
    write(repo, 'new.txt', 'n\n');
    git(repo, 'add', '-N', 'new.txt');
  },
};

for (const [what, dirty] of Object.entries(DIRTY)) {
  for (const action of ['apply', 'pop'] as const) {
    test(`${action} over ${what} leaves what plain git stash apply leaves, and keeps the stash`, async () => {
      const plain = stashedStaged(dirty);
      let isRefused = false;
      try {
        git(plain, 'stash', 'apply', '-q');
      } catch {
        isRefused = true;
      }
      const repo = stashedStaged(dirty);
      const before = everything(repo);
      const [entry] = await stashes(repo);

      const answer = await stash(repo, { action, oid: entry?.oid ?? '' });

      expect(everything(repo)).toEqual(everything(plain));
      if (isRefused && !status(plain).includes('UU')) expect(everything(repo)).toEqual(before);
      expect(answer.status).toBe(400);
      expect(await stashes(repo)).toHaveLength(1);
    });
  }
}

test('pop of a stash with nothing staged drops it, also over staged work', async () => {
  const repo = repository({ 'f.txt': 'f\n', 'g.txt': 'g\n' });
  setAuthor(repo);
  write(repo, 'f.txt', 'stashed\n');
  git(repo, 'stash', 'push', '-q');
  stage(repo, 'g.txt', 'STAGED\n');
  const [entry] = await stashes(repo);

  expect(await stash(repo, { action: 'pop', oid: entry?.oid ?? '' })).toEqual(OK);

  expect(status(repo)).toBe(' M f.txt\nM  g.txt');
  expect(await stashes(repo)).toEqual([]);
});

for (const setting of ['error', 'fix']) {
  test(`pop keeps what was staged byte for byte with apply.whitespace=${setting}`, async () => {
    const repo = repository({ 'f.txt': 'f\n' });
    setAuthor(repo);
    git(repo, 'config', 'apply.whitespace', setting);
    stage(repo, 'f.txt', 'trailing   \n');
    git(repo, 'stash', 'push', '-q');
    const [entry] = await stashes(repo);

    expect(await stash(repo, { action: 'pop', oid: entry?.oid ?? '' })).toEqual(OK);

    expect([git(repo, 'show', ':f.txt'), read(repo, 'f.txt'), status(repo)]).toEqual(['trailing   \n', 'trailing   \n', 'M  f.txt']);
    expect(await stashes(repo)).toEqual([]);
  });
}
