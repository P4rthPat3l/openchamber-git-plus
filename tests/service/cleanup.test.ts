import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CleanupPreview, CleanupRequest, ErrorCode, Job, Operation } from '../../src/contract.ts';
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
const OK = { status: 200, body: { ok: true } };
const refused = (code: ErrorCode) => ({ status: 400, body: { error: { code } } });
const head = (repo: string, ref = 'HEAD') => git(repo, 'rev-parse', ref).trim();
const read = (repo: string, path: string) => readFileSync(join(repo, path), 'utf8');
const status = (repo: string) => git(repo, 'status', '--porcelain', '-uall').trimEnd();
const subjects = (repo: string) => git(repo, 'log', '--format=%s').trim().split('\n');
/** The message as stored, which `log` would end with a newline of its own. */
const message = (repo: string, ref = 'HEAD') => {
  const object = git(repo, 'cat-file', 'commit', ref);
  return object.slice(object.indexOf('\n\n') + 2);
};
const tree = (repo: string, ref = 'HEAD') => head(repo, `${ref}^{tree}`);

type Files = Record<string, string | null>;
function commit(repo: string, files: Files, text: string, ...options: string[]): string {
  for (const [path, content] of Object.entries(files)) {
    if (content === null) rmSync(join(repo, path));
    else write(repo, path, content);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '--allow-empty', '--cleanup=verbatim', '-m', text, ...options);
  return head(repo);
}

/** A repository with `base` and one commit for each letter, which adds the file of that name. */
function letters(names = 'abcd', repo = repository()): { repo: string; oid: Record<string, string> } {
  setAuthor(repo);
  const oid: Record<string, string> = { base: commit(repo, { 'base.txt': 'base\n' }, 'base') };
  for (const name of names) oid[name] = commit(repo, { [`${name}.txt`]: `${name}\n` }, name);
  return { repo, oid };
}

type Step = CleanupRequest['commits'][number];
const keep = (oid = ''): Step => ({ oid, action: 'keep' });
const drop = (oid = ''): Step => ({ oid, action: 'drop' });
const reword = (oid = '', text: string): Step => ({ oid, action: 'reword', message: text });
const squash = (oid = '', text: string): Step => ({ oid, action: 'squash', message: text });

const request = (repo: string, commits: Step[]) => ({
  repo,
  jobId: crypto.randomUUID(),
  branch: git(repo, 'symbolic-ref', '--short', 'HEAD').trim(),
  expectedHead: head(repo),
  commits,
});
const start = (body: unknown, on = service) => on.post<Job & { ok?: boolean }>('/cleanup', body);
/** Runs the edit, the oldest commit first, to its end or its stop. */
async function edit(repo: string, commits: Step[], on = service): Promise<Job> {
  expect(await start(request(repo, commits), on)).toMatchObject({ status: 200 });
  return on.finishedJob(repo);
}
const stateOf = (repo: string, on = service) => on.repoState(repo);
const operation = async (repo: string, on = service): Promise<Operation> => {
  const { operation: open } = await stateOf(repo, on);
  if (!open) throw new Error('no operation is open');
  return open;
};
async function operate(repo: string, action: 'continue' | 'skip' | 'abort', text?: string): Promise<Job> {
  const open = await operation(repo);
  const body = { repo, jobId: crypto.randomUUID(), action, id: open.id, message: action === 'continue' ? (text ?? open.message ?? undefined) : undefined };
  expect(await service.post('/operation', body)).toMatchObject({ status: 200 });
  return service.finishedJob(repo);
}
const undo = async (repo: string) => {
  const { cleanup } = await stateOf(repo);
  return service.post<{ ok?: boolean }>('/cleanup/undo', { repo, id: cleanup?.id ?? '' });
};
const hook = (repo: string, name: string, script: string, folder = join(repo, '.git', 'hooks')) => {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), `#!/bin/sh\n${script}\n`);
  chmodSync(join(folder, name), 0o755);
};

test('lists the commits from the newest down to the picked one, with what else holds them', async () => {
  const { repo, oid } = letters();
  git(repo, 'tag', 'v1', oid.c ?? '');
  git(repo, 'branch', 'side', oid.a ?? '');

  const { body } = await service.post<CleanupPreview>('/cleanup/preview', { repo, oid: oid.b });

  expect(body).toMatchObject({ branch: 'main', head: oid.d, keptBy: ['v1'] });
  expect(body.commits.map((entry) => [entry.oid, entry.message, entry.author])).toEqual([
    [oid.d ?? '', 'd', 'Test'],
    [oid.c ?? '', 'c', 'Test'],
    [oid.b ?? '', 'b', 'Test'],
  ]);
});

test('rewords, squashes, drops and moves at once, and keeps authors, dates and untouched commits', async () => {
  const { repo } = letters('');
  const made = (name: string, author: string, date: string) =>
    commit(repo, { [`${name}.txt`]: `${name}\n` }, name, `--author=${author} <${author}@x.invalid>`, `--date=${date}`);
  const [a, b, c, d, e] = [made('a', 'Ann', '2020-01-01T10:00:00+0530'), made('b', 'Bo', '2020-01-02T10:00:00-0800'), made('c', 'Cy', '2020-01-03T10:00:00+0000'), made('d', 'Di', '2020-01-04T10:00:00+0100'), made('e', 'Ed', '2020-01-05T10:00:00+0200')];
  const before = head(repo);
  const typed = 'B and D\n\n# not a comment\n;nor this\n\nTicket: #12\nSigned-off-by: Ann <ann@x.invalid>';

  // Newest first after the edit: c, e, "B and D". The oldest, a, is untouched.
  const job = await edit(repo, [keep(a), reword(b, 'ignored'), squash(d, typed), keep(e), reword(c, 'C again')]);

  expect(job).toMatchObject({ kind: 'cleanup', status: 'done' });
  expect(subjects(repo)).toEqual(['C again', 'e', 'B and D', 'a', 'base']);
  expect(message(repo, 'HEAD~2')).toBe(`${typed}\n`);
  expect(head(repo, 'HEAD~3')).toBe(a);
  expect(git(repo, 'log', '--format=%an %ad', '--date=raw', '-3').trim().split('\n')).toEqual(['Cy 1578045600 +0000', 'Ed 1578211200 +0200', 'Bo 1577988000 -0800']);
  expect(tree(repo)).toBe(tree(repo, before));
  expect((await stateOf(repo)).cleanup).toMatchObject({ from: before });

  expect(await undo(repo)).toEqual(OK);
  expect(head(repo)).toBe(before);
  expect((await stateOf(repo)).cleanup).toBeNull();
  expect(status(repo)).toBe('');
});

test('a reword of the newest commit and a drop of the newest both finish and can be undone', async () => {
  const { repo, oid } = letters('ab');

  await edit(repo, [reword(oid.b, 'B')]);
  expect(subjects(repo)).toEqual(['B', 'a', 'base']);
  expect(head(repo, 'HEAD~1')).toBe(oid.a ?? '');
  expect(await undo(repo)).toEqual(OK);

  await edit(repo, [keep(oid.a), drop(oid.b)]);
  expect(head(repo)).toBe(oid.a ?? '');
  expect(await undo(repo)).toEqual(OK);
  expect(head(repo)).toBe(oid.b ?? '');
});

test('the first commit can be reworded, squashed into, moved and dropped', async () => {
  const { repo, oid } = letters('ab');

  await edit(repo, [reword(oid.base, 'first'), keep(oid.a), keep(oid.b)]);
  expect(subjects(repo)).toEqual(['b', 'a', 'first']);

  const list = () => git(repo, 'rev-list', '--reverse', 'HEAD').trim().split('\n');
  let [one, two, three] = list();
  await edit(repo, [keep(one), squash(two, 'both'), keep(three)]);
  expect(subjects(repo)).toEqual(['b', 'both']);
  expect(git(repo, 'ls-tree', '--name-only', 'HEAD~1').trim().split('\n')).toEqual(['a.txt', 'base.txt']);

  [one, two] = list();
  await edit(repo, [keep(two), keep(one)]);
  expect(subjects(repo)).toEqual(['both', 'b']);

  [one, two] = list();
  await edit(repo, [drop(one), keep(two)]);
  expect(subjects(repo)).toEqual(['both']);
  expect(status(repo)).toBe('');
});

posix("the user's settings change no commit and open nothing, and the hooks of a rebase run", async () => {
  const { repo, oid } = letters('abc');
  const log = join(temporaryFolder(), 'hooks');
  const hooks = temporaryFolder();
  for (const name of ['pre-rebase', 'pre-commit', 'commit-msg', 'prepare-commit-msg', 'post-commit', 'post-rewrite', 'post-checkout']) {
    hook(repo, name, `echo ${name} >> '${log}'`, hooks);
  }
  const template = join(temporaryFolder(), 'template');
  writeFileSync(template, 'template text\n');
  for (const [name, value] of [
    ['commit.gpgsign', 'true'],
    ['gpg.program', 'false'],
    ['commit.cleanup', 'strip'],
    ['commit.template', template],
    ['rebase.autoSquash', 'true'],
    ['rebase.updateRefs', 'true'],
    ['rebase.missingCommitsCheck', 'error'],
    ['rebase.instructionFormat', '%an %s'],
    ['rebase.abbreviateCommands', 'true'],
    ['core.commentChar', 'auto'],
    ['core.editor', 'false'],
    ['sequence.editor', 'false'],
    ['core.hooksPath', hooks],
  ] as const) git(repo, 'config', name, value);
  git(repo, 'branch', 'side', oid.b ?? '');
  const spaced = 'fixup! a\n\n\n# kept  \n;kept';
  git(repo, '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=', 'commit', '-q', '--allow-empty', '--cleanup=verbatim', '-m', spaced);
  const fixup = head(repo);

  const job = await edit(repo, [reword(oid.a, 'A\n\n# one\n\n\n\ntwo   '), keep(oid.b), drop(oid.c), keep(fixup)]);

  expect(job).toMatchObject({ status: 'done' });
  // A picked message stays byte for byte, and a typed one is cleaned as `git commit` does.
  expect(message(repo)).toBe(`${spaced}\n`);
  expect(message(repo, 'HEAD~2')).toBe('A\n\n# one\n\ntwo\n');
  expect(git(repo, 'log', '--format=%G?', '-3').trim().split('\n')).toEqual(['N', 'N', 'N']);
  expect(head(repo, 'side')).toBe(oid.b ?? '');
  expect([...new Set(read(join(log, '..'), 'hooks').trim().split('\n'))].sort()).toEqual(['post-checkout', 'post-commit', 'post-rewrite', 'pre-rebase', 'prepare-commit-msg']);
});

