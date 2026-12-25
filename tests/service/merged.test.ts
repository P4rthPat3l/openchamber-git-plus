import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chmodSync, lstatSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { ConflictAnswer, ConflictPart, ErrorCode, Job } from '../../src/contract.ts';
import { git, removeTemporaryFolders, repository, setAuthor, startService, temporaryFolder, write, type Service } from './harness.ts';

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
const bytes = (repo: string, path = 'a.txt') => readFileSync(join(repo, path));
const read = (repo: string, path = 'a.txt') => bytes(repo, path).toString('utf8');
const staged = (repo: string, path = 'a.txt') => git(repo, 'show', `:${path}`);
const status = (repo: string) => git(repo, 'status', '--porcelain').trimEnd();
/** Lines `line 1` to `line 12`, with some of them changed. */
const lines = (...changed: [number, string][]) => {
  const all = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`);
  for (const [number, text] of changed) all[number - 1] = text;
  return `${all.join('\n')}\n`;
};

type Content = string | Buffer;
function commit(repo: string, content: Content, message: string, path = 'a.txt'): void {
  write(repo, path, content);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', message);
}

/** `main` and `side`, which each changed one file after a common commit. `main` is checked out. */
function forked(base: Content | null, main: Content, side: Content, settings: Record<string, string> = {}, attributes = ''): string {
  const repo = repository();
  setAuthor(repo);
  for (const [key, value] of Object.entries(settings)) git(repo, 'config', key, value);
  if (attributes) write(repo, '.gitattributes', attributes);
  if (base === null) commit(repo, 'other\n', 'base', 'other.txt');
  else commit(repo, base, 'base');
  git(repo, 'switch', '-qc', 'side');
  commit(repo, side, 'on side');
  git(repo, 'switch', '-q', 'main');
  commit(repo, main, 'on main');
  return repo;
}
function merging(...args: Parameters<typeof forked>): string {
  const repo = forked(...args);
  git(repo, 'merge', 'side');
  return repo;
}
/** Two conflicts, at lines 2 and 9, and a change of each side that merges by itself. */
const two = () => merging(lines(), lines([2, 'main one'], [9, 'main two'], [5, 'only main']), lines([2, 'side one'], [9, 'side two'], [12, 'only side']));

async function shown(repo: string, path = 'a.txt') {
  const { body } = await service.post<ConflictAnswer>('/conflict', { repo, path });
  if (body.kind !== 'text') throw new Error(`expected text, got ${JSON.stringify(body)}`);
  return body;
}
const operationId = async (repo: string) => (await service.repoState(repo)).operation?.id ?? '';
/** Sends a result for each conflict of the file as it is shown now. */
async function merge(repo: string, parts: ConflictPart[], path = 'a.txt', changes: Record<string, unknown> = {}) {
  const { version } = await shown(repo, path);
  return service.post<{ ok?: boolean }>('/resolve', { repo, path, choice: 'merged', id: await operationId(repo), version, parts, ...changes });
}
const side = async (repo: string, choice: 'current' | 'incoming' | 'resolved', path = 'a.txt') =>
  service.post<{ ok?: boolean }>('/resolve', { repo, path, choice, id: await operationId(repo) });
const all = async (repo: string, part: ConflictPart, path = 'a.txt') =>
  merge(repo, Array.from({ length: (await shown(repo, path)).conflicts?.length ?? 0 }, () => part), path);

test('takes a side, both, or typed text for each conflict, and stages the file', async () => {
  const repo = two();
  expect((await shown(repo)).conflicts).toEqual([
    { start: 1, middle: 3, end: 5 },
    { start: 12, middle: 14, end: 16 },
  ]);

  expect(await merge(repo, ['both', { text: 'typed\nby hand' }])).toEqual(OK);

  const expected = lines([2, 'main one\nside one'], [5, 'only main'], [9, 'typed\nby hand'], [12, 'only side']);
  expect(read(repo)).toBe(expected);
  expect(staged(repo)).toBe(expected);
  expect(status(repo)).toBe('M  a.txt');
});

test('empty text leaves nothing, and an empty side is a choice', async () => {
  const repo = two();
  expect(await merge(repo, [{ text: '' }, 'incoming'])).toEqual(OK);
  expect(read(repo)).toBe(lines([2, 'x'], [5, 'only main'], [9, 'side two'], [12, 'only side']).replace('x\n', ''));

  const removed = () => merging('a\nb\nc\n', 'a\nc\n', 'a\nB\nc\n');
  for (const [part, expected] of [['current', 'a\nc\n'], ['incoming', 'a\nB\nc\n'], ['both', 'a\nB\nc\n']] as const) {
    const other = removed();
    expect(await merge(other, [part])).toEqual(OK);
    expect(read(other)).toBe(expected);
  }
});

for (const eol of ['\n', '\r\n']) {
  const name = eol === '\n' ? 'LF' : 'CRLF';
  test(`keeps ${name} line endings, typed text too, and a conflict on the first and last line`, async () => {
    const file = (...items: string[]) => items.map((item) => `${item}${eol}`).join('');
    const middle = ['1', '2', '3', '4', '5', '6', '7'];
    const ends = (first: string, last: string) => file(first, ...middle, last);
    const repo = merging(ends('a', 'z'), ends('A main', 'Z main'), ends('A side', 'Z side'));

    expect((await shown(repo)).conflicts).toHaveLength(2);
    expect(await merge(repo, ['both', { text: 'typed\nlines' }])).toEqual(OK);

    expect(read(repo)).toBe(file('A main', 'A side', ...middle, 'typed', 'lines'));
  });

  test(`does not join lines of a ${name} file without a final newline`, async () => {
    const make = () => merging(`a${eol}b`, `a${eol}main`, `a${eol}side`);
    const results: [ConflictPart, string][] = [
      ['current', `a${eol}main`],
      ['incoming', `a${eol}side`],
      ['both', `a${eol}main${eol}side`],
      [{ text: 'typed' }, `a${eol}typed`],
      [{ text: '' }, `a${eol}`],
    ];
    for (const [part, expected] of results) {
      const repo = make();
      expect(await merge(repo, [part])).toEqual(OK);
      expect(read(repo)).toBe(expected);
    }
  });
}

test('only the side without a final newline ends the file without one', async () => {
  for (const [main, incoming] of [['a\nmain', 'a\nside\n'], ['a\nmain\n', 'a\nside']] as const) {
    for (const part of ['current', 'incoming'] as const) {
      const repo = merging('a\nb\n', main, incoming);
      expect(await merge(repo, [part])).toEqual(OK);
      expect(read(repo)).toBe(part === 'current' ? main : incoming);
    }
  }
});

// Git 2.35 brought zdiff3.
const [, major = 0, minor = 0] = /(\d+)\.(\d+)/.exec(git('.', 'version'))?.map(Number) ?? [];
const STYLES = major > 2 || minor >= 35 ? ['diff3', 'zdiff3'] : ['diff3'];

for (const style of STYLES) {
  test(`leaves the original text of ${style} out of the result`, async () => {
    const repo = merging(lines(), lines([2, 'main']), lines([2, 'side']), { 'merge.conflictStyle': style });
    expect((await shown(repo)).conflicts).toEqual([{ start: 1, base: 3, middle: 5, end: 7 }]);

    expect(await merge(repo, ['both'])).toEqual(OK);

    expect(read(repo)).toBe(lines([2, 'main\nside']));
  });
}

test('reads longer markers, and takes lines that only look like markers as text', async () => {
  const look = '<<<<<<<seven and =======x';
  const repo = merging(`${look}\nb\n`, `${look}\nmain\n=======\n`, `${look}\nside\n`, {}, 'a.txt conflict-marker-size=20\n');
  expect(read(repo)).toContain(`${'<'.repeat(20)} `);

  expect(await merge(repo, ['current'])).toEqual(OK);

  expect(read(repo)).toBe(`${look}\nmain\n=======\n`);
});

test('a merge of merges has markers inside the original text, which stay with it', async () => {
  const repo = repository();
  setAuthor(repo);
  git(repo, 'config', 'merge.conflictStyle', 'diff3');
  commit(repo, lines(), 'base');
  git(repo, 'branch', 'left');
  git(repo, 'branch', 'right');
  for (const branch of ['left', 'right']) {
    git(repo, 'switch', '-q', branch);
    commit(repo, lines([6, branch]), branch);
  }
  // Each side merges the other and settles it its own way, so the two have two common commits.
  for (const [branch, other] of [['left', 'right'], ['right', 'left']] as const) {
    git(repo, 'switch', '-qc', `${branch}-merged`, branch);
    git(repo, 'merge', other);
    commit(repo, lines([6, `${branch} won`]), 'settle');
  }
  git(repo, 'merge', 'left-merged');
  expect(read(repo)).toContain('<<<<<<<<< ');

  const answer = await shown(repo);
  expect(answer.conflicts).toHaveLength(1);
  expect(await merge(repo, ['incoming'])).toEqual(OK);

  expect(read(repo)).toBe(lines([6, 'left won']));
});

test('settles a file both sides added, conflict by conflict', async () => {
  const repo = merging(null, 'same\nmain\n', 'same\nside\n');
  expect(await shown(repo)).toMatchObject({ isAddedTwice: true });

  expect(await all(repo, 'both')).toEqual(OK);

  expect(read(repo)).toBe('same\nmain\nside\n');
  expect(status(repo)).toBe('M  a.txt');
});

test('writes through an eol attribute and a filter', async () => {
  const eol = merging(lines(), lines([2, 'main']), lines([2, 'side']), {}, 'a.txt eol=crlf\n');
  expect(await merge(eol, [{ text: 'typed' }])).toEqual(OK);
  expect(read(eol)).toBe(lines([2, 'typed']).replaceAll('\n', '\r\n'));
  expect(staged(eol)).toBe(lines([2, 'typed']));

  const settings = { 'filter.case.clean': 'tr A-Z a-z', 'filter.case.smudge': 'tr a-z A-Z' };
  const filtered = merging(lines(), lines([2, 'main']), lines([2, 'side']), settings, 'a.txt filter=case\n');
  git(filtered, 'merge', '--abort');
  rmSync(join(filtered, 'a.txt'));
  git(filtered, 'checkout', '-q', '--', 'a.txt');
  git(filtered, 'merge', 'side');
  const onDisk = read(filtered);
  expect(onDisk).toContain('LINE 1\n');

  expect(await merge(filtered, ['incoming'])).toEqual(OK);

  expect(read(filtered)).toBe(lines([2, 'side']).toUpperCase());
  expect(staged(filtered)).toBe(lines([2, 'side']));
});

test.skipIf(process.platform === 'win32')('keeps a file executable', async () => {
  const repo = forked(lines(), lines([2, 'main']), lines([2, 'side']));
  chmodSync(join(repo, 'a.txt'), 0o755);
  git(repo, 'commit', '-qam', 'executable');
  git(repo, 'merge', 'side');

  expect(await merge(repo, ['current'])).toEqual(OK);

  expect(lstatSync(join(repo, 'a.txt')).mode & 0o111).not.toBe(0);
  expect(git(repo, 'ls-files', '-s', 'a.txt')).toStartWith('100755 ');
});

test('settles what is left of a file resolved in part by hand', async () => {
  const repo = two();
  write(repo, 'a.txt', read(repo).replace(/<<<<<<<[\s\S]*?>>>>>>> side\n/, 'by hand\n'));
  expect((await shown(repo)).conflicts).toHaveLength(1);

  expect(await merge(repo, ['incoming'])).toEqual(OK);

  expect(read(repo)).toBe(lines([2, 'by hand'], [5, 'only main'], [9, 'side two'], [12, 'only side']));
});

test('refuses markers that do not pair up', async () => {
  const heading = merging('a\n', 'Title\n=======\n', 'other\n');
  expect((await shown(heading)).conflicts).toBeNull();
  expect(await merge(heading, ['current'])).toMatchObject(failed('UNSUPPORTED'));

  for (const marker of ['<<<<<<< HEAD', '>>>>>>> side']) {
    const repo = two();
    // One conflict loses the line, so what is left of it must not be staged with the other.
    write(repo, 'a.txt', read(repo).replace(`${marker}\n`, ''));
    const before = read(repo);
    expect((await shown(repo)).conflicts).toBeNull();
    expect(await merge(repo, ['current'])).toMatchObject(failed('UNSUPPORTED'));
    expect(read(repo)).toBe(before);
  }
});

test('refuses what does not fit the file, and writes nothing', async () => {
  const repo = two();
  const before = read(repo);
  const { version } = await shown(repo);

  expect(await merge(repo, ['current'])).toMatchObject(failed('BAD_REQUEST'));
  expect(await merge(repo, ['current', 'current', 'current'])).toMatchObject(failed('BAD_REQUEST'));
  expect(await merge(repo, ['current', 'current'], 'a.txt', { version: undefined })).toMatchObject(failed('BAD_REQUEST'));
  expect(await merge(repo, ['current', 'current'], 'a.txt', { id: 'merge::0000' })).toMatchObject(failed('STALE'));
  for (const marker of ['<<<<<<< x', '>>>>>>> side', 'ok\n<<<<<<<<< x\r']) {
    expect(await merge(repo, ['current', { text: marker }])).toMatchObject(failed('CONFLICTED'));
  }
  expect(read(repo)).toBe(before);

  write(repo, 'a.txt', before.replace('line 1\n', 'line one\n'));
  expect(await merge(repo, ['current', 'current'], 'a.txt', { version })).toMatchObject(failed('STALE'));
  expect(read(repo)).toBe(before.replace('line 1\n', 'line one\n'));
  expect(status(repo)).toBe('UU a.txt');
});

test.skipIf(process.platform === 'win32')('refuses a file that was replaced by a link', async () => {
  const repo = two();
  const { version } = await shown(repo);
  write(repo, 'target.txt', read(repo));
  rmSync(join(repo, 'a.txt'));
  symlinkSync('target.txt', join(repo, 'a.txt'));
  const before = read(repo, 'target.txt');

  const answer = await service.post('/resolve', { repo, path: 'a.txt', choice: 'merged', id: await operationId(repo), version, parts: ['current', 'current'] });

  expect(answer).toMatchObject(failed('UNSUPPORTED'));
  expect(read(repo, 'target.txt')).toBe(before);
});

test('takes a side of a file that is not UTF-8 byte for byte, and no typed text', async () => {
  const latin = (text: string) => Buffer.from(`caf\xe9\n1\n2\n3\n${text} \xe0\n`, 'latin1');
  const repo = merging(latin('base'), latin('main'), latin('side'));
  expect(await shown(repo)).toMatchObject({ isUtf8: false });

  expect(await merge(repo, [{ text: 'typed' }])).toMatchObject(failed('UNSUPPORTED'));
  expect(await merge(repo, ['incoming'])).toEqual(OK);

  expect(bytes(repo)).toEqual(latin('side'));
});

/** A repeatable stream of numbers, so that a failing case can be run again. */
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
}

/** A file of short lines, and two edits of it that touch the same places often. */
function threeVersions(seed: number) {
  const next = random(seed);
  const word = () => ['a', 'b', 'c', '', 'x = 1', '}'][next(6)] ?? '';
  const base = Array.from({ length: 2 + next(14) }, word);
  const edit = (tag: string) => {
    const copy = [...base];
    for (let edits = 1 + next(4); edits > 0; edits -= 1) {
      const added = Array.from({ length: next(3) }, () => (next(2) ? `${tag}${next(3)}` : word()));
      copy.splice(next(copy.length + 1), next(3), ...added);
    }
    return copy;
  };
  const eol = next(4) === 0 ? '\r\n' : '\n';
  const file = (content: string[]) => `${content.join(eol)}${next(3) === 0 ? '' : eol}`;
  const style = ['merge', ...STYLES][next(STYLES.length + 1)] ?? 'merge';
  return { base: file(base), main: file(edit('m')), incoming: file(edit('s')), style };
}

test('on random merges, one side throughout is what accepting it gives, and nothing else changes', async () => {
  let conflicted = 0;
  for (let seed = 1; conflicted < 60; seed += 1) {
    const { base, main, incoming, style } = threeVersions(seed * 7919);
    if (main === base || incoming === base || main === incoming) continue;
    const repo = merging(base, main, incoming, { 'merge.conflictStyle': style });
    if (status(repo) !== 'UU a.txt') continue;
    conflicted += 1;
    const onDisk = read(repo);
    const again = () => {
      git(repo, 'checkout', '-q', '-m', '--', 'a.txt');
      write(repo, 'a.txt', onDisk);
    };

    for (const choice of ['current', 'incoming'] as const) {
      expect(await all(repo, choice), `seed ${seed}`).toEqual(OK);
      const editor = read(repo);
      again();
      expect(await side(repo, choice), `seed ${seed}`).toEqual(OK);
      expect(editor, `seed ${seed}, ${style}, ${choice}: ${JSON.stringify({ base, main, incoming })}`).toBe(read(repo));
      again();
    }

    // Each block of the file gives way to its typed text, and every other byte stays.
    let count = 0;
    const expected = onDisk.replace(/^<<<<<<< [\s\S]*?^>>>>>>> [^\n]*\n/gm, () => `typed ${(count += 1)}${onDisk.includes('\r\n') ? '\r\n' : '\n'}`);
    const parts = Array.from({ length: count }, (_, index) => ({ text: `typed ${index + 1}` }));
    expect(await merge(repo, parts), `seed ${seed}`).toEqual(OK);
    const result = read(repo);
    // Without a newline at the end of both sides, the typed text has none either.
    expect([expected, expected.replace(/\r?\n$/, '')], `seed ${seed}`).toContain(result);
  }
}, 120_000);

// The two diff algorithms of Git find other conflicts here, and Git's merge uses the histogram one.
test('accepting a side of an untouched file takes the conflicts that are shown, without a question', async () => {
  const repo = merging(
    'x = 1\n}\nx = 1\nc\nx = 1\nx = 1\nb\na\na\nb\nc\nx = 1',
    'x = 1\n}\nc\nx = 1\nx = 1\nb\na\na\nb\nc\nx = 1',
    '}\nx = 1\n}\nx = 1\ns1\n\nb\na\na\ns0\nb\nb\nc\nx = 1\n',
  );

  const current = read(repo).replace(/^<<<<<<< .*\n([\s\S]*?)^=======\n[\s\S]*?^>>>>>>> .*\n/gm, '$1');

  expect(await side(repo, 'current')).toEqual(OK);

  expect(read(repo)).toBe(current);
});

const run = async (repo: string, body: Record<string, unknown>): Promise<Job> => {
  expect(await service.post('/operation', { repo, jobId: crypto.randomUUID(), ...body })).toMatchObject({ status: 200 });
  return service.finishedJob(repo);
};

for (const operation of ['merge', 'rebase', 'cherry-pick', 'stash pop'] as const) {
  test(`finishes a ${operation} whose file was settled conflict by conflict`, async () => {
    const repo = forked(lines(), lines([2, 'main one'], [9, 'main two']), lines([2, 'side one'], [9, 'side two']));
    if (operation === 'stash pop') {
      write(repo, 'a.txt', lines([2, 'stashed one'], [9, 'stashed two']));
      git(repo, 'stash', 'push', '-q');
      commit(repo, lines([2, 'later one'], [9, 'later two']), 'later');
      expect(() => git(repo, 'stash', 'pop')).toThrow();
    } else if (operation === 'merge') git(repo, 'merge', 'side');
    else expect(() => git(repo, operation, 'side')).toThrow();

    expect((await service.repoState(repo)).operation?.kind).toBe(operation === 'stash pop' ? 'stash' : operation);
    expect(await merge(repo, ['current', 'incoming'])).toEqual(OK);
    const resolved = read(repo);
    expect(staged(repo)).toBe(resolved);
    expect((await service.repoState(repo)).conflicted).toEqual([]);
    if (operation !== 'stash pop') {
      const job = await run(repo, { action: 'continue', id: await operationId(repo), message: 'settled' });
      expect(job.status).toBe('done');
      expect((await service.repoState(repo)).operation).toBeNull();
      expect(git(repo, 'show', 'HEAD:a.txt')).toBe(resolved);
      expect(status(repo)).toBe('');
    }
  });
}

/** What the panel sends for Accept all, with the version it shows. */
const accept = async (repo: string, choice: 'current' | 'incoming', version?: string) =>
  service.post<{ ok?: boolean }>('/resolve', { repo, path: 'a.txt', choice, id: await operationId(repo), version });

for (const [name, settings, options] of [
  ['diff.algorithm is myers', { 'diff.algorithm': 'myers' }, []],
  ['the merge ran with -X patience', {}, ['-X', 'patience']],
] as const) {
  test(`accepting a side asks nothing when ${name}, and writes what is shown`, async () => {
    const repo = forked(
      'x = 1\n}\nx = 1\nc\nx = 1\nx = 1\nb\na\na\nb\nc\nx = 1',
      'x = 1\n}\nc\nx = 1\nx = 1\nb\na\na\nb\nc\nx = 1',
      '}\nx = 1\n}\nx = 1\ns1\n\nb\na\na\ns0\nb\nb\nc\nx = 1\n',
      settings,
    );
    git(repo, 'merge', ...options, 'side');
    const expected = read(repo).replace(/^<<<<<<< .*\n([\s\S]*?)^=======\n[\s\S]*?^>>>>>>> .*\n/gm, '$1');

    expect(await accept(repo, 'current', (await shown(repo)).version)).toEqual(OK);

    expect(read(repo)).toBe(expected);
    expect(staged(repo)).toBe(expected);
  });
}

test('accepting a side keeps what was changed by hand around the conflicts, and refuses a file that moved on', async () => {
  const repo = two();
  write(repo, 'a.txt', read(repo).replace('line 1\n', 'line one\n'));
  const { version } = await shown(repo);
  write(repo, 'a.txt', read(repo).replace('line 7\n', 'line seven\n'));

  expect(await accept(repo, 'incoming', version)).toMatchObject(failed('STALE'));
  expect(status(repo)).toBe('UU a.txt');
  expect(await accept(repo, 'incoming', (await shown(repo)).version)).toEqual(OK);

  expect(read(repo)).toBe(lines([1, 'line one'], [2, 'side one'], [5, 'only main'], [7, 'line seven'], [9, 'side two'], [12, 'only side']));
});

test('asks before it rebuilds a file whose markers were removed by hand', async () => {
  const repo = two();
  write(repo, 'a.txt', 'by hand\n');

  expect(await accept(repo, 'current', (await shown(repo)).version)).toMatchObject(failed('NEEDS_CONFIRM'));
  expect(read(repo)).toBe('by hand\n');
});

const BOM = '\uFEFF';
for (const eol of ['\n', '\r\n']) {
  test(`keeps one byte order mark at the start, ${eol === '\n' ? 'LF' : 'CRLF'}, whatever takes a first line in conflict`, async () => {
    const file = (...items: string[]) => items.map((item) => `${item}${eol}`).join('');
    const make = () => merging(`${BOM}${file('a', 'z')}`, `${BOM}${file('main', 'z')}`, `${BOM}${file('side', 'z')}`);
    const results: [ConflictPart, string][] = [
      ['current', file('main', 'z')],
      ['incoming', file('side', 'z')],
      ['both', file('main', 'side', 'z')],
      [{ text: 'typed' }, file('typed', 'z')],
      [{ text: `${BOM}main\n${BOM}side` }, file('main', 'side', 'z')],
      [{ text: '' }, file('z')],
    ];
    for (const [part, expected] of results) {
      const repo = make();
      expect(await merge(repo, [part])).toEqual(OK);
      expect(read(repo)).toBe(`${BOM}${expected}`);
    }
    for (const choice of ['current', 'incoming'] as const) {
      const repo = make();
      expect(await accept(repo, choice)).toEqual(OK);
      expect(read(repo)).toBe(`${BOM}${file(choice === 'current' ? 'main' : 'side', 'z')}`);
    }
  });
}

test('takes the byte order mark of the side that has one', async () => {
  for (const [part, expected] of [['current', 'main\n'], ['incoming', `${BOM}side\n`], ['both', `${BOM}main\nside\n`]] as const) {
    const repo = merging('a\n', 'main\n', `${BOM}side\n`);
    expect(await merge(repo, [part])).toEqual(OK);
    expect(read(repo)).toBe(expected);
  }
});

test('takes a bare ||||||| line for text of its side', async () => {
  const repo = merging('a\nb\n', 'a\n|||||||\nmain\n', 'a\nside\n');
  expect((await shown(repo)).conflicts).toEqual([{ start: 1, middle: 4, end: 6 }]);

  expect(await merge(repo, ['current'])).toEqual(OK);

  expect(read(repo)).toBe('a\n|||||||\nmain\n');
});

const SAMPLE = '<<<<<<< HEAD\nyours\n=======\ntheirs\n>>>>>>> side\n';
const markers = async (repo: string) => (await service.repoState(repo)).conflicted[0]?.markers;

test('offers no conflicts for a file that holds sample markers, and lets it be marked resolved once it is settled', async () => {
  const page = (word: string) => `how to\n${SAMPLE}end\n1\n2\n3\n${word}\n`;
  const repo = merging(page('base'), page('main'), page('side'));

  expect(await shown(repo)).toMatchObject({ conflicts: null, hasSamples: true });
  expect(await merge(repo, ['current', 'current'])).toMatchObject(failed('UNSUPPORTED'));
  expect(await markers(repo)).toBe(1);
  expect(await side(repo, 'resolved')).toMatchObject(failed('CONFLICTED'));

  write(repo, 'a.txt', page('by hand'));
  expect(await markers(repo)).toBe(0);
  expect(await side(repo, 'resolved')).toEqual(OK);
  expect(staged(repo)).toBe(page('by hand'));
});

test('accepting a side of a file with sample markers leaves the samples', async () => {
  const page = (word: string) => `how to\n${SAMPLE}end\n1\n2\n3\n${word}\n`;
  const repo = merging(page('base'), page('main'), page('side'));

  expect(await accept(repo, 'incoming', (await shown(repo)).version)).toEqual(OK);

  expect(read(repo)).toBe(page('side'));
});

test('counts a conflict left in a file whose own samples one side removed', async () => {
  const repo = merging(`${SAMPLE}1\n2\n3\nbase\n`, '1\n2\n3\nmain\n', `${SAMPLE}1\n2\n3\nside\n`);

  expect(await markers(repo)).toBe(1);
  expect(await side(repo, 'resolved')).toMatchObject(failed('CONFLICTED'));
});

test('takes a heading underlined with seven or more signs as typed text', async () => {
  const repo = two();

  expect(await merge(repo, [{ text: 'Title\n=======\n|||||||\n>>>>>>>' }, { text: 'Other\n==========' }])).toEqual(OK);

  expect(read(repo)).toBe(lines([2, 'Title\n=======\n|||||||\n>>>>>>>'], [5, 'only main'], [9, 'Other\n=========='], [12, 'only side']));
});

test.skipIf(process.platform === 'win32')('does not overwrite an edit made while Git is still being asked', async () => {
  for (const request of ['apply', 'accept'] as const) {
    const repo = two();
    const { version } = await shown(repo);
    const tools = temporaryFolder();
    const count = join(tools, 'count');
    const real = Bun.which('git') ?? '';
    // The first two blobs say what kind of conflict it is. The file is edited as Git reads the next one.
    write(
      tools,
      'git',
      `#!/bin/sh\ncase " $* " in *" cat-file blob "*) echo x >> '${count}'; [ "$(wc -l < '${count}')" -ge 3 ] && mkdir '${tools}/once' 2>/dev/null && echo edited >> '${join(repo, 'a.txt')}';; esac\nexec '${real}' "$@"\n`,
      0o755,
    );
    const slow = await startService({ PATH: `${tools}:${process.env.PATH}` });
    try {
      const body = { repo, path: 'a.txt', id: await operationId(repo), version };
      const answer = await slow.post('/resolve', request === 'apply' ? { ...body, choice: 'merged', parts: ['current', 'current'] } : { ...body, choice: 'current' });

      expect(answer).toMatchObject(failed('STALE'));
      expect(read(repo)).toEndWith('edited\n');
      expect(status(repo)).toBe('UU a.txt');
    } finally {
      slow.stop();
    }
  }
});

