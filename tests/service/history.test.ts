import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CommitDetails, DiffAnswer, ErrorCode, Job, LogAnswer, LogRequest, PickRequest, ResetPreview, ResetRequest } from '../../src/contract.ts';
import { git, removeTemporaryFolders, repository, setAuthor, startService, temporaryFolder, write, type Service } from './harness.ts';

let service: Service;
beforeAll(async () => {
  service = await startService();
});
afterAll(() => {
  service.stop();
  removeTemporaryFolders();
});

type Without<Request, Keys extends string> = Request extends unknown ? Omit<Request, Keys> : never;
const OK = { status: 200, body: { ok: true } };
const failed = (code: ErrorCode) => ({ status: 400, body: { error: { code } } });
const head = (repo: string, ref = 'HEAD') => git(repo, 'rev-parse', ref).trim();
const read = (repo: string, path: string) => readFileSync(join(repo, path), 'utf8');
const status = (repo: string) => git(repo, 'status', '--porcelain').trimEnd();
const log = async (repo: string, request: Partial<LogRequest> = {}) =>
  (await service.post<LogAnswer>('/log', { repo, scope: 'head', skip: 0, ...request })).body;
const subjects = ({ commits }: LogAnswer) => commits.map(({ subject }) => subject);
const details = async (repo: string, oid: string, request = {}) =>
  (await service.post<CommitDetails>('/commit/read', { repo, oid, skip: 0, ...request })).body;

function commit(repo: string, message: string, files: Record<string, string> = {}): string {
  for (const [path, content] of Object.entries(files)) write(repo, path, content);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '--allow-empty', '-m', message);
  return head(repo);
}

function simple(files: Record<string, string> = { 'a.txt': 'a\n' }): string {
  const repo = repository(files);
  setAuthor(repo);
  return repo;
}

/** Adds empty commits to `ref`, oldest first, without a process for each one. */
function addCommits(repo: string, ref: string, count: number): void {
  const tree = git(repo, 'rev-parse', 'HEAD^{tree}').trim();
  let parent = head(repo);
  for (let index = 0; index < count; index += 1) parent = git(repo, 'commit-tree', tree, '-p', parent, '-m', `${ref} ${index}`).trim();
  git(repo, 'update-ref', `refs/heads/${ref}`, parent);
}

/** The branch and commit the user sees, which every request that moves a branch names. */
const seen = (repo: string) => ({ branch: git(repo, 'branch', '--show-current').trim() || null, expectedHead: head(repo) });
const preview = async (repo: string, oid: string) => (await service.post<ResetPreview>('/reset/preview', { repo, oid })).body;
const reset = (repo: string, request: Without<ResetRequest, 'repo' | 'branch' | 'expectedHead'>, was = seen(repo)) =>
  service.post<{ ok?: boolean }>('/reset', { repo, ...was, ...request });
let jobs = 0;
async function pick(repo: string, request: Pick<PickRequest, 'action' | 'oid'>): Promise<Job> {
  const { status: code, body } = await service.post<Job>('/pick', { repo, jobId: `pick-${(jobs += 1)}`, ...seen(repo), ...request });
  if (code !== 200) throw new Error(JSON.stringify(body));
  return service.finishedJob(repo);
}

test('a second page repeats and skips nothing after a new commit, with many branches in scope', async () => {
  const repo = simple();
  addCommits(repo, 'long', 130);
  for (let index = 0; index < 60; index += 1) addCommits(repo, `topic-${index}`, 1);
  const first = await log(repo, { scope: 'all' });
  expect(first).toMatchObject({ total: 191, isDone: false, isCapped: false, isShallow: false });
  expect(first.commits).toHaveLength(100);

  commit(repo, 'made in between');
  const second = await log(repo, { scope: 'all', tips: first.tips, skip: 100 });

  expect(second.isDone).toBe(true);
  const all = [...first.commits, ...second.commits].map(({ oid }) => oid);
  expect(all).toHaveLength(191);
  expect(new Set(all).size).toBe(191);
  expect(all).not.toContain(head(repo));
});

test('names branches, tags and what is not pushed', async () => {
  const repo = simple();
  const base = head(repo);
  expect((await log(repo)).commits[0]?.isPushed).toBe(false);
  git(repo, 'update-ref', 'refs/remotes/origin/main', base);
  git(repo, 'tag', '-a', 'v1', '-m', 'v1');
  git(repo, 'branch', 'odd,name');
  const top = commit(repo, 'on top');

  const { commits, total } = await log(repo);

  expect(total).toBe(2);
  expect(commits).toMatchObject([
    { oid: top, parents: [base], subject: 'on top', author: 'Test', isPushed: false, refs: [{ kind: 'head', name: 'main' }] },
    { oid: base, parents: [], isPushed: true },
  ]);
  expect(commits[1]?.refs).toEqual(
    expect.arrayContaining([{ kind: 'tag', name: 'v1' }, { kind: 'branch', name: 'odd,name' }, { kind: 'remote', name: 'origin/main' }]),
  );
});

test('the scope is the current branch, one branch or all of them', async () => {
  const repo = simple();
  git(repo, 'switch', '-qc', 'side');
  commit(repo, 'side work');
  git(repo, 'switch', '-q', 'main');
  commit(repo, 'main work');

  expect(subjects(await log(repo))).toEqual(['main work', 'base']);
  expect(subjects(await log(repo, { scope: { ref: 'refs/heads/side' } }))).toEqual(['side work', 'base']);
  expect(subjects(await log(repo, { scope: 'all' })).sort()).toEqual(['base', 'main work', 'side work']);
  git(repo, 'switch', '-q', '--orphan', 'empty');
  expect(await log(repo)).toMatchObject({ commits: [], isDone: true });
});