for (const cleanup of ['verbatim', 'whitespace', 'strip', 'scissors']) {
  test(`with commit.cleanup ${cleanup}, squashed messages keep their # lines and get none of Git's notes`, async () => {
    const { repo, oid } = letters('abc');
    git(repo, 'config', 'commit.cleanup', cleanup);
    const joined = 'all three\n\n# heading\n;semicolon\n\nCo-authored-by: A <a@x.invalid>';

    expect(await edit(repo, [keep(oid.a), squash(oid.b, joined), squash(oid.c, joined)])).toMatchObject({ status: 'done' });

    expect(message(repo)).toBe(`${joined}\n`);
  });
}

test('the preview says when rewriting loses signing: it is on, or one of the commits is signed', async () => {
  const { repo, oid } = letters('ab');
  const hasSigning = async (from = '') => (await service.post<CleanupPreview>('/cleanup/preview', { repo, oid: from })).body.hasSigning;
  expect(await hasSigning(oid.a)).toBe(false);

  git(repo, 'config', 'commit.gpgSign', 'true');
  expect(await hasSigning(oid.a)).toBe(true);
  git(repo, 'config', 'commit.gpgSign', 'false');

  // A message that looks like a signature header is none.
  const looks = commit(repo, { 'l.txt': 'l\n' }, 'gpgsig is a header\ngpgsig too');
  expect(await hasSigning(looks)).toBe(false);
  const header = 'gpgsig -----BEGIN PGP SIGNATURE-----\n \n abc\n -----END PGP SIGNATURE-----\n';
  writeFileSync(join(repo, '.git', 'raw'), `tree ${tree(repo)}\nparent ${head(repo)}\nauthor T <t@x.invalid> 1600000000 +0000\ncommitter T <t@x.invalid> 1600000000 +0000\n${header}\nsigned\n`);
  git(repo, 'reset', '-q', git(repo, 'hash-object', '-t', 'commit', '-w', '.git/raw').trim());
  commit(repo, { 'n.txt': 'n\n' }, 'newest');
  // Signed in the middle of the range.
  expect(await hasSigning(oid.a)).toBe(true);
});

test('a signed commit loses its signature, and one in another encoding is read by it', async () => {
  const { repo } = letters('');
  const object = (headers: string, body: Buffer) => {
    const start = `tree ${tree(repo)}\nparent ${head(repo)}\nauthor Ren\xe9 <r@x.invalid> 1600000000 +0300\ncommitter Test <test@example.invalid> 1600000000 +0300\n${headers}\n`;
    writeFileSync(join(repo, '.git', 'raw'), Buffer.concat([Buffer.from(start, 'latin1'), body]));
    const id = git(repo, 'hash-object', '-t', 'commit', '-w', '.git/raw').trim();
    git(repo, 'reset', '-q', id);
    return id;
  };
  const signed = object('encoding ISO-8859-1\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n abc\n -----END PGP SIGNATURE-----\n', Buffer.from('caf\xe9\n', 'latin1'));

  expect((await service.post<CleanupPreview>('/cleanup/preview', { repo, oid: signed })).body.commits[0]).toMatchObject({ message: 'café', author: 'René' });
  await edit(repo, [reword(signed, 'café au lait')]);

  const written = git(repo, 'cat-file', 'commit', 'HEAD');
  expect(written).not.toContain('gpgsig');
  expect(written).not.toContain('encoding');
  expect(written).toContain('author René <r@x.invalid> 1600000000 +0300');
  expect(message(repo)).toBe('café au lait\n');
});

test('refuses before it writes anything', async () => {
  const { repo, oid } = letters();
  const all = [keep(oid.base), keep(oid.a), keep(oid.b), keep(oid.c), keep(oid.d)];
  const loose = () => git(repo, 'count-objects').split(' ')[0];
  const [objects, before] = [loose(), head(repo)];
  const send = async (commits: Step[], changed: Partial<CleanupRequest> = {}) => start({ ...request(repo, commits), ...changed });
  const tail = [keep(oid.c), reword(oid.d, 'D')];

  expect(await send(tail, { branch: 'other' })).toMatchObject(refused('STALE'));
  expect(await send(tail, { expectedHead: oid.c ?? '' })).toMatchObject(refused('STALE'));
  expect(await send([keep(oid.b), reword(oid.d, 'D')])).toMatchObject(refused('STALE'));
  expect(await send([keep(oid.c), keep(oid.c), reword(oid.d, 'D')])).toMatchObject(refused('STALE'));
  expect(await send([drop(oid.c), drop(oid.d)])).toMatchObject(refused('BAD_REQUEST'));
  expect(await send([squash(oid.c, 'x'), keep(oid.d)])).toMatchObject(refused('BAD_REQUEST'));
  expect(await send([drop(oid.c), squash(oid.d, 'x')])).toMatchObject(refused('BAD_REQUEST'));
  expect(await send([keep(oid.c), keep(oid.d)])).toMatchObject(refused('BAD_REQUEST'));
  expect(await send([reword(oid.c, 'c'), keep(oid.d)])).toMatchObject(refused('BAD_REQUEST'));
  expect(await send([reword(oid.d, '  \n ')])).toMatchObject(refused('BAD_REQUEST'));
  expect(await send([keep(oid.a), keep(oid.b), keep(oid.c), { oid: oid.d ?? '', action: 'squash' }])).toMatchObject(refused('BAD_REQUEST'));
  expect(await send(Array.from({ length: 101 }, () => keep(oid.d)))).toMatchObject(refused('BAD_REQUEST'));
  expect(await send(all, { commits: [...all].reverse().slice(1) })).toMatchObject(refused('STALE'));
  expect([loose(), head(repo), status(repo)]).toEqual([objects, before, '']);
  expect((await stateOf(repo)).cleanup).toBeNull();

  git(repo, 'switch', '-q', '--detach');
  expect(await start({ repo, jobId: 'detached', branch: 'main', expectedHead: before, commits: tail })).toMatchObject(refused('STALE'));
  expect((await service.post('/cleanup/preview', { repo, oid: oid.c })).body.error?.message).toContain('detached');
});

test('previews a pushed commit and refuses a merge and one that is not on the branch', async () => {
  const { repo, oid } = letters('ab');
  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', 'origin', `${oid.a}:refs/heads/elsewhere`);
  const preview = (id = '') => service.post<CleanupPreview>('/cleanup/preview', { repo, oid: id });

  expect((await preview(oid.a)).body).toMatchObject({
    head: oid.b,
    pushed: 1,
    commits: [
      { oid: oid.b, message: 'b' },
      { oid: oid.a, message: 'a' },
    ],
  });
  expect((await preview(oid.b)).body.commits).toHaveLength(1);

  git(repo, 'switch', '-qc', 'side', oid.a ?? '');
  const side = commit(repo, { 's.txt': 's\n' }, 'side');
  git(repo, 'switch', '-q', 'main');
  expect((await preview(side)).body.error?.message).toContain('not among the last 100');
  git(repo, 'merge', '--no-edit', 'side');
  const merge = head(repo);
  commit(repo, { 'z.txt': 'z\n' }, 'z');
  expect((await preview(merge)).body.error?.message).toContain('is a merge');
  expect((await preview(oid.b)).body.error?.message).toContain('is a merge');
  expect(await start(request(repo, [reword(merge, 'M'), keep(head(repo))]))).toMatchObject(refused('UNSUPPORTED'));
});

test('refuses in a shallow clone at the commit whose parent is missing', async () => {
  const { repo } = letters('ab');
  const clone = temporaryFolder();
  git(clone, 'clone', '-q', '--depth=1', `file://${repo}`, '.');
  setAuthor(clone);
  git(clone, 'remote', 'remove', 'origin');

  expect(await start(request(clone, [reword(head(clone), 'x')]))).toMatchObject(refused('UNSUPPORTED'));
});

posix('refuses when a file outside Git stands where any commit of the edit writes', async () => {
  const { repo, oid } = letters('');
  const added = commit(repo, { 'temp.txt': 'committed\n' }, 'add temp');
  const removed = commit(repo, { 'temp.txt': null }, 'remove temp');
  git(repo, 'config', 'core.excludesfile', join(repo, '.git', 'ignored'));
  writeFileSync(join(repo, '.git', 'ignored'), 'temp.txt\n');
  write(repo, 'temp.txt', 'mine\n');

  // The branch ends without the file, so only the commits between show it.
  expect(await start(request(repo, [keep(oid.base), reword(added, 'x'), keep(removed)]))).toMatchObject(refused('WOULD_OVERWRITE'));
  expect([read(repo, 'temp.txt'), head(repo)]).toEqual(['mine\n', removed]);
});

/** `one` and `two` change the same line, so their order cannot be swapped without a conflict. */
function clashing(after = 1) {
  const { repo, oid } = letters('');
  const base = commit(repo, { 'f.txt': 'base\n' }, 'start');
  const one = commit(repo, { 'f.txt': 'one\n' }, 'one');
  const two = commit(repo, { 'f.txt': 'two\n' }, 'two');
  const rest = Array.from({ length: after }, (_, index) => commit(repo, { [`r${index}.txt`]: 'r\n' }, `rest ${index}`));
  return { repo, root: oid.base ?? '', base, one, two, rest };
}
const resolveWith = (repo: string, content: string) => {
  write(repo, 'f.txt', content);
  git(repo, 'add', 'f.txt');
};

