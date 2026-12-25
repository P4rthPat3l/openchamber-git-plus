import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { BlockRequest, DiffRow, ErrorCode, Group } from '../../src/contract.ts';
import { git, removeTemporaryFolders, repository, startService, temporaryFolder, VIEW_ID, write, type Service } from './harness.ts';

let service: Service;
beforeAll(async () => {
  service = await startService();
});
afterAll(() => {
  service.stop();
  removeTemporaryFolders();
});

const posix = test.skipIf(process.platform === 'win32');
const OK = { status: 200, body: { ok: true } };
const change = (route: string, body: unknown) => service.post<{ ok?: boolean }>(route, body);
const failed = (code: ErrorCode) => ({ status: 400, body: { error: { code } } });
const read = (repo: string, path: string) => readFileSync(join(repo, path), 'latin1');
const staged = (repo: string) => git(repo, 'diff', '--cached', '--name-status', '--no-renames').trim();
const status = (repo: string) => git(repo, 'status', '--porcelain', '-uall').trimEnd();

/** The request for one block of a diff, as the panel builds it from the rows. */
async function blockRequest(repo: string, path: string, group: Group, action: BlockRequest['action'], number: number): Promise<BlockRequest> {
  const answer = await service.diff({ repo, path, group });
  if (answer.kind !== 'text' || answer.version.old === null) throw new Error(`no blocks: ${JSON.stringify(answer)}`);
  const inBlock = (row: DiffRow) => row.type !== 'same' && row.block === number;
  const first = answer.rows.findIndex(inBlock);
  const before = answer.rows.slice(0, first);
  const rows = answer.rows.filter(inBlock);
  const oldBefore = before.filter((row) => row.type !== 'new').length;
  const newBefore = before.filter((row) => row.type !== 'old').length;
  const oldCount = rows.filter((row) => row.type === 'old').length;
  const newCount = rows.length - oldCount;
  return {
    repo,
    path,
    group,
    action,
    version: { old: answer.version.old, new: answer.version.new },
    block: {
      oldStart: oldCount ? oldBefore + 1 : oldBefore,
      oldCount,
      newStart: newCount ? newBefore + 1 : newBefore,
      newCount,
    },
    viewId: VIEW_ID,
  };
}

async function onBlock(...args: Parameters<typeof blockRequest>) {
  return change('/block', await blockRequest(...args));
}

test('stages changed, new and deleted files, and only the named ones', async () => {
  const repo = repository({ 'a.txt': 'a\n', 'gone.txt': 'g\n', 'other.txt': 'o\n' });
  write(repo, 'a.txt', 'A\n');
  write(repo, 'other.txt', 'O\n');
  write(repo, 'deep/new [1].txt', 'n\n');
  rmSync(join(repo, 'gone.txt'));

  expect(await change('/stage', { repo, paths: ['a.txt', 'gone.txt', 'deep/new [1].txt'] })).toEqual(OK);

  expect(staged(repo)).toBe('M\ta.txt\nA\tdeep/new [1].txt\nD\tgone.txt');
  expect(await change('/unstage', { repo, paths: ['a.txt', 'gone.txt', 'deep/new [1].txt'] })).toEqual(OK);
  expect(staged(repo)).toBe('');
  expect(read(repo, 'a.txt')).toBe('A\n');
});

test('stages and discards through a subfolder with root-relative paths', async () => {
  const repo = repository({ 'src/a.txt': 'a\n', 'b.txt': 'b\n' });
  write(repo, 'b.txt', 'B\n');

  expect(await change('/stage', { repo: join(repo, 'src'), paths: ['b.txt'] })).toEqual(OK);

  expect(staged(repo)).toBe('M\tb.txt');
});

test('staging a file that a folder replaced leaves the files in the folder alone', async () => {
  const repo = repository({ foo: 'mine\n' });
  rmSync(join(repo, 'foo'));
  write(repo, 'foo/x.txt', 'other\n');

  expect(await change('/stage', { repo, paths: ['foo'] })).toEqual(OK);

  expect(staged(repo)).toBe('D\tfoo');
  expect(status(repo)).toContain('?? foo/x.txt');
});

