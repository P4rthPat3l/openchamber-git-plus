import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConflictAnswer, ConflictBlock, ConflictLine, ConflictPart, ConflictRequest, ResolveRequest } from '../contract.ts';
import { isConflictEnd, markerOf } from '../markers.ts';
import { hash, nulList, readBlob } from './changes.ts';
import { readWorktreeFile } from './diff.ts';
import { git, gitToEnd, isOutside, nulItems, runGit, ServiceError } from './git.ts';
import { readOperation } from './operations.ts';
import { describeConflicted, readStatus, isBinary } from './state.ts';

const MAX_LINES = 5000;
const MAX_BYTES = 5 * 1024 * 1024;

type Side = 'current' | 'incoming';
type Stage = { mode: string; oid: string };
type Stages = { base?: Stage; current?: Stage; incoming?: Stage };
type Trio = { from: string; current: string; incoming: string };
/** What the stages of a file hold. */
type Blobs = { base?: Buffer; current?: Buffer; incoming?: Buffer };

async function listStages(root: string, path: string): Promise<Stages> {
  const stages: Stages = {};
  for (const item of nulItems(await git(root, ['ls-files', '-u', '-z', '--', path]))) {
    const tab = item.indexOf('\t');
    if (item.slice(tab + 1) !== path) continue;
    const [mode = '', oid = '', stage] = item.slice(0, tab).split(' ');
    stages[stage === '1' ? 'base' : stage === '2' ? 'current' : 'incoming'] = { mode, oid };
  }
  return stages;
}

async function readStages(root: string, path: string): Promise<Stages> {
  const stages = await listStages(root, path);
  if (Object.keys(stages).length === 0) throw new ServiceError('STALE', `${path} is no longer in conflict`);
  return stages;
}

async function readBlobs(root: string, { base, current, incoming }: Stages): Promise<Blobs> {
  const read = async (stage?: Stage) => (stage ? readBlob(root, stage.oid) : undefined);
  const [first, second, third] = await Promise.all([base, current, incoming].map(read));
  return { base: first, current: second, incoming: third };
}

