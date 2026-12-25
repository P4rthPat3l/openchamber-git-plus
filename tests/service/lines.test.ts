import { afterAll, beforeAll, expect, test } from 'bun:test';
import { cpSync, lstatSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BlockRequest, ErrorCode, Group } from '../../src/contract.ts';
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
const failed = (code: ErrorCode) => ({ status: 400, body: { error: { code } } });
const change = (route: string, body: unknown) => service.post<{ ok?: boolean }>(route, body);
const disk = (repo: string) => readFileSync(join(repo, 'f'), 'latin1');
const indexed = (repo: string) => git(repo, 'cat-file', 'blob', ':f');
const status = (repo: string) => git(repo, 'status', '--porcelain', '-uall').trimEnd();
const bytes = (text: string) => Buffer.from(text, 'latin1');
const range = (from: number, count: number) => Array.from({ length: count }, (_, index) => from + index);

type Lines = { old: number[]; new: number[] };
type Block = BlockRequest['block'];

/** The blocks of a diff as the panel counts them from its rows, with the version it was read from. */
async function blocksOf(repo: string, group: Group): Promise<{ version: BlockRequest['version']; blocks: Block[] }> {
  const answer = await service.diff({ repo, path: 'f', group });
  if (answer.kind !== 'text' || answer.version.old === null) throw new Error(`no blocks: ${JSON.stringify(answer)}`);
  const blocks: Block[] = [];
  let oldSeen = 0;
  let newSeen = 0;
  let open = -1;
  for (const row of answer.rows) {
    if (row.type !== 'same') {
      if (row.block !== open) blocks.push({ oldStart: oldSeen, oldCount: 0, newStart: newSeen, newCount: 0 });
      open = row.block;
      const block = blocks.at(-1) ?? { oldStart: 0, oldCount: 0, newStart: 0, newCount: 0 };
      const side = row.type === 'old' ? 'old' : 'new';
      // A side with lines starts on the first of them, an empty one on the line before the block.
      if (block[`${side}Count`] === 0) block[`${side}Start`] += 1;
      block[`${side}Count`] += 1;
    }
    if (row.type !== 'new') oldSeen += 1;
    if (row.type !== 'old') newSeen += 1;
  }
  return { version: { old: answer.version.old, new: answer.version.new }, blocks };
}

async function requestFor(repo: string, action: BlockRequest['action'], lines?: Lines, number = 0): Promise<BlockRequest> {
  const group = action === 'unstage' ? 'staged' : 'unstaged';
  const { version, blocks } = await blocksOf(repo, group);
  const block = blocks[number];
  if (!block) throw new Error(`no block ${number}`);
  return { repo, path: 'f', group, action, version, block, lines, viewId: VIEW_ID };
}

const act = async (repo: string, action: BlockRequest['action'], lines?: Lines, number = 0) => change('/block', await requestFor(repo, action, lines, number));

/** A repository that has `head` committed and staged, and `work` on disk. */
function changed(head: string, work: string): string {
  const repo = repository({ f: bytes(head) });
  write(repo, 'f', bytes(work));
  return repo;
}

/**
 * What a choice of lines should give, worked out by place instead of by walking the two sides. An old line
 * that stays has its own place, and so has a new line that takes the place of one that goes. A new line beside
 * an old one that stays goes just before the next such replacement, or else to the end.
 */
function model(before: string[], old: string[], added: string[], after: string[], keepOld: (index: number) => boolean, keepNew: (index: number) => boolean): string {
  const length = Math.max(old.length, added.length);
  const stays = (index: number) => index < old.length && keepOld(index);
  const replacements = range(0, added.length).filter((index) => keepNew(index) && !stays(index));
  const placed = [
    ...old.flatMap((line, index) => (keepOld(index) ? [{ line, at: index }] : [])),
    ...added.flatMap((line, index) => {
      if (!keepNew(index)) return [];
      if (!stays(index)) return [{ line, at: index }];
      const next = replacements.find((other) => other > index) ?? length;
      return [{ line, at: next - 0.5 + index / 1000 }];
    }),
  ];
  const lines = [...before, ...placed.sort((a, b) => a.at - b.at).map(({ line }) => line), ...after];
  return lines
    .map((line, index) => {
      if (index === lines.length - 1 || line.endsWith('\n')) return line;
      const near = [lines[index - 1], lines[index + 1]].find((other) => other?.endsWith('\n'));
      return line + (near?.endsWith('\r\n') ? '\r\n' : '\n');
    })
    .join('');
}

