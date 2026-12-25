import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chmodSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import type { CompareAnswer, CompareDiffRequest, CompareRequest, DiffAnswer, ErrorCode } from '../../src/contract.ts';
import { git, removeTemporaryFolders, repository, setAuthor, startService, temporaryFolder, write, type Service } from './harness.ts';

let service: Service;
beforeAll(async () => {
  service = await startService();
});
afterAll(() => {
  service.stop();
  removeTemporaryFolders();
});

const failed = (code: ErrorCode) => ({ status: 400, body: { error: { code } } });
const head = (repo: string, ref = 'HEAD') => git(repo, 'rev-parse', ref).trim();

function commit(repo: string, message: string, files: Record<string, string> = {}): string {
  for (const [path, content] of Object.entries(files)) write(repo, path, content);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '--allow-empty', '-m', message);
  return head(repo);
}

/** `main` with one commit, and `feature` switched to from it. */
function branched(files: Record<string, string | Buffer> = { 'a.txt': 'a\n' }): string {
  const repo = repository(files);
  setAuthor(repo);
  git(repo, 'switch', '-qc', 'feature');
  return repo;
}

const compare = async (repo: string, request: Partial<CompareRequest> = {}) =>
  (await service.post<CompareAnswer>('/compare', { repo, limit: 200, ...request })).body;

async function compared(repo: string, request: Partial<CompareRequest> = {}) {
  const answer = await compare(repo, request);
  if (answer.kind !== 'compared') throw new Error(`expected a comparison, got ${JSON.stringify(answer)}`);
  return answer;
}

const listed = async (repo: string, request: Partial<CompareRequest> = {}) =>
  (await compared(repo, request)).files.map(({ status, path, origPath }) => `${status} ${origPath ? `${origPath} > ` : ''}${path}`);

const diff = async (repo: string, request: Omit<CompareDiffRequest, 'repo'>) =>
  (await service.post<DiffAnswer>('/compare/diff', { repo, ...request })).body;

const changed = (answer: DiffAnswer) => {
  if (answer.kind !== 'text') throw new Error(`expected a text diff, got ${answer.kind}`);
  return answer.rows.flatMap((row) => (row.type === 'same' ? [] : [`${row.type === 'old' ? '-' : '+'}${row.text}`]));
};