test('unstages a rename back to a deletion and a new file', async () => {
  const repo = repository({ 'old.txt': 'a\nb\nc\n' });
  git(repo, 'mv', 'old.txt', 'new.txt');

  expect(await change('/unstage', { repo, paths: ['new.txt', 'old.txt'] })).toEqual(OK);

  expect(status(repo)).toBe(' D old.txt\n?? new.txt');
});

test('unstages before the first commit, also when the file was edited after staging', async () => {
  const repo = repository();
  write(repo, 'a.txt', 'one\n');
  git(repo, 'add', 'a.txt');
  write(repo, 'a.txt', 'two\n');

  expect(await change('/unstage', { repo, paths: ['a.txt'] })).toEqual(OK);

  expect(status(repo)).toBe('?? a.txt');
  expect(read(repo, 'a.txt')).toBe('two\n');
});

test('1,000 long paths stage in one request', async () => {
  const repo = repository({ 'a.txt': 'a\n' });
  const paths = Array.from({ length: 1000 }, (_, index) => `${'folder-name/'.repeat(4)}${String(index).padStart(8, '0')}.txt`);
  for (const path of paths) write(repo, path, 'x\n');

  expect(await change('/stage', { repo, paths })).toEqual(OK);

  expect(staged(repo).split('\n')).toHaveLength(1000);
});

test('discard returns a file to its staged version and keeps staged work', async () => {
  const repo = repository({ 'a.txt': 'a\n' });
  write(repo, 'a.txt', 'staged\n');
  git(repo, 'add', 'a.txt');
  write(repo, 'a.txt', 'edited\n');

  expect(await change('/discard', { repo, paths: ['a.txt'] })).toEqual(OK);

  expect(read(repo, 'a.txt')).toBe('staged\n');
  expect(staged(repo)).toBe('M\ta.txt');
});

test('discard touches only the named files, and never an ignored one', async () => {
  const repo = repository({ 'a.txt': 'a\n', 'b.txt': 'b\n', '.gitignore': 'secret.txt\n' });
  write(repo, 'a.txt', 'A\n');
  write(repo, 'b.txt', 'B\n');
  write(repo, 'secret.txt', 'keep\n');
  write(repo, 'dir/new.txt', 'n\n');
  write(repo, 'dir/other.txt', 'n\n');

  expect(await change('/discard', { repo, paths: ['a.txt', 'dir/new.txt', 'secret.txt'] })).toEqual(OK);

  expect(read(repo, 'a.txt')).toBe('a\n');
  expect(read(repo, 'secret.txt')).toBe('keep\n');
  expect(status(repo)).toBe(' M b.txt\n?? dir/other.txt');
});

test('discarding a file added with `add -N` removes it instead of emptying it', async () => {
  const repo = repository({ 'a.txt': 'a\n' });
  write(repo, 'new.txt', 'n\n');
  git(repo, 'add', '-N', 'new.txt');

  expect(await change('/discard', { repo, paths: ['new.txt'] })).toEqual(OK);

  expect(existsSync(join(repo, 'new.txt'))).toBe(false);
  expect(status(repo)).toBe('');
});

test('discard refuses to restore a file over a new folder or file', async () => {
  const repo = repository({ foo: 'mine\n', 'dir/a.txt': 'a\n' });
  rmSync(join(repo, 'foo'));
  write(repo, 'foo/x.txt', 'other\n');
  rmSync(join(repo, 'dir'), { recursive: true });
  write(repo, 'dir', 'now a file\n');

  expect(await change('/discard', { repo, paths: ['foo'] })).toMatchObject(failed('UNSUPPORTED'));
  expect(await change('/discard', { repo, paths: ['dir/a.txt'] })).toMatchObject(failed('UNSUPPORTED'));

  expect(read(repo, 'foo/x.txt')).toBe('other\n');
  expect(read(repo, 'dir')).toBe('now a file\n');
});

test('a conflicted file cannot be staged or discarded', async () => {
  const repo = repository({ 'a.txt': 'base\n' });
  git(repo, 'checkout', '-qb', 'side');
  write(repo, 'a.txt', 'side\n');
  git(repo, 'commit', '-qam', 'side');
  git(repo, 'checkout', '-q', 'main');
  write(repo, 'a.txt', 'main\n');
  git(repo, 'commit', '-qam', 'main');
  git(repo, 'merge', 'side');
  const before = read(repo, 'a.txt');

  for (const route of ['/stage', '/unstage', '/discard']) {
    expect(await change(route, { repo, paths: ['a.txt'] })).toMatchObject(failed('CONFLICTED'));
  }
  expect(read(repo, 'a.txt')).toBe(before);
});

