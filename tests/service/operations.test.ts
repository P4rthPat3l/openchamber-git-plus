import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ConflictAnswer, ErrorCode, IntegratePreview, Job, Operation, ResolveRequest } from '../../src/contract.ts';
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
const head = (repo: string, ref = 'HEAD') => git(repo, 'rev-parse', ref).trim();
const read = (repo: string, path: string) => readFileSync(join(repo, path), 'utf8');
const status = (repo: string) => git(repo, 'status', '--porcelain').trimEnd();
const log = (repo: string, format = '%s') => git(repo, 'log', `--format=${format}`).trim().split('\n');
const commit = (repo: string, files: Record<string, string | Buffer | null>, message: string, ...options: string[]) => {
  for (const [path, content] of Object.entries(files)) {
    if (content === null) rmSync(join(repo, path));
    else write(repo, path, content);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', message, ...options);
  return head(repo);
};
const lines = (...changed: [number, string][]) => {
  const all = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`);
  for (const [number, text] of changed) all[number - 1] = text;
  return `${all.join('\n')}\n`;
};
/** A Git command that stops on a conflict. */
const stops = (repo: string, ...args: string[]) => expect(() => git(repo, ...args)).toThrow();

type Files = Record<string, string | Buffer | null>;
/** `main` and `side`, which each made one commit after a common one. `main` is checked out. */
function forked(base: Files, main: Files, side: Files): string {
  const repo = repository();
  setAuthor(repo);
  commit(repo, base, 'base');
  git(repo, 'switch', '-qc', 'side');
  commit(repo, side, 'on side');
  git(repo, 'switch', '-q', 'main');
  commit(repo, main, 'on main');
  return repo;
}
function merging(base: Files, main: Files, side: Files): string {
  const repo = forked(base, main, side);
  git(repo, 'merge', 'side');
  return repo;
}
/** Both sides change line 2, and each also changes a line of its own. */
const text = () => merging({ 'a.txt': lines() }, { 'a.txt': lines([2, 'main'], [6, 'only main']) }, { 'a.txt': lines([2, 'side'], [11, 'only side']) });

const operation = async (repo: string): Promise<Operation> => {
  const state = await service.repoState(repo);
  if (!state.operation) throw new Error('no operation is open');
  return state.operation;
};
const conflict = async (repo: string, path: string) => (await service.post<ConflictAnswer>('/conflict', { repo, path })).body;
const resolve = async (repo: string, path: string, choice: ResolveRequest['choice'], isSure = false) => {
  const { conflicted } = await service.repoState(repo);
  const overwrites = isSure ? conflicted.find((entry) => entry.path === path)?.fingerprint : undefined;
  return service.post<{ ok?: boolean }>('/resolve', { repo, path, choice, overwrites, id: (await operation(repo)).id });
};
const run = async (repo: string, body: Record<string, unknown>, route = '/operation'): Promise<Job> => {
  expect(await service.post(route, { repo, jobId: crypto.randomUUID(), ...body })).toMatchObject({ status: 200 });
  return service.finishedJob(repo);
};
const finish = async (repo: string, message?: string) => run(repo, { action: 'continue', id: (await operation(repo)).id, message });

test('a merge started in a terminal names both sides, and accepting one keeps what merged cleanly', async () => {
  const repo = text();
  const state = await service.repoState(repo);
  expect(state.operation).toMatchObject({ kind: 'merge', current: 'main', incoming: 'side', message: "Merge branch 'side'", total: 1, canContinue: true });
  expect(state.conflicted).toMatchObject([{ path: 'a.txt', code: 'UU', markers: 1 }]);
  const shown = await conflict(repo, 'a.txt');
  expect(shown.kind === 'text' && shown.lines.slice(0, 7).map((line) => [line.text, line.side, line.isMarker])).toEqual([
    ['line 1', null, undefined],
    ['<<<<<<< HEAD', 'current', true],
    ['main', 'current', undefined],
    ['=======', 'incoming', true],
    ['side', 'incoming', undefined],
    ['>>>>>>> side', 'incoming', true],
    ['line 3', null, undefined],
  ]);

  expect(await resolve(repo, 'a.txt', 'incoming')).toEqual(OK);

  expect(read(repo, 'a.txt')).toBe(lines([2, 'side'], [6, 'only main'], [11, 'only side']));
  expect(status(repo)).toBe('M  a.txt');
  // It is still known that there was something to resolve.
  expect(await operation(repo)).toMatchObject({ total: 1 });
  expect(await finish(repo, 'Merge it\n\n#1 stays')).toMatchObject({ kind: 'continue', status: 'done' });
  expect(log(repo, '%B')[2]).toBe('#1 stays');
  expect(git(repo, 'rev-parse', 'HEAD^2').trim()).toBe(head(repo, 'side'));
  expect((await service.repoState(repo)).operation).toBeNull();
});

for (const style of ['merge', 'diff3', 'zdiff3']) {
  test(`with conflict style ${style}, a file nobody touched needs no question`, async () => {
    const repo = forked({ 'a.txt': lines() }, { 'a.txt': lines([2, 'main']) }, { 'a.txt': lines([2, 'side']) });
    git(repo, 'config', 'merge.conflictStyle', style);
    try {
      git(repo, 'merge', 'side');
    } catch {}
    if (!status(repo).startsWith('UU')) return; // Git before 2.35 does not know zdiff3.
    if (style === 'diff3') {
      const shown = await conflict(repo, 'a.txt');
      expect(shown.kind === 'text' && shown.lines.find(({ side }) => side === 'base')?.isMarker).toBe(true);
    }

    expect(await resolve(repo, 'a.txt', 'current')).toEqual(OK);

    expect(read(repo, 'a.txt')).toBe(lines([2, 'main']));
  });
}

test('a file edited by hand is only overwritten after a question, and can be marked as resolved', async () => {
  const repo = text();
  const marked = read(repo, 'a.txt');
  write(repo, 'a.txt', marked.replace('line 9', 'my edit'));
  expect(await resolve(repo, 'a.txt', 'resolved')).toMatchObject(failed('CONFLICTED'));

  write(repo, 'a.txt', lines([2, 'both'], [9, 'my edit']));
  expect((await service.repoState(repo)).conflicted[0]?.markers).toBe(0);
  expect(await resolve(repo, 'a.txt', 'resolved')).toEqual(OK);
  expect(git(repo, 'show', ':a.txt')).toBe(lines([2, 'both'], [9, 'my edit']));

  const other = text();
  write(other, 'a.txt', 'mine\n');
  expect(await resolve(other, 'a.txt', 'current')).toMatchObject(failed('NEEDS_CONFIRM'));
  expect(read(other, 'a.txt')).toBe('mine\n');
  expect(await resolve(other, 'a.txt', 'current', true)).toEqual(OK);
  expect(read(other, 'a.txt')).toBe(lines([2, 'main'], [6, 'only main'], [11, 'only side']));
});

test('the working copy keeps its line endings', async () => {
  const repo = forked({ 'a.txt': lines() }, { 'a.txt': lines([2, 'main']) }, { 'a.txt': lines([2, 'side']) });
  git(repo, 'config', 'core.autocrlf', 'true');
  rmSync(join(repo, 'a.txt'));
  git(repo, 'checkout', '-q', '--', 'a.txt');
  git(repo, 'merge', 'side');

  expect(await resolve(repo, 'a.txt', 'incoming')).toEqual(OK);

  expect(read(repo, 'a.txt')).toBe(lines([2, 'side']).replaceAll('\n', '\r\n'));
  expect(git(repo, 'show', ':a.txt')).toBe(lines([2, 'side']));
});

test('a file one side deleted is kept or deleted', async () => {
  const start = () => merging({ 'a.txt': 'a\n', 'b.txt': 'b\n' }, { 'a.txt': 'changed\n', 'b.txt': null }, { 'a.txt': null, 'b.txt': 'changed\n' });
  const repo = start();
  expect(await conflict(repo, 'a.txt')).toEqual({ kind: 'one-sided', side: 'current', isDeleted: true });
  expect(await conflict(repo, 'b.txt')).toEqual({ kind: 'one-sided', side: 'incoming', isDeleted: true });
  expect(await resolve(repo, 'a.txt', 'current')).toEqual(OK);
  expect(await resolve(repo, 'b.txt', 'incoming')).toEqual(OK);
  expect([read(repo, 'a.txt'), read(repo, 'b.txt'), status(repo)]).toEqual(['changed\n', 'changed\n', 'A  b.txt']);

  const other = start();
  expect(await resolve(other, 'a.txt', 'incoming')).toEqual(OK);
  write(other, 'b.txt', 'my edit\n');
  expect(await resolve(other, 'b.txt', 'current')).toMatchObject(failed('NEEDS_CONFIRM'));
  expect(await resolve(other, 'b.txt', 'current', true)).toEqual(OK);
  expect([existsSync(join(other, 'a.txt')), existsSync(join(other, 'b.txt')), status(other)]).toEqual([false, false, 'D  a.txt']);
});

test('a kept file that is missing on disk comes back', async () => {
  const repo = merging({ 'a.txt': 'a\n' }, { 'a.txt': 'changed\n' }, { 'a.txt': null });
  rmSync(join(repo, 'a.txt'));

  expect(await resolve(repo, 'a.txt', 'current')).toEqual(OK);

  expect(read(repo, 'a.txt')).toBe('changed\n');
});

for (const choice of ['current', 'incoming'] as const) {
  test(`of a file renamed two ways, the ${choice} name stays`, async () => {
    const content = lines();
    const repo = merging({ 'old.txt': content }, { 'old.txt': null, 'main [1].txt': content }, { 'old.txt': null, 'side.txt': content });
    const names = { from: 'old.txt', current: 'main [1].txt', incoming: 'side.txt' };
    for (const path of Object.values(names)) expect(await conflict(repo, path)).toEqual({ kind: 'renamed', ...names });

    expect(await resolve(repo, 'side.txt', choice)).toEqual(OK);

    expect(git(repo, 'ls-files').trim()).toBe(names[choice]);
    expect(Object.values(names).filter((path) => existsSync(join(repo, path)))).toEqual([names[choice]]);
    expect((await service.repoState(repo)).conflicted).toEqual([]);
  });
}

test('a binary file, and one that both sides added, take one whole version', async () => {
  const repo = merging(
    { 'logo.bin': Buffer.from([0, 1]) },
    { 'logo.bin': Buffer.from([0, 2, 2]), 'new.txt': 'main\nshared\n' },
    { 'logo.bin': Buffer.from([0, 3, 3, 3]), 'new.txt': 'side\nshared\n' },
  );
  expect(await conflict(repo, 'logo.bin')).toEqual({ kind: 'whole', current: 3, incoming: 4 });
  expect(await conflict(repo, 'new.txt')).toMatchObject({ kind: 'text', isAddedTwice: true });

  expect(await resolve(repo, 'logo.bin', 'incoming')).toEqual(OK);
  expect(await resolve(repo, 'new.txt', 'incoming')).toEqual(OK);

  expect([...readFileSync(join(repo, 'logo.bin'))]).toEqual([0, 3, 3, 3]);
  expect(read(repo, 'new.txt')).toBe('side\nshared\n');
  expect((await service.repoState(repo)).conflicted).toEqual([]);
});

test('a file over 5,000 lines is not shown, and a side can still be taken', async () => {
  const many = (first: string) => `${first}\n${'x\n'.repeat(5000)}`;
  const repo = merging({ 'a.txt': many('a') }, { 'a.txt': many('main') }, { 'a.txt': many('side') });
  expect(await conflict(repo, 'a.txt')).toEqual({ kind: 'large', isAddedTwice: false });

  expect(await resolve(repo, 'a.txt', 'incoming')).toEqual(OK);

  expect(read(repo, 'a.txt')).toBe(many('side'));
});

test('the markers Git makes longer count too', async () => {
  const content = lines();
  const repo = merging(
    { 'old.txt': content, 'long.txt': lines(), '.gitattributes': 'long.txt conflict-marker-size=20\n' },
    { 'old.txt': null, 'main.txt': content.replace('line 5', 'main'), 'long.txt': lines([2, 'main']) },
    { 'old.txt': null, 'side.txt': content.replace('line 5', 'side'), 'long.txt': lines([2, 'side']) },
  );
  const { conflicted } = await service.repoState(repo);
  expect(conflicted.map(({ path, markers }) => [path, markers])).toEqual([['long.txt', 1], ['main.txt', 1], ['old.txt', null], ['side.txt', 1]]);

  // Keeping a name does not settle what is in conflict inside the file.
  expect(await resolve(repo, 'main.txt', 'current')).toMatchObject(failed('CONFLICTED'));
  expect(await resolve(repo, 'long.txt', 'resolved')).toMatchObject(failed('CONFLICTED'));
  const shown = await conflict(repo, 'long.txt');
  expect(shown.kind === 'text' && shown.lines.filter(({ isMarker }) => isMarker)).toHaveLength(3);
  expect(await resolve(repo, 'long.txt', 'incoming')).toEqual(OK);
  write(repo, 'main.txt', 'settled\n');
  // Git before 2.34 keeps no version of the merged text, so there the other name looks edited.
  expect(await resolve(repo, 'main.txt', 'current', true)).toEqual(OK);
  expect(git(repo, 'ls-files').trim().split('\n')).toEqual(['.gitattributes', 'long.txt', 'main.txt']);
});

test('a file made again under the old name of a rename is not deleted without a question', async () => {
  const repo = merging({ 'old.txt': lines() }, { 'old.txt': null, 'main.txt': lines() }, { 'old.txt': null, 'side.txt': lines() });
  write(repo, 'old.txt', 'new work\n');

  expect(await resolve(repo, 'main.txt', 'current')).toMatchObject(failed('NEEDS_CONFIRM'));

  expect(read(repo, 'old.txt')).toBe('new work\n');
  expect(git(repo, 'ls-files', '-u')).not.toBe('');
});

test('an answer about one conflict never reaches another one of the same file', async () => {
  const repo = text();
  const { id } = await operation(repo);
  const [seen] = (await service.repoState(repo)).conflicted;
  git(repo, 'merge', '--abort');
  git(repo, 'switch', '-q', 'side');
  stops(repo, 'rebase', 'main');
  write(repo, 'a.txt', 'work of an agent\n');

  expect(await service.post('/resolve', { repo, path: 'a.txt', choice: 'current', overwrites: seen?.fingerprint, id })).toMatchObject(failed('STALE'));

  expect(read(repo, 'a.txt')).toBe('work of an agent\n');
});

test('an overwrite reaches only the version of the file that was asked about', async () => {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  for (const text of ['older', 'newer']) {
    write(repo, 'a.txt', `${text}\n`);
    git(repo, 'stash');
  }
  commit(repo, { 'a.txt': 'main\n' }, 'on main');
  stops(repo, 'stash', 'apply', 'stash@{1}');
  write(repo, 'a.txt', 'edited\n');
  const { operation: seen, conflicted } = await service.repoState(repo);
  // Another stash on the same commit: the operation looks the same.
  git(repo, 'reset', '-q', '--hard');
  stops(repo, 'stash', 'apply', 'stash@{0}');
  write(repo, 'a.txt', 'work of an agent\n');

  const request = { repo, path: 'a.txt', choice: 'incoming', id: seen?.id };
  expect(await service.post('/resolve', { ...request, overwrites: conflicted[0]?.fingerprint })).toMatchObject(failed('STALE'));

  expect(read(repo, 'a.txt')).toBe('work of an agent\n');
});

test('a submodule without its files says what to do', async () => {
  const module = repository({ 'm.txt': 'm\n' });
  const base = head(module);
  const [first, second] = ['one', 'two'].map((name) => {
    git(module, 'checkout', '-q', base);
    return commit(module, { 'm.txt': `${name}\n` }, name);
  });
  const repo = repository();
  setAuthor(repo);
  const point = (oid: string | undefined, message: string) => {
    git(repo, 'update-index', '--add', '--cacheinfo', `160000,${oid},module`);
    git(repo, 'commit', '-qm', message);
  };
  point(base, 'base');
  git(repo, 'switch', '-qc', 'side');
  point(first, 'on side');
  git(repo, 'switch', '-q', 'main');
  point(second, 'on main');
  mkdirSync(join(repo, 'module'), { recursive: true });
  git(repo, 'merge', 'side');
  expect(await conflict(repo, 'module')).toEqual({ kind: 'submodule' });

  expect(await resolve(repo, 'module', 'resolved')).toMatchObject(failed('UNSUPPORTED'));
});

test('a rebase of two commits stops at each, and keeps the author, the date and an edited message', async () => {
  const repo = forked({ 'a.txt': 'a\n' }, { 'a.txt': 'main\n' }, { 'a.txt': 'one\n' });
  git(repo, 'switch', '-q', 'side');
  const stopped = commit(repo, { 'a.txt': 'two\n' }, 'second\n\n#2 of them', '--author=Riya <r@example.invalid>', '--date=2020-02-03T04:05:06+0530');
  stops(repo, 'rebase', 'main');
  const first = await operation(repo);
  expect(first).toMatchObject({ kind: 'rebase', branch: 'side', current: 'main', stopped: { subject: 'on side' }, step: { at: 1, of: 2 }, message: 'on side' });
  expect(await service.post('/operation', { repo, jobId: 'early', action: 'continue', id: first.id, message: 'x' })).toMatchObject(failed('CONFLICTED'));
  write(repo, 'a.txt', 'one resolved\n');
  expect(await resolve(repo, 'a.txt', 'resolved')).toEqual(OK);

  // It stops again on the next commit, which is no failure.
  expect(await finish(repo, '#1 edited')).toMatchObject({ status: 'done' });

  const second = await operation(repo);
  expect(second).toMatchObject({ stopped: { oid: stopped }, step: { at: 2, of: 2 }, message: 'second\n\n#2 of them' });
  // An answer to the first stop must not reach the second.
  expect(await service.post('/operation', { repo, jobId: 'late', action: 'skip', id: first.id })).toMatchObject(failed('STALE'));
  write(repo, 'a.txt', 'two resolved\n');
  await resolve(repo, 'a.txt', 'resolved');
  expect(await finish(repo, second.message ?? '')).toMatchObject({ status: 'done' });

  expect(git(repo, 'branch', '--show-current').trim()).toBe('side');
  expect(log(repo)).toEqual(['second', '#1 edited', 'on main', 'base']);
  expect(git(repo, 'log', '-1', '--format=%an|%aI|%b').trim()).toBe('Riya|2020-02-03T04:05:06+05:30|#2 of them');
});

test('a commit with nothing left after resolving is dropped by continuing', async () => {
  const repo = forked({ 'a.txt': 'a\n' }, { 'a.txt': 'main\n' }, { 'a.txt': 'side\n' });
  git(repo, 'switch', '-q', 'side');
  stops(repo, 'rebase', 'main');
  await resolve(repo, 'a.txt', 'current');
  expect(await operation(repo)).toMatchObject({ message: null, canContinue: true });

  expect(await finish(repo)).toMatchObject({ status: 'done' });

  expect(head(repo, 'side')).toBe(head(repo, 'main'));
});

for (const [step, message] of [['fixup', 'kept'], ['squash', 'kept\n\nfixed']] as const) {
  test(`a ${step} step in conflict still ends as one commit`, async () => {
    const repo = repository({ 'a.txt': 'a\n' });
    setAuthor(repo);
    const kept = commit(repo, { 'b.txt': 'b\n' }, 'kept');
    commit(repo, { 'a.txt': 'skipped\n' }, 'skipped');
    const fixed = commit(repo, { 'a.txt': 'fixed\n' }, 'fixed');
    write(repo, '.git/plan', `pick ${kept}\n${step} ${fixed}\n`);
    git(repo, 'config', 'sequence.editor', 'cp .git/plan');
    stops(repo, 'rebase', '-i', 'HEAD~3');
    expect(await operation(repo)).toMatchObject({ message, step: { at: 2, of: 2 } });
    write(repo, 'a.txt', 'resolved\n');
    await resolve(repo, 'a.txt', 'resolved');

    expect(await finish(repo, 'one commit')).toMatchObject({ status: 'done' });

    expect(log(repo)).toEqual(['one commit', 'base']);
    expect([read(repo, 'a.txt'), read(repo, 'b.txt')]).toEqual(['resolved\n', 'b\n']);
  });
}

const [major = 0, minor = 0] = (/(\d+)\.(\d+)/.exec(git('.', '--version')) ?? []).slice(1).map(Number);
test.skipIf(major === 2 && minor < 32)('a fixup that brings its own message keeps it', async () => {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  const kept = commit(repo, { 'b.txt': 'b\n' }, 'kept');
  commit(repo, { 'a.txt': 'skipped\n' }, 'skipped');
  const fixed = commit(repo, { 'a.txt': 'fixed\n' }, 'amend! kept\n\nreworded');
  write(repo, '.git/plan', `pick ${kept}\nfixup -C ${fixed}\n`);
  git(repo, 'config', 'sequence.editor', 'cp .git/plan');
  stops(repo, 'rebase', '-i', 'HEAD~3');
  write(repo, 'a.txt', 'resolved\n');
  await resolve(repo, 'a.txt', 'resolved');
  expect(await operation(repo)).toMatchObject({ message: null });

  expect(await finish(repo)).toMatchObject({ status: 'done' });

  expect(log(repo)).toEqual(['reworded', 'base']);
});

for (const [place, plan] of [['first', ['a', 'b']], ['last', ['b', 'a']]] as const) {
  test(`in a chain of squashes with the ${place} in conflict, Git joins the messages`, async () => {
    const repo = repository({ 'a.txt': 'a\n' });
    setAuthor(repo);
    const kept = commit(repo, { 'b.txt': 'b\n' }, 'kept');
    commit(repo, { 'a.txt': 'skipped\n' }, 'skipped');
    const oids = { a: commit(repo, { 'a.txt': 'fixed\n' }, 'fixes a'), b: commit(repo, { 'b.txt': 'more\n' }, 'fixes b') };
    write(repo, '.git/plan', `pick ${kept}\n${plan.map((name) => `squash ${oids[name]}\n`).join('')}`);
    git(repo, 'config', 'sequence.editor', 'cp .git/plan');
    stops(repo, 'rebase', '-i', 'HEAD~4');
    write(repo, 'a.txt', 'resolved\n');
    await resolve(repo, 'a.txt', 'resolved');
    // A message typed here would be lost, or hold Git's own notes.
    expect(await operation(repo)).toMatchObject({ message: null, canContinue: true });

    expect(await finish(repo)).toMatchObject({ status: 'done' });

    expect(log(repo)).toEqual(['kept', 'base']);
    expect(git(repo, 'log', '-1', '--format=%B').trim().split(/\n+/)).toEqual(['kept', ...plan.map((name) => `fixes ${name}`)]);
    expect([read(repo, 'a.txt'), read(repo, 'b.txt')]).toEqual(['resolved\n', 'more\n']);
  });
}

test('after a commit in a terminal, the message of the stopped commit is not offered again', async () => {
  const repo = forked({ 'a.txt': 'a\n' }, { 'a.txt': 'main\n' }, { 'a.txt': 'side\n' });
  git(repo, 'switch', '-q', 'side');
  stops(repo, 'rebase', 'main');
  write(repo, 'a.txt', 'resolved\n');
  git(repo, 'add', 'a.txt');
  git(repo, 'commit', '-qm', 'by hand');
  write(repo, 'extra.txt', 'x\n');
  git(repo, 'add', 'extra.txt');

  expect(await operation(repo)).toMatchObject({ kind: 'rebase', message: null });
});

test('staged changes of an edit step join its commit', async () => {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  commit(repo, { 'b.txt': 'b\n' }, 'edited');
  commit(repo, { 'c.txt': 'c\n' }, 'later');
  git(repo, 'config', 'sequence.editor', "sed -i.bak -e '1s/^pick/edit/'");
  git(repo, 'rebase', '-i', 'HEAD~2');
  write(repo, 'b.txt', 'more\n');
  git(repo, 'add', 'b.txt');
  expect(await operation(repo)).toMatchObject({ kind: 'rebase', message: null });

  expect(await finish(repo)).toMatchObject({ status: 'done' });

  expect(log(repo)).toEqual(['later', 'edited', 'base']);
  expect(git(repo, 'show', 'HEAD~1:b.txt')).toBe('more\n');
});

test('a series of cherry-picks goes on with the next one', async () => {
  const repo = forked({ 'a.txt': 'a\n' }, { 'a.txt': 'main\n' }, { 'a.txt': 'side\n' });
  git(repo, 'switch', '-q', 'side');
  commit(repo, { 'b.txt': 'b\n' }, 'second');
  git(repo, 'switch', '-q', 'main');
  stops(repo, 'cherry-pick', 'side~1', 'side');
  expect(await operation(repo)).toMatchObject({ kind: 'cherry-pick', current: 'main', stopped: { subject: 'on side' }, message: 'on side' });
  await resolve(repo, 'a.txt', 'incoming');

  expect(await finish(repo, 'picked')).toMatchObject({ status: 'done' });

  expect(log(repo)).toEqual(['second', 'picked', 'on main', 'base']);
  expect((await service.repoState(repo)).operation).toBeNull();
});

test('a hook that refuses the commit is reported, and the merge stays open', async () => {
  const repo = text();
  git(repo, 'config', 'core.hooksPath', join(repo, '.git', 'hooks'));
  write(repo, '.git/hooks/pre-merge-commit', '#!/bin/sh\nexit 0\n', 0o755);
  write(repo, '.git/hooks/pre-commit', '#!/bin/sh\necho no way\nexit 1\n', 0o755);
  await resolve(repo, 'a.txt', 'current');

  expect(await finish(repo, 'x')).toMatchObject({ status: 'failed', error: { message: 'nothing was committed', output: 'no way' } });
  const { id } = await operation(repo);
  expect(await run(repo, { action: 'continue', id, message: 'x', noVerify: true })).toMatchObject({ status: 'done' });
});

const seen = (repo: string, branch = 'main') => ({ branch, expectedHead: head(repo) });
const preview = async (repo: string, action: string, name: string, remote?: string) =>
  (await service.post<IntegratePreview>('/branch/preview', { repo, action, name, remote })).body;
const integrate = (repo: string, body: Record<string, unknown>) => run(repo, body, '/integrate');

test('merges a branch with a plain message, forward or with a commit of its own', async () => {
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  git(repo, 'switch', '-qc', 'side');
  commit(repo, { 'b.txt': 'b\n' }, 'one');
  const top = commit(repo, { 'b.txt': 'c\n' }, 'two');
  git(repo, 'update-ref', 'refs/remotes/origin/side', top);
  git(repo, 'switch', '-q', 'main');
  // A tag of the same name is not what is merged.
  git(repo, 'tag', 'side', 'main');
  const { oid, commits } = await preview(repo, 'merge', 'side');
  expect([oid, commits]).toEqual([top, 2]);

  expect(await integrate(repo, { action: 'merge', ...seen(repo), name: 'side', oid })).toMatchObject({ kind: 'merge', status: 'done' });
  expect(head(repo)).toBe(top);

  git(repo, 'reset', '-q', '--hard', 'HEAD~2');
  expect(await integrate(repo, { action: 'merge', ...seen(repo), name: 'side', remote: 'origin', oid, noFf: true })).toMatchObject({ status: 'done' });
  expect(log(repo)[0]).toBe("Merge remote-tracking branch 'origin/side'");
  expect(head(repo, 'HEAD^2')).toBe(top);
});

test('a merge or rebase of something that moved since the preview is refused', async () => {
  const repo = forked({ 'a.txt': 'a\n' }, { 'b.txt': 'b\n' }, { 'c.txt': 'c\n' });
  const { oid } = await preview(repo, 'merge', 'side');
  const at = seen(repo);
  const start = (body: Record<string, unknown>) => service.post('/integrate', { repo, jobId: crypto.randomUUID(), name: 'side', oid, ...at, ...body });
  expect(await start({ action: 'merge', branch: 'side' })).toMatchObject(failed('STALE'));
  git(repo, 'branch', '-f', 'side', 'main');
  expect(await start({ action: 'rebase' })).toMatchObject(failed('STALE'));
});

test('a rebase counts what it replays, and puts uncommitted work back', async () => {
  const repo = forked({ 'a.txt': 'a\n', 'd.txt': 'd\n' }, { 'b.txt': 'b\n' }, { 'c.txt': 'c\n' });
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'main');
  commit(repo, { 'e.txt': 'e\n' }, 'more');
  write(repo, 'd.txt', 'uncommitted\n');
  const { oid, ...counts } = await preview(repo, 'rebase', 'side');
  expect(counts).toEqual({ missing: 1, commits: 2, pushed: 1, merges: 0 });

  expect(await integrate(repo, { action: 'rebase', ...seen(repo), name: 'side', oid })).toMatchObject({ status: 'failed' });
  expect(await integrate(repo, { action: 'rebase', ...seen(repo), name: 'side', oid, autostash: true })).toMatchObject({ status: 'done' });

  expect(log(repo)).toEqual(['more', 'on main', 'on side', 'base']);
  expect([status(repo), read(repo, 'd.txt'), git(repo, 'stash', 'list')]).toEqual([' M d.txt', 'uncommitted\n', '']);
});

test('uncommitted work that does not fit after a rebase stays in the stash list', async () => {
  const repo = forked({ 'a.txt': 'a\n' }, { 'b.txt': 'b\n' }, { 'a.txt': 'side\n' });
  write(repo, 'a.txt', 'uncommitted\n');
  const { oid } = await preview(repo, 'rebase', 'side');

  expect(await integrate(repo, { action: 'rebase', ...seen(repo), name: 'side', oid, autostash: true })).toMatchObject({ status: 'done' });

  expect(await service.repoState(repo)).toMatchObject({ head: { branch: 'main' }, stashCount: 1, operation: { kind: 'stash' }, conflicted: [{ path: 'a.txt' }] });
});

/** `main` and `side` apart, with uncommitted work, staged and not, in a file both have. */
function diverged(script: string) {
  const repo = forked({ 'a.txt': lines() }, { 'm.txt': 'm\n' }, { 's.txt': 's\n' });
  write(repo, 'a.txt', lines([1, 'staged']));
  git(repo, 'add', 'a.txt');
  write(repo, 'a.txt', lines([1, 'staged'], [12, 'not staged']));
  write(repo, '.git/hooks/pre-rebase', `#!/bin/sh\n${script}\n`, 0o755);
  return repo;
}
/** What must be the same after a rebase that never began. Git's own autostash does not say what was staged. */
const work = (repo: string) => [head(repo), read(repo, 'a.txt'), git(repo, 'stash', 'list')];

test.skipIf(process.platform === 'win32')('a rebase with stashed work that its hook refuses leaves the work as it was', async () => {
  const repo = diverged('exit 1');
  const before = work(repo);
  const { oid } = await preview(repo, 'rebase', 'side');

  expect(await integrate(repo, { action: 'rebase', name: 'side', oid, autostash: true, ...seen(repo) })).toMatchObject({ status: 'failed' });

  expect((await service.repoState(repo)).operation).toBeNull();
  expect(work(repo)).toEqual(before);
});

test.skipIf(process.platform === 'win32')('a rebase with stashed work cancelled in its hook puts the work back', async () => {
  const repo = diverged('echo x > .git/reached; sleep 30');
  const before = work(repo);
  const { oid } = await preview(repo, 'rebase', 'side');
  const jobId = crypto.randomUUID();
  await service.post('/integrate', { repo, jobId, action: 'rebase', name: 'side', oid, autostash: true, ...seen(repo) });
  while (!existsSync(join(repo, '.git/reached'))) await Bun.sleep(20);

  await service.post('/job/cancel', { repo, id: jobId });
  // The job says it was cancelled before its work has ended. The test times out if the work never comes back.
  while (existsSync(join(repo, '.git/rebase-merge')) || existsSync(join(repo, '.git/refs/stash'))) await Bun.sleep(20);

  expect((await service.repoState(repo)).operation).toBeNull();
  expect(work(repo)).toEqual(before);
});

test.skipIf(process.platform === 'win32')('a rebase that was killed before it began is shown, and Abort brings the stashed work back', async () => {
  // Ends Git alone, as a crash would.
  const repo = diverged('kill -9 $PPID');
  const before = work(repo);
  expect(() => git(repo, 'rebase', '--merge', '--autostash', 'side')).toThrow();
  expect(existsSync(join(repo, '.git/rebase-merge/autostash'))).toBe(true);

  const state = await service.repoState(repo);
  expect(state.operation).toMatchObject({ kind: 'rebase', isUnstarted: true, canAbort: true, canSkip: false, canContinue: false });
  await run(repo, { action: 'abort' });

  expect((await service.repoState(repo)).operation).toBeNull();
  expect(work(repo)).toEqual(before);
});

test.skipIf(process.platform === 'win32')('Abort of a rebase that never began keeps what was staged since', async () => {
  const repo = diverged('kill -9 $PPID');
  expect(() => git(repo, 'rebase', '--merge', '--autostash', 'side')).toThrow();
  write(repo, 'm.txt', 'staged since\n');
  git(repo, 'add', 'm.txt');

  await run(repo, { action: 'abort' });

  expect((await service.repoState(repo)).operation).toBeNull();
  expect([git(repo, 'show', ':m.txt'), read(repo, 'a.txt')]).toEqual(['staged since\n', lines([1, 'staged'], [12, 'not staged'])]);
});

for (const action of ['merge', 'rebase'] as const) {
  test(`the message of a stopped ${action} is stored as UTF-8 where commits are set to another encoding`, async () => {
    const repo = forked({ 'a.txt': lines() }, { 'a.txt': lines([2, 'main']) }, { 'a.txt': lines([2, 'side']) });
    git(repo, 'config', 'i18n.commitEncoding', 'ISO-8859-1');
    // The harness does not throw for a merge that stops.
    if (action === 'merge') git(repo, action, 'side');
    else stops(repo, action, 'side');
    write(repo, 'a.txt', lines([2, 'both']));
    git(repo, 'add', 'a.txt');

    await finish(repo, 'caf\u00e9');

    expect(git(repo, 'log', '-1', '--encoding=UTF-8', '--format=%s').trim()).toBe('caf\u00e9');
  });
}

test('a merge or rebase never replaces an ignored file', async () => {
  const repo = forked({ 'a.txt': 'a\n' }, { '.gitignore': '.env\n' }, { '.env': 'theirs\n' });
  write(repo, '.env', 'mine\n');
  const { oid } = await preview(repo, 'merge', 'side');
  for (const action of ['merge', 'rebase']) {
    const answer = await service.post('/integrate', { repo, jobId: crypto.randomUUID(), action, ...seen(repo), name: 'side', oid });
    expect(answer).toMatchObject(failed('WOULD_OVERWRITE'));
    expect(answer.body.error?.message).toContain('.env');
  }
  expect(read(repo, '.env')).toBe('mine\n');
});

test('a merge that stops on a conflict is no failure, and blocks another one', async () => {
  const repo = forked({ 'a.txt': 'a\n' }, { 'a.txt': 'main\n' }, { 'a.txt': 'side\n' });
  const { oid } = await preview(repo, 'merge', 'side');
  const body = { action: 'merge', ...seen(repo), name: 'side', oid };

  expect(await integrate(repo, body)).toMatchObject({ status: 'done' });

  expect(await operation(repo)).toMatchObject({ kind: 'merge', incoming: 'side' });
  expect(await service.post('/integrate', { repo, jobId: 'again', ...body })).toMatchObject(failed('BUSY'));
});

test('a new session starts in the repository with the prompt', async () => {
  const repo = repository({ 'a.txt': 'a\n' });
  const calls: unknown[] = [];
  const host = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (request) => {
      calls.push(await request.json());
      return Response.json({ result: { sessionId: 'ses_1', directory: repo } });
    },
  });
  const own = await startService({ OPENCHAMBER_HOST_CALLBACK_URL: `http://127.0.0.1:${host.port}` });
  try {
    expect(await own.post<{ sessionId: string }>('/session', { repo, prompt: 'Resolve it' })).toEqual({ status: 200, body: { sessionId: 'ses_1' } });
    expect(calls).toEqual([{ method: 'sessions.start', input: { directory: repo, prompt: 'Resolve it' } }]);
  } finally {
    own.stop();
    await host.stop(true);
  }
});