test('lists committed, staged, unstaged and new files since the branch left, and not what the base gained', async () => {
  const repo = branched({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n', '.gitignore': 'ignored.log\n' });
  const from = head(repo);
  commit(repo, 'committed', { 'committed.txt': 'one\ntwo\n' });
  git(repo, 'switch', '-q', 'main');
  commit(repo, 'main moves on', { 'main-only.txt': 'm\n' });
  git(repo, 'switch', '-q', 'feature');
  write(repo, 'a.txt', 'staged\n');
  git(repo, 'add', 'a.txt');
  write(repo, 'b.txt', 'unstaged\n');
  rmSync(join(repo, 'c.txt'));
  write(repo, 'new.txt', 'n\n');
  write(repo, 'ignored.log', 'x\n');

  const answer = await compared(repo);

  expect(answer).toMatchObject({ base: 'refs/heads/main', from, commits: 1, total: 5, matching: 5, additions: 5, deletions: 3 });
  expect(await listed(repo)).toEqual(['M a.txt', 'M b.txt', 'D c.txt', 'A committed.txt', '? new.txt']);
  expect(changed(await diff(repo, { from, path: 'b.txt' }))).toEqual(['-b', '+unstaged']);
  expect(changed(await diff(repo, { from, path: 'committed.txt' }))).toEqual(['+one', '+two']);
  expect(changed(await diff(repo, { from, path: 'new.txt' }))).toEqual(['+n']);
});

test('prefers the remote copy of the default branch, and on the default branch its upstream', async () => {
  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  commit(repo, 'local only', { 'local.txt': 'l\n' });

  expect(await compared(repo)).toMatchObject({ base: 'refs/remotes/origin/main', commits: 1 });
  git(repo, 'switch', '-qc', 'feature');
  expect(await compared(repo)).toMatchObject({ base: 'refs/remotes/origin/main', commits: 1 });
  expect(await compared(repo, { base: 'refs/heads/main' })).toMatchObject({ base: 'refs/heads/main', commits: 0, total: 0 });
});

test('a renamed file is one entry with both names', async () => {
  const repo = branched({ 'old.txt': 'a\nb\nc\nd\ne\n' });
  git(repo, 'mv', 'old.txt', 'new.txt');
  commit(repo, 'rename');
  write(repo, 'new.txt', 'a\nb\nC\nd\ne\n');
  const { from } = await compared(repo);

  expect(await listed(repo)).toEqual(['R old.txt > new.txt']);
  expect(changed(await diff(repo, { from, path: 'new.txt', origPath: 'old.txt' }))).toEqual(['-c', '+C']);
});

test('a file that was only touched is not listed, and the index is not written', async () => {
  const repo = branched({ 'a.txt': 'a\n', 'bin.dat': 'x\0y', 'z.txt': 'z\n' });
  write(repo, 'z.txt', 'changed\n');
  const later = new Date(Date.now() + 5000);
  utimesSync(join(repo, 'a.txt'), later, later);
  utimesSync(join(repo, 'bin.dat'), later, later);
  const index = readFileSync(join(repo, '.git/index'));

  const answer = await compared(repo);

  expect(answer.files.map(({ path, additions, deletions }) => [path, additions, deletions])).toEqual([['z.txt', 1, 1]]);
  expect(readFileSync(join(repo, '.git/index')).equals(index)).toBe(true);
});

test('a file taken out of the index but still on disk is compared with the disk', async () => {
  const repo = branched({ 'same.txt': 's\n', 'edited.txt': 'e\n' });
  git(repo, 'rm', '-q', '--cached', 'same.txt', 'edited.txt');
  write(repo, 'edited.txt', 'e\nmore\n');
  const index = readFileSync(join(repo, '.git/index'));
  const { from } = await compared(repo);

  expect(await listed(repo)).toEqual(['M edited.txt']);
  expect(changed(await diff(repo, { from, path: 'edited.txt' }))).toEqual(['+more']);
  expect(changed(await diff(repo, { from, path: 'same.txt' }))).toEqual([]);
  expect(readFileSync(join(repo, '.git/index')).equals(index)).toBe(true);
});

test('a conflicted file is listed once, with its markers', async () => {
  const repo = branched({ 'a.txt': 'one\n', 'gone.txt': 'g\n' });
  const from = head(repo);
  commit(repo, 'feature edits', { 'a.txt': 'feature\n', 'gone.txt': 'kept\n' });
  git(repo, 'switch', '-q', 'main');
  write(repo, 'a.txt', 'main\n');
  git(repo, 'rm', '-q', 'gone.txt');
  commit(repo, 'main edits');
  git(repo, 'switch', '-q', 'feature');
  git(repo, 'merge', '-q', 'main');

  const answer = await compared(repo, { base: 'refs/heads/main' });

  // The merge base of a stopped merge is still where the branch left.
  expect(answer.from).toBe(from);
  expect(await listed(repo, { base: 'refs/heads/main' })).toEqual(['M a.txt', 'M gone.txt']);
  expect(changed(await diff(repo, { from, path: 'a.txt' }))).toContain('+<<<<<<< HEAD');
});

test('submodules and nested repositories keep their kind', async () => {
  const inner = repository({ 's.txt': 's\n' });
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner, 'sub');
  commit(repo, 'add submodule');
  git(repo, 'switch', '-qc', 'feature');
  setAuthor(join(repo, 'sub'));
  commit(join(repo, 'sub'), 'inner change', { 's.txt': 'S\n' });
  git(repo, 'init', '-q', 'nested');
  commit(join(repo, 'nested'), 'nested');
  const { from, files } = await compared(repo);

  expect(files.map(({ path, kind }) => [path, kind])).toEqual([['nested', 'nested'], ['sub', 'file']]);
  expect((await diff(repo, { from, path: 'sub' })).kind).toBe('submodule');
});

test('filters and limits the files, and counts all of them', async () => {
  const repo = branched();
  for (let index = 0; index < 5; index += 1) write(repo, `file-${index}.txt`, 'x\n');
  write(repo, 'other.md', 'y\n');

  const page = await compared(repo, { filter: 'FILE', limit: 2 });

  expect(page).toMatchObject({ matching: 5, total: 6, additions: 6 });
  expect(page.files.map(({ path }) => path)).toEqual(['file-0.txt', 'file-1.txt']);
});

test('the fingerprint of a file changes with its content, and not with another file', async () => {
  const repo = branched();
  commit(repo, 'two files', { 'x.txt': 'x\n', 'y.txt': 'y\n' });
  const before = (await compared(repo)).files;
  write(repo, 'x.txt', 'x\nmore\n');
  const after = (await compared(repo)).files;

  expect(after[0]?.fingerprint).not.toBe(before[0]?.fingerprint);
  expect(after[1]?.fingerprint).toBe(before[1]?.fingerprint);
});

test('says when there is no commit, no base, no common commit or no such base', async () => {
  const unborn = repository();
  write(unborn, 'a.txt', 'a\n');
  expect(await compare(unborn)).toEqual({ kind: 'no-commits' });

  const trunk = repository({ 'a.txt': 'a\n' });
  git(trunk, 'branch', '-m', 'trunk');
  expect(await compare(trunk)).toEqual({ kind: 'no-base' });

  const alone = repository({ 'a.txt': 'a\n' });
  // The default branch without an upstream has nothing to be compared with.
  expect(await compare(alone)).toEqual({ kind: 'no-base' });
  setAuthor(alone);
  git(alone, 'switch', '-q', '--orphan', 'island');
  commit(alone, 'island', { 'b.txt': 'b\n' });
  expect(await compare(alone)).toEqual({ kind: 'unrelated', base: 'refs/heads/main' });

  expect(await service.post('/compare', { repo: alone, base: 'refs/heads/deleted', limit: 1 })).toMatchObject(failed('BAD_REQUEST'));
});

test('refuses a path outside the repository', async () => {
  const repo = branched();

  expect(await service.post('/compare/diff', { repo, from: head(repo), path: '../secret' })).toMatchObject(failed('BAD_REQUEST'));
});

test('ignores whitespace in one diff, and says when nothing else differs', async () => {
  const repo = branched({ 'indent.txt': 'a\nb\n', 'mixed.txt': 'a\nb\n' });
  write(repo, 'indent.txt', '  a\nb\r\n');
  write(repo, 'mixed.txt', '  a\nB\n');
  const { from, files } = await compared(repo);

  // The list does not ignore whitespace.
  expect(files.map(({ path, additions }) => [path, additions])).toEqual([['indent.txt', 2], ['mixed.txt', 2]]);
  const indent = await diff(repo, { from, path: 'indent.txt', ignoreWhitespace: true });
  expect(indent).toMatchObject({ kind: 'text', rows: [], isWhitespaceOnly: true });
  const mixed = await diff(repo, { from, path: 'mixed.txt', ignoreWhitespace: true });
  expect(changed(mixed)).toEqual(['-b', '+B']);
  expect(mixed).not.toHaveProperty('isWhitespaceOnly');
});

test('every diff can ignore whitespace', async () => {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  write(repo, 'a.txt', '  a\n');
  const only = { kind: 'text', rows: [], isWhitespaceOnly: true };
  const post = async (route: string, request: object) => (await service.post(route, { repo, path: 'a.txt', ignoreWhitespace: true, ...request })).body;

  expect(await post('/diff', { group: 'unstaged' })).toMatchObject(only);
  git(repo, 'add', 'a.txt');
  expect(await post('/diff', { group: 'staged' })).toMatchObject(only);
  git(repo, 'stash', 'push', '-q');
  expect(await post('/stash/diff', { oid: head(repo, 'stash@{0}'), isUntracked: false })).toMatchObject(only);
  git(repo, 'stash', 'pop', '-q');
  commit(repo, 'indent');
  expect(await post('/commit/diff', { oid: head(repo) })).toMatchObject(only);
});

test.skipIf(process.platform === 'win32')('a link that was only touched is not listed', async () => {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  symlinkSync('a.txt', join(repo, 'link'));
  commit(repo, 'link');
  git(repo, 'switch', '-qc', 'feature');
  renameSync(join(repo, 'link'), join(repo, 'moved'));
  renameSync(join(repo, 'moved'), join(repo, 'link'));

  expect((await compared(repo)).total).toBe(0);
});

test('a file whose content is as in the base is not listed, and moves no other count', async () => {
  const repo = branched({ 'a.txt': 'a\n', 'crlf.txt': 'c\n', 'z.txt': '1\n' });
  write(repo, 'a.txt', 'b\n');
  git(repo, 'add', 'a.txt');
  write(repo, 'a.txt', 'a\n');
  git(repo, 'config', 'core.autocrlf', 'true');
  write(repo, 'crlf.txt', 'c\r\n');
  write(repo, 'z.txt', '1\n2\n3\n');

  const answer = await compared(repo);

  expect(answer.files.map(({ path, additions, deletions }) => [path, additions, deletions])).toEqual([['z.txt', 2, 0]]);
  expect(answer).toMatchObject({ total: 1, additions: 2, deletions: 0 });
});

test('answers about the open file where the list leaves it out', async () => {
  const repo = branched();
  write(repo, 'one.txt', '1\n');
  write(repo, 'two.txt', '2\n');

  expect((await compared(repo, { filter: 'one', open: 'two.txt' })).open).toMatchObject({ path: 'two.txt', file: { status: '?' } });
  expect((await compared(repo, { limit: 1, open: 'two.txt' })).open).toMatchObject({ file: { path: 'two.txt' } });
  expect((await compared(repo, { open: 'a.txt' })).open).toEqual({ path: 'a.txt', file: null });
  expect(await compared(repo)).not.toHaveProperty('open');
});

test('the fingerprint of a submodule changes when it commits again', async () => {
  const inner = repository({ 's.txt': 's\n' });
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner, 'sub');
  commit(repo, 'add submodule');
  git(repo, 'switch', '-qc', 'feature');
  setAuthor(join(repo, 'sub'));
  commit(join(repo, 'sub'), 'first', { 's.txt': '1\n' });
  const before = (await compared(repo)).files[0]?.fingerprint;
  commit(join(repo, 'sub'), 'second', { 's.txt': '2\n' });

  expect((await compared(repo)).files[0]?.fingerprint).not.toBe(before);
});