test('searches messages, authors and the start of a hash, and filters by author and time', async () => {
  const repo = simple();
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Fix it\n\nThe Needle is in the body', '--author=Riya Shah <r@example.invalid>');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Ünïcode subject');
  const { tips } = await log(repo);

  expect(subjects(await log(repo, { query: 'needle' }))).toEqual(['Fix it']);
  expect(subjects(await log(repo, { query: 'riya' }))).toEqual(['Fix it']);
  expect(subjects(await log(repo, { query: 'ÜNÏ' }))).toEqual(['Ünïcode subject']);
  expect(subjects(await log(repo, { query: head(repo, 'HEAD~2').slice(0, 9) }))).toEqual(['base']);
  expect(await log(repo, { query: 'nothing like it' })).toMatchObject({ commits: [], isDone: true });
  expect(subjects(await log(repo, { author: 'Riya Shah' }))).toEqual(['Fix it']);
  expect(subjects(await log(repo, { author: 'Test', query: 'needle' }))).toEqual([]);
  expect(subjects(await log(repo, { since: Math.floor(Date.now() / 1000) + 1000 }))).toEqual([]);
  expect(subjects(await log(repo, { since: Math.floor(Date.now() / 1000) - 1000 }))).toHaveLength(3);
  expect((await service.post<string[]>('/authors', { repo, tips })).body).toEqual(['Test', 'Riya Shah']);
});

test('reads a commit with its files and their diffs, the first one too', async () => {
  const repo = simple({ 'a.txt': 'a\n', 'old.txt': 'one\ntwo\nthree\nfour\n' });
  const base = head(repo);
  git(repo, 'mv', 'old.txt', 'new.txt');
  const oid = commit(repo, 'Subject\n\nBody line', { 'a.txt': 'A\n' });

  expect(await details(repo, oid)).toMatchObject({
    message: 'Subject\n\nBody line',
    author: 'Test',
    email: 'test@example.invalid',
    parents: [base],
    total: 2,
    additions: 1,
    deletions: 1,
    files: [
      { path: 'a.txt', status: 'M', additions: 1, deletions: 1 },
      { path: 'new.txt', origPath: 'old.txt', status: 'R' },
    ],
  });
  expect(await details(repo, oid, { filter: 'OLD' })).toMatchObject({ matching: 1, total: 2, files: [{ path: 'new.txt' }] });
  expect(await details(repo, base)).toMatchObject({ parents: [], total: 2, files: [{ path: 'a.txt', status: 'A' }, { path: 'old.txt', status: 'A' }] });
  const diff = async (at: string) => (await service.post<DiffAnswer>('/commit/diff', { repo, oid: at, path: 'a.txt' })).body;
  expect(await diff(oid)).toMatchObject({ kind: 'text', rows: [{ type: 'old', text: 'a' }, { type: 'new', text: 'A' }] });
  expect(await diff(base)).toMatchObject({ kind: 'text', rows: [{ type: 'new', text: 'a' }] });
});

test('a merge is compared with the parent that is asked for', async () => {
  const repo = simple();
  git(repo, 'switch', '-qc', 'side');
  const side = commit(repo, 'side', { 'side.txt': 's\n' });
  git(repo, 'switch', '-q', 'main');
  const main = commit(repo, 'main', { 'main.txt': 'm\n' });
  git(repo, 'merge', '-q', '--no-edit', 'side');
  const merge = head(repo);

  expect(await details(repo, merge)).toMatchObject({ parents: [main, side], files: [{ path: 'side.txt' }] });
  expect(await details(repo, merge, { parent: side })).toMatchObject({ files: [{ path: 'main.txt' }] });
  expect(await service.post('/commit/read', { repo, oid: merge, parent: merge, skip: 0 })).toMatchObject(failed('BAD_REQUEST'));
});

test('a huge commit lists 200 files at a time', async () => {
  const repo = simple();
  const oid = commit(repo, 'many', Object.fromEntries(Array.from({ length: 230 }, (_, index) => [`f/${String(index).padStart(3, '0')}.txt`, 'x\n'])));

  const first = await details(repo, oid);
  const second = await details(repo, oid, { skip: 200 });

  expect([first.files.length, first.total, second.files.length]).toEqual([200, 230, 30]);
  expect(second.files[0]?.path).toBe('f/200.txt');
});

test('a shallow clone says so and can fetch the rest', async () => {
  const source = simple();
  commit(source, 'second');
  commit(source, 'third');
  const clone = temporaryFolder();
  git(clone, 'clone', '-q', '--depth', '1', `file://${source}`, '.');
  expect(await log(clone)).toMatchObject({ isShallow: true, isDone: true, total: 1 });

  await service.post('/sync', { repo: clone, jobId: 'deep', action: 'unshallow' });

  expect((await service.finishedJob(clone)).status).toBe('done');
  expect(await log(clone)).toMatchObject({ isShallow: false, total: 3 });
});