/** The same numbers every run. */
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

/** One block between unchanged lines, with any endings, and either side perhaps without a final newline. */
function scenario(seed: number) {
  const pick = random(seed);
  const style = pick(3);
  const ending = () => (style === 0 || (style === 2 && pick(2)) ? '\n' : '\r\n');
  const lines = (name: string, count: number) => range(0, count).map((index) => `${name}${index}${ending()}`);
  const before = lines('before', pick(3));
  const after = lines('after', pick(3));
  const old = lines('old', pick(5));
  const added = lines('new', old.length === 0 ? 1 + pick(4) : pick(5));
  // Only where the block ends the file can one of its sides lack the final newline.
  if (after.length === 0) {
    for (const side of [old, added]) {
      if (side.length > 0 && pick(2)) side[side.length - 1] = side[side.length - 1]?.trimEnd() ?? '';
    }
  }
  let chosenOld: number[] = [];
  let chosenNew: number[] = [];
  while (chosenOld.length + chosenNew.length === 0) {
    chosenOld = range(0, old.length).filter(() => pick(2));
    chosenNew = range(0, added.length).filter(() => pick(2));
  }
  const file = (middle: string[]) => [...before, ...middle, ...after].join('');
  const lineNumbers = (chosen: number[]) => chosen.map((index) => before.length + index + 1);
  const chosenLines: Lines = { old: lineNumbers(chosenOld), new: lineNumbers(chosenNew) };
  return { before, after, old, added, chosenOld, chosenNew, head: file(old), work: file(added), lines: chosenLines };
}

/** Unstages block by block until nothing of the file is staged. */
async function unstageAll(repo: string): Promise<void> {
  while (git(repo, 'diff', '--cached', '--name-only') !== '') expect(await act(repo, 'unstage')).toEqual(OK);
}

test('any choice of lines in any block is staged, unstaged and discarded as a simple model says', async () => {
  for (const seed of range(1, 60)) {
    const { before, after, old, added, chosenOld, chosenNew, head, work, lines } = scenario(seed);
    const expected = (keepOld: (index: number) => boolean, keepNew: (index: number) => boolean) => model(before, old, added, after, keepOld, keepNew);
    const notChosen = expected((index) => !chosenOld.includes(index), (index) => chosenNew.includes(index));
    const takenBack = expected((index) => chosenOld.includes(index), (index) => !chosenNew.includes(index));

    const toStage = changed(head, work);
    expect({ seed, answer: await act(toStage, 'stage', lines) }).toEqual({ seed, answer: OK });
    expect({ seed, index: indexed(toStage), disk: disk(toStage) }).toEqual({ seed, index: notChosen, disk: work });
    await unstageAll(toStage);
    expect({ seed, index: indexed(toStage) }).toEqual({ seed, index: head });

    const toUnstage = changed(head, work);
    git(toUnstage, 'add', 'f');
    expect({ seed, answer: await act(toUnstage, 'unstage', lines) }).toEqual({ seed, answer: OK });
    expect({ seed, index: indexed(toUnstage), disk: disk(toUnstage) }).toEqual({ seed, index: takenBack, disk: work });

    const toDiscard = changed(head, work);
    expect({ seed, answer: await act(toDiscard, 'discard', lines) }).toEqual({ seed, answer: OK });
    expect({ seed, disk: disk(toDiscard), index: indexed(toDiscard) }).toEqual({ seed, disk: takenBack, index: head });
  }
}, 120_000);

test('every line of a block does byte for byte what the block does, and the file leaves its group', async () => {
  for (const seed of range(100, 15)) {
    const { head, work } = scenario(seed);
    for (const action of ['stage', 'unstage', 'discard'] as const) {
      const whole = changed(head, work);
      if (action === 'unstage') git(whole, 'add', 'f');
      const byLine = temporaryFolder();
      cpSync(whole, byLine, { recursive: true });
      const { block } = await requestFor(whole, action);

      expect(await act(whole, action)).toEqual(OK);
      expect(await act(byLine, action, { old: range(block.oldStart, block.oldCount), new: range(block.newStart, block.newCount) })).toEqual(OK);

      expect({ seed, action, disk: disk(byLine), index: indexed(byLine) }).toEqual({ seed, action, disk: disk(whole), index: indexed(whole) });
      expect(status(byLine)).toBe({ stage: 'M  f', unstage: ' M f', discard: '' }[action]);
    }
  }
}, 120_000);

