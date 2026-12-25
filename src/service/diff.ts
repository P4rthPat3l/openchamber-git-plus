import { lstat, readFile, readlink } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { ChangedFile, DiffAnswer, DiffRequest, DiffRow, FileEntry, ImageSide } from '../contract.ts';
import { git, nulItems, ServiceError, sha1 } from './git.ts';
import { isBinary, requireRoot } from './state.ts';

export const MAX_SIDE_BYTES = 5 * 1024 * 1024;
export const MAX_ANSWER_BYTES = 7_500_000;
const MAX_CHANGED_LINES = 3000;
const SUBMODULE_MODE = '160000';
// Both sides together. Base64 makes them a third longer, which has to stay under MAX_ANSWER_BYTES.
const MAX_IMAGE_BYTES = 5_500_000;
const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
};
const imageType = (path: string) => IMAGE_TYPES[extname(path).toLowerCase()];
const imageSide = (type: string, content: Buffer): ImageSide => ({ url: `data:${type};base64,${content.toString('base64')}`, bytes: content.length });

export async function readDiff(request: DiffRequest): Promise<DiffAnswer> {
  const root = await requireRoot(request.repo);
  const answer = request.group === 'unstaged' && (await isUntracked(root, request.path))
    ? await untrackedDiff(join(root, request.path), request.force)
    : await trackedDiff(root, request);
  return deliverable(answer);
}

/** The host refuses an answer above its limit. */
export function deliverable(answer: DiffAnswer): DiffAnswer {
  return Buffer.byteLength(JSON.stringify(answer)) > MAX_ANSWER_BYTES ? { kind: 'too-large' } : answer;
}

// Asked of Git, so that only a file Git reports as untracked is ever read directly.
export async function isUntracked(root: string, path: string): Promise<boolean> {
  const output = await git(root, ['ls-files', '-z', '--others', '--exclude-standard', '--', path]);
  return nulItems(output).includes(path);
}

/** The bytes of a file on disk. A symlink is its target, which is what Git stores. */
export async function readWorktreeFile(file: string): Promise<Buffer> {
  const info = await lstat(file);
  return info.isSymbolicLink() ? Buffer.from(await readlink(file)) : readFile(file);
}

export async function untrackedDiff(file: string, force: boolean | undefined): Promise<DiffAnswer> {
  if ((await lstat(file)).size > MAX_SIDE_BYTES) return { kind: 'too-large' };
  const content = await readWorktreeFile(file);
  if (isBinary(content)) {
    const type = imageType(file);
    return { kind: 'binary', bytes: content.length, ...(type ? { images: { old: null, new: imageSide(type, content) } } : {}) };
  }
  const lines = content.toString('utf8').split('\n');
  const hasFinalNewline = lines.at(-1) === '';
  if (hasFinalNewline) lines.pop();
  if (lines.length > MAX_CHANGED_LINES && !force) return { kind: 'large', changedLines: lines.length };
  const rows: DiffRow[] = lines.map((line, index) => ({
    type: 'new',
    newNo: index + 1,
    text: line.replace(/\r$/, ''),
    block: 0,
    ...(!hasFinalNewline && index === lines.length - 1 ? { noNewline: true } : {}),
  }));
  return { kind: 'text', version: { old: null, new: sha1(content) }, rows };
}

// All zeros, at the length of the repository's hash.
const isNoOid = (oid: string) => /^0+$/.test(oid);

type FileDiff = Pick<DiffRequest, 'path' | 'origPath' | 'force' | 'ignoreWhitespace'>;

function trackedDiff(root: string, { group, ...file }: DiffRequest): Promise<DiffAnswer> {
  return group === 'staged' ? compare(root, ['--cached'], file, false) : compare(root, [], file, true);
}

/** The change of one file between two commits or trees. */
export async function diffCommits(root: string, sides: [string, string], file: FileDiff): Promise<DiffAnswer> {
  return deliverable(await compare(root, sides, file, false));
}