test('lets a sample be kept that one side removed and the other kept', async () => {
  const repo = merging(`${SAMPLE}1\n2\n3\nbase\n`, '1\n2\n3\nmain\n', `${SAMPLE}1\n2\n3\nside\n`);

  write(repo, 'a.txt', `${SAMPLE}1\n2\n3\nby hand\n`);

  expect(await markers(repo)).toBe(0);
  expect(await side(repo, 'resolved')).toEqual(OK);
});

test('moves the mark back to the start when lines were added above a first-line conflict by hand', async () => {
  const repo = merging(`${BOM}a\n`, `${BOM}main\n`, `${BOM}side\n`);
  write(repo, 'a.txt', `by hand\n${read(repo)}`);

  expect(await accept(repo, 'incoming')).toEqual(OK);

  expect(read(repo)).toBe(`${BOM}by hand\nside\n`);
});

test.skipIf(process.platform === 'win32')('writes nothing where a link replaced the folder of the file and leads outside', async () => {
  const repo = merging(lines(), lines([2, 'main']), lines([2, 'side']));
  git(repo, 'merge', '--abort');
  git(repo, 'switch', '-qc', 'deep');
  commit(repo, lines(), 'deep base', 'd/f.txt');
  git(repo, 'switch', '-qc', 'deep-side');
  commit(repo, lines([2, 'side']), 'deep side', 'd/f.txt');
  git(repo, 'switch', '-q', 'deep');
  commit(repo, lines([2, 'main']), 'deep main', 'd/f.txt');
  git(repo, 'merge', 'deep-side');
  const { version } = await shown(repo, 'd/f.txt');
  const outside = temporaryFolder();
  write(outside, 'f.txt', read(repo, 'd/f.txt'));
  const before = read(outside, 'f.txt');
  rmSync(join(repo, 'd'), { recursive: true });
  symlinkSync(outside, join(repo, 'd'));

  const id = await operationId(repo);
  for (const body of [{ choice: 'merged', version, parts: ['incoming'] }, { choice: 'incoming' }]) {
    expect(await service.post('/resolve', { repo, path: 'd/f.txt', id, ...body })).toMatchObject(failed('UNSUPPORTED'));
    expect(read(outside, 'f.txt')).toBe(before);
  }
});
