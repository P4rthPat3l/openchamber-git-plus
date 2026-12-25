import { afterAll, beforeAll, expect, test } from 'bun:test';
import { symlinkSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import type { BlameAnswer, BlameRequest } from '../../src/contract.ts';
import { git, removeTemporaryFolders, repository, setAuthor, startService, write, type Service } from './harness.ts';

let service: Service;
beforeAll(async () => {
  service = await startService();
});
afterAll(() => {
  service.stop();
  removeTemporaryFolders();
});

const head = (repo: string) => git(repo, 'rev-parse', 'HEAD').trim();

function commit(repo: string, message: string, files: Record<string, string | Buffer> = {}): string {
  for (const [path, content] of Object.entries(files)) write(repo, path, content);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '--allow-empty', '-m', message);
  return head(repo);
}

const post = async (repo: string, request: Omit<BlameRequest, 'repo'>) => service.post<BlameAnswer>('/blame', { repo, ...request });

/** Each line as `subject|text`, with the name the file had where it differs from the one asked for. */
async function blame(repo: string, request: Omit<BlameRequest, 'repo'>) {
  const { body } = await post(repo, request);
  if (body.kind !== 'text') throw new Error(`expected lines, got ${JSON.stringify(body)}`);
  return body.lines.map(({ text, commit: index }) => {
    const from = body.commits[index];
    if (!from) throw new Error('a line without a commit');
    const name = from.path === request.path ? '' : ` (${from.path})`;
    return `${from.oid ? from.subject : 'Not committed'}${name}|${text}`;
  });
}

test('names who wrote each line, on disk and in a commit', async () => {
  const repo = repository({ 'a.txt': 'one\ntwo\n' });
  setAuthor(repo);
  const second = commit(repo, 'second', { 'a.txt': 'one\nTWO\nthree\n' });
  write(repo, 'a.txt', 'one\nTWO\nthree\nfour\n');

  expect(await blame(repo, { path: 'a.txt' })).toEqual(['base|one', 'second|TWO', 'second|three', 'Not committed|four']);
  expect(await blame(repo, { path: 'a.txt', oid: second })).toEqual(['base|one', 'second|TWO', 'second|three']);
  const { body } = await post(repo, { path: 'a.txt' });
  expect(body).toMatchObject({ kind: 'text', commits: [{ oid: expect.any(String), author: 'Test', subject: 'base', path: 'a.txt' }, {}, {}] });
});

test('follows a rename, committed or only staged', async () => {
  const repo = repository({ 'old.txt': 'a\nb\nc\nd\ne\n' });
  setAuthor(repo);
  git(repo, 'mv', 'old.txt', 'mid.txt');
  commit(repo, 'rename');
  git(repo, 'mv', 'mid.txt', 'new.txt');
  write(repo, 'new.txt', 'a\nb\nc\nd\ne\nf\n');

  expect(await blame(repo, { path: 'new.txt' })).toEqual([
    'base (old.txt)|a', 'base (old.txt)|b', 'base (old.txt)|c', 'base (old.txt)|d', 'base (old.txt)|e', 'Not committed|f',
  ]);
  commit(repo, 'second rename');
  expect(await blame(repo, { path: 'new.txt' })).toContain('second rename|f');
});

test('keeps the text of CRLF lines, a lone carriage return and a last line without a newline', async () => {
  const repo = repository({ 'a.txt': 'one\r\nmac\rline\r\nlast' });

  expect(await blame(repo, { path: 'a.txt' })).toEqual(['base|one', 'base|mac\rline', 'base|last']);
});

test.skipIf(process.platform === 'win32')('reads a name that Git quotes', async () => {
  const name = 'we ird\t"x"\\y\nnäme';
  const repo = repository({ [name]: 'a\n' });
  setAuthor(repo);
  git(repo, 'mv', name, 'plain');
  commit(repo, 'rename');

  expect(await blame(repo, { path: 'plain' })).toEqual([`base (${name})|a`]);
});

test.skipIf(process.platform === 'win32')('blames a link as the path it points to', async () => {
  const repo = repository({ 'a.txt': 'a\n' });
  symlinkSync('a.txt', join(repo, 'link'));
  commit(repo, 'link');

  expect(await blame(repo, { path: 'link' })).toEqual(['link|a.txt']);
});

test('says what cannot be blamed', async () => {
  const inner = repository({ 's.txt': 's\n' });
  const repo = repository({ 'bin.dat': 'a\0b\n', 'big.txt': 'x\n', 'empty.txt': '' });
  setAuthor(repo);
  git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner, 'sub');
  commit(repo, 'submodule');
  const answer = async (path: string, oid?: string) => (await post(repo, { path, oid })).body;

  expect(await answer('bin.dat')).toEqual({ kind: 'binary', bytes: 4 });
  expect(await answer('sub')).toEqual({ kind: 'not-a-file' });
  expect(await answer('sub', head(repo))).toEqual({ kind: 'not-a-file' });
  expect(await answer('empty.txt')).toEqual({ kind: 'text', commits: [], lines: [] });
  truncateSync(join(repo, 'big.txt'), 5 * 1024 * 1024 + 1);
  expect(await answer('big.txt')).toEqual({ kind: 'too-large' });
});

test('passes on why Git cannot blame', async () => {
  const repo = repository({ 'a.txt': 'a\n' });
  git(repo, 'config', 'blame.ignoreRevsFile', 'no-such-file');

  expect(await post(repo, { path: 'a.txt' })).toMatchObject({
    status: 400,
    body: { error: { code: 'GIT_FAILED', output: expect.stringContaining('no-such-file') } },
  });
  git(repo, 'config', '--unset', 'blame.ignoreRevsFile');
  write(repo, 'untracked.txt', 'u\n');
  expect((await post(repo, { path: 'untracked.txt' })).body.error?.output).toContain('no such path');
  expect((await post(repo, { path: '../secret' })).status).toBe(400);
});