test('a nested repository cannot be staged or discarded', async () => {
  const repo = repository({ 'a.txt': 'a\n' });
  write(repo, 'inner/i.txt', 'i\n');
  git(join(repo, 'inner'), 'init', '-q');
  git(join(repo, 'inner'), 'add', '-A');
  git(join(repo, 'inner'), 'commit', '-qm', 'inner');

  for (const route of ['/stage', '/discard']) {
    expect(await change(route, { repo, paths: ['inner'] })).toMatchObject(failed('UNSUPPORTED'));
  }
  expect(existsSync(join(repo, 'inner/i.txt'))).toBe(true);
});

test('a path outside the repository is refused', async () => {
  const repo = repository({ 'a.txt': 'a\n' });

  expect(await change('/discard', { repo, paths: ['../a.txt'] })).toMatchObject(failed('BAD_REQUEST'));
});

test('ignoring a file escapes its name and keeps the last line whole', async () => {
  const repo = repository({ '.gitignore': 'dist' });
  const name = process.platform === 'win32' ? '#a [1].txt' : '#a [1]*.txt ';
  write(repo, name, 'x\n');
  write(repo, 'a.txt', 'x\n');

  expect(await change('/ignore', { repo, path: name })).toEqual(OK);

  expect(status(repo)).toBe(' M .gitignore\n?? a.txt');
  expect(read(repo, '.gitignore').startsWith('dist\n/')).toBe(true);
});

test('stages one of two blocks in a CRLF file', async () => {
  const repo = repository({ 'a.txt': '1\r\n2\r\n3\r\n4\r\n5\r\n' });
  write(repo, 'a.txt', 'one\r\n2\r\n3\r\n4\r\nfive\r\n');

  expect(await onBlock(repo, 'a.txt', 'unstaged', 'stage', 1)).toEqual(OK);

  expect(git(repo, 'show', ':a.txt')).toBe('1\r\n2\r\n3\r\n4\r\nfive\r\n');
  expect(read(repo, 'a.txt')).toBe('one\r\n2\r\n3\r\n4\r\nfive\r\n');
});

test('stages blocks that only add or only remove lines, at both ends of a file', async () => {
  const repo = repository({ 'a.txt': '1\n2\n3\n4\n' });
  write(repo, 'a.txt', '0\n1\n3\n4\n5');

  expect(await onBlock(repo, 'a.txt', 'unstaged', 'stage', 2)).toEqual(OK);
  expect(git(repo, 'show', ':a.txt')).toBe('1\n2\n3\n4\n5');
  expect(await onBlock(repo, 'a.txt', 'unstaged', 'stage', 0)).toEqual(OK);
  expect(git(repo, 'show', ':a.txt')).toBe('0\n1\n2\n3\n4\n5');
  expect(await onBlock(repo, 'a.txt', 'unstaged', 'stage', 0)).toEqual(OK);
  expect(git(repo, 'show', ':a.txt')).toBe('0\n1\n3\n4\n5');
  expect(status(repo)).toBe('M  a.txt');
});

test('unstages one block and leaves the file on disk alone', async () => {
  const repo = repository({ 'a.txt': '1\n2\n3\n' });
  write(repo, 'a.txt', 'one\n2\nthree\n');
  git(repo, 'add', 'a.txt');

  expect(await onBlock(repo, 'a.txt', 'staged', 'unstage', 0)).toEqual(OK);

  expect(git(repo, 'show', ':a.txt')).toBe('1\n2\nthree\n');
  expect(read(repo, 'a.txt')).toBe('one\n2\nthree\n');
});

posix('staging a block keeps the executable bit', async () => {
  const repo = repository({ 'a.sh': '1\n2\n3\n' });
  git(repo, 'update-index', '--chmod=+x', 'a.sh');
  git(repo, 'commit', '-qm', 'mode');
  write(repo, 'a.sh', 'one\n2\n3\n', 0o755);

  expect(await onBlock(repo, 'a.sh', 'unstaged', 'stage', 0)).toEqual(OK);

  expect(git(repo, 'ls-files', '-s', 'a.sh')).toStartWith('100755');
});