test('a choice of no line, of a line outside the block or of one line twice changes nothing', async () => {
  const repo = changed('1\n2\n3\n', '1\ntwo\n3\n');
  const chosen: Lines[] = [
    { old: [], new: [] },
    { old: [1], new: [] },
    { old: [], new: [3] },
    { old: [2, 2], new: [] },
    { old: [], new: [2, 2] },
    { old: [0], new: [2] },
  ];

  for (const action of ['stage', 'discard'] as const) {
    for (const lines of chosen) expect(await act(repo, action, lines)).toMatchObject(failed('BAD_REQUEST'));
  }

  expect(disk(repo)).toBe('1\ntwo\n3\n');
  expect(status(repo)).toBe(' M f');
});

test('a line of a file or index that changed since the diff is refused', async () => {
  const repo = changed('1\n2\n3\n', 'one\n2\n3\n');
  const lines = { old: [1], new: [] };
  const requests = [await requestFor(repo, 'stage', lines), await requestFor(repo, 'discard', lines)];
  write(repo, 'f', 'one\n2\nthree\n');
  for (const request of requests) expect(await change('/block', request)).toMatchObject(failed('STALE'));
  expect([disk(repo), indexed(repo)]).toEqual(['one\n2\nthree\n', '1\n2\n3\n']);

  const staged = [await requestFor(repo, 'stage', lines), await requestFor(repo, 'discard', lines)];
  git(repo, 'add', 'f');
  const unstage = await requestFor(repo, 'unstage', lines);
  for (const request of staged) expect(await change('/block', request)).toMatchObject(failed('STALE'));
  write(repo, 'f', 'other\n');
  git(repo, 'add', 'f');
  expect(await change('/block', unstage)).toMatchObject(failed('STALE'));
  expect([disk(repo), indexed(repo)]).toEqual(['other\n', 'other\n']);
});

test('with autocrlf, a discarded line keeps CRLF on disk and a staged one is stored with LF', async () => {
  const repo = repository({ f: '1\n2\n3\n' });
  git(repo, 'config', 'core.autocrlf', 'true');
  write(repo, 'f', 'one\r\ntwo\r\n3\r\n');

  expect(await act(repo, 'discard', { old: [1], new: [1] })).toEqual(OK);
  expect(disk(repo)).toBe('1\r\ntwo\r\n3\r\n');

  expect(await act(repo, 'stage', { old: [], new: [2] })).toEqual(OK);
  expect(indexed(repo)).toBe('1\n2\ntwo\n3\n');
});

test('lines of a Latin-1 file change no other byte', async () => {
  const repo = changed('caf\xe9\n2\n3\xff\n', 'caf\xe9\ntwo\nna\xefve\n3\xff\n');

  expect(await act(repo, 'stage', { old: [], new: [3] })).toEqual(OK);
  expect(await act(repo, 'discard', { old: [], new: [2] })).toEqual(OK);

  expect(readFileSync(join(repo, 'f'))).toEqual(bytes('caf\xe9\nna\xefve\n3\xff\n'));
  expect(Bun.spawnSync(['git', 'cat-file', 'blob', ':f'], { cwd: repo }).stdout).toEqual(bytes('caf\xe9\n2\nna\xefve\n3\xff\n'));
});

posix('lines of a file kept as UTF-16 can be staged, and are not discarded one by one', async () => {
  const utf16 = (text: string) => Buffer.from(`\ufeff${text}`, 'utf16le').swap16();
  const repo = repository();
  write(repo, '.gitattributes', 'f working-tree-encoding=UTF-16\n');
  write(repo, 'f', utf16('1\n2\n3\n'));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'base');
  write(repo, 'f', utf16('1\ntwo\nmore\n3\n'));

  expect(await act(repo, 'stage', { old: [], new: [2] })).toEqual(OK);
  expect(indexed(repo)).toBe('1\n2\ntwo\n3\n');

  const before = readFileSync(join(repo, 'f'));
  expect(await act(repo, 'discard', { old: [], new: [3] }, 1)).toMatchObject(failed('UNSUPPORTED'));
  expect(readFileSync(join(repo, 'f'))).toEqual(before);
});

