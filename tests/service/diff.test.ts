import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chmodSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { DiffAnswer } from '../../src/contract.ts';
import { git, removeTemporaryFolders, repository, startService, temporaryFolder, write, type Service } from './harness.ts';

let service: Service;
beforeAll(async () => {
  service = await startService();
});
afterAll(() => {
  service.stop();
  removeTemporaryFolders();
});

/** One line per row, such as `-2 two` or `+2 TWO`. */
function rows(answer: DiffAnswer): string[] {
  if (answer.kind !== 'text') throw new Error(`expected a text diff, got ${answer.kind}`);
  return answer.rows.map((row) => {
    const mark = row.noNewline ? ' (no newline)' : '';
    if (row.type === 'same') return ` ${row.oldNo},${row.newNo} ${row.text}${mark}`;
    return `${row.type === 'old' ? `-${row.oldNo}` : `+${row.newNo}`} ${row.text}${mark}`;
  });
}

const posix = test.skipIf(process.platform === 'win32');

test('staged and unstaged diffs of one file differ', async () => {
  const repo = repository({ 'a.txt': 'one\ntwo\n' });
  write(repo, 'a.txt', 'one\nTWO\n');
  git(repo, 'add', 'a.txt');
  write(repo, 'a.txt', 'one\nTWO\nthree\n');

  const staged = await service.diff({ repo, path: 'a.txt', group: 'staged' });
  const unstaged = await service.diff({ repo, path: 'a.txt', group: 'unstaged' });

  expect(rows(staged)).toEqual([' 1,1 one', '-2 two', '+2 TWO']);
  expect(rows(unstaged)).toEqual([' 1,1 one', ' 2,2 TWO', '+3 three']);
});

test('an untracked file is all added lines', async () => {
  const repo = repository();
  write(repo, 'new.txt', 'a\nb');

  expect(rows(await service.diff({ repo, path: 'new.txt', group: 'unstaged' }))).toEqual(['+1 a', '+2 b (no newline)']);
});

test('a deleted file is all removed lines', async () => {
  const repo = repository({ 'a.txt': 'a\nb\n' });
  rmSync(join(repo, 'a.txt'));

  expect(rows(await service.diff({ repo, path: 'a.txt', group: 'unstaged' }))).toEqual(['-1 a', '-2 b']);
});

test('a rename with one edited line shows one line changed', async () => {
  const repo = repository({ 'old.txt': 'a\nb\nc\nd\ne\n' });
  git(repo, 'mv', 'old.txt', 'new.txt');
  write(repo, 'new.txt', 'a\nb\nC\nd\ne\n');
  git(repo, 'add', 'new.txt');

  const answer = await service.diff({ repo, path: 'new.txt', origPath: 'old.txt', group: 'staged' });

  expect(answer).toMatchObject({ kind: 'text', renamedFrom: 'old.txt' });
  expect(rows(answer)).toEqual([' 1,1 a', ' 2,2 b', '-3 c', '+3 C', ' 4,4 d', ' 5,5 e']);
});

test('a binary file reports its size', async () => {
  const repo = repository({ 'a.bin': Buffer.from([0, 1]) });
  write(repo, 'a.bin', Buffer.from([0, 1, 2, 3, 4]));
  write(repo, 'b.bin', Buffer.from([0, 1, 2]));

  expect(await service.diff({ repo, path: 'a.bin', group: 'unstaged' })).toEqual({ kind: 'binary', bytes: 5 });
  expect(await service.diff({ repo, path: 'b.bin', group: 'unstaged' })).toEqual({ kind: 'binary', bytes: 3 });
});

test('a picture brings the versions that exist, and none when they are too large', async () => {
  const [before, after] = [Buffer.from([0x89, 0, 1]), Buffer.from([0x89, 0, 1, 2])];
  const repo = repository({ 'a.png': before, 'gone.JPG': before, 'big.png': before });
  write(repo, 'a.png', after);
  write(repo, 'new.webp', after);
  write(repo, 'big.png', Buffer.alloc(5_500_000));
  rmSync(join(repo, 'gone.JPG'));
  const side = (type: string, content: Buffer) => ({ url: `data:image/${type};base64,${content.toString('base64')}`, bytes: content.length });
  const diff = (path: string, group: 'staged' | 'unstaged' = 'unstaged') => service.diff({ repo, path, group });

  const changed: DiffAnswer = { kind: 'binary', bytes: 4, images: { old: side('png', before), new: side('png', after) } };
  expect(await diff('a.png')).toEqual(changed);
  expect(await diff('new.webp')).toEqual({ kind: 'binary', bytes: 4, images: { old: null, new: side('webp', after) } });
  expect(await diff('gone.JPG')).toEqual({ kind: 'binary', bytes: 3, images: { old: side('jpeg', before), new: null } });
  expect(await diff('big.png')).toEqual({ kind: 'binary', bytes: 5_500_000 });

  git(repo, 'add', 'a.png');
  expect(await diff('a.png', 'staged')).toEqual(changed);
});