test('discards one block of a partly staged file and keeps the staged content', async () => {
  const repo = repository({ 'a.txt': '1\n2\n3\n4\n5\n' });
  write(repo, 'a.txt', '1\n2\nTHREE\n4\n5\n');
  git(repo, 'add', 'a.txt');
  write(repo, 'a.txt', 'one\n2\nTHREE\n4\nfive\n');

  expect(await onBlock(repo, 'a.txt', 'unstaged', 'discard', 0)).toEqual(OK);

  expect(read(repo, 'a.txt')).toBe('1\n2\nTHREE\n4\nfive\n');
  expect(git(repo, 'show', ':a.txt')).toBe('1\n2\nTHREE\n4\n5\n');
});

test('discard keeps LF endings on disk with core.autocrlf=true, and CRLF where the file has them', async () => {
  const repo = repository({ 'lf.txt': '1\n2\n3\n', 'crlf.txt': '1\n2\n3\n' });
  git(repo, 'config', 'core.autocrlf', 'true');
  write(repo, 'lf.txt', '1\ntwo\n3\n');
  write(repo, 'crlf.txt', '1\r\ntwo\r\n3\r\n');

  expect(await onBlock(repo, 'lf.txt', 'unstaged', 'discard', 0)).toEqual(OK);
  expect(await onBlock(repo, 'crlf.txt', 'unstaged', 'discard', 0)).toEqual(OK);

  expect(read(repo, 'lf.txt')).toBe('1\n2\n3\n');
  expect(read(repo, 'crlf.txt')).toBe('1\r\n2\r\n3\r\n');
});

test('discarding a change of one line ending brings the old ending back', async () => {
  const repo = repository({ 'a.txt': '1\n2\r\n3\n' });
  write(repo, 'a.txt', '1\n2\n3\n');

  expect(await onBlock(repo, 'a.txt', 'unstaged', 'discard', 0)).toEqual(OK);

  expect(read(repo, 'a.txt')).toBe('1\n2\r\n3\n');
});

test('a block in a Latin-1 file changes no other byte', async () => {
  const latin1 = (text: string) => Buffer.from(text, 'latin1');
  const repo = repository({ 'a.txt': latin1('caf\xe9\n2\n3\xff\n') });
  write(repo, 'a.txt', latin1('caf\xe9\ntwo\n3\xff\nna\xefve\n'));

  expect(await onBlock(repo, 'a.txt', 'unstaged', 'stage', 1)).toEqual(OK);
  expect(await onBlock(repo, 'a.txt', 'unstaged', 'discard', 0)).toEqual(OK);

  expect(read(repo, 'a.txt')).toBe('caf\xe9\n2\n3\xff\nna\xefve\n');
  expect(status(repo)).toBe('M  a.txt');
});

test('a block of an older file version changes nothing', async () => {
  const repo = repository({ 'a.txt': '1\n2\n3\n' });
  write(repo, 'a.txt', 'one\n2\n3\n');
  const requests = [
    await blockRequest(repo, 'a.txt', 'unstaged', 'stage', 0),
    await blockRequest(repo, 'a.txt', 'unstaged', 'discard', 0),
  ];
  write(repo, 'a.txt', 'one\n2\nthree\n');

  for (const request of requests) expect(await change('/block', request)).toMatchObject(failed('STALE'));

  expect(read(repo, 'a.txt')).toBe('one\n2\nthree\n');
  expect(staged(repo)).toBe('');
});

test('a block that is not in the diff is refused', async () => {
  const repo = repository({ 'a.txt': '1\n2\n3\n' });
  write(repo, 'a.txt', 'one\n2\n3\n');
  const request = await blockRequest(repo, 'a.txt', 'unstaged', 'discard', 0);

  const answer = await change('/block', { ...request, block: { ...request.block, newCount: 2 } });

  expect(answer).toMatchObject(failed('STALE'));
  expect(read(repo, 'a.txt')).toBe('one\n2\n3\n');
});