test('a conflict at a pick shows the typed message, continues, and can be undone afterwards', async () => {
  const { repo, one, two, rest } = clashing();
  const before = head(repo);

  const job = await edit(repo, [reword(two, 'two, typed\n\n# body'), keep(one), ...rest.map((id) => keep(id))]);

  expect(job).toMatchObject({ status: 'done' });
  expect(await operation(repo)).toMatchObject({ kind: 'rebase', isCleanup: true, message: 'two, typed\n\n# body', current: 'the edited commits', branch: 'main', step: { at: 1, of: 3 }, canContinue: true, canSkip: true, canAbort: true });
  expect((await stateOf(repo)).cleanup).toBeNull();
  resolveWith(repo, 'two\n');
  await operate(repo, 'continue');
  expect(await operation(repo)).toMatchObject({ message: 'one', step: { at: 2, of: 3 } });
  resolveWith(repo, 'one\n');
  await operate(repo, 'continue');

  expect((await stateOf(repo)).operation).toBeNull();
  expect(subjects(repo)).toEqual(['rest 0', 'one', 'two, typed', 'start', 'base']);
  expect(message(repo, 'HEAD~2')).toBe('two, typed\n\n# body\n');
  expect((await stateOf(repo)).cleanup).toMatchObject({ from: before });
  expect(await undo(repo)).toEqual(OK);
  expect([head(repo), status(repo)]).toEqual([before, '']);
});

for (const squashes of [1, 2]) {
  for (const typed of [undefined, 'typed at the stop']) {
    test(`a conflict at squash 1 of ${squashes} shows the joined message${typed ? ', which can be changed where Git takes it' : ''}`, async () => {
      const { repo, base, one, two } = clashing(0);
      const three = commit(repo, { 'g.txt': 'g\n' }, 'three');
      const joined = 'joined\n\n# kept\n\nRefs: 1';
      // `two` is squashed into `start` before `one` has run.
      const steps = [keep(base), squash(two, joined), ...(squashes === 2 ? [squash(three, joined)] : []), keep(one), ...(squashes === 1 ? [keep(three)] : [])];

      await edit(repo, steps);

      const open = await operation(repo);
      expect(open).toMatchObject({ message: joined });
      expect(open.isMessageFixed ?? false).toBe(squashes === 2);
      resolveWith(repo, 'two\n');
      await operate(repo, 'continue', squashes === 1 ? typed : undefined);
      resolveWith(repo, 'one\n');
      await operate(repo, 'continue');

      expect((await stateOf(repo)).operation).toBeNull();
      expect(message(repo, squashes === 2 ? 'HEAD~1' : 'HEAD~2')).toBe(`${(squashes === 1 && typed) || joined}\n`);
      expect(read(repo, 'f.txt')).toBe('one\n');
    });
  }
}

test('a conflict at the last step finishes with Continue', async () => {
  const { repo, one, two } = clashing(0);

  await edit(repo, [keep(two), keep(one)]);
  resolveWith(repo, 'two\n');
  await operate(repo, 'continue');
  resolveWith(repo, 'one\n');
  expect(await operation(repo)).toMatchObject({ step: { at: 2, of: 2 } });
  await operate(repo, 'continue');

  expect((await stateOf(repo)).operation).toBeNull();
  expect(subjects(repo).slice(0, 2)).toEqual(['one', 'two']);
});

test('Skip leaves the stopped commit out, and what was to be squashed into it stays a commit', async () => {
  const { repo, base, one, two, rest } = clashing();
  const [three = ''] = rest;

  await edit(repo, [keep(base), keep(two), squash(three, 'joined'), keep(one)]);
  await operate(repo, 'skip');

  // Without this the squash would have rewritten `start`, which is not the one it was chosen with.
  expect((await stateOf(repo)).operation).toBeNull();
  expect(subjects(repo)).toEqual(['one', 'rest 0', 'start', 'base']);
  expect(head(repo, 'HEAD~2')).toBe(base);
});

test('Skip of a squash and of the last step both finish', async () => {
  const { repo, base, one, two, rest } = clashing();
  const [three = ''] = rest;

  await edit(repo, [keep(base), squash(two, 'joined'), squash(three, 'joined'), keep(one)]);
  await operate(repo, 'skip');
  expect((await stateOf(repo)).operation).toBeNull();
  expect(subjects(repo)).toEqual(['one', 'joined', 'base']);
  expect(await undo(repo)).toEqual(OK);

  await edit(repo, [keep(two), keep(one), keep(three)]);
  resolveWith(repo, 'two\n');
  await operate(repo, 'continue');
  await operate(repo, 'skip');
  expect((await stateOf(repo)).operation).toBeNull();
  expect(subjects(repo)).toEqual(['rest 0', 'two', 'start', 'base']);
});

test('Continue with a conflict settled as nothing leaves the commit out, and keeps what was squashed into it', async () => {
  const { repo, base, one, two, rest } = clashing();
  const [three = ''] = rest;

  await edit(repo, [keep(base), keep(two), squash(three, 'joined'), keep(one)]);
  resolveWith(repo, 'base\n');
  expect(await operation(repo)).toMatchObject({ message: null });
  await operate(repo, 'continue');

  expect((await stateOf(repo)).operation).toBeNull();
  expect(subjects(repo)).toEqual(['one', 'rest 0', 'start', 'base']);
});

test('a squash that takes back all of a commit leaves it empty, also after a conflict', async () => {
  const { repo } = letters('');
  const added = commit(repo, { 'x.txt': 'x\n' }, 'add');
  const removed = commit(repo, { 'x.txt': null }, 'remove');
  const next = commit(repo, { 'y.txt': 'y\n' }, 'next');

  expect(await edit(repo, [keep(added), squash(removed, 'nothing'), keep(next)])).toMatchObject({ status: 'done' });

  expect((await stateOf(repo)).operation).toBeNull();
  expect(subjects(repo)).toEqual(['next', 'nothing', 'base']);
  expect(tree(repo, 'HEAD~1')).toBe(tree(repo, 'HEAD~2'));

  const { repo: other, one, two, base } = clashing(0);
  const back = commit(other, { 'f.txt': 'base\n' }, 'back');
  await edit(other, [keep(base), squash(two, 'gone'), squash(back, 'gone'), keep(one)]);
  resolveWith(other, 'two\n');
  await operate(other, 'continue');
  // The rest applies cleanly, and the second squash takes the file back to how `start` had it.
  expect((await stateOf(other)).operation).toBeNull();
  expect(subjects(other)).toEqual(['one', 'gone', 'base']);
  expect(git(other, 'show', 'HEAD~1:f.txt')).toBe('base\n');
});

/** Uncommitted work in every form: staged, a change on top of the staged one, a new staged file and an untracked one. */
function dirty(repo: string) {
  write(repo, 'base.txt', 'base\nstaged\n');
  write(repo, 'new.txt', 'new\n');
  git(repo, 'add', 'base.txt', 'new.txt');
  write(repo, 'base.txt', 'base\nstaged\nnot staged\n');
  write(repo, 'untracked.txt', 'u\n');
  return () => [status(repo), git(repo, 'diff', '--cached'), git(repo, 'diff'), git(repo, 'stash', 'list')];
}

test('uncommitted work comes back, staged as it was, after an edit and after Undo', async () => {
  const { repo, oid } = letters('ab');
  const work = dirty(repo);
  const before = work();

  expect(await edit(repo, [reword(oid.a, 'A'), keep(oid.b)])).toMatchObject({ status: 'done' });
  expect(work()).toEqual(before);
  expect(await undo(repo)).toEqual(OK);
  expect(work()).toEqual(before);
});

test('Abort puts the branch and uncommitted work back exactly', async () => {
  const { repo, one, two, rest } = clashing();
  write(repo, 'r0.txt', 'r\nstaged\n');
  git(repo, 'add', 'r0.txt');
  write(repo, 'r0.txt', 'r\nstaged\nnot staged\n');
  const snapshot = () => [head(repo), status(repo), git(repo, 'diff', '--cached'), git(repo, 'diff'), git(repo, 'stash', 'list')];
  const before = snapshot();

  await edit(repo, [reword(two, 'T'), keep(one), ...rest.map((id) => keep(id))]);
  resolveWith(repo, 'half done\n');
  await operate(repo, 'abort');

  expect(snapshot()).toEqual(before);
  expect((await stateOf(repo)).cleanup).toBeNull();
  expect((await stateOf(repo)).operation).toBeNull();
});

test('Abort of a later edit leaves the Undo of the one before it', async () => {
  const { repo, one, two, rest } = clashing();
  const [three = ''] = rest;
  await edit(repo, [keep(one), keep(two), reword(three, 'first edit')]);
  const { cleanup } = await stateOf(repo);

  await edit(repo, [keep(two), keep(one), keep(head(repo))]);
  await operate(repo, 'abort');

  expect((await stateOf(repo)).cleanup).toEqual(cleanup);
  expect(await undo(repo)).toEqual(OK);
  expect(head(repo)).toBe(three);
});

test('uncommitted work that no longer fits stays in the stash list', async () => {
  const { repo, oid } = letters('ab');
  write(repo, 'b.txt', 'mine\n');

  expect(await edit(repo, [keep(oid.a), drop(oid.b)])).toMatchObject({ status: 'done' });

  expect(git(repo, 'stash', 'list')).toContain('Before editing commits');
  expect((await operation(repo)).kind).toBe('stash');
  expect(git(repo, 'stash', 'show', '-p', 'stash@{0}')).toContain('+mine');
  git(repo, 'rm', '-qf', 'b.txt');
  expect((await stateOf(repo)).cleanup).toMatchObject({ stash: 'kept' });
});

test('Undo is refused without a change where uncommitted work is in the way, and gone once the branch moves', async () => {
  const { repo, oid } = letters('ab');
  await edit(repo, [keep(oid.a), drop(oid.b)]);
  const result = head(repo);

  write(repo, 'b.txt', 'mine\n');
  expect(await undo(repo)).toMatchObject(refused('WOULD_OVERWRITE'));
  expect([head(repo), read(repo, 'b.txt')]).toEqual([result, 'mine\n']);
  rmSync(join(repo, 'b.txt'));
  write(repo, 'a.txt', 'a\nmore\n');

  const { cleanup } = await stateOf(repo);
  git(repo, 'switch', '-qc', 'other');
  expect((await stateOf(repo)).cleanup).toBeNull();
  git(repo, 'switch', '-q', 'main');
  expect(await undo(repo)).toEqual(OK);
  expect([head(repo), read(repo, 'a.txt'), read(repo, 'b.txt')]).toEqual([oid.b ?? '', 'a\nmore\n', 'b\n']);
  expect(await service.post('/cleanup/undo', { repo, id: cleanup?.id })).toMatchObject(refused('STALE'));

  git(repo, 'restore', 'a.txt');
  await edit(repo, [keep(oid.a), drop(oid.b)]);
  const second = (await stateOf(repo)).cleanup?.id;
  commit(repo, { 'c.txt': 'c\n' }, 'after');
  expect((await stateOf(repo)).cleanup).toBeNull();
  git(repo, 'reset', '-q', '--hard', 'HEAD~1');
  // The same commit again, but not as the edit left it.
  expect((await stateOf(repo)).cleanup).toBeNull();
  expect(await service.post('/cleanup/undo', { repo, id: second })).toMatchObject(refused('STALE'));
});