test('soft and mixed resets keep the changes, and name what leaves the branch', async () => {
  const repo = simple();
  const base = head(repo);
  git(repo, 'update-ref', 'refs/remotes/origin/main', base);
  commit(repo, 'one', { 'a.txt': 'b\n' });
  commit(repo, 'two', { 'b.txt': 'b\n' });
  expect(await preview(repo, base)).toMatchObject({ commits: 2, isPushed: false, total: 0 });

  expect(await reset(repo, { action: 'reset', mode: 'soft', oid: base })).toEqual(OK);
  expect([head(repo), status(repo)]).toEqual([base, 'M  a.txt\nA  b.txt']);
  expect(await reset(repo, { action: 'reset', mode: 'mixed', oid: base })).toEqual(OK);
  expect(status(repo)).toBe(' M a.txt\n?? b.txt');

  const pushed = commit(repo, 'pushed');
  git(repo, 'update-ref', 'refs/remotes/origin/main', pushed);
  expect(await preview(repo, base)).toMatchObject({ commits: 1, isPushed: true });
});

/** The first commit has `kept.txt` and `deep/file.txt`, which the second removes. */
function withRemovedFiles(): { repo: string; target: string } {
  const repo = simple({ 'a.txt': 'a\n', 'kept.txt': 'old\n', 'deep/file.txt': 'old\n' });
  const target = head(repo);
  git(repo, 'rm', '-q', 'kept.txt', 'deep/file.txt');
  git(repo, 'commit', '-qm', 'remove');
  return { repo, target };
}

test('the hard reset preview names staged, changed and untracked files, ignored ones too', async () => {
  const { repo, target } = withRemovedFiles();
  write(repo, '.gitignore', 'kept.txt\n');
  git(repo, 'add', '.gitignore');
  write(repo, 'a.txt', 'mine\n');
  write(repo, 'kept.txt', 'my ignored file\n');
  // A file where the target has a folder.
  write(repo, 'deep', 'in the way\n');
  write(repo, 'harmless.txt', 'stays\n');

  const before = await preview(repo, target);
  expect(before).toMatchObject({ files: ['.gitignore', 'a.txt', 'deep', 'kept.txt'], total: 4 });

  expect(await reset(repo, { action: 'reset', mode: 'hard', oid: target })).toMatchObject(failed('STALE'));
  expect(await reset(repo, { action: 'reset', mode: 'hard', oid: target, loss: before.loss, stash: true })).toMatchObject(failed('WOULD_OVERWRITE'));
  expect([read(repo, 'kept.txt'), read(repo, 'a.txt'), git(repo, 'stash', 'list')]).toEqual(['my ignored file\n', 'mine\n', '']);

  expect(await reset(repo, { action: 'reset', mode: 'hard', oid: target, loss: before.loss })).toEqual(OK);
  expect([read(repo, 'kept.txt'), read(repo, 'deep/file.txt'), read(repo, 'harmless.txt')]).toEqual(['old\n', 'old\n', 'stays\n']);
});

test('a hard reset with a stash keeps the staged and untracked files there', async () => {
  const { repo, target } = withRemovedFiles();
  write(repo, 'staged.txt', 'staged\n');
  git(repo, 'add', 'staged.txt');
  write(repo, 'kept.txt', 'mine\n');
  const { files, loss } = await preview(repo, target);
  expect(files).toEqual(['kept.txt', 'staged.txt']);

  expect(await reset(repo, { action: 'reset', mode: 'hard', oid: target, loss, stash: true })).toEqual(OK);

  expect([head(repo), status(repo), read(repo, 'kept.txt')]).toEqual([target, '', 'old\n']);
  expect(git(repo, 'show', 'stash@{0}:staged.txt')).toBe('staged\n');
  expect(git(repo, 'show', 'stash@{0}^3:kept.txt')).toBe('mine\n');
});

test('a hard reset is refused when a file joined the ones at risk', async () => {
  const { repo, target } = withRemovedFiles();
  const { loss } = await preview(repo, target);
  write(repo, 'a.txt', 'written meanwhile\n');

  expect(await reset(repo, { action: 'reset', mode: 'hard', oid: target, loss })).toMatchObject(failed('STALE'));

  expect(read(repo, 'a.txt')).toBe('written meanwhile\n');
});

test('undo returns the last commit to Staged, and the first commit too', async () => {
  const repo = simple();
  const base = head(repo);
  commit(repo, 'second', { 'b.txt': 'b\n' });

  expect(await reset(repo, { action: 'undo' })).toEqual(OK);
  expect([head(repo), status(repo)]).toEqual([base, 'A  b.txt']);

  expect(await reset(repo, { action: 'undo' })).toEqual(OK);
  expect(status(repo)).toBe('A  a.txt\nA  b.txt');
  expect(git(repo, 'branch', '--show-current').trim()).toBe('main');
});

test('undo is refused for a pushed commit, a moved branch and a switched branch', async () => {
  const repo = simple();
  const before = seen(repo);
  const second = commit(repo, 'second');
  expect(await reset(repo, { action: 'undo' }, before)).toMatchObject(failed('STALE'));
  // Another branch at the same commit is still not the one the user saw.
  const was = seen(repo);
  git(repo, 'switch', '-qc', 'other');
  expect(await reset(repo, { action: 'undo' }, was)).toMatchObject(failed('STALE'));
  git(repo, 'update-ref', 'refs/remotes/origin/topic', second);
  expect(await reset(repo, { action: 'undo' })).toMatchObject(failed('STALE'));
  expect([head(repo, 'main'), head(repo, 'other')]).toEqual([second, second]);
});

