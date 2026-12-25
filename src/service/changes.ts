import { randomUUID } from 'node:crypto';
import { appendFile, lstat, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BlockRequest, PathsRequest } from '../contract.ts';
import { readWorktreeFile } from './diff.ts';
import { git, gitToEnd, nulItems, ServiceError, sha1 } from './git.ts';
import { readStatus, type Status } from './state.ts';
import { clearUndo, saveUndo } from './undo.ts';

export const nulList = (paths: string[]) => paths.map((path) => `${path}\0`).join('');
// A Windows command line is too short for a long list of paths, so they go in on standard input.
export const FROM_INPUT = ['--pathspec-from-file=-', '--pathspec-file-nul'];

function refuseConflicted(status: Status, paths: string[]): void {
  const conflicted = status.conflicted.find(({ path }) => paths.includes(path));
  if (conflicted) throw new ServiceError('CONFLICTED', `${conflicted.path} is in conflict. Resolve it first`);
}

function refuseNested(status: Status, paths: string[]): void {
  const nested = status.unstaged.find(({ kind, path }) => kind === 'nested' && paths.includes(path));
  if (nested) throw new ServiceError('UNSUPPORTED', `${nested.path} is its own repository`);
}

export async function stagePaths(root: string, { paths }: PathsRequest): Promise<void> {
  const status = await readStatus(root);
  refuseConflicted(status, paths);
  refuseNested(status, paths);
  // `git add foo` would also take every file inside a folder that replaced `foo`. This takes exact paths.
  await gitToEnd(root, ['update-index', '--add', '--remove', '--replace', '-z', '--stdin'], nulList(paths));
}

export async function unstagePaths(root: string, { paths }: PathsRequest): Promise<void> {
  const status = await readStatus(root);
  refuseConflicted(status, paths);
  const command = status.oid === null ? ['rm', '--cached', '-f', '-q'] : ['restore', '--staged'];
  await gitToEnd(root, [...command, ...FROM_INPUT], nulList(paths));
}

export async function discardPaths(root: string, { paths }: PathsRequest): Promise<void> {
  const status = await readStatus(root);
  refuseConflicted(status, paths);
  refuseNested(status, paths);
  const chosen = new Set(paths);
  const entries = status.unstaged.filter(({ path }) => chosen.has(path));
  const submodule = entries.find(({ kind }) => kind === 'submodule');
  if (submodule) throw new ServiceError('UNSUPPORTED', `${submodule.path} is a submodule. Discard its changes inside it`);

  // `git add -N` leaves an empty index entry, and restoring that would empty the file.
  const intended = entries.filter((entry) => entry.status === 'A' || entry.status === 'R').map(({ path }) => path);
  const created = [...intended, ...entries.filter((entry) => entry.status === '?').map(({ path }) => path)];
  const tracked = entries.flatMap(({ path, origPath, status: code }) => {
    if (code === 'R' && origPath) return [origPath];
    return code === 'A' || code === '?' ? [] : [path];
  });

  const removed = new Set(created);
  for (const path of tracked) await refuseReplaced(root, path, removed);

  await clearUndo(root);
  for (const path of created) await rm(join(root, path), { force: true });
  if (intended.length > 0) await git(root, ['rm', '--cached', '-f', '-q', ...FROM_INPUT], nulList(intended));
  if (tracked.length > 0) await gitToEnd(root, ['restore', '--worktree', ...FROM_INPUT], nulList(tracked));
}

/** Git deletes whatever stands where it restores a file, so a new file or folder there has to go first. */
async function refuseReplaced(root: string, path: string, removed: ReadonlySet<string>): Promise<void> {
  const names = path.split('/');
  for (let depth = 1; depth <= names.length; depth += 1) {
    const part = names.slice(0, depth).join('/');
    const info = await lstat(join(root, part)).catch(() => null);
    if (!info) return;
    const isInTheWay = depth === names.length ? info.isDirectory() : !info.isDirectory();
    if (isInTheWay && !removed.has(part)) {
      throw new ServiceError('UNSUPPORTED', `${part} is in the way of restoring ${path}. Move it first`);
    }
  }
}