test('Undo works after the edit was finished in a terminal, and Close forgets it', async () => {
  const { repo, one, two } = clashing(0);
  const before = head(repo);
  await edit(repo, [keep(two), keep(one)]);
  resolveWith(repo, 'two\n');
  git(repo, '-c', 'core.editor=true', 'commit', '-qm', 'two');
  expect(() => git(repo, 'rebase', '--continue')).toThrow();
  resolveWith(repo, 'one\n');
  git(repo, '-c', 'core.editor=true', 'rebase', '--continue');

  const { cleanup } = await stateOf(repo);
  expect(cleanup).toMatchObject({ from: before });
  expect(await service.post<{ ok?: boolean }>('/cleanup/undo', { repo, id: cleanup?.id, isDismissed: true })).toEqual(OK);
  expect((await stateOf(repo)).cleanup).toBeNull();
});

posix('Cancel in the middle puts everything back', async () => {
  const { repo, oid } = letters('abc');
  const work = dirty(repo);
  const before = [head(repo), ...work()];
  const reached = join(repo, '.git', 'reached');
  hook(repo, 'post-commit', `echo x > '${reached}'; sleep 30`);

  const body = request(repo, [reword(oid.a, 'A'), keep(oid.b), keep(oid.c)]);
  expect(await start(body)).toMatchObject({ status: 200 });
  while (!existsSync(reached)) await Bun.sleep(20);
  // A run that is at work is not one that was cut off.
  expect(await operation(repo)).toMatchObject({ canContinue: true });
  expect(await service.post<{ ok?: boolean }>('/job/cancel', { repo, id: body.jobId })).toEqual(OK);
  while ((await stateOf(repo)).operation || work().at(-1)) await Bun.sleep(50);

  expect([head(repo), ...work()]).toEqual(before);
  expect((await stateOf(repo)).job).toMatchObject({ status: 'cancelled' });
  expect((await stateOf(repo)).cleanup).toBeNull();
});