posix('a filter that rewrites lines is applied to discarded lines too', async () => {
  const repo = repository({ '.gitattributes': 'f filter=shout\n' });
  git(repo, 'config', 'filter.shout.clean', 'tr a-z A-Z');
  git(repo, 'config', 'filter.shout.smudge', 'tr A-Z a-z');
  write(repo, 'f', 'a\nb\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'base');
  write(repo, 'f', 'x\ny\n');

  expect(await act(repo, 'discard', { old: [1], new: [1] })).toEqual(OK);
  expect(disk(repo)).toBe('a\ny\n');

  expect(await act(repo, 'stage', { old: [2], new: [2] })).toEqual(OK);
  expect(indexed(repo)).toBe('A\nY\n');
});

posix('staging lines keeps the executable bit', async () => {
  const repo = repository();
  write(repo, 'f', '1\n2\n', 0o755);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'base');
  write(repo, 'f', 'one\ntwo\n');

  expect(await act(repo, 'stage', { old: [1], new: [1] })).toEqual(OK);
  expect(await act(repo, 'discard', { old: [2], new: [2] })).toEqual(OK);

  expect(git(repo, 'ls-files', '-s')).toStartWith('100755 ');
  expect(statSync(join(repo, 'f')).mode & 0o111).toBe(0o111);
});

posix('a file that a symlink replaced is not written through', async () => {
  const repo = repository({ f: '1\n' });
  const outside = join(temporaryFolder(), 'outside');
  writeFileSync(outside, 'keep\n');
  rmSync(join(repo, 'f'));
  symlinkSync(outside, join(repo, 'f'));
  const version = { old: git(repo, 'rev-parse', ':f').trim(), new: new Bun.CryptoHasher('sha1').update(outside).digest('hex') };
  const request = { repo, path: 'f', group: 'unstaged', version, block: { oldStart: 1, oldCount: 1, newStart: 0, newCount: 0 }, viewId: VIEW_ID };

  for (const action of ['discard', 'stage']) {
    for (const lines of [undefined, { old: [1], new: [] }]) {
      expect(await change('/block', { ...request, action, lines })).toMatchObject(failed('UNSUPPORTED'));
    }
  }

  expect(readFileSync(outside, 'utf8')).toBe('keep\n');
  expect(lstatSync(join(repo, 'f')).isSymbolicLink()).toBe(true);
});

test('undo puts discarded lines back and keeps an edit made elsewhere since', async () => {
  const repo = changed('1\n2\n3\n4\n5\n6\n7\n', 'one\nmine\nalso mine\n2\n3\n4\n5\n6\n7\n');
  expect(await act(repo, 'discard', { old: [], new: [2] })).toEqual(OK);
  expect(disk(repo)).toBe('one\nalso mine\n2\n3\n4\n5\n6\n7\n');
  const undo = (await service.repoState(repo)).undo;
  write(repo, 'f', 'one\nalso mine\n2\n3\n4\n5\n6\nseven\n');

  expect(await change('/undo', { repo, id: undo?.id })).toEqual(OK);

  expect(disk(repo)).toBe('one\nmine\nalso mine\n2\n3\n4\n5\n6\nseven\n');
});

posix('Undo does not write through a link that has taken the place of the file', async () => {
  const repo = changed('one\ntwo\n', 'one\nTWO\n');
  expect(await act(repo, 'discard')).toEqual(OK);
  const state = await service.post<{ undo: { id: string } | null }>('/state', { repo, viewId: VIEW_ID });
  const outside = join(temporaryFolder(), 'outside');
  // The same content, so only what stands there tells the two apart.
  cpSync(join(repo, 'f'), outside);
  rmSync(join(repo, 'f'));
  symlinkSync(outside, join(repo, 'f'));

  expect(await change('/undo', { repo, id: state.body.undo?.id })).toMatchObject(failed('UNDO_CONFLICT'));

  expect(readFileSync(outside, 'latin1')).toBe('one\ntwo\n');
  expect(lstatSync(join(repo, 'f')).isSymbolicLink()).toBe(true);
});