/** Appends one file to the repository's ignore list. */
export async function ignorePath(root: string, { path }: { path: string }): Promise<void> {
  if (/[\r\n]/.test(path)) throw new ServiceError('UNSUPPORTED', 'a file name with a line break cannot be ignored');
  const file = join(root, '.gitignore');
  const info = await lstat(file).catch(() => null);
  if (info && !info.isFile()) throw new ServiceError('UNSUPPORTED', `${file} is not a plain file`);
  const content = info ? await readFile(file, 'utf8') : '';
  const pattern = path.replace(/[\\*?[]/g, '\\$&').replace(/ +$/, (spaces) => '\\ '.repeat(spaces.length));
  await appendFile(file, `${content === '' || content.endsWith('\n') ? '' : '\n'}/${pattern}\n`);
}

type Lines = Buffer[];

/** Lines with their endings. Bytes are never decoded, so any encoding survives. */
function splitLines(content: Buffer): Lines {
  const lines: Lines = [];
  for (let start = 0; start < content.length; ) {
    const end = content.indexOf(10, start);
    const next = end < 0 ? content.length : end + 1;
    lines.push(content.subarray(start, next));
    start = next;
  }
  return lines;
}

type Range = { start: number; count: number };

/** Where a side of the block begins. An empty side names the line before it. */
const rangeOf = (start: number, count: number): Range => ({ start: count === 0 ? start : start - 1, count });
const take = (lines: Lines, { start, count }: Range) => lines.slice(start, start + count);
const splice = (lines: Lines, { start, count }: Range, replacement: Lines) =>
  joinLines([...lines.slice(0, start), ...replacement, ...lines.slice(start + count)]);

/** A line that ended its file without a newline can end up before others, and would run into the next one. */
function joinLines(lines: Lines): Buffer {
  return Buffer.concat(
    lines.map((line, index) => {
      if (index === lines.length - 1 || line.at(-1) === 10) return line;
      const near = [lines[index - 1], lines[index + 1]].find((other) => other?.at(-1) === 10);
      return Buffer.concat([line, Buffer.from(near?.at(-2) === 13 ? '\r\n' : '\n')]);
    }),
  );
}

/**
 * What stands where the block was. Staging takes the chosen lines over to the new version, and unstaging and
 * discarding take them back to the old one. Without chosen lines that is the whole block.
 */
function blockResult({ action, block, lines }: BlockRequest, old: Lines, added: Lines): Lines {
  const chosen = lines && { old: new Set(lines.old), new: new Set(lines.new) };
  const isStage = action === 'stage';
  const result: Lines = [];
  // New lines beside old ones that stay. They follow that run of old lines, so both read together.
  let after: Lines = [];
  for (let index = 0; index < Math.max(old.length, added.length); index += 1) {
    const kept = (chosen?.old.has(block.oldStart + index) ?? true) !== isStage ? old[index] : undefined;
    const come = (chosen?.new.has(block.newStart + index) ?? true) === isStage ? added[index] : undefined;
    if (kept) {
      result.push(kept);
      if (come) after.push(come);
    } else if (come) {
      // A line that takes the place of an old one stands where that one stood.
      result.push(...after, come);
      after = [];
    }
  }
  return [...result, ...after];
}

/** Refuses a choice of no line, of a line the block does not have, or of one line twice. */
function requireLinesOfBlock({ block, lines }: BlockRequest): void {
  if (!lines) return;
  const isInside = (numbers: number[], start: number, count: number) =>
    new Set(numbers).size === numbers.length && numbers.every((number) => number >= start && number < start + count);
  if (lines.old.length + lines.new.length > 0 && isInside(lines.old, block.oldStart, block.oldCount) && isInside(lines.new, block.newStart, block.newCount)) {
    return;
  }
  throw new ServiceError('BAD_REQUEST', 'the chosen lines are not lines of the block');
}

const isStale = (path: string) => new ServiceError('STALE', `${path} changed since its diff was loaded`);

export async function applyBlock(root: string, request: BlockRequest): Promise<void> {
  const { path, group, action, version, block } = request;
  if ((action === 'unstage') !== (group === 'staged')) throw new ServiceError('BAD_REQUEST', `cannot ${action} a ${group} block`);
  requireLinesOfBlock(request);

  const index = await readIndexEntry(root, path);
  if (!index) throw isStale(path);
  if (!index.mode.startsWith('100')) throw new ServiceError('UNSUPPORTED', `${path} is not a plain file`);
  if (index.oid !== (group === 'staged' ? version.new : version.old)) throw isStale(path);
  if (group === 'staged' && (await git(root, ['rev-parse', '--verify', `HEAD:${path}`])).toString('utf8').trim() !== version.old) {
    throw isStale(path);
  }
  if (!(await hasBlock(root, request))) throw isStale(path);

  const oldLines = splitLines(await readBlob(root, version.old));
  const oldRange = rangeOf(block.oldStart, block.oldCount);
  const newRange = rangeOf(block.newStart, block.newCount);
  if (group === 'staged') {
    const newLines = splitLines(await readBlob(root, version.new));
    const result = blockResult(request, take(oldLines, oldRange), take(newLines, newRange));
    await writeIndex(root, path, index, splice(newLines, newRange, result));
    return;
  }

  const file = join(root, path);
  const content = await readCurrent(file, request);
  const cleaned = await readBlob(root, await hash(root, content, ['--path', path]));
  if (action === 'stage') {
    const result = blockResult(request, take(oldLines, oldRange), take(splitLines(cleaned), newRange));
    await writeIndex(root, path, index, splice(oldLines, oldRange, result));
    return;
  }

  const lines = splitLines(content);
  const restored = await git(root, ['cat-file', '--filters', `--path=${path}`, version.old]);
  const restoredLines = splitLines(restored);
  // A filter that adds or joins lines, such as Git LFS, leaves no way to tell which lines are the block.
  if (lines.length !== splitLines(cleaned).length || restoredLines.length !== oldLines.length) {
    throw new ServiceError('UNSUPPORTED', `a Git filter rewrites ${path}`);
  }
  const isConverted = !cleaned.equals(content) || !restored.equals(Buffer.concat(oldLines));
  // A line ending cannot be added between bytes like these, as in a file that is kept as UTF-16.
  if (request.lines && content.includes(0)) throw new ServiceError('UNSUPPORTED', `lines of ${path} cannot be taken apart`);
  const back = take(restoredLines, oldRange);
  const added = take(lines, newRange);
  const result = blockResult(request, isConverted ? withEndingOf(lines, newRange, back) : back, added);
  const after = splice(lines, newRange, result);
  await readCurrent(file, request);
  await saveUndo(root, {
    id: randomUUID(),
    viewId: request.viewId,
    path,
    before: content.toString('base64'),
    after: after.toString('base64'),
    removed: Buffer.concat(added.filter((line) => !result.includes(line))).toString('utf8'),
  });
  await writeFile(file, after);
}

/** The file on disk, as long as it is still the one the diff showed. */
async function readCurrent(file: string, { path, version }: BlockRequest): Promise<Buffer> {
  // Writing would go through the link, to a file that may be outside the repository.
  if ((await lstat(file).catch(() => null))?.isSymbolicLink()) throw new ServiceError('UNSUPPORTED', `${path} is not a plain file`);
  const content = await readWorktreeFile(file).catch(() => null);
  if (!content || sha1(content) !== version.new) throw isStale(path);
  return content;
}

async function readIndexEntry(root: string, path: string): Promise<{ mode: string; oid: string } | null> {
  for (const item of nulItems(await git(root, ['ls-files', '-s', '-z', '--', path]))) {
    const tab = item.indexOf('\t');
    const [mode = '', oid = '', stage] = item.slice(0, tab).split(' ');
    if (item.slice(tab + 1) !== path) continue;
    if (stage !== '0') throw new ServiceError('CONFLICTED', `${path} is in conflict. Resolve it first`);
    return { mode, oid };
  }
  return null;
}

/** Whether Git still sees this exact block, in the same comparison the diff was read from. */
async function hasBlock(root: string, { path, group, block }: BlockRequest): Promise<boolean> {
  const patch = await git(root, [
    'diff', ...(group === 'staged' ? ['--cached'] : []), '-U0', '--inter-hunk-context=0',
    '--no-ext-diff', '--no-textconv', '--no-color', '--', path,
  ]);
  return [...patch.toString('latin1').matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].some(
    ([, oldStart, oldCount = '1', newStart, newCount = '1']) =>
      Number(oldStart) === block.oldStart &&
      Number(oldCount) === block.oldCount &&
      Number(newStart) === block.newStart &&
      Number(newCount) === block.newCount,
  );
}

export const readBlob = (root: string, oid: string) => git(root, ['cat-file', 'blob', oid]);

export async function hash(root: string, content: Buffer, options: string[]): Promise<string> {
  return (await git(root, ['hash-object', '-w', '--stdin', ...options], content)).toString('utf8').trim();
}

async function writeIndex(root: string, path: string, read: { mode: string; oid: string }, content: Buffer): Promise<void> {
  const oid = await hash(root, content, ['--no-filters']);
  // Something else may have staged this file in the meantime.
  if ((await readIndexEntry(root, path))?.oid !== read.oid) throw isStale(path);
  await git(root, ['update-index', '--cacheinfo', `${read.mode},${oid},${path}`]);
}

/** Gives restored lines the line ending used around them, as Git's own conversion ignores what the file has. */
function withEndingOf(lines: Lines, { start, count }: Range, restored: Lines): Lines {
  const neighbour = lines[start - 1] ?? lines[start + count];
  if (!neighbour || neighbour.at(-1) !== 10) return restored;
  const ending = Buffer.from(neighbour.at(-2) === 13 ? '\r\n' : '\n');
  return restored.map((line) => {
    if (line.at(-1) !== 10) return line;
    return Buffer.concat([line.subarray(0, line.at(-2) === 13 ? -2 : -1), ending]);
  });
}