posix('an edit that was killed part way is shown, and only Abort is offered', async () => {
  const { repo, oid } = letters('abc');
  const before = head(repo);
  // Ends Git and its hooks at once, as a crash would.
  hook(repo, 'post-commit', 'kill -9 0');

  await edit(repo, [reword(oid.a, 'A'), keep(oid.b), keep(oid.c)]);
  rmSync(join(repo, '.git', 'hooks', 'post-commit'));

  const open = await operation(repo);
  expect(open).toMatchObject({ kind: 'rebase', canAbort: true, canContinue: false, canSkip: false });
  await operate(repo, 'abort');

  expect([head(repo), status(repo)]).toEqual([before, '']);
  expect(git(repo, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('main');
});

posix('an edit cut off by the service stopping is shown by the next one, and Abort restores everything', async () => {
  const { repo, oid } = letters('abc');
  const work = dirty(repo);
  const before = [head(repo), ...work()];
  const reached = join(repo, '.git', 'reached');
  hook(repo, 'post-commit', `echo x > '${reached}'; sleep 30`);
  // The host keeps the data folder across a restart of the service.
  const env = { OPENCHAMBER_SERVICE_DATA_DIR: temporaryFolder() };
  const first = await startService(env);
  await start(request(repo, [reword(oid.a, 'A'), keep(oid.b), keep(oid.c)]), first);
  while (!existsSync(reached)) await Bun.sleep(20);
  first.stop();
  const own = await startService(env);
  try {
    rmSync(join(repo, '.git', 'hooks', 'post-commit'));
    const open = await operation(repo, own);
    expect(open).toMatchObject({ isCleanup: true, canAbort: true, canContinue: false, canSkip: false });
    await own.post('/operation', { repo, jobId: 'abort', action: 'abort' });
    await own.finishedJob(repo);

    expect([head(repo), ...work()]).toEqual(before);
  } finally {
    own.stop();
  }
});

test('a conflict at the first commit of the repository leaves no commit of Git\'s own below it', async () => {
  const repo = repository();
  setAuthor(repo);
  const first = commit(repo, { 'f.txt': 'one\n' }, 'one');
  const second = commit(repo, { 'f.txt': 'two\n' }, 'two');

  await edit(repo, [keep(second), keep(first)]);
  resolveWith(repo, 'two\n');
  await operate(repo, 'continue');
  resolveWith(repo, 'one\n');
  await operate(repo, 'continue');

  expect(subjects(repo)).toEqual(['one', 'two']);
});

posix('works in a folder, and with a data folder, whose names a shell or Windows would read', async () => {
  const folder = join(temporaryFolder(), `my repo's "new" $HOME café`);
  mkdirSync(folder);
  git(folder, 'init', '-q');
  git(folder, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  const { repo, oid } = letters('ab', folder);
  const data = join(temporaryFolder(), `C:\\Users\\O'Brien $x\\Open "Chamber"`);
  mkdirSync(data);
  const own = await startService({ OPENCHAMBER_SERVICE_DATA_DIR: data });
  try {
    expect(await edit(repo, [keep(oid.a), squash(oid.b, 'ab')], own)).toMatchObject({ status: 'done' });
    expect(subjects(repo)).toEqual(['ab', 'base']);
    expect((await stateOf(repo, own)).cleanup).not.toBeNull();
  } finally {
    own.stop();
  }
});

test('works in a linked worktree, and leaves the other one alone', async () => {
  const { repo } = letters('a');
  const linked = join(temporaryFolder(), 'linked');
  git(repo, 'worktree', 'add', '-q', '-b', 'topic', linked);
  const one = commit(linked, { 'f.txt': 'one\n' }, 'one');
  const two = commit(linked, { 'f.txt': 'two\n' }, 'two');
  const main = head(repo);

  await edit(linked, [keep(two), keep(one)]);
  expect(await operation(linked)).toMatchObject({ isCleanup: true, message: 'two' });
  expect((await stateOf(repo)).operation).toBeNull();
  resolveWith(linked, 'two\n');
  await operate(linked, 'continue');
  resolveWith(linked, 'one\n');
  await operate(linked, 'continue');

  expect(subjects(linked).slice(0, 2)).toEqual(['one', 'two']);
  expect((await stateOf(linked)).cleanup).not.toBeNull();
  expect((await stateOf(repo)).cleanup).toBeNull();
  expect([head(repo), status(repo)]).toEqual([main, '']);
});

/** Everything a stop or an ending must not change: the branch, the reflog, both diffs and the stash list. */
const snapshot = (repo: string) => [head(repo), status(repo), git(repo, 'diff', '--cached'), git(repo, 'diff'), git(repo, 'stash', 'list')];

test('uncommitted work is in the stash list while the edit is stopped, and leaves it when the edit ends', async () => {
  const { repo, one, two } = clashing(0);
  write(repo, 'base.txt', 'base\nmine\n');

  await edit(repo, [keep(two), keep(one)]);

  expect(git(repo, 'stash', 'list')).toContain('Before editing commits');
  expect(read(repo, 'base.txt')).toBe('base\n');
  resolveWith(repo, 'two\n');
  await operate(repo, 'continue');
  resolveWith(repo, 'one\n');
  await operate(repo, 'continue');
  expect([git(repo, 'stash', 'list'), read(repo, 'base.txt')]).toEqual(['', 'base\nmine\n']);
});

test('staged work stays staged through an edit that changes the files, and through its Undo', async () => {
  const { repo, oid } = letters('ab');
  const work = dirty(repo);
  const [, ...before] = [null, ...work()];

  expect(await edit(repo, [drop(oid.a), keep(oid.b)])).toMatchObject({ status: 'done' });

  expect(work()).toEqual(before);
  expect(await undo(repo)).toEqual(OK);
  expect(work()).toEqual(before);
});

posix('a hook that refuses the edit leaves uncommitted work as it was, staged and not', async () => {
  const { repo, oid } = letters('ab');
  dirty(repo);
  hook(repo, 'pre-rebase', 'echo not today >&2; exit 1');
  const before = snapshot(repo);

  const job = await edit(repo, [reword(oid.a, 'A'), keep(oid.b)]);

  expect(job).toMatchObject({ status: 'failed' });
  expect(job.error?.output).toContain('not today');
  expect(snapshot(repo)).toEqual(before);
  expect((await stateOf(repo)).operation).toBeNull();
  expect((await stateOf(repo)).cleanup).toBeNull();
});

posix('Cancel while the pre-rebase hook runs puts the work back', async () => {
  const { repo, oid } = letters('ab');
  dirty(repo);
  const reached = join(repo, '.git', 'reached');
  hook(repo, 'pre-rebase', `echo x > '${reached}'; sleep 30`);
  const before = snapshot(repo);
  const body = request(repo, [reword(oid.a, 'A'), keep(oid.b)]);
  await start(body);
  while (!existsSync(reached)) await Bun.sleep(20);

  await service.post('/job/cancel', { repo, id: body.jobId });
  // The job says it was cancelled before its work has ended. The test times out if the work never comes back.
  while (existsSync(join(repo, '.git/refs/stash'))) await Bun.sleep(20);

  expect(snapshot(repo)).toEqual(before);
});

posix('a service stopped before Git began leaves the work in the stash list, which is said', async () => {
  const { repo, oid } = letters('ab');
  write(repo, 'base.txt', 'base\nmine\n');
  const reached = join(repo, '.git', 'reached');
  hook(repo, 'pre-rebase', `echo x > '${reached}'; sleep 30`);
  const env = { OPENCHAMBER_SERVICE_DATA_DIR: temporaryFolder() };
  const first = await startService(env);
  await start(request(repo, [reword(oid.a, 'A'), keep(oid.b)]), first);
  while (!existsSync(reached)) await Bun.sleep(20);
  first.stop();
  const own = await startService(env);
  try {
    expect(git(repo, 'stash', 'show', '-p', 'stash@{0}')).toContain('+mine');
    const state = await stateOf(repo, own);
    expect(state.cleanup).toMatchObject({ from: null, stash: 'kept' });
    await own.post('/cleanup/undo', { repo, id: state.cleanup?.id, isDismissed: true });
    expect((await stateOf(repo, own)).cleanup).toBeNull();
    expect(git(repo, 'stash', 'list')).toContain('Before editing commits');
  } finally {
    own.stop();
  }
});

for (const end of ['finished', 'aborted']) {
  test(`an edit ${end} in a terminal leaves the work in the stash list, which is said`, async () => {
    const { repo, one, two } = clashing(0);
    write(repo, 'base.txt', 'base\nmine\n');
    await edit(repo, [keep(two), keep(one)]);
    if (end === 'aborted') git(repo, 'rebase', '--abort');
    else {
      resolveWith(repo, 'two\n');
      git(repo, '-c', 'core.editor=true', 'commit', '-qm', 'two');
      expect(() => git(repo, 'rebase', '--continue')).toThrow();
      resolveWith(repo, 'one\n');
      git(repo, '-c', 'core.editor=true', 'rebase', '--continue');
    }

    expect((await stateOf(repo)).cleanup).toMatchObject({ stash: 'kept', from: end === 'finished' ? expect.any(String) : null });
    expect(git(repo, 'stash', 'show', '-p', 'stash@{0}')).toContain('+mine');
  });
}

test('when what was staged no longer applies, the files come back and the stash is kept', async () => {
  const { repo } = letters('');
  const lines = (first: string, last: string) => `${first}\n2\n3\n4\n5\n6\n7\n8\n${last}\n`;
  const added = commit(repo, { 'm.txt': lines('1', '9') }, 'add');
  const changed = commit(repo, { 'm.txt': lines('1', 'nine') }, 'nine');
  write(repo, 'm.txt', lines('1', 'staged'));
  git(repo, 'add', 'm.txt');
  write(repo, 'm.txt', lines('1', 'nine'));

  await edit(repo, [keep(added), drop(changed)]);

  expect(git(repo, 'show', 'stash@{0}^2:m.txt')).toBe(lines('1', 'staged'));
  const state = await stateOf(repo);
  if (!state.operation) expect(state.cleanup).toMatchObject({ stash: 'unstaged' });
});

test('an Undo that cannot bring uncommitted work back cleanly changes nothing', async () => {
  const { repo } = letters('');
  const added = commit(repo, { 'm.txt': 'one\n' }, 'add');
  const changed = commit(repo, { 'm.txt': 'two\n' }, 'two');
  await edit(repo, [keep(added), drop(changed)]);
  write(repo, 'm.txt', 'staged\n');
  git(repo, 'add', 'm.txt');
  write(repo, 'm.txt', 'mine\n');
  write(repo, 'new.txt', 'new\n');
  git(repo, 'add', 'new.txt');
  const before = [...snapshot(repo), git(repo, 'log', '-g', '--format=%H %gs', 'main')];

  expect(await undo(repo)).toMatchObject(refused('WOULD_OVERWRITE'));

  expect([...snapshot(repo), git(repo, 'log', '-g', '--format=%H %gs', 'main')]).toEqual(before);
  expect((await stateOf(repo)).cleanup).toMatchObject({ from: changed, stash: null });
});

posix('refuses what a stash cannot hold or would write over', async () => {
  const { repo, oid } = letters('ab');
  const send = () => start(request(repo, [reword(oid.a, 'A'), keep(oid.b)]));
  const error = async () => (await send()).body.error?.message;

  write(repo, 'later.txt', 'l\n');
  git(repo, 'add', '-N', 'later.txt');
  expect(await error()).toContain('later.txt was added with git add -N');
  git(repo, 'rm', '-q', '--cached', 'later.txt');
  rmSync(join(repo, 'later.txt'));

  // Kept on disk and taken out of Git: stashing would write the committed file over it.
  git(repo, 'rm', '-q', '--cached', 'base.txt');
  write(repo, 'base.txt', 'only here\n');
  expect(await error()).toContain('not in Git and would be overwritten: base.txt');
  git(repo, 'reset', '-q');
  write(repo, 'base.txt', 'base\n');

  // A folder where a file was, and a file where a folder was.
  rmSync(join(repo, 'base.txt'));
  write(repo, 'base.txt/inner', 'only here\n');
  expect(await error()).toContain('would be overwritten: base.txt/inner');
  rmSync(join(repo, 'base.txt'), { recursive: true });
  write(repo, 'base.txt', 'base\n');
  commit(repo, { 'd/x': 'x\n' }, 'dir');
  rmSync(join(repo, 'd'), { recursive: true });
  write(repo, 'd', 'only here\n');
  expect((await start(request(repo, [reword(head(repo), 'D')]))).body.error?.message).toContain('would be overwritten: d');
  expect(read(repo, 'd')).toBe('only here\n');
});

posix('refuses a staged submodule change, which no stash takes', async () => {
  const { repo } = letters('a');
  const other = letters('').repo;
  git(repo, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', other, 'sub');
  git(repo, 'commit', '-qm', 'sub');
  setAuthor(join(repo, 'sub'));
  commit(join(repo, 'sub'), { 's.txt': 's\n' }, 's');
  git(repo, 'add', 'sub');

  const answer = await start(request(repo, [reword(head(repo), 'S')]));

  expect(answer.body.error?.message).toContain('sub is a submodule with a staged change');
});

test('a file marked skip-worktree keeps its mark and content, or the edit is refused', async () => {
  const { repo, oid } = letters('ab');
  git(repo, 'update-index', '--skip-worktree', 'base.txt');
  write(repo, 'base.txt', 'local only\n');
  write(repo, 'a.txt', 'a\nmine\n');
  const marks = () => [read(repo, 'base.txt'), git(repo, 'ls-files', '-v', 'base.txt')];
  const before = marks();

  expect(await edit(repo, [reword(oid.a, 'A'), keep(oid.b)])).toMatchObject({ status: 'done' });
  expect(marks()).toEqual(before);
  expect(await undo(repo)).toEqual(OK);
  expect(marks()).toEqual(before);

  // From the first commit every file is written anew.
  const all = await start(request(repo, [reword(oid.base, 'B'), keep(oid.a), keep(oid.b)]));
  expect(all.body.error?.message).toContain('base.txt is marked skip-worktree');
  git(repo, 'update-index', '--skip-worktree', 'b.txt');
  const answer = await start(request(repo, [keep(oid.a), drop(oid.b)]));
  expect(answer.body.error?.message).toContain('b.txt is marked skip-worktree');
  expect(marks()).toEqual(before);
});

test('an assume-unchanged file, which a reset writes over, refuses the edit', async () => {
  const { repo, oid } = letters('ab');
  git(repo, 'update-index', '--assume-unchanged', 'base.txt');
  write(repo, 'base.txt', 'local only\n');
  write(repo, 'a.txt', 'a\nmine\n');

  const answer = await start(request(repo, [reword(oid.a, 'A'), keep(oid.b)]));

  expect(answer.body.error?.message).toContain('base.txt is marked assume-unchanged');
  expect([read(repo, 'base.txt'), head(repo)]).toEqual(['local only\n', oid.b ?? '']);
});

/** The oldest of the range is stopped on its conflict, with a commit to be squashed into it, above a pushed one. */
async function stoppedBeforeSquash() {
  const { repo, base, one, two, rest } = clashing();
  const [three = ''] = rest;
  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', 'origin', `${base}:refs/heads/main`);
  await edit(repo, [keep(two), squash(three, 'joined'), keep(one)]);
  return { repo, base };
}

posix('a squash that could not run joins nothing below the edit after a reset in a terminal', async () => {
  const { repo, oid } = letters('abc');
  hook(repo, 'prepare-commit-msg', 'exit 1');
  // Stops at squashing `c` into `b`, which stands on `a`, the commit the edit starts on.
  await edit(repo, [keep(oid.b), squash(oid.c, 'b and c')]);
  expect(await operation(repo)).toMatchObject({ isRescheduled: true });
  rmSync(join(repo, '.git', 'hooks', 'prepare-commit-msg'));
  git(repo, 'reset', '-q', '--hard', oid.a ?? '');

  await operate(repo, 'continue');

  expect((await stateOf(repo)).operation).toBeNull();
  expect(head(repo, 'HEAD~1')).toBe(oid.a ?? '');
});

for (const action of ['continue', 'skip'] as const) {
  test(`after git reset --hard at a conflict, ${action} squashes nothing into the commit before the edit`, async () => {
    const { repo, base } = await stoppedBeforeSquash();
    git(repo, 'reset', '-q', '--hard');

    await operate(repo, action);
    while ((await stateOf(repo)).operation) await operate(repo, 'skip');

    expect(git(repo, 'log', '--format=%H %s').trim().split('\n').slice(-2)[0]).toBe(`${base} start`);
    expect(subjects(repo)).toContain('rest 0');
  });
}

test('a conflict committed in a terminal still takes the commit that was to be squashed into it', async () => {
  const { repo, base } = await stoppedBeforeSquash();
  resolveWith(repo, 'two\n');
  git(repo, '-c', 'core.editor=true', 'commit', '-qm', 'two');

  await operate(repo, 'continue');
  resolveWith(repo, 'one\n');
  await operate(repo, 'continue');

  // The commit made in the terminal took the squash, under its own message.
  expect(subjects(repo)).toEqual(['one', 'two', 'start', 'base']);
  expect(git(repo, 'ls-tree', '--name-only', 'HEAD~1')).toContain('r0.txt');
  expect(head(repo, 'HEAD~2')).toBe(base);
});

test('after git reset --soft to before the edit, Continue commits on top and amends nothing', async () => {
  const { repo, base, one, two } = clashing(0);
  const three = commit(repo, { 'g.txt': 'g\n' }, 'three');
  await edit(repo, [keep(base), squash(two, 'joined'), keep(one), keep(three)]);
  resolveWith(repo, 'two\n');
  git(repo, 'reset', '-q', '--soft', 'HEAD~1');

  await operate(repo, 'continue', 'typed');
  while ((await stateOf(repo)).operation) await operate(repo, 'skip');

  expect(git(repo, 'log', '--format=%s').trim().split('\n').at(-1)).toBe('base');
});

posix('a commit that cannot be picked for a file in the way stays to be continued', async () => {
  const { repo, oid } = letters('abc');
  // Appears while the edit runs, where the last commit writes.
  hook(repo, 'post-commit', 'echo mine > c.txt');

  const job = await edit(repo, [reword(oid.a, 'A'), keep(oid.b), keep(oid.c)]);

  expect(job).toMatchObject({ status: 'failed' });
  expect(job.error?.output).not.toContain('cleanup mode');
  expect(await operation(repo)).toMatchObject({ isRescheduled: true, canContinue: true, canAbort: true, canSkip: false, message: null });
  expect((await operation(repo)).failure).toContain('c.txt');
  rmSync(join(repo, '.git', 'hooks', 'post-commit'));
  rmSync(join(repo, 'c.txt'));
  expect(await operate(repo, 'continue')).toMatchObject({ status: 'done' });
  expect((await stateOf(repo)).operation).toBeNull();
  expect(subjects(repo)).toEqual(['c', 'b', 'A', 'base']);
});

for (const joined of [false, true]) {
  posix(`a failing prepare-commit-msg hook is shown with its words, and Continue runs the ${joined ? 'squash' : 'pick'} again`, async () => {
    const { repo, oid } = letters('abc');
    write(repo, 'base.txt', 'base\nmine\n');
    hook(repo, 'prepare-commit-msg', 'echo no message for you >&2; exit 1');

    await edit(repo, [keep(oid.a), joined ? squash(oid.c, 'a and c') : keep(oid.c), keep(oid.b)]);

    const open = await operation(repo);
    expect(open).toMatchObject({ isRescheduled: true, canContinue: true, message: null });
    expect(open.failure).toContain('no message for you');
    expect(open.failure).not.toContain('cleanup mode');
    // A change of the user's own is not thrown away with what Git left.
    write(repo, 'own.txt', 'own\n');
    git(repo, 'add', 'own.txt');
    expect(await service.post('/operation', { repo, jobId: 'own', action: 'continue', id: open.id })).toMatchObject(refused('WOULD_OVERWRITE'));
    git(repo, 'rm', '-q', '--cached', 'own.txt');
    rmSync(join(repo, '.git', 'hooks', 'prepare-commit-msg'));

    await operate(repo, 'continue');
    while ((await stateOf(repo)).operation) await operate(repo, 'continue');

    expect(subjects(repo)).toEqual(joined ? ['b', 'a and c', 'base'] : ['b', 'c', 'a', 'base']);
    expect(read(repo, 'base.txt')).toBe('base\nmine\n');
    expect(read(repo, 'own.txt')).toBe('own\n');
  });
}

posix('a message is read and written as UTF-8 where commits are set to another encoding', async () => {
  const { repo, one, two } = clashing(0);
  git(repo, 'config', 'i18n.commitEncoding', 'ISO-8859-1');

  await edit(repo, [keep(two), reword(one, 'caf\u00e9 one')]);
  resolveWith(repo, 'two\n');
  await operate(repo, 'continue');
  expect((await operation(repo)).message).toBe('caf\u00e9 one');
  resolveWith(repo, 'one\n');
  await operate(repo, 'continue');

  expect(git(repo, 'log', '-1', '--encoding=UTF-8', '--format=%s %an').trim()).toBe('caf\u00e9 one Test');
});

// Every commit sets whole files to content of its own, so a conflict is settled by taking the commit's version,
// and the result of any order is what applying the kept commits one after another gives.
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
}

async function fuzz(seed: number): Promise<void> {
  const next = random(seed);
  const repo = repository();
  setAuthor(repo);
  commit(repo, { keep: 'keep\n' }, 'base');
  const isFromRoot = next(4) === 0;
  const tree: Record<string, string> = { keep: 'keep\n' };
  const length = 2 + next(5);
  const history = Array.from({ length }, (_, index) => {
    const files: Files = {};
    for (let count = 1 + next(2); count > 0; count -= 1) {
      const path = `f${next(4)}`;
      // The content names its commit, so Git cannot take one file for another renamed.
      files[path] = path in tree && next(5) === 0 ? null : `${seed}.${index}.${path}\n`;
    }
    for (const [path, content] of Object.entries(files)) {
      if (content === null) delete tree[path];
      else tree[path] = content;
    }
    const text = next(3) === 0 ? `c${index}\n\n# note ${index}\n\nRefs: ${index}` : `c${index}`;
    const author = `A${next(3)}`;
    const oid = commit(repo, files, text, `--author=${author} <a@x.invalid>`, `--date=${1_500_000_000 + index * 1000} +0${next(9)}00`);
    return { oid, text, files, author: git(repo, 'log', '-1', '--format=%an %ad', '--date=raw').trim() };
  });
  const base = git(repo, 'rev-list', '--max-parents=0', 'HEAD').trim();
  const baseAuthor = git(repo, 'log', '-1', '--format=%an %ad', '--date=raw', base).trim();
  const all = isFromRoot ? [{ oid: base, text: 'base', files: { keep: 'keep\n' } as Files, author: baseAuthor }, ...history] : history;

  const order = [...all];
  // Swaps of neighbours, and now and then a full shuffle.
  for (let swaps = next(3); swaps > 0; swaps -= 1) {
    const at = next(order.length - 1);
    order.splice(at, 2, ...order.slice(at, at + 2).reverse());
  }
  const actions = order.map(() => (['keep', 'keep', 'reword', 'squash', 'drop'] as const)[next(5)] ?? 'keep');
  const first = actions.findIndex((action) => action !== 'drop');
  if (first < 0) actions[0] = 'keep';
  else if (actions[first] === 'squash') actions[first] = 'reword';

  // The model: the groups that become commits.
  const groups: { members: typeof order; text: string; author: string }[] = [];
  order.forEach((entry, index) => {
    if (actions[index] === 'drop') return;
    const group = groups.at(-1);
    if (actions[index] === 'squash' && group) {
      group.members.push(entry);
      group.text = `${group.text}\n\n# from ${seed}\n${entry.text}`;
    } else {
      groups.push({ members: [entry], text: actions[index] === 'reword' ? `new ${entry.text}\n\n;${seed}` : entry.text, author: entry.author });
    }
  });
  const textOf = new Map(groups.flatMap((group) => group.members.map((member) => [member.oid, group.text] as const)));
  const steps = order.map((entry, index): Step => {
    const action = actions[index] ?? 'keep';
    if (action === 'keep' || action === 'drop') return { oid: entry.oid, action };
    return { oid: entry.oid, action, message: textOf.get(entry.oid) ?? '' };
  });
  if (steps.every((step, index) => step.action === 'keep' && step.oid === all[index]?.oid)) return;
  const expected: Record<string, string> = isFromRoot ? {} : { keep: 'keep\n' };
  for (const { members } of groups) {
    for (const { files } of members) {
      for (const [path, content] of Object.entries(files)) {
        if (content === null) delete expected[path];
        else expected[path] = content;
      }
    }
  }
  const before = head(repo);
  const context = `seed ${seed}: ${steps.map((step) => `${step.action} ${order.findIndex((entry) => entry.oid === step.oid)}`).join(', ')}`;

  expect(await edit(repo, steps), context).toMatchObject({ status: 'done' });
  for (let stops = 0; (await stateOf(repo)).operation; stops += 1) {
    expect(stops, context).toBeLessThan(20);
    const open = await operation(repo);
    const stopped = open.stopped?.oid ?? '';
    const conflicted = git(repo, 'diff', '--name-only', '--diff-filter=U').trim().split('\n').filter(Boolean);
    expect(conflicted.length, context).toBeGreaterThan(0);
    for (const path of conflicted) {
      const theirs = git(repo, 'ls-tree', stopped, path).trim();
      if (theirs) {
        write(repo, path, git(repo, 'show', `${stopped}:${path}`));
        git(repo, 'add', path);
      } else git(repo, 'rm', '-qf', path);
    }
    const resolved = await operation(repo);
    // What the box shows is the message of the commit being made, as typed.
    if (resolved.message !== null) expect(groups.map((group) => group.text.trim()), context).toContain(resolved.message);
    expect(await operate(repo, 'continue'), context).toMatchObject({ status: 'done' });
  }

  const found = git(repo, 'ls-tree', '-r', '--name-only', 'HEAD').trim().split('\n').filter(Boolean);
  expect(Object.fromEntries(found.map((path) => [path, read(repo, path)])), context).toEqual(expected);
  const made = git(repo, 'rev-list', '--reverse', 'HEAD').trim().split('\n').slice(isFromRoot ? 0 : 1);
  // From the first commit no parent of Git's own is left below.
  expect(made.length, context).toBe(groups.length);
  expect(made.map((oid) => message(repo, oid).trimEnd()), context).toEqual(groups.map((group) => group.text.trimEnd()));
  expect(made.map((oid) => git(repo, 'log', '-1', '--format=%an %ad', '--date=raw', oid).trim()), context).toEqual(groups.map((group) => group.author));
  expect(status(repo), context).toBe('');
  if (head(repo) !== before) {
    expect(await undo(repo), context).toEqual(OK);
    expect(head(repo), context).toBe(before);
  }
}

for (let batch = 0; batch < 6; batch += 1) {
  test(`random edits of random histories give what the model gives, batch ${batch + 1}`, async () => {
    for (let seed = batch * 10 + 1; seed <= batch * 10 + 10; seed += 1) await fuzz(seed * 7919);
  }, 120_000);
}

/**
 * A service whose first Git command matching `pattern` runs `script` instead, with `$real` for Git itself. `check`
 * tells that it did.
 */
async function interrupted(pattern: string, script: string, data: string) {
  const bin = temporaryFolder();
  const armed = join(bin, 'armed');
  const real = Bun.which('git') ?? 'git';
  write(bin, 'armed', pattern);
  write(bin, 'git', `#!/bin/sh\nreal='${real}'\nif [ -s '${armed}' ] && printf '%s' "$*" | grep -q -- "$(cat '${armed}')"; then : > '${armed}'; ${script}; fi\nexec "$real" "$@"\n`, 0o755);
  const on = await startService({ OPENCHAMBER_SERVICE_DATA_DIR: data, PATH: `${bin}:${process.env.PATH}` });
  return { on, check: () => expect(read(bin, 'armed')).toBe('') };
}

/**
 * Runs `act` on a service that is killed around the first Git command whose arguments match `pattern`, and answers
 * once the service is gone.
 */
async function killedAt(when: 'before' | 'after', pattern: string, act: (cut: Service) => Promise<unknown>, data: string): Promise<void> {
  const kill = when === 'before' ? 'kill -9 $PPID; exit 1' : '"$real" "$@"; kill -9 $PPID; exit 0';
  const { on: cut, check } = await interrupted(pattern, kill, data);
  const isAlive = () => cut.post('/state', {}).then(() => true, () => false);
  // The request, and the state of a job, fail once the service is gone.
  await act(cut).catch(() => {});
  while (await isAlive()) await Bun.sleep(20);
  cut.stop();
  check();
}

/** A service on the data a killed one left. */
async function restarted<T>(data: string, check: (next: Service) => Promise<T>): Promise<T> {
  const next = await startService({ OPENCHAMBER_SERVICE_DATA_DIR: data });
  try {
    return await check(next);
  } finally {
    next.stop();
  }
}

const undoOn = (repo: string, on: Service) => async () => {
  const { cleanup } = await stateOf(repo, on);
  return on.post<{ ok?: boolean }>('/cleanup/undo', { repo, id: cleanup?.id ?? '' });
};

/** Commits `a`, `b` and `c` with `b` dropped, and uncommitted work staged and not. */
async function dropped(data: string) {
  const { repo, oid } = letters('abc');
  const on = await startService({ OPENCHAMBER_SERVICE_DATA_DIR: data });
  expect(await edit(repo, [keep(oid.a), drop(oid.b), keep(oid.c)], on)).toMatchObject({ status: 'done' });
  on.stop();
  const work = dirty(repo);
  return { repo, oid, edited: head(repo), work, before: work() };
}

const push = (repo: string) => {
  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', 'origin', 'HEAD:main');
};

test('Undo is neither offered nor done once a commit of the edit is on a remote', async () => {
  const { repo, oid } = letters('ab');
  await edit(repo, [reword(oid.a, 'A'), keep(oid.b)]);
  const { cleanup } = await stateOf(repo);
  const edited = head(repo);
  push(repo);

  expect((await stateOf(repo)).cleanup).toBeNull();
  expect(await service.post('/cleanup/undo', { repo, id: cleanup?.id })).toMatchObject({
    status: 400,
    body: { error: { code: 'STALE', message: 'these commits are on a remote. Revert them instead' } },
  });
  expect(head(repo)).toBe(edited);
});

test('Undo stays where only the commits below the edit are on a remote', async () => {
  const { repo, oid } = letters('ab');
  await edit(repo, [keep(oid.a), drop(oid.b)]);
  push(repo);

  expect((await stateOf(repo)).cleanup).toMatchObject({ from: oid.b });
  expect(await undo(repo)).toEqual(OK);
  expect(head(repo)).toBe(oid.b ?? '');
});

test('the stash notice stays when a push takes Undo away', async () => {
  const { repo, oid } = letters('ab');
  write(repo, 'b.txt', 'b\nstaged\n');
  git(repo, 'add', 'b.txt');
  write(repo, 'b.txt', 'b\n');
  await edit(repo, [reword(oid.a, 'A'), drop(oid.b)]);
  push(repo);

  expect((await stateOf(repo)).cleanup).toMatchObject({ from: null, stash: 'unstaged' });
});

test('a second edit that cannot stash leaves the Undo of the first, and names the command', async () => {
  const { repo, oid } = letters('ab');
  await edit(repo, [reword(oid.a, 'A'), keep(oid.b)]);
  const { cleanup } = await stateOf(repo);
  write(repo, 'base.txt', 'mine\n');
  write(repo, '.git/index.lock', '');

  const [first, second] = git(repo, 'log', '-2', '--reverse', '--format=%H').trim().split('\n');
  const job = await edit(repo, [keep(first), reword(second, 'B')]);

  expect(job).toMatchObject({ status: 'failed', error: { message: 'git stash failed' } });
  rmSync(join(repo, '.git', 'index.lock'));
  expect((await stateOf(repo)).cleanup).toEqual(cleanup);
});

posix('an edit killed just after it stashed says where the work is, and claims no older entry', async () => {
  const data = temporaryFolder();
  const { repo, oid } = letters('ab');
  write(repo, 'base.txt', 'older\n');
  git(repo, 'stash', 'push', '-q', '-m', 'Before editing commits');
  write(repo, 'base.txt', 'mine\n');
  const send = (cut: Service) => edit(repo, [reword(oid.a, 'A'), keep(oid.b)], cut);

  await killedAt('before', 'stash push', send, data);
  expect(await restarted(data, async (next) => (await stateOf(repo, next)).cleanup)).toBeNull();

  await killedAt('after', 'stash push', send, data);
  await restarted(data, async (next) => {
    expect((await stateOf(repo, next)).cleanup).toMatchObject({ from: null, stash: 'kept' });
  });
});

for (const [when, pattern, what] of [
  ['after', 'stash push', 'stashing'],
  ['after', 'read-tree -u', 'writing the old files'],
  ['after', 'update-ref --no-deref', 'detaching HEAD'],
  ['after', 'stash drop', 'bringing the work back'],
  ['before', 'symbolic-ref HEAD', 'moving the branch'],
] as const) {
  posix(`an Undo killed after ${what} is finished by pressing Undo again, with the work as it was`, async () => {
    const data = temporaryFolder();
    const { repo, oid, work, before } = await dropped(data);

    await killedAt(when, pattern, (cut) => undoOn(repo, cut)(), data);
    await restarted(data, async (next) => {
      expect((await stateOf(repo, next)).cleanup).toMatchObject({ from: oid.c });
      expect(await undoOn(repo, next)()).toEqual(OK);
      expect((await stateOf(repo, next)).cleanup).toBeNull();
    });

    expect([git(repo, 'symbolic-ref', '--short', 'HEAD').trim(), head(repo)]).toEqual(['main', oid.c ?? '']);
    expect(work()).toEqual(before);
  });
}

posix('new work after a killed Undo leaves the older entry in the stash list, and the banner says so', async () => {
  const data = temporaryFolder();
  const { repo, oid } = await dropped(data);
  await killedAt('after', 'stash push', (cut) => undoOn(repo, cut)(), data);
  write(repo, 'a.txt', 'a\nlater\n');

  await restarted(data, async (next) => {
    expect(await undoOn(repo, next)()).toEqual(OK);
    expect((await stateOf(repo, next)).cleanup).toMatchObject({ from: null, stash: 'kept' });
  });

  expect([head(repo), read(repo, 'a.txt'), git(repo, 'show', 'stash@{0}:base.txt')]).toEqual([oid.c ?? '', 'a\nlater\n', 'base\nstaged\nnot staged\n']);
});

/** An edit that drops the last commit and leaves a staged version, which no longer fits, in the stash list. */
async function keptStaged(data: string) {
  const { repo } = letters('');
  const text = (first: string, last: string) => `${first}\n2\n3\n4\n5\n6\n7\n8\n${last}\n`;
  const added = commit(repo, { 'm.txt': text('1', '9'), 'n.txt': 'one\n' }, 'add');
  const changed = commit(repo, { 'm.txt': text('1', 'nine'), 'n.txt': 'two\n' }, 'nine');
  write(repo, 'm.txt', text('1', 'staged'));
  git(repo, 'add', 'm.txt');
  write(repo, 'm.txt', text('1', 'nine'));
  const on = await startService({ OPENCHAMBER_SERVICE_DATA_DIR: data });
  expect(await edit(repo, [keep(added), drop(changed)], on)).toMatchObject({ status: 'done' });
  expect((await stateOf(repo, on)).cleanup).toMatchObject({ from: changed, stash: 'unstaged' });
  on.stop();
  return { repo, changed, list: git(repo, 'stash', 'list') };
}

test('Undo, refused or done, goes on saying that the edit kept an entry in the stash list', async () => {
  const data = temporaryFolder();
  const { repo, changed, list } = await keptStaged(data);
  write(repo, 'n.txt', 'mine\n');

  await restarted(data, async (next) => {
    expect(await undoOn(repo, next)()).toMatchObject(refused('WOULD_OVERWRITE'));
    expect((await stateOf(repo, next)).cleanup).toMatchObject({ from: changed, stash: 'unstaged' });
    write(repo, 'n.txt', 'one\n');
    expect(await undoOn(repo, next)()).toEqual(OK);
    expect((await stateOf(repo, next)).cleanup).toMatchObject({ from: null, stash: 'unstaged' });
  });
  expect(git(repo, 'stash', 'list')).toBe(list);
});

posix('a finished Undo after a kill keeps naming the entry of the edit', async () => {
  const data = temporaryFolder();
  const { repo, changed, list } = await keptStaged(data);

  await killedAt('after', 'read-tree -u', (cut) => undoOn(repo, cut)(), data);
  await restarted(data, async (next) => {
    expect(await undoOn(repo, next)()).toEqual(OK);
    expect((await stateOf(repo, next)).cleanup).toMatchObject({ from: null, stash: 'unstaged' });
  });

  expect(head(repo)).toBe(changed);
  expect(git(repo, 'stash', 'list')).toContain(list.trim().replace('stash@{0}', ''));
});

test('a stop that rerere settled is not reported as a failed job', async () => {
  const { repo, one, two } = clashing(0);
  git(repo, 'config', 'rerere.enabled', 'true');
  git(repo, 'config', 'rerere.autoupdate', 'true');
  const swap = () => edit(repo, [keep(two), keep(one)]);
  await swap();
  for (const content of ['two\n', 'one\n']) {
    resolveWith(repo, content);
    await operate(repo, 'continue');
  }
  expect(await undo(repo)).toEqual(OK);

  expect(await swap()).toMatchObject({ status: 'done' });

  expect(await operation(repo)).toMatchObject({ kind: 'rebase', canContinue: true });
  expect((await stateOf(repo)).conflicted).toEqual([]);
  expect(await operate(repo, 'continue')).toMatchObject({ status: 'done' });
});

/** A commit that lands on `main` from elsewhere, just before Undo moves the branch. */
const LANDS = `blob=$(echo landed | "$real" hash-object -w --stdin); tree=$( ("$real" ls-tree main; printf '100644 blob %s\\tlanded.txt\\n' $blob) | "$real" mktree); "$real" update-ref refs/heads/main $("$real" commit-tree -p main -m landed $tree)`;
const MOVES_BRANCH = 'update-ref -m\\|reset -q --soft';

for (const [what, steps, isDirty] of [
  ['with the same files', (oid: Record<string, string>) => [reword(oid.a, 'A'), keep(oid.b), keep(oid.c)], false],
  ['that writes files', (oid: Record<string, string>) => [keep(oid.a), drop(oid.b), keep(oid.c)], false],
  ['with uncommitted work', (oid: Record<string, string>) => [keep(oid.a), drop(oid.b), keep(oid.c)], true],
] as const) {
  posix(`a commit that lands during an Undo ${what} stays on the branch, and Undo says so`, async () => {
    const data = temporaryFolder();
    const { repo, oid } = letters('abc');
    await restarted(data, (on) => edit(repo, steps(oid), on));
    const edited = head(repo);
    const work = isDirty ? dirty(repo) : () => [status(repo)];
    const before = work();

    const { on, check } = await interrupted(MOVES_BRANCH, LANDS, data);
    const answer = await undoOn(repo, on)();
    on.stop();
    check();

    expect(answer).toMatchObject({ status: 400, body: { error: { code: 'STALE', message: expect.stringContaining('main moved while Undo was running') } } });
    expect([git(repo, 'symbolic-ref', '--short', 'HEAD').trim(), head(repo, 'HEAD~1'), subjects(repo)[0]]).toEqual(['main', edited, 'landed']);
    // With the same files nothing is written, so the file of the new commit is not checked out either.
    if (what !== 'with the same files') expect(work()).toEqual(before);
  });
}

posix('a commit that lands while a cut off Undo is finished stays on the branch', async () => {
  const data = temporaryFolder();
  const { repo } = await dropped(data);
  const edited = head(repo);
  await killedAt('after', 'update-ref --no-deref', (cut) => undoOn(repo, cut)(), data);

  const { on, check } = await interrupted(MOVES_BRANCH, LANDS, data);
  const answer = await undoOn(repo, on)();
  on.stop();
  check();

  expect(answer).toMatchObject({ status: 400, body: { error: { code: 'STALE' } } });
  expect([git(repo, 'log', '-1', '--format=%s', 'main').trim(), head(repo, 'main~1')]).toEqual(['landed', edited]);
  expect(git(repo, 'stash', 'list')).toContain('Before editing commits');
  git(repo, 'checkout', '-qf', 'main');
  await restarted(data, async (next) => expect((await stateOf(repo, next)).cleanup).toMatchObject({ from: null, stash: 'kept' }));
});

test('edits commits on a remote branch, and Undo stays until the rewrite reaches a remote', async () => {
  const { repo, oid } = letters('ab');
  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', '-u', 'origin', 'main');

  const before = head(repo);
  expect((await service.post<CleanupPreview>('/cleanup/preview', { repo, oid: oid.a })).body).toMatchObject({ pushed: 2 });
  expect(await edit(repo, [keep(oid.a), reword(oid.b, 'B edited')])).toMatchObject({ status: 'done' });
  expect(subjects(repo)).toEqual(['B edited', 'a', 'base']);

  const cleanup = (await stateOf(repo)).cleanup;
  expect(cleanup?.from).toBe(before);
  expect(await undo(repo)).toEqual(OK);
  expect(head(repo)).toBe(before);

  expect(await edit(repo, [keep(oid.a), reword(oid.b, 'B edited')])).toMatchObject({ status: 'done' });
  const edited = head(repo);
  const id = (await stateOf(repo)).cleanup?.id ?? '';
  git(repo, 'update-ref', 'refs/remotes/origin/main', edited);
  expect((await stateOf(repo)).cleanup).toBeNull();
  expect(await service.post('/cleanup/undo', { repo, id })).toMatchObject(refused('STALE'));
  expect(git(repo, 'status', '--porcelain')).toBe('');
  expect(head(repo)).toBe(edited);
  expect(oid.b).toBe(before);
});

test('previews and squashes every commit since the base, keeping the oldest author, date and merge base', async () => {
  const repo = repository({ 'base.txt': 'base\n' });
  setAuthor(repo);
  const base = head(repo);
  git(repo, 'switch', '-qc', 'feature');
  const a = commit(repo, { 'a.txt': 'a\n' }, 'a', '--author=Ann <ann@x.invalid>', '--date=2020-01-01T10:00:00+0000');
  const b = commit(repo, { 'b.txt': 'b\n' }, 'b', '--author=Bo <bo@x.invalid>', '--date=2020-01-02T10:00:00+0000');
  const c = commit(repo, { 'c.txt': 'c\n' }, 'c', '--author=Cy <cy@x.invalid>', '--date=2020-01-03T10:00:00+0000');
  git(repo, 'switch', '-q', 'main');
  commit(repo, { 'main.txt': 'm\n' }, 'main moves');
  git(repo, 'switch', '-q', 'feature');
  const oldTree = tree(repo);

  const answer = await service.post<CleanupPreview>('/cleanup/preview', { repo, base: 'refs/heads/main' });
  expect(answer.status).toBe(200);
  expect(answer.body).toMatchObject({ branch: 'feature', head: c, base: 'refs/heads/main', from: base, pushed: 0, keptBy: [] });
  expect(answer.body.commits.map(({ oid, message, author }) => [oid, message, author])).toEqual([
    [c, 'c', 'Cy'],
    [b, 'b', 'Bo'],
    [a, 'a', 'Ann'],
  ]);

  const steps: Step[] = [
    { oid: a, action: 'keep' },
    { oid: b, action: 'squash' },
    { oid: c, action: 'squash', message: 'All three\n\n\n\n# kept  ' },
  ];
  expect(await edit(repo, steps)).toMatchObject({ status: 'done' });
  expect(head(repo, 'HEAD~1')).toBe(base);
  expect(tree(repo)).toBe(oldTree);
  expect(message(repo)).toBe('All three\n\n# kept\n');
  expect(git(repo, 'show', '-s', '--format=%an', 'HEAD').trim()).toBe('Ann');
  expect(git(repo, 'show', '-s', '--format=%ad', '--date=raw', 'HEAD').trim()).toBe('1577872800 +0000');
  expect(git(repo, 'log', '-1', '--format=%s', 'HEAD~1').trim()).toBe('base');

  expect(await undo(repo)).toEqual(OK);
  expect(head(repo)).toBe(c);
  expect(subjects(repo)).toEqual(['c', 'b', 'a', 'base']);
});

test('a branch squash preview refuses no base, unrelated histories, fewer than two commits, over 100 and a merge', async () => {
  const noBase = repository({ 'a.txt': 'a\n' });
  setAuthor(noBase);
  git(noBase, 'branch', '-m', 'trunk');
  expect((await service.post('/cleanup/preview', { repo: noBase })).body.error?.message).toContain('no base branch');

  const one = repository({ 'a.txt': 'a\n' });
  setAuthor(one);
  git(one, 'switch', '-qc', 'feature');
  expect((await service.post('/cleanup/preview', { repo: one, base: 'refs/heads/main' })).body.error?.message).toContain('no commits');
  commit(one, { 'b.txt': 'b\n' }, 'one');
  expect((await service.post('/cleanup/preview', { repo: one, base: 'refs/heads/main' })).body.error?.message).toContain('only one commit');

  const apart = repository({ 'a.txt': 'a\n' });
  setAuthor(apart);
  git(apart, 'switch', '-q', '--orphan', 'island');
  commit(apart, { 'b.txt': 'b\n' }, 'island');
  expect((await service.post('/cleanup/preview', { repo: apart, base: 'refs/heads/main' })).body.error?.message).toContain('share no history');

  const many = repository({ 'a.txt': 'a\n' });
  setAuthor(many);
  git(many, 'switch', '-qc', 'feature');
  const sameTree = tree(many);
  let parent = head(many);
  for (let index = 0; index < 101; index += 1) parent = git(many, 'commit-tree', sameTree, '-p', parent, '-m', `step ${index}`).trim();
  git(many, 'update-ref', 'refs/heads/feature', parent);
  const over = await service.post('/cleanup/preview', { repo: many, base: 'refs/heads/main' });
  expect(over.body.error?.message).toContain('101');
  expect(over.body.error?.message).toContain('100');

  const merged = repository({ 'a.txt': 'a\n' });
  setAuthor(merged);
  git(merged, 'switch', '-qc', 'side');
  commit(merged, { 's.txt': 's\n' }, 'side');
  git(merged, 'switch', '-q', 'main');
  commit(merged, { 'm.txt': 'm\n' }, 'main');
  git(merged, 'switch', '-q', 'side');
  git(merged, 'merge', '--no-edit', 'main');
  const merge = head(merged);
  const withMerge = await service.post('/cleanup/preview', { repo: merged, base: 'refs/heads/main' });
  expect(withMerge.body.error?.message).toContain(merge.slice(0, 7));
  expect(withMerge.body.error?.message).toContain('merge');

  git(merged, 'switch', '--detach', '-q');
  expect((await service.post('/cleanup/preview', { repo: merged, base: 'refs/heads/main' })).body.error?.message).toContain('detached');
});

test('a squash request with a moved head changes nothing, and a squash can edit pushed commits', async () => {
  const repo = repository({ 'base.txt': 'base\n' });
  setAuthor(repo);
  const base = head(repo);
  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'switch', '-qc', 'feature');
  const a = commit(repo, { 'a.txt': 'a\n' }, 'a');
  const b = commit(repo, { 'b.txt': 'b\n' }, 'b');
  git(repo, 'push', '-q', '-u', 'origin', 'feature');

  const preview = (await service.post<CleanupPreview>('/cleanup/preview', { repo, base: 'refs/heads/main' })).body;
  expect(preview).toMatchObject({ branch: 'feature', head: b, base: 'refs/heads/main', from: base, pushed: 2 });
  const steps: Step[] = [
    { oid: a, action: 'keep' },
    { oid: b, action: 'squash', message: 'ab' },
  ];
  const before = head(repo);
  expect(await start(request(repo, steps))).toMatchObject({ status: 200 });
  expect((await service.finishedJob(repo)).status).toBe('done');
  expect(head(repo)).not.toBe(before);
  expect(subjects(repo)).toEqual(['ab', 'base']);

  const moved = request(repo, [{ oid: a, action: 'keep' }, { oid: b, action: 'squash', message: 'ab' }]);
  commit(repo, { 'c.txt': 'c\n' }, 'new head');
  const after = head(repo);
  expect(await start({ ...moved, expectedHead: before })).toMatchObject(refused('STALE'));
  expect(head(repo)).toBe(after);
});