/** `sides` are the arguments that tell `git diff` what to compare. The new side is the file on disk or a blob. */
export async function compare(
  root: string,
  sides: string[],
  { path, origPath, force, ignoreWhitespace }: FileDiff,
  isOnDisk: boolean,
  env?: NodeJS.ProcessEnv,
): Promise<DiffAnswer> {
  const paths = origPath ? [origPath, path] : [path];
  const diff = (...options: string[]) =>
    git(root, [
      '-c', 'diff.suppressBlankEmpty=false',
      'diff', ...sides, ...options, '-M', '--no-ext-diff', '--no-textconv', '--no-color', '--submodule=short',
      '--', ...paths,
    ], undefined, env);

  const change = parseChange(nulItems(await diff('--raw', '--numstat', '-z', '--no-abbrev')), path);
  // Nothing differs any more. The list catches up on its next poll.
  if (!change) return { kind: 'text', version: { old: null, new: '0'.repeat(40) }, rows: [] };
  const { oldMode, newMode, oldOid, newOid, status, added, deleted, sections } = change;

  // A path that is now a folder also matches the files inside it, so only this file's sections are read.
  const patch = async (...options: string[]) =>
    (await diff('-U1000000', ...options))
      .toString('utf8')
      .split(/^(?=diff --git )/m)
      .slice(...sections)
      .join('');

  if (oldMode === SUBMODULE_MODE || newMode === SUBMODULE_MODE) {
    const text = await patch();
    const commit = (sign: string) =>
      new RegExp(`^\\${sign}Subproject commit ([0-9a-f]{7})`, 'm').exec(text)?.[1] ?? '';
    return { kind: 'submodule', from: commit('-'), to: commit('+') };
  }

  const file = join(root, path);
  const isDeleted = status === 'D';
  const blobSize = async (oid: string) =>
    isNoOid(oid) ? 0 : Number((await git(root, ['cat-file', '-s', oid])).toString('utf8'));
  const newBytes = !isOnDisk ? await blobSize(newOid) : isDeleted ? 0 : (await lstat(file)).size;

  if (added === '-') {
    const oldBytes = await blobSize(oldOid);
    const bytes = isDeleted ? oldBytes : newBytes;
    const type = imageType(path);
    if (!type || oldBytes + newBytes > MAX_IMAGE_BYTES) return { kind: 'binary', bytes };
    const readBlob = async (oid: string) => (isNoOid(oid) ? null : imageSide(type, await git(root, ['cat-file', 'blob', oid])));
    const images = {
      old: await readBlob(oldOid),
      new: isOnDisk && !isDeleted ? imageSide(type, await readWorktreeFile(file)) : await readBlob(newOid),
    };
    return { kind: 'binary', bytes, images };
  }
  if (status === 'M' && oldMode !== newMode && added === '0' && deleted === '0') {
    return { kind: 'mode', from: oldMode, to: newMode };
  }
  if (newBytes > MAX_SIDE_BYTES || (await blobSize(oldOid)) > MAX_SIDE_BYTES) return { kind: 'too-large' };
  const changedLines = Number(added) + Number(deleted);
  if (changedLines > MAX_CHANGED_LINES && !force) return { kind: 'large', changedLines };

  // Read before the patch: if the file changes in between, a later action sees a stale version and refuses.
  const newVersion = !isOnDisk || isDeleted ? newOid : sha1(await readWorktreeFile(file));
  // Only the patch ignores whitespace. The counts above still say that the file changed.
  const text = await patch(...(ignoreWhitespace ? ['-w'] : []));
  const rows = parseRows(text);
  return {
    kind: 'text',
    ...(ignoreWhitespace && rows.length === 0 && (added !== '0' || deleted !== '0') ? { isWhitespaceOnly: true as const } : {}),
    ...(status === 'R' && origPath ? { renamedFrom: origPath } : {}),
    lineEndings: lineEndingChange(text),
    version: { old: isNoOid(oldOid) ? null : oldOid, new: newVersion },
    rows,
  };
}

/** Names a change of line endings, which the rows cannot show because they drop the carriage return. */
function lineEndingChange(patch: string) {
  const lines = patch.split('\n');
  const removed = new Set(lines.filter((line) => line.startsWith('-')).map((line) => line.slice(1)));
  const added = lines.filter((line) => line.startsWith('+')).map((line) => line.slice(1));
  if (added.some((line) => removed.has(`${line}\r`))) return 'CRLF to LF';
  if (added.some((line) => line.endsWith('\r') && removed.has(line.slice(0, -1)))) return 'LF to CRLF';
  return undefined;
}