posix('a mode-only change names both modes', async () => {
  const repo = repository({ 'run.sh': 'echo\n' });
  chmodSync(join(repo, 'run.sh'), 0o755);

  expect(await service.diff({ repo, path: 'run.sh', group: 'unstaged' })).toEqual({
    kind: 'mode',
    from: '100644',
    to: '100755',
  });
});

test('CRLF lines are shown without the carriage return', async () => {
  const repo = repository({ 'a.txt': 'one\r\ntwo\r\n' });
  write(repo, 'a.txt', 'one\r\nTWO\r\n');

  expect(rows(await service.diff({ repo, path: 'a.txt', group: 'unstaged' }))).toEqual([' 1,1 one', '-2 two', '+2 TWO']);
});

test('a missing final newline is marked on the side that lacks it', async () => {
  const repo = repository({ 'a.txt': 'one\ntwo' });
  write(repo, 'a.txt', 'one\ntwo\n');

  expect(rows(await service.diff({ repo, path: 'a.txt', group: 'unstaged' }))).toEqual([
    ' 1,1 one',
    '-2 two (no newline)',
    '+2 two',
  ]);
});

test('separate blocks stay separate with diff.interHunkContext set', async () => {
  const repo = repository({ 'a.txt': '1\n2\n\n4\n5\n' });
  git(repo, 'config', 'diff.interHunkContext', '3');
  git(repo, 'config', 'diff.suppressBlankEmpty', 'true');
  write(repo, 'a.txt', 'one\n2\n\n4\nfive\n');

  const answer = await service.diff({ repo, path: 'a.txt', group: 'unstaged' });

  if (answer.kind !== 'text') throw new Error(answer.kind);
  expect(answer.rows.flatMap((row) => (row.type === 'same' ? [] : [row.block]))).toEqual([0, 0, 1, 1]);
  expect(rows(answer).at(-1)).toBe('+5 five');
});

test('the versions name the two sides that are shown', async () => {
  const repo = repository({ 'a.txt': 'one\n' });
  write(repo, 'a.txt', 'two\n');

  const answer = await service.diff({ repo, path: 'a.txt', group: 'unstaged' });

  if (answer.kind !== 'text') throw new Error(answer.kind);
  expect(answer.version).toEqual({
    old: git(repo, 'rev-parse', ':a.txt').trim(),
    new: new Bun.CryptoHasher('sha1').update('two\n').digest('hex'),
  });
});

test('a diff above 3,000 changed lines loads only when forced', async () => {
  const repo = repository({ 'a.txt': '' });
  write(repo, 'a.txt', 'line\n'.repeat(3001));
  write(repo, 'b.txt', 'line\n'.repeat(3001));

  for (const path of ['a.txt', 'b.txt']) {
    expect(await service.diff({ repo, path, group: 'unstaged' })).toEqual({ kind: 'large', changedLines: 3001 });
    expect(rows(await service.diff({ repo, path, group: 'unstaged', force: true }))).toHaveLength(3001);
  }
});

test('a side above 5 MB is never shown', async () => {
  const repo = repository({ 'a.txt': 'small\n' });
  write(repo, 'a.txt', `${'x'.repeat(5 * 1024 * 1024)}\n`);

  expect(await service.diff({ repo, path: 'a.txt', group: 'unstaged', force: true })).toEqual({ kind: 'too-large' });
});

test('a moved submodule names both commits', async () => {
  const inner = repository({ 'i.txt': 'one\n' });
  const repo = repository({ 'a.txt': 'a\n' });
  git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner, 'vendor');
  git(repo, 'commit', '-qm', 'submodule');
  const before = git(join(repo, 'vendor'), 'rev-parse', '--short=7', 'HEAD').trim();
  write(repo, 'vendor/i.txt', 'two\n');
  git(join(repo, 'vendor'), 'commit', '-qam', 'two');
  const after = git(join(repo, 'vendor'), 'rev-parse', '--short=7', 'HEAD').trim();

  expect(await service.diff({ repo, path: 'vendor', group: 'unstaged' })).toEqual({
    kind: 'submodule',
    from: before,
    to: after,
  });
});