/** Settles the conflict of `args` once, so that rerere settles it from then on, and puts `main` back. */
function remembered(...args: string[]): string {
  const repo = forked({ 'a.txt': 'a\n' }, { 'a.txt': 'main\n' }, { 'a.txt': 'side\n' });
  git(repo, 'config', 'rerere.enabled', 'true');
  git(repo, 'config', 'rerere.autoupdate', 'true');
  const before = head(repo);
  // The harness lets a conflicting merge pass, and throws for a conflicting rebase.
  if (args[0] === 'merge') git(repo, 'merge', 'side');
  else stops(repo, 'rebase', 'side');
  write(repo, 'a.txt', 'both\n');
  git(repo, 'add', 'a.txt');
  if (args[0] === 'merge') git(repo, 'commit', '-qm', 'merged');
  else git(repo, '-c', 'core.editor=true', 'rebase', '--continue');
  git(repo, 'reset', '-q', '--hard', before);
  return repo;
}

for (const action of ['merge', 'rebase'] as const) {
  test(`a ${action} that rerere settled stops to be continued, and is not reported as failed`, async () => {
    const repo = remembered(action);
    const { oid } = await preview(repo, action, 'side');

    expect(await integrate(repo, { action, ...seen(repo), name: 'side', oid })).toMatchObject({ status: 'done' });

    expect(await operation(repo)).toMatchObject({ kind: action, canContinue: true });
    expect([(await service.repoState(repo)).conflicted, read(repo, 'a.txt')]).toEqual([[], 'both\n']);
    expect(await finish(repo, 'x')).toMatchObject({ status: 'done' });
  });
}