/** Finds one path in the output of `diff --raw --numstat -z`. */
function parseChange(items: string[], path: string) {
  let raw: string[] | undefined;
  let counts: string[] | undefined;
  // The patch holds one section per record in the same order, and two for a change of type.
  let section = 0;
  let sections: [number, number] = [0, 0];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index] ?? '';
    if (item.startsWith(':')) {
      const fields = item.slice(1).split(' ');
      const pathCount = /^[RC]/.test(fields[4] ?? '') ? 2 : 1;
      index += pathCount;
      const next = section + (fields[4] === 'T' ? 2 : 1);
      if (items[index] === path) {
        raw = fields;
        sections = [section, next];
      }
      section = next;
    } else {
      const [added = '', deleted = '', ...rest] = item.split('\t');
      let name = rest.join('\t');
      if (name === '') name = items[(index += 2)] ?? '';
      if (name === path) counts = [added, deleted];
    }
  }
  if (!raw) return null;
  const [oldMode = '', newMode = '', oldOid = '', newOid = '', status = ''] = raw;
  const [added = '0', deleted = '0'] = counts ?? [];
  return { oldMode, newMode, oldOid, newOid, status: status.charAt(0), added, deleted, sections };
}

/** Turns a full-context patch into rows. A block is one run of changed lines. */
function parseRows(patch: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let oldNo = 0;
  let newNo = 0;
  let block = -1;
  let isInHunk = false;
  let isInBlock = false;
  for (const line of patch.split('\n')) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (header) {
      oldNo = Number(header[1]);
      newNo = Number(header[2]);
      isInHunk = true;
      continue;
    }
    // A change of file type is two patches, each with its own file header.
    if (line.startsWith('diff --git ')) isInHunk = false;
    if (!isInHunk || line === '') continue;
    const sign = line.charAt(0);
    if (sign === '\\') {
      const last = rows.at(-1);
      if (last) last.noNewline = true;
      continue;
    }
    const text = line.slice(1).replace(/\r$/, '');
    if (sign === ' ') {
      isInBlock = false;
      rows.push({ type: 'same', oldNo: oldNo++, newNo: newNo++, text });
      continue;
    }
    if (!isInBlock) block += 1;
    isInBlock = true;
    rows.push(sign === '-' ? { type: 'old', oldNo: oldNo++, text, block } : { type: 'new', newNo: newNo++, text, block });
  }
  return rows;
}

/** The empty tree, in the repository's own hash. */
export async function emptyTree(root: string): Promise<string> {
  return (await git(root, ['hash-object', '-t', 'tree', '--stdin'], '')).toString('utf8').trim();
}

/** The files that differ between two commits or trees, or between one of them and the files on disk. */
export async function readChangedFiles(root: string, sides: [string] | [string, string], env?: NodeJS.ProcessEnv): Promise<ChangedFile[]> {
  const read = async (formats: string[]) =>
    parseFiles(
      nulItems(await git(root, ['diff', ...formats, '-z', '-M', '--no-ext-diff', '--no-textconv', ...sides, '--'], undefined, env)),
      formats.includes('--numstat'),
    );
  return read(['--raw', '--numstat']).catch((error) => {
    // One unreadable file on disk fails the counts, and the list is worth more than they are.
    if (sides.length === 2 || !(error instanceof ServiceError)) throw error;
    return read(['--raw']);
  });
}

/** Reads `diff --raw -z`, and the `--numstat` lines that follow the records when they were asked for. */
function parseFiles(items: string[], isCounted: boolean): ChangedFile[] {
  const files: ChangedFile[] = [];
  const counts = new Map<string, [additions: string, deletions: string]>();
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index] ?? '';
    if (item.startsWith(':')) {
      const code = item.split(' ')[4]?.charAt(0) ?? '';
      const from = items[(index += 1)] ?? '';
      const path = code === 'R' ? (items[(index += 1)] ?? '') : from;
      files.push({ path, ...(code === 'R' ? { origPath: from } : {}), status: statusOf(code), additions: null, deletions: null });
      continue;
    }
    const [additions = '', deletions = '', ...rest] = item.split('\t');
    let name = rest.join('\t');
    if (name === '') name = items[(index += 2)] ?? '';
    counts.set(name, [additions, deletions]);
  }
  if (!isCounted) return files;
  // Against the disk, a file can have a record and no counts. Its content is then as in the other version,
  // such as a file staged and then put back, or one that only differs in line endings Git converts.
  return files.flatMap((file) => {
    const count = counts.get(file.path);
    if (!count) return [];
    const [additions, deletions] = count;
    return [additions === '-' ? file : { ...file, additions: Number(additions), deletions: Number(deletions) }];
  });
}

function statusOf(code: string): FileEntry['status'] {
  return code === 'M' || code === 'D' || code === 'R' || code === 'T' ? code : 'A';
}