test('the first commit is not undone without a branch', async () => {
  const repo = simple();
  git(repo, 'switch', '-q', '--detach');

  expect(await reset(repo, { action: 'undo' })).toMatchObject(failed('UNSUPPORTED'));

  expect(git(repo, 'log', '--format=%s')).toBe('base\n');
});

test('reverts and cherry-picks a commit and a merge', async () => {
  const repo = simple();
  git(repo, 'switch', '-qc', 'side');
  const side = commit(repo, 'side', { 'side.txt': 's\n' });
  git(repo, 'switch', '-q', 'main');
  commit(repo, 'main', { 'main.txt': 'm\n' });

  expect((await pick(repo, { action: 'cherry-pick', oid: side })).status).toBe('done');
  expect(git(repo, 'log', '-1', '--format=%s').trim()).toBe('side');
  expect((await pick(repo, { action: 'revert', oid: head(repo) })).status).toBe('done');
  expect(existsSync(join(repo, 'side.txt'))).toBe(false);

  git(repo, 'switch', '-qc', 'merged', 'HEAD~2');
  git(repo, 'merge', '-q', '--no-ff', '--no-edit', 'side');
  const merge = head(repo);
  expect((await pick(repo, { action: 'revert', oid: merge })).status).toBe('done');
  expect(existsSync(join(repo, 'side.txt'))).toBe(false);
  git(repo, 'switch', '-q', 'main');
  expect((await pick(repo, { action: 'cherry-pick', oid: merge })).status).toBe('done');
  expect(read(repo, 'side.txt')).toBe('s\n');
});

test('a cherry-pick that is already there is refused, and one that conflicts can be aborted', async () => {
  const repo = simple();
  git(repo, 'switch', '-qc', 'side');
  const side = commit(repo, 'side', { 'a.txt': 'side\n' });
  git(repo, 'switch', '-q', 'main');
  const main = commit(repo, 'main', { 'a.txt': 'main\n' });
  await expect(pick(repo, { action: 'cherry-pick', oid: main })).rejects.toThrow('already on the branch');

  expect((await pick(repo, { action: 'cherry-pick', oid: side })).status).toBe('failed');
  expect((await service.repoState(repo)).operation).toMatchObject({ kind: 'cherry-pick', canAbort: true });
  expect(await reset(repo, { action: 'undo' })).toMatchObject(failed('BUSY'));
  expect(await service.post('/pick', { repo, jobId: 'x', ...seen(repo), action: 'revert', oid: main })).toMatchObject(failed('BUSY'));

  await service.post('/operation', { repo, jobId: 'abort', action: 'abort' });
  await service.finishedJob(repo);
  expect([head(repo), read(repo, 'a.txt')]).toEqual([main, 'main\n']);
});

test('checks out a commit, and stashes what is in the way when asked', async () => {
  const repo = simple();
  const base = head(repo);
  commit(repo, 'second', { 'a.txt': 'b\n' });
  write(repo, 'a.txt', 'mine\n');

  expect(await service.post('/branch', { repo, action: 'detach', oid: base })).toMatchObject(failed('WOULD_OVERWRITE'));
  expect(await service.post<{ ok?: boolean }>('/branch', { repo, action: 'detach', oid: base, stash: true })).toEqual(OK);

  expect((await service.repoState(repo)).head).toEqual({ branch: null, oid: base });
  expect(git(repo, 'show', 'stash@{0}:a.txt')).toBe('mine\n');
});

/** The first commit tracks `.env`. Later ones ignore it, and the one on disk is the user's own. */
function withIgnoredFile(): { repo: string; first: string } {
  const repo = simple({ 'a.txt': 'a\n', '.env': 'old\n' });
  const first = head(repo);
  git(repo, 'rm', '-q', '--cached', '.env');
  commit(repo, 'ignore it', { '.gitignore': '.env\n' });
  write(repo, '.env', 'mine\n');
  return { repo, first };
}

test('checkout, revert and cherry-pick never replace an ignored file', async () => {
  const { repo, first } = withIgnoredFile();
  const top = head(repo);
  // An older stash that must not be popped when there is nothing to stash.
  write(repo, 'a.txt', 'older work\n');
  git(repo, 'stash', 'push', '-q');

  // Its own answer, because the ways on that `WOULD_OVERWRITE` offers would not help.
  expect(await service.post('/branch', { repo, action: 'detach', oid: first })).toMatchObject(failed('GIT_FAILED'));
  const stashed = await service.post<{ ok?: boolean }>('/branch', { repo, action: 'detach', oid: first, stash: true });
  expect(stashed).toMatchObject(failed('GIT_FAILED'));
  expect(stashed.body.error?.message).toContain('.env');
  expect(await service.post('/pick', { repo, jobId: 'env', ...seen(repo), action: 'revert', oid: top })).toMatchObject(failed('WOULD_OVERWRITE'));
  git(repo, 'switch', '-q', '--orphan', 'other');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'start');
  expect(await service.post('/pick', { repo, jobId: 'env2', ...seen(repo), action: 'cherry-pick', oid: first })).toMatchObject(failed('WOULD_OVERWRITE'));

  expect([read(repo, '.env'), git(repo, 'stash', 'list').split('\n').filter(Boolean).length]).toEqual(['mine\n', 1]);
});