/** The commits the operation compares: where both sides began, and the incoming one. */
async function readSources(root: string): Promise<{ base: string; incoming: string } | null> {
  const find = async (ref: string) => (await runGit(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).stdout.toString('utf8').trim();
  const merged = await find('MERGE_HEAD');
  if (merged) return { base: (await runGit(root, ['merge-base', 'HEAD', merged])).stdout.toString('utf8').trim(), incoming: merged };
  const reverted = await find('REVERT_HEAD');
  if (reverted) return { base: reverted, incoming: await find(`${reverted}~1`) };
  const picked = (await find('CHERRY_PICK_HEAD')) || (await find('REBASE_HEAD'));
  return picked ? { base: await find(`${picked}~1`), incoming: picked } : null;
}

/** The three names of a file that each side renamed in its own way. Git lists every one as its own conflict. */
async function readRename(root: string, path: string): Promise<Trio | null> {
  const sources = await readSources(root);
  if (!sources?.base || !sources.incoming) return null;
  const renames = async (to: string) => {
    const items = nulItems(await git(root, ['diff', '--name-status', '-M', '--diff-filter=R', '--no-ext-diff', '-z', sources.base, to]));
    const names = new Map<string, string>();
    for (let index = 0; index + 2 < items.length; index += 3) names.set(items[index + 1] ?? '', items[index + 2] ?? '');
    return names;
  };
  const [ours, theirs] = await Promise.all([renames('HEAD'), renames(sources.incoming)]);
  const conflicted = new Set((await readStatus(root)).conflicted.map((entry) => entry.path));
  for (const [from, current] of ours) {
    const incoming = theirs.get(from);
    if (incoming && incoming !== current && [from, current, incoming].includes(path) && conflicted.has(current) && conflicted.has(incoming)) {
      return { from, current, incoming };
    }
  }
  return null;
}

type Case =
  | { kind: 'text' | 'whole' | 'submodule'; stages: Stages }
  /** `side` has the file, and the other one deleted it or never had it. */
  | { kind: 'one-sided'; side: Side; stages: Stages; isDeleted: boolean }
  | { kind: 'gone' }
  | ({ kind: 'renamed' } & Trio);

async function readCase(root: string, path: string): Promise<Case> {
  const stages = await readStages(root, path);
  const { base, current, incoming } = stages;
  if ([base, current, incoming].some((stage) => stage?.mode === '160000')) return { kind: 'submodule', stages };
  if (current && incoming) {
    const isPlain = [current, incoming].every(({ mode }) => mode.startsWith('100'));
    const contents = await Promise.all([current, incoming].map(({ oid }) => readBlob(root, oid)));
    return { kind: isPlain && !contents.some(isBinary) ? 'text' : 'whole', stages };
  }
  // A file with a common version was deleted on one side. Any other can be part of a rename.
  const renamed = base && (current || incoming) ? null : await readRename(root, path);
  if (renamed) return { kind: 'renamed', ...renamed };
  if (!current && !incoming) return { kind: 'gone' };
  return { kind: 'one-sided', side: current ? 'current' : 'incoming', stages, isDeleted: base !== undefined };
}

export async function readConflict(root: string, { path }: ConflictRequest): Promise<ConflictAnswer> {
  const found = await readCase(root, path);
  if (found.kind === 'renamed' || found.kind === 'gone') return found;
  if (found.kind === 'submodule') return { kind: 'submodule' };
  if (found.kind === 'one-sided') return { kind: 'one-sided', side: found.side, isDeleted: found.isDeleted };
  const { base, current, incoming } = found.stages;
  if (found.kind === 'whole') {
    const size = async (stage?: Stage) => (stage ? Number((await git(root, ['cat-file', '-s', stage.oid])).toString('utf8')) : 0);
    return { kind: 'whole', current: await size(current), incoming: await size(incoming) };
  }
  const isAddedTwice = base === undefined;
  const blobs = await readBlobs(root, found.stages);
  const samples = await readSamples(root, [[base, blobs.base], [current, blobs.current], [incoming, blobs.incoming]]);
  const content = await readOnDisk(root, path);
  if (content && content.length > MAX_BYTES) return { kind: 'large', isAddedTwice };
  const marked = findConflicts(content?.toString('utf8') ?? '', samples);
  if (marked.lines.length > MAX_LINES) return { kind: 'large', isAddedTwice };
  return { kind: 'text', ...marked, version: versionOf(content), isUtf8: !content || isUtf8(content), isAddedTwice };
}

const markerLines = (text: string) => text.match(/^(<{7,}|>{7,}) .*$/gm) ?? [];

/** Whether a commit of this operation holds the blob. For some renames Git stages merged text, markers and all. */
async function isCommitted(root: string, oid: string): Promise<boolean> {
  const sources = await readSources(root);
  for (const ref of ['HEAD', sources?.incoming || 'stash@{0}']) {
    const { stdout } = await runGit(root, ['ls-tree', '-r', '-z', '--full-tree', ref]);
    if (stdout.includes(`blob ${oid}\t`)) return true;
  }
  return false;
}

/** The text of each committed version that has lines like the ones around a conflict, such as docs about them. */
async function readSamples(root: string, versions: [Stage | undefined, Buffer | undefined][]): Promise<string[]> {
  const found = await Promise.all(
    versions.map(async ([stage, blob]) => {
      const text = blob?.toString('latin1').replaceAll('\r', '') ?? '';
      return stage && markerLines(text).length > 0 && (await isCommitted(root, stage.oid)) ? [text] : [];
    }),
  );
  return found.flat();
}

/**
 * The conflicts of a file that can be settled one by one. Where a committed version already holds a line like the
 * first or last one of these conflicts, the two cannot be told apart, so there are none.
 */
function findConflicts(text: string, samples: string[]): { lines: ConflictLine[]; conflicts: ConflictBlock[] | null; hasSamples?: true } {
  const { lines, conflicts } = readMarkers(text);
  const sizes = new Set(conflicts?.map(({ start }) => markerOf(lines[start]?.text ?? '').length));
  const hasSamples = samples.some((sample) => markerLines(sample).some((line) => sizes.has(markerOf(line).length)));
  return hasSamples ? { lines, conflicts: null, hasSamples } : { lines, conflicts };
}

const versionOf = (content: Buffer | null) => (content ? createHash('sha1').update(content).digest('hex') : '');

const readOnDisk = (root: string, path: string) => readWorktreeFile(join(root, path)).catch(() => null);

/**
 * The lines of a file, which side of a conflict each belongs to, and where the conflicts are. Inside a
 * conflict only markers of its own length count, as the ones of an older merge inside it are longer.
 */
function readMarkers(text: string): { lines: ConflictLine[]; conflicts: ConflictBlock[] | null } {
  const raw = text.split('\n').map((line) => line.replace(/\r$/, ''));
  if (raw.at(-1) === '') raw.pop();
  const conflicts: ConflictBlock[] = [];
  let side: ConflictLine['side'] = null;
  let size = 0;
  let [start, middle] = [0, 0];
  let base: number | undefined;
  let isBroken = false;
  const lines = raw.map((line, index): ConflictLine => {
    const before = side;
    const marker = markerOf(line);
    if (marker.startsWith('<') && (!side || marker.length === size)) {
      isBroken ||= side !== null;
      [side, size, start, base] = ['current', marker.length, index, undefined];
    } else if (!side || marker.length !== size) {
      // A closing marker without its start.
      isBroken ||= !side && line.startsWith(`${marker} `) && marker.startsWith('>');
      return { text: line, side };
    } else if (marker.startsWith('|')) {
      // Git writes a name after it. Alone on its line it is text of the side.
      if (!line.startsWith(`${marker} `)) return { text: line, side };
      isBroken ||= side !== 'current';
      [side, base] = ['base', index];
    } else if (marker.startsWith('=')) {
      // A heading underlined with as many signs cannot be told from the separator.
      isBroken ||= side === 'incoming';
      [side, middle] = ['incoming', index];
    } else {
      if (side === 'incoming') conflicts.push({ start, base, middle, end: index });
      else isBroken = true;
      side = null;
    }
    return { text: line, side: side ?? before, isMarker: true };
  });
  return { lines, conflicts: isBroken || side ? null : conflicts };
}

/**
 * Conflicts still marked in a file. A lone marker left behind counts too. Git writes 7 characters, and more where
 * a side was renamed or an attribute says so. A marker line, and a whole conflict, that a committed side holds is that
 * side's own text. Both are checked, as docs about conflicts can use the very names that Git writes.
 */
export async function countMarkers(root: string, path: string, content: Buffer): Promise<number> {
  const text = content.toString('latin1').replaceAll('\r', '');
  const found = markerLines(text);
  if (found.length === 0) return 0;
  const { current, incoming } = await listStages(root, path);
  const sides = await Promise.all(
    [current, incoming].map(async (stage): Promise<[Stage | undefined, Buffer | undefined]> => [
      stage,
      stage && stage.mode !== '160000' ? await readBlob(root, stage.oid) : undefined,
    ]),
  );
  const committed = await readSamples(root, sides);
  const tally = (lines: string[]) => lines.reduce((counts, line) => counts.set(line, (counts.get(line) ?? 0) + 1), new Map<string, number>());
  const allowed = committed.map((side) => tally(markerLines(side)));
  const extra = [...tally(found)].map(([line, count]) => ({ line, count: Math.max(0, count - Math.max(0, ...allowed.map((side) => side.get(line) ?? 0))) }));
  const total = (start: string) => extra.reduce((sum, { line, count }) => sum + (line.startsWith(start) ? count : 0), 0);
  const lines = text.split('\n');
  const added = readMarkers(text).conflicts?.filter(({ start, end }) => !committed.some((side) => side.includes(lines.slice(start, end + 1).join('\n'))));
  return Math.max(total('<'), total('>'), added?.length ?? 0);
}

export async function resolveConflict(root: string, request: ResolveRequest): Promise<void> {
  const { path, id } = request;
  const status = await readStatus(root);
  const operation = await readOperation(root, status);
  if (operation?.id !== id) throw new ServiceError('STALE', 'another conflict took the place of the one you looked at. Nothing was changed');
  if (await isOutside(root, path)) throw new ServiceError('UNSUPPORTED', `${path} is behind a link that leads out of the repository. Nothing was changed`);
  if (request.choice === 'merged') return writeMerged(root, request);
  const { choice, overwrites } = request;
  if (overwrites !== undefined) {
    const entry = status.conflicted.find((conflicted) => conflicted.path === path);
    if (!entry || (await describeConflicted(root, entry)).fingerprint !== overwrites) {
      throw new ServiceError('STALE', `${path} changed since you were asked. Nothing was changed`);
    }
  }
  const found = await readCase(root, path);
  if (choice === 'resolved') {
    const isEmpty = found.kind === 'submodule' && !(await lstat(join(root, path, '.git')).catch(() => null));
    if (isEmpty) throw new ServiceError('UNSUPPORTED', `${path} is a submodule without its files. Run git submodule update --init there first`);
    return stageAsIs(root, path);
  }
  if (found.kind === 'submodule') throw new ServiceError('UNSUPPORTED', `${path} is a submodule. Resolve it in a terminal`);
  if (found.kind === 'gone') {
    if (overwrites === undefined) await refuseEdited(root, path);
    return remove(root, [path]);
  }
  if (found.kind === 'renamed') {
    const kept = found[choice];
    const dropped = choice === 'current' ? found.incoming : found.current;
    await refuseMarkers(root, kept);
    if (overwrites === undefined) for (const gone of [found.from, dropped]) await refuseEdited(root, gone);
    await keep(root, kept, choice);
    return remove(root, [found.from, dropped]);
  }
  if (found.kind === 'one-sided') {
    if (choice === found.side) return keep(root, path, choice);
    if (overwrites === undefined) await refuseEdited(root, path);
    return remove(root, [path]);
  }

  const { stages } = found;
  if (found.kind === 'text') {
    const { content, conflicts, blobs } = await readMarked(root, path, stages, request.version);
    // Each conflict in view is settled where it stands, so what was changed around them stays.
    if (content && conflicts?.length) {
      await writeFile(join(root, path), joinParts(content, conflicts, conflicts.map(() => choice), blobs));
      await stage(root, path);
      return;
    }
  }
  if (overwrites === undefined && (await isEdited(root, path, found.kind === 'text', stages))) throw edited(path);
  if (found.kind === 'whole' || !stages.base) {
    await gitToEnd(root, ['checkout', choice === 'current' ? '--ours' : '--theirs', '--', path]);
  } else {
    // Taking the whole file from one side would drop what merged cleanly from the other.
    const merged = await mergeFile(root, stages, [choice === 'current' ? '--ours' : '--theirs']);
    const oid = await hash(root, merged, ['--no-filters']);
    const content = await git(root, ['cat-file', '--filters', `--path=${path}`, oid]);
    const file = join(root, path);
    const info = await lstat(file).catch(() => null);
    if (info && !info.isFile()) throw new ServiceError('UNSUPPORTED', `${path} is not a plain file. Resolve it in a terminal`);
    await writeFile(file, content);
  }
  await stage(root, path);
}

const edited = (path: string) => new ServiceError('NEEDS_CONFIRM', `${path} was edited after the conflict`);

/** A plain text file in conflict as it is now. Git is read first, so that nothing waits between this and a write. */
async function readMarked(root: string, path: string, stages: Stages, version: string | undefined) {
  const blobs = await readBlobs(root, stages);
  const { base, current, incoming } = stages;
  const samples = await readSamples(root, [[base, blobs.base], [current, blobs.current], [incoming, blobs.incoming]]);
  const file = join(root, path);
  const info = await lstat(file).catch(() => null);
  const content = info?.isFile() ? await readFile(file) : null;
  if (version !== undefined && versionOf(content) !== version) {
    throw new ServiceError('STALE', `${path} changed since it was shown. Nothing was changed`);
  }
  // Markers are ASCII, so reading each byte as a character finds the same ones at the same lines.
  const { conflicts } = content ? findConflicts(content.toString('latin1'), samples) : { conflicts: null };
  return { content, conflicts, blobs };
}

/** Settles the file conflict by conflict, and stages it. Nothing is written when anything does not fit. */
async function writeMerged(root: string, { path, version, parts }: Extract<ResolveRequest, { choice: 'merged' }>): Promise<void> {
  const found = await readCase(root, path);
  const file = join(root, path);
  if (found.kind !== 'text' || !(await lstat(file).catch(() => null))?.isFile()) {
    throw new ServiceError('UNSUPPORTED', `${path} cannot be resolved conflict by conflict. Nothing was changed`);
  }
  const { content, conflicts, blobs } = await readMarked(root, path, found.stages, version);
  if (!content || content.length > MAX_BYTES) throw new ServiceError('STALE', `${path} changed since it was shown. Nothing was changed`);
  if (!conflicts) throw new ServiceError('UNSUPPORTED', `The conflict markers in ${path} do not pair up. Nothing was changed`);
  if (parts.length !== conflicts.length) {
    throw new ServiceError('BAD_REQUEST', `${path} has ${conflicts.length} conflicts, and ${parts.length} results were sent. Nothing was changed`);
  }
  const typed = parts.flatMap((part) => (typeof part === 'string' ? [] : [part.text]));
  if (typed.length > 0 && !isUtf8(content)) {
    throw new ServiceError('UNSUPPORTED', `${path} is not UTF-8, so typed text cannot go into it. Nothing was changed`);
  }
  if (typed.some((text) => text.split('\n').some(isConflictEnd))) {
    throw new ServiceError('CONFLICTED', `The typed text of ${path} has a conflict marker line. Nothing was changed`);
  }
  await writeFile(file, joinParts(content, conflicts, parts, blobs));
  await stage(root, path);
}

const BOM = Buffer.from('\uFEFF');
const hasBom = (bytes: Buffer | undefined) => bytes?.subarray(0, BOM.length).equals(BOM) === true;
const withoutBom = (bytes: Buffer) => (hasBom(bytes) ? bytes.subarray(BOM.length) : bytes);

/** The file with each conflict replaced by its part. Every other byte stays. */
function joinParts(content: Buffer, conflicts: ConflictBlock[], parts: ConflictPart[], blobs: Blobs): Buffer {
  // A side without a newline at its end gets one from Git before the next marker.
  const endsLine = (blob: Buffer | undefined) => !blob?.length || blob.at(-1) === 10;
  const isLineEndedIn = { current: endsLine(blobs.current), incoming: endsLine(blobs.incoming) };
  // A conflict on the first line has the byte order mark inside its sides, where `both` or typed text would move it.
  let startsWithBom = false;
  const lines: Buffer[] = [];
  for (let from = 0; from < content.length; ) {
    const newline = content.indexOf(10, from);
    const to = newline < 0 ? content.length : newline + 1;
    lines.push(content.subarray(from, to));
    from = to;
  }
  const crlf = lines.filter((line) => line.at(-2) === 13).length;
  const eol = crlf * 2 > lines.length ? '\r\n' : '\n';

  const output: Buffer[] = [];
  let next = 0;
  conflicts.forEach(({ start, base, middle, end }, index) => {
    const part = parts[index] ?? 'current';
    let current = lines.slice(start + 1, base ?? middle);
    let incoming = lines.slice(middle + 1, end);
    // Lines added above it by hand move a first-line conflict down, with the mark still in its sides.
    const isFirst = start === 0 || hasBom(current[0]) || hasBom(incoming[0]);
    if (isFirst) {
      const isMarked = (side: Buffer[], blob: Buffer | undefined) => (side.length ? side.some(hasBom) : hasBom(blob));
      const marks = { current: isMarked(current, blobs.current), incoming: isMarked(incoming, blobs.incoming) };
      startsWithBom = part === 'current' || part === 'incoming' ? marks[part] : marks.current || marks.incoming;
      [current, incoming] = [current.map(withoutBom), incoming.map(withoutBom)];
    }
    let chosen: Buffer;
    let isLineEnded: boolean;
    if (typeof part !== 'string') {
      const lf = part.text.replace(/\r\n/g, '\n');
      const text = isFirst ? lf.replace(/^\uFEFF/gm, '') : lf;
      chosen = Buffer.from(text && `${text}\n`.replaceAll('\n', eol));
      isLineEnded = isLineEndedIn.current || isLineEndedIn.incoming;
    } else {
      chosen = Buffer.concat([...(part === 'incoming' ? [] : current), ...(part === 'current' ? [] : incoming)]);
      const isIncomingLast = part === 'incoming' || (part === 'both' && incoming.length > 0);
      isLineEnded = isLineEndedIn[isIncomingLast ? 'incoming' : 'current'];
    }
    // At the end of the file the newline Git added before the marker goes again.
    if (!isLineEnded && end === lines.length - 1 && chosen.at(-1) === 10) chosen = chosen.subarray(0, chosen.at(-2) === 13 ? -2 : -1);
    output.push(...lines.slice(next, start), chosen);
    next = end + 1;
  });
  const joined = Buffer.concat([...output, ...lines.slice(next)]);
  return startsWithBom && !hasBom(joined) ? Buffer.concat([BOM, joined]) : joined;
}

/** The three versions as `git merge-file` joins them. The options pick a side for what is in conflict. */
async function mergeFile(root: string, stages: Stages, options: string[]): Promise<Buffer> {
  const folder = await mkdtemp(join(tmpdir(), 'git-plus-merge-'));
  try {
    for (const name of ['current', 'base', 'incoming'] as const) {
      const version = stages[name];
      await writeFile(join(folder, name), version ? await readBlob(root, version.oid) : '');
    }
    const files = ['current', 'base', 'incoming'].map((name) => join(folder, name));
    const merge = (algorithm: string[]) => runGit(root, ['merge-file', '-p', ...algorithm, ...options, ...files]);
    // Git's merge compares with the user's algorithm, else histogram. Git before 2.44 does not know the option.
    const configured = (await runGit(root, ['config', 'diff.algorithm'])).stdout.toString('utf8').trim().toLowerCase();
    const algorithm = configured === 'default' ? 'myers' : configured || 'histogram';
    let result = await merge([`--diff-algorithm=${algorithm}`]);
    if (result.code === 129) result = await merge([]);
    const { code, stdout, stderr } = result;
    // It exits with the number of conflicts, at most 127.
    if (code > 127) throw new ServiceError('GIT_FAILED', 'git merge-file failed', stderr);
    return stdout;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Whether the file on disk is no longer what the operation left there. */
async function isEdited(root: string, path: string, isText: boolean, stages: Stages): Promise<boolean> {
  const content = await readOnDisk(root, path);
  if (!content) return true;
  const isLink = stages.current?.mode === '120000';
  const cleaned = await readBlob(root, await hash(root, content, isLink ? ['--no-filters'] : ['--path', path]));
  if (!isText) return stages.current === undefined || !cleaned.equals(await readBlob(root, stages.current.oid));
  // The markers differ in length and in the names after them, as those come from the operation.
  const plain = (text: Buffer) => text.toString('latin1').replace(/^([<|=>])\1{6,}( .*)?$/gm, '$1');
  return plain(cleaned) !== plain(await mergeFile(root, stages, []));
}

/** A file about to be deleted, with content that no commit has. */
async function refuseEdited(root: string, path: string): Promise<void> {
  const content = await readOnDisk(root, path);
  if (!content) return;
  const { current, incoming } = await readStages(root, path);
  const version = current ?? incoming;
  const options = version?.mode === '120000' ? ['--no-filters'] : ['--path', path];
  if ((await hash(root, content, options)) !== version?.oid) throw edited(path);
}

async function keep(root: string, path: string, side: Side): Promise<void> {
  if (!(await readOnDisk(root, path))) await gitToEnd(root, ['checkout', side === 'current' ? '--ours' : '--theirs', '--', path]);
  await stageAsIs(root, path);
}

async function stageAsIs(root: string, path: string): Promise<void> {
  await refuseMarkers(root, path);
  await stage(root, path);
}

async function refuseMarkers(root: string, path: string): Promise<void> {
  const content = await readOnDisk(root, path);
  if (content && (await countMarkers(root, path, content)) > 0) throw new ServiceError('CONFLICTED', `${path} still has conflict markers`);
}

const stage = (root: string, path: string) => gitToEnd(root, ['update-index', '--add', '--remove', '--replace', '-z', '--stdin'], nulList([path]));

async function remove(root: string, paths: string[]): Promise<void> {
  await gitToEnd(root, ['rm', '-f', '-q', '--', ...paths]);
}