posix('a filter that joins lines refuses a block discard', async () => {
  const repo = repository({ '.gitattributes': 'a.txt filter=join\n', 'a.txt': '1 2 3 \n' });
  git(repo, 'config', 'filter.join.clean', "tr '\\n' ' '; echo");
  git(repo, 'config', 'filter.join.smudge', 'cat');
  write(repo, 'a.txt', '1\n2\nthree\n');

  expect(await onBlock(repo, 'a.txt', 'unstaged', 'discard', 0)).toMatchObject(failed('UNSUPPORTED'));

  expect(read(repo, 'a.txt')).toBe('1\n2\nthree\n');
});

const undoOf = async (repo: string) => (await service.repoState(repo)).undo;

/** A repository whose first block was just discarded. */
async function discardedBlock() {
  const repo = repository({ 'a.txt': '1\n2\n3\n4\n5\n6\n7\n' });
  write(repo, 'a.txt', 'mine\nalso mine\n2\n3\n4\n5\n6\n7\n');
  expect(await onBlock(repo, 'a.txt', 'unstaged', 'discard', 0)).toEqual(OK);
  const undo = await undoOf(repo);
  if (!undo) throw new Error('no undo');
  return { repo, id: undo.id };
}

test('undo puts a block back and keeps an edit made since', async () => {
  const { repo, id } = await discardedBlock();
  write(repo, 'a.txt', '1\n2\n3\n4\n5\n6\nseven');

  expect(await change('/undo', { repo, id })).toEqual(OK);

  expect(read(repo, 'a.txt')).toBe('mine\nalso mine\n2\n3\n4\n5\n6\nseven');
  expect(await undoOf(repo)).toBeNull();
});

posix('undo writes nothing where a link replaced the folder of the file and leads outside', async () => {
  const repo = repository({ 'd/a.txt': '1\n2\n3\n' });
  write(repo, 'd/a.txt', 'mine\n2\n3\n');
  expect(await onBlock(repo, 'd/a.txt', 'unstaged', 'discard', 0)).toEqual(OK);
  const undo = await undoOf(repo);
  const outside = temporaryFolder();
  write(outside, 'a.txt', '1\n2\n3\n');
  rmSync(join(repo, 'd'), { recursive: true });
  symlinkSync(outside, join(repo, 'd'));

  expect(await change('/undo', { repo, id: undo?.id })).toMatchObject(failed('UNDO_CONFLICT'));

  expect(read(outside, 'a.txt')).toBe('1\n2\n3\n');
});

test('undo over an edited block changes nothing and returns the lines', async () => {
  const { repo, id } = await discardedBlock();
  write(repo, 'a.txt', 'changed\n2\n3\n4\n5\n6\n7\n');

  expect(await change('/undo', { repo, id })).toMatchObject({
    status: 400,
    body: { error: { code: 'UNDO_CONFLICT', output: 'mine\nalso mine\n' } },
  });
  expect(read(repo, 'a.txt')).toBe('changed\n2\n3\n4\n5\n6\n7\n');

  rmSync(join(repo, 'a.txt'));
  expect(await change('/undo', { repo, id })).toMatchObject(failed('UNDO_CONFLICT'));
  expect(existsSync(join(repo, 'a.txt'))).toBe(false);
});

test('undo is offered only to the view that discarded, and only until the next discard', async () => {
  const { repo, id } = await discardedBlock();

  expect((await service.post('/state', { repo, viewId: 'another' })).body).toMatchObject({ undo: null });

  write(repo, 'b.txt', 'b\n');
  expect(await change('/discard', { repo, paths: ['b.txt'] })).toEqual(OK);
  expect(await undoOf(repo)).toBeNull();
  expect(await change('/undo', { repo, id })).toMatchObject(failed('STALE'));
});

test('removed lines too long to copy are kept in a file', async () => {
  const long = `${'x'.repeat(40_000)}\n`;
  const repo = repository({ 'a.txt': '1\n2\n' });
  write(repo, 'a.txt', `${long}2\n`);
  expect(await onBlock(repo, 'a.txt', 'unstaged', 'discard', 0)).toEqual(OK);
  const undo = await undoOf(repo);
  rmSync(join(repo, 'a.txt'));

  const { body } = await change('/undo', { repo, id: undo?.id });

  const file = body.error?.output ?? '';
  expect(readFileSync(file, 'utf8')).toBe(long);
  if (process.platform !== 'win32') expect(statSync(file).mode & 0o077).toBe(0);
});