test('a hard reset leaves work inside a submodule alone', async () => {
  const library = simple({ 'f.txt': 'v1\n' });
  const repo = simple();
  git(repo, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', library, 'sub');
  const target = commit(repo, 'add the submodule');
  commit(repo, 'later');
  git(repo, 'config', 'submodule.recurse', 'true');
  write(repo, 'sub/f.txt', 'mine\n');
  const { loss } = await preview(repo, target);

  expect(await reset(repo, { action: 'reset', mode: 'hard', oid: target, loss })).toEqual(OK);

  expect(read(repo, 'sub/f.txt')).toBe('mine\n');
});

test('a merge is not undone', async () => {
  const repo = simple();
  git(repo, 'switch', '-qc', 'side');
  commit(repo, 'side');
  git(repo, 'switch', '-q', 'main');
  git(repo, 'merge', '-q', '--no-ff', '--no-edit', 'side');
  const merge = head(repo);

  expect(await reset(repo, { action: 'undo' })).toMatchObject(failed('UNSUPPORTED'));

  expect(head(repo)).toBe(merge);
});

const probe = temporaryFolder();
write(probe, 'a', '');
test.skipIf(!existsSync(join(probe, 'A')))('where case does not matter, the preview finds a file spelled in another one', async () => {
  const repo = repository();
  setAuthor(repo);
  git(repo, 'config', 'core.ignorecase', 'true');
  const target = commit(repo, 'first', { 'README.md': 'old\n', 'Docs/a.md': 'old\n' });
  git(repo, 'rm', '-q', 'README.md', 'Docs/a.md');
  git(repo, 'commit', '-qm', 'remove');
  write(repo, 'readme.md', 'mine\n');
  write(repo, 'docs/a.md', 'mine\n');

  expect((await preview(repo, target)).files.sort()).toEqual(['docs/a.md', 'readme.md']);
});

const fileLog = async (repo: string, file: NonNullable<LogRequest['file']>, request: Partial<LogRequest> = {}) => log(repo, { file, ...request });
const changes = ({ commits }: LogAnswer) =>
  commits.map(({ subject, file }) => `${subject}: ${file?.status} ${file?.origPath ? `${file.origPath} > ` : ''}${file?.path}`);

/** `old.txt`, edited, renamed to `new.txt`, deleted and added again. */
function lived(): { repo: string; edit: string; rename: string } {
  const repo = simple({ 'old.txt': '1\n2\n3\n4\n5\n', 'other.txt': 'o\n' });
  const edit = commit(repo, 'edit', { 'old.txt': '1\n2\n3\n4\n5\n6\n' });
  git(repo, 'mv', 'old.txt', 'new.txt');
  const rename = commit(repo, 'rename');
  commit(repo, 'unrelated', { 'other.txt': 'changed\n' });
  git(repo, 'rm', '-q', 'new.txt');
  commit(repo, 'delete');
  commit(repo, 'add again', { 'new.txt': 'z\n' });
  return { repo, edit, rename };
}

test('the history of a file follows renames, and goes on past a deletion', async () => {
  const { repo } = lived();

  const answer = await fileLog(repo, { path: 'new.txt' });

  expect(changes(answer)).toEqual([
    'add again: A new.txt', 'delete: D new.txt', 'rename: R old.txt > new.txt', 'edit: M old.txt', 'base: A old.txt',
  ]);
  expect(answer).toMatchObject({ path: 'new.txt', isDone: true });
  expect(answer.total).toBeUndefined();
});

test('a name picked in an old commit is followed to the name it has now', async () => {
  const { repo, edit } = lived();

  const answer = await fileLog(repo, { path: 'old.txt', from: edit });

  expect(answer.path).toBe('new.txt');
  expect(subjects(answer)).toContain('add again');
});

test('a deleted file has a history, and a new one has none yet', async () => {
  const repo = simple({ 'a.txt': 'a\n' });
  git(repo, 'rm', '-q', 'a.txt');
  const gone = commit(repo, 'delete');
  write(repo, 'new.txt', 'n\n');

  expect(changes(await fileLog(repo, { path: 'a.txt', from: gone }))).toEqual(['delete: D a.txt', 'base: A a.txt']);
  expect(await fileLog(repo, { path: 'new.txt', from: gone })).toMatchObject({ commits: [], isDone: true });
  expect(await fileLog(repository(), { path: 'new.txt' })).toMatchObject({ commits: [], isDone: true });
});

test('a rename that is only staged shows the history of the old name', async () => {
  const repo = simple({ 'a.txt': '1\n2\n3\n' });
  git(repo, 'mv', 'a.txt', 'b.txt');

  const answer = await fileLog(repo, { path: 'b.txt', origPath: 'a.txt', from: head(repo) });

  expect(answer.path).toBe('a.txt');
  expect(subjects(answer)).toEqual(['base']);
});

test('a rename that is staged and has no old name in the request still shows the history', async () => {
  const repo = simple({ 'a.txt': '1\n2\n3\n' });
  git(repo, 'mv', 'a.txt', 'b.txt');
  write(repo, 'b.txt', '1\n2\n3\n4\n');

  // The row under Changes is the edit of `b.txt`, which knows of no rename.
  const answer = await fileLog(repo, { path: 'b.txt', from: head(repo) });

  expect(answer.path).toBe('a.txt');
  expect(subjects(answer)).toEqual(['base']);
});

test('a staged rename leads to the newest name, not to the one the branch left', async () => {
  const repo = simple({ 'old.txt': '1\n2\n3\n' });
  git(repo, 'mv', 'old.txt', 'mid.txt');
  commit(repo, 'rename');
  commit(repo, 'later', { 'mid.txt': '1\n2\n3\n4\n' });
  git(repo, 'mv', 'mid.txt', 'new.txt');

  const answer = await fileLog(repo, { path: 'new.txt', origPath: 'old.txt', from: head(repo) });

  expect(subjects(answer)).toEqual(['later', 'rename', 'base']);
});

test('a deleted name is not followed to a later file of the same name', async () => {
  const repo = simple({ 'a.txt': '1\n2\n3\n' });
  const picked = head(repo);
  git(repo, 'rm', '-q', 'a.txt');
  commit(repo, 'delete');
  commit(repo, 'another', { 'a.txt': 'x\ny\nz\n' });
  git(repo, 'mv', 'a.txt', 'z.txt');
  commit(repo, 'move the other');

  const answer = await fileLog(repo, { path: 'a.txt', from: picked });

  expect(answer.path).toBe('a.txt');
});

test('keeps the first commit of a file where the settings hide its changes', async () => {
  const repo = simple({ 'a.txt': 'a\n' });
  git(repo, 'config', 'log.showRoot', 'false');
  commit(repo, 'second', { 'a.txt': 'b\n' });

  expect(changes(await fileLog(repo, { path: 'a.txt' }))).toEqual(['second: M a.txt', 'base: A a.txt']);
});

test('a file of a branch that is not checked out starts from the commit it was picked in', async () => {
  const repo = simple();
  git(repo, 'switch', '-qc', 'side');
  const picked = commit(repo, 'side file', { 'side.txt': 's\n' });
  git(repo, 'switch', '-q', 'main');

  expect(changes(await fileLog(repo, { path: 'side.txt', from: picked }))).toEqual(['side file: A side.txt']);
});

test('a folder that took the file\'s place does not add its files', async () => {
  const repo = simple({ 'a.txt': 'a\n', p: 'file\n' });
  git(repo, 'rm', '-q', 'p');
  commit(repo, 'folder', { 'p/inner.txt': 'i\n' });
  commit(repo, 'inner', { 'p/inner.txt': 'j\n' });

  expect(changes(await fileLog(repo, { path: 'p', from: head(repo) }))).toEqual(['folder: D p', 'base: A p']);
});

test('leaves merges out of the history of a file, as Git does', async () => {
  const repo = simple({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
  const branch = (name: string, path: string, content: string, message: string) => {
    git(repo, 'switch', '-qc', name);
    commit(repo, message, { [path]: content });
    git(repo, 'switch', '-q', 'main');
  };
  branch('clean', 'a.txt', 'clean\n', 'clean side');
  commit(repo, 'main b', { 'b.txt': 'B\n' });
  git(repo, 'merge', '-q', '--no-ff', 'clean', '-m', 'clean merge');
  branch('conflict', 'a.txt', 'theirs\n', 'their side');
  commit(repo, 'our side', { 'a.txt': 'ours\n' });
  git(repo, 'merge', '-q', 'conflict');
  commit(repo, 'resolved merge', { 'a.txt': 'both\n' });

  const listed = changes(await fileLog(repo, { path: 'a.txt' }));

  expect(listed.sort()).toEqual(['base: A a.txt', 'clean side: M a.txt', 'our side: M a.txt', 'their side: M a.txt']);
});

// Windows allows none of these characters in a name.
test.skipIf(process.platform === 'win32')('reads names and messages that hold the separators', async () => {
  const name = 'we ird\t"x"\\y\n\u0001näme';
  const repo = simple({ [name]: '1\n2\n3\n' });
  commit(repo, 'first\n\n\u0001deadbeef\n\nM\nfake', { [name]: '1\n2\n3\n4\n' });
  git(repo, 'mv', name, '\u0001plain');
  commit(repo, 'rename');

  expect(changes(await fileLog(repo, { path: '\u0001plain' }))).toEqual([
    `rename: R ${name} > \u0001plain`, `first: M ${name}`, `base: A ${name}`,
  ]);
});

test('pages the history of a file, and keeps the other filters', async () => {
  const repo = simple({ 'a.txt': '1\n2\n3\n4\n5\n6\n7\n8\n' });
  const tree = (content: string) => {
    write(repo, 'a.txt', content);
    git(repo, 'commit', '-qam', content.split('\n').length.toString());
  };
  for (let index = 0; index < 60; index += 1) tree(`1\n2\n3\n4\n5\n6\n7\n8\nx${index}\n`);
  git(repo, 'mv', 'a.txt', 'b.txt');
  commit(repo, 'rename');
  for (let index = 0; index < 60; index += 1) commit(repo, `later ${index}`, { 'b.txt': `1\n2\n3\n4\n5\n6\n7\n8\ny${index}\n` });

  const first = await fileLog(repo, { path: 'b.txt' });
  const second = await fileLog(repo, { path: first.path ?? '' }, { tips: first.tips, skip: first.commits.length });

  expect(first).toMatchObject({ isDone: false });
  expect(second.isDone).toBe(true);
  expect(new Set([...first.commits, ...second.commits].map(({ oid }) => oid)).size).toBe(122);
  expect(second.commits.at(-1)?.file).toMatchObject({ path: 'a.txt', status: 'A' });
  expect(subjects(await fileLog(repo, { path: 'b.txt' }, { query: 'later 7' }))).toEqual(['later 7']);
  expect(await fileLog(repo, { path: 'b.txt' }, { author: 'Nobody' })).toMatchObject({ commits: [], isDone: true });
}, 60_000);

test('the history of a file in a shallow clone says that it is shallow', async () => {
  const origin = simple({ 'a.txt': 'a\n' });
  commit(origin, 'second', { 'a.txt': 'b\n' });
  const repo = temporaryFolder();
  git(repo, 'clone', '-q', '--depth', '1', `file://${origin}`, '.');

  expect(await fileLog(repo, { path: 'a.txt' })).toMatchObject({ isShallow: true, commits: [{ subject: 'second' }] });
});

test('refuses a file outside the repository', async () => {
  expect(await service.post('/log', { repo: simple(), scope: 'head', skip: 0, file: { path: '../x' } })).toMatchObject(failed('BAD_REQUEST'));
});

test('a staged rename does not move the history of an older commit to another file', async () => {
  const repo = simple({ 'other.txt': 'other\n' });
  const older = head(repo);
  commit(repo, 'later', { 'later.txt': 'later\n' });
  git(repo, 'mv', 'other.txt', 'x.txt');

  expect(await log(repo, { file: { path: 'x.txt', from: older } })).toMatchObject({ commits: [], path: 'x.txt' });
  expect(subjects(await log(repo, { file: { path: 'x.txt', from: head(repo) } }))).toEqual(['base']);
  expect(subjects(await log(repo, { file: { path: 'x.txt' } }))).toEqual(['base']);
});

test.skipIf(process.platform === 'win32')('a repository deleted while its authors are asked for does not stop the service', async () => {
  const repo = simple();
  const tools = temporaryFolder();
  // The folder goes right after the service has checked it, before it starts Git there.
  write(tools, 'git', `#!/bin/sh\n'${Bun.which('git')}' "$@"\ncode=$?\ncase " $* " in *" --show-toplevel "*) rm -rf '${repo}';; esac\nexit $code\n`, 0o755);
  const other = await startService({ PATH: `${tools}:${process.env.PATH}` });
  try {
    const tips = [head(repo)];

    await other.post('/authors', { repo, tips });

    expect(existsSync(repo)).toBe(false);
    expect((await other.post('/state', { repo: tools, viewId: 'view' })).status).toBe(200);
  } finally {
    other.stop();
  }
});

test('lists only the branch commits since its base, also after a rebase and when the base moves on', async () => {
  const repo = simple({ 'a.txt': 'a\n' });
  const base = head(repo);
  git(repo, 'switch', '-qc', 'feature');
  const one = commit(repo, 'one', { 'one.txt': '1\n' });
  const two = commit(repo, 'two', { 'two.txt': '2\n' });
  git(repo, 'switch', '-q', 'main');
  const mainOne = commit(repo, 'main one', { 'm.txt': 'm\n' });
  git(repo, 'switch', '-q', 'feature');
  git(repo, 'rebase', '-q', 'main');
  const replayedOne = head(repo, 'HEAD~1');
  const replayedTwo = head(repo);
  git(repo, 'switch', '-q', 'main');
  const mainTwo = commit(repo, 'main two', { 'm2.txt': 'm2\n' });
  git(repo, 'switch', '-q', 'feature');

  const answer = await log(repo, { scope: 'since' });

  expect(answer).toMatchObject({ base: 'refs/heads/main', from: mainOne, total: 2, branchTotal: 2, isDone: true });
  expect(subjects(answer)).toEqual(['two', 'one']);
  expect(answer.commits.map(({ oid }) => oid)).toEqual([replayedTwo, replayedOne]);
  expect(answer.commits.map(({ oid }) => oid)).not.toContain(one);
  expect(answer.commits.map(({ oid }) => oid)).not.toContain(two);
  expect(answer.commits.map(({ oid }) => oid)).not.toContain(mainTwo);
  expect(answer.commits.every(({ isPushed }) => !isPushed)).toBe(true);
  expect(head(repo)).not.toBe(two);
  expect(head(repo, 'HEAD~2')).toBe(mainOne);
  expect(base).toBe(head(repo, 'HEAD~3'));
});

test('the since scope pages by tips and from, keeps its branch count under filters, and ignores the scope for file history', async () => {
  const repo = simple({ 'a.txt': 'a\n' });
  git(repo, 'switch', '-qc', 'feature');
  addCommits(repo, 'feature', 130);
  const first = await log(repo, { scope: 'since' });

  expect(first).toMatchObject({ base: 'refs/heads/main', branchTotal: 130, total: 130, isDone: false });
  expect(first.commits).toHaveLength(100);

  commit(repo, 'newest');
  const second = await log(repo, { scope: 'since', tips: first.tips, from: first.from ?? undefined, skip: 100 });
  expect(second.isDone).toBe(true);
  expect(second.commits).toHaveLength(30);
  const all = [...first.commits, ...second.commits].map(({ oid }) => oid);
  expect(new Set(all).size).toBe(130);
  expect(all).not.toContain(head(repo));

  const filtered = await log(repo, { scope: 'since', query: 'feature 1' });
  expect(filtered.branchTotal).toBe(131);
  expect(filtered.total).toBeUndefined();
  expect(filtered.commits.length).toBeGreaterThan(0);
  expect(filtered.commits.every(({ subject }) => /feature 1/.test(subject))).toBe(true);

  const fileHead = await log(repo, { file: { path: 'a.txt' } });
  const fileSince = await log(repo, { scope: 'since', file: { path: 'a.txt' } });
  expect(fileSince.commits.map(({ oid }) => oid)).toEqual(fileHead.commits.map(({ oid }) => oid));
  expect(fileSince.base).toBeUndefined();
  expect(fileSince.from).toBeUndefined();
});

test('says no base, unrelated history, no commits since base, a deleted base and no commits yet', async () => {
  const trunk = simple({ 'a.txt': 'a\n' });
  git(trunk, 'branch', '-m', 'trunk');
  expect(await log(trunk, { scope: 'since' })).toMatchObject({ base: null, from: null, commits: [], isDone: true });

  const apart = simple({ 'a.txt': 'a\n' });
  git(apart, 'switch', '-q', '--orphan', 'island');
  commit(apart, 'island', { 'b.txt': 'b\n' });
  expect(await log(apart, { scope: 'since' })).toMatchObject({ base: 'refs/heads/main', from: null, commits: [], isDone: true });

  const level = simple({ 'a.txt': 'a\n' });
  const tip = head(level);
  expect(await log(level, { scope: 'since', base: 'refs/heads/main' })).toMatchObject({
    base: 'refs/heads/main',
    from: tip,
    total: 0,
    branchTotal: 0,
    commits: [],
    isDone: true,
  });
  expect(await service.post('/log', { repo: level, scope: 'since', base: 'refs/heads/gone', skip: 0 })).toMatchObject(failed('BAD_REQUEST'));

  const unborn = repository();
  const empty = await log(unborn, { scope: 'since' });
  expect(empty).toMatchObject({ commits: [], isDone: true });
  expect(empty.base).toBeUndefined();
  expect(empty.from).toBeUndefined();
});

/** `main`, then `development` two commits on, both also on `origin`. */
function stacked(): string {
  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  const repo = simple();
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  git(repo, 'switch', '-qc', 'development');
  commit(repo, 'dev one', { 'd1.txt': '1\n' });
  commit(repo, 'dev two', { 'd2.txt': '2\n' });
  git(repo, 'push', '-q', '-u', 'origin', 'development');
  return repo;
}

const since = async (repo: string) => {
  const answer = await log(repo, { scope: 'since' });
  return { base: answer.base, commits: subjects(answer) };
};

for (const [how, create] of [
  ['switch -c from a named branch', ['switch', '-qc', 'feature', 'development']],
  ['switch -c from the branch that is checked out', ['switch', '-qc', 'feature']],
  ['switch -c from the remote copy', ['switch', '-qc', 'feature', '--no-track', 'origin/development']],
  ['branch', ['branch', 'feature']],
] as const) {
  test(`the base of a branch made with ${how} is the branch it was made from`, async () => {
    const repo = stacked();
    git(repo, ...create);
    git(repo, 'switch', '-q', 'feature');
    commit(repo, 'mine', { 'f.txt': 'f\n' });

    expect(await since(repo)).toEqual({ base: 'refs/remotes/origin/development', commits: ['mine'] });
  });
}

test('the base is the remote copy of the parent, and the default branch once the branch moved onto it', async () => {
  const repo = stacked();
  git(repo, 'switch', '-qc', 'feature');
  commit(repo, 'mine', { 'f.txt': 'f\n' });
  // The local copy of the parent is left behind the remote one, which the branch is replayed onto.
  git(repo, 'branch', '-f', 'development', 'development~1');
  expect(await since(repo)).toEqual({ base: 'refs/remotes/origin/development', commits: ['mine'] });

  git(repo, 'switch', '-q', 'main');
  commit(repo, 'main on', { 'm.txt': 'm\n' });
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'switch', '-q', 'feature');
  git(repo, 'rebase', '-q', '--onto', 'main', 'origin/development');
  expect(await since(repo)).toEqual({ base: 'refs/remotes/origin/main', commits: ['mine'] });
});

test('without a record of another branch the base stays the default branch', async () => {
  const repo = stacked();
  // Made at a commit, checked out from the remote, and with its log gone.
  git(repo, 'switch', '-qc', 'at-commit', head(repo, 'development'));
  expect((await since(repo)).base).toBe('refs/remotes/origin/main');

  git(repo, 'switch', '-q', 'main');
  git(repo, 'branch', '-qD', 'development');
  git(repo, 'switch', '-qc', 'development', 'origin/development');
  expect((await since(repo)).base).toBe('refs/remotes/origin/main');

  git(repo, 'switch', '-qc', 'forgotten');
  git(repo, 'reflog', 'expire', '--expire=now', '--all');
  expect((await since(repo)).base).toBe('refs/remotes/origin/main');
});

test('a branch merge commit is a row in the since list', async () => {
  const repo = simple({ 'a.txt': 'a\n' });
  git(repo, 'switch', '-qc', 'feature');
  commit(repo, 'feature work', { 'f.txt': 'f\n' });
  git(repo, 'switch', '-q', 'main');
  commit(repo, 'main work', { 'm.txt': 'm\n' });
  git(repo, 'switch', '-q', 'feature');
  git(repo, 'merge', '-q', '--no-edit', 'main');
  const merge = head(repo);

  const answer = await log(repo, { scope: 'since' });

  expect(answer.commits.map(({ oid }) => oid)).toContain(merge);
  expect(answer.commits.find(({ oid }) => oid === merge)?.parents).toHaveLength(2);
  expect(answer.base).toBe('refs/heads/main');
  expect(answer.from).toBe(head(repo, 'main'));
});