test('reads a missing index as an empty one', async () => {
  const repo = branched({ 'same.txt': 's\n', 'edited.txt': 'e\n' });
  write(repo, 'edited.txt', 'e\nmore\n');
  rmSync(join(repo, '.git/index'));
  const { from } = await compared(repo);

  expect(await listed(repo)).toEqual(['M edited.txt']);
  expect(changed(await diff(repo, { from, path: 'edited.txt' }))).toEqual(['+more']);

  const bare = temporaryFolder();
  git(repo, 'worktree', 'add', '-q', '--no-checkout', '--detach', bare);
  expect(await listed(bare, { base: 'refs/heads/main' })).toEqual(['D edited.txt', 'D same.txt']);
});

test('compares more files taken out of the index than a command line holds', async () => {
  const names = Array.from({ length: 11_000 }, (_, index) => `${'n'.repeat(200)}-${String(index).padStart(5, '0')}`);
  const repo = branched(Object.fromEntries(names.map((name) => [name, 'x\n'])));
  git(repo, 'rm', '-r', '-q', '--cached', '.');
  write(repo, names[0] ?? '', 'changed\n');

  expect(await compared(repo)).toMatchObject({ total: 1, additions: 1, deletions: 1 });
}, 60_000);

test('looking at a file taken out of the index writes nothing of it to the repository', async () => {
  const repo = branched({ 'a.txt': 'a\n' });
  git(repo, 'rm', '-q', '--cached', 'a.txt');
  write(repo, 'a.txt', 'a\nnot committed\n');
  const oid = git(repo, 'hash-object', 'a.txt').trim();
  const { from } = await compared(repo);
  await diff(repo, { from, path: 'a.txt' });

  expect(() => git(repo, 'cat-file', '-e', oid)).toThrow();
});

test('line endings that Git refuses to store do not hide the list', async () => {
  const repo = branched({ 'a.txt': 'a\n' });
  git(repo, 'rm', '-q', '--cached', 'a.txt');
  git(repo, 'config', 'core.autocrlf', 'true');
  git(repo, 'config', 'core.safecrlf', 'true');
  write(repo, 'a.txt', 'a\r\nb\n');

  expect(await listed(repo)).toEqual(['M a.txt']);
});

// The superuser reads every file, and Windows has no such permission.
test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a file that cannot be read is listed without counts', async () => {
  const repo = branched({ 'taken.txt': 't\n', 'edited.txt': 'e\n', 'z.txt': 'z\n' });
  git(repo, 'rm', '-q', '--cached', 'taken.txt');
  write(repo, 'taken.txt', 'changed\n');
  write(repo, 'edited.txt', 'changed\n');
  write(repo, 'z.txt', 'changed\n');
  chmodSync(join(repo, 'taken.txt'), 0);
  chmodSync(join(repo, 'edited.txt'), 0);

  expect(await listed(repo)).toEqual(['M edited.txt', 'M taken.txt', 'M z.txt']);
});