posix('an untracked symlink shows its target and never the file it points to', async () => {
  const outside = temporaryFolder();
  write(outside, 'secret.txt', 'do not read\n');
  const repo = repository({ 'a.txt': 'a\n' });
  symlinkSync(join(outside, 'secret.txt'), join(repo, 'link'));

  expect(rows(await service.diff({ repo, path: 'link', group: 'unstaged' }))).toEqual([
    `+1 ${join(outside, 'secret.txt')} (no newline)`,
  ]);
});

test('an ignored file and Git internals are never read', async () => {
  const repo = repository({ '.gitignore': 'secret.txt\n' });
  write(repo, 'secret.txt', 'do not read\n');

  for (const path of ['secret.txt', '.git/config']) {
    expect(rows(await service.diff({ repo, path, group: 'unstaged' }))).toEqual([]);
  }
});

test('a file replaced by a folder of the same name shows only its own lines', async () => {
  const repo = repository({ foo: 'mine\n' });
  git(repo, 'rm', '-q', 'foo');
  write(repo, 'foo/x.txt', 'other file\n');
  git(repo, 'add', '-A');

  expect(rows(await service.diff({ repo, path: 'foo', group: 'staged' }))).toEqual(['-1 mine']);
});

posix('a file that became a symlink shows both sides', async () => {
  const repo = repository({ 'a.txt': 'a\n', link: 'was a file\n' });
  rmSync(join(repo, 'link'));
  symlinkSync('a.txt', join(repo, 'link'));

  expect(rows(await service.diff({ repo, path: 'link', group: 'unstaged' }))).toEqual([
    '-1 was a file',
    '+1 a.txt (no newline)',
  ]);
});

posix('a file name with a backslash opens', async () => {
  const repo = repository({ '\\x': 'one\n' });
  write(repo, '\\x', 'two\n');

  expect(rows(await service.diff({ repo, path: '\\x', group: 'unstaged' }))).toEqual(['-1 one', '+1 two']);
});

test('a change of line endings is named', async () => {
  const repo = repository({ 'a.txt': 'one\r\ntwo\r\n', 'b.txt': 'one\n' });
  write(repo, 'a.txt', 'one\ntwo\n');
  write(repo, 'b.txt', 'one\r\n');

  expect(await service.diff({ repo, path: 'a.txt', group: 'unstaged' })).toMatchObject({ lineEndings: 'CRLF to LF' });
  expect(await service.diff({ repo, path: 'b.txt', group: 'unstaged' })).toMatchObject({ lineEndings: 'LF to CRLF' });
});

test('a SHA-256 repository shows an added file', async () => {
  const repo = temporaryFolder();
  git(repo, 'init', '-q', '--object-format=sha256');
  write(repo, 'a.txt', 'one\n');
  git(repo, 'add', 'a.txt');

  expect(rows(await service.diff({ repo, path: 'a.txt', group: 'staged' }))).toEqual(['+1 one']);
});

test('an answer too big for the host is not sent', async () => {
  const lines = (character: string) => `${character.repeat(4000)}\n`.repeat(1000);
  const repo = repository({ 'a.txt': lines('a') });
  write(repo, 'a.txt', lines('b'));

  expect(await service.diff({ repo, path: 'a.txt', group: 'unstaged' })).toEqual({ kind: 'too-large' });
});

test('an added submodule and one with uncommitted edits keep their commits', async () => {
  const inner = repository({ 'i.txt': 'one\n' });
  const repo = repository({ 'a.txt': 'a\n' });
  git(repo, 'config', 'diff.submodule', 'log');
  git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner, 'vendor');
  const commit = git(inner, 'rev-parse', '--short=7', 'HEAD').trim();

  expect(await service.diff({ repo, path: 'vendor', group: 'staged' })).toEqual({ kind: 'submodule', from: '', to: commit });

  git(repo, 'commit', '-qm', 'submodule');
  write(repo, 'vendor/i.txt', 'edited\n');

  expect(await service.diff({ repo, path: 'vendor', group: 'unstaged' })).toEqual({ kind: 'submodule', from: commit, to: commit });
});
