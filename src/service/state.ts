import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { ConflictedEntry, FileEntry, InitRequest, ReposState, RepoState, StateAnswer, WorktreeDeleteRequest } from '../contract.ts';
import { autoFetchPause } from './auto-fetch.ts';
import { readLastEdit } from './cleanup.ts';
import { countMarkers } from './conflicts.ts';
import { branchRef, git, nulItems, runGit, ServiceError, sha1 } from './git.ts';
import { isJobAtWork, latestJob } from './jobs.ts';
import { readOperation } from './operations.ts';
import { readUndo } from './undo.ts';

const MAX_FILES = 10_000;
const MAX_COUNTED_BYTES = 1024 * 1024;
const MAX_MARKED_BYTES = 5 * 1024 * 1024;
const MAX_REPOS = 40;
const SCAN_DEPTH = 2;
// Each repository takes several Git processes.
const REPOS_AT_ONCE = 4;

async function folderPath(folder: string): Promise<string> {
  try {
    return await realpath(folder);
  } catch {
    throw new ServiceError('BAD_REQUEST', `the folder ${folder} does not exist`);
  }
}

type Root = { kind: 'root'; root: string } | Extract<StateAnswer, { kind: 'no-repo' | 'unsafe-repo' }>;

async function findRoot(folder: string): Promise<Root> {
  const { code, stdout, stderr } = await runGit(folder, ['rev-parse', '--show-toplevel']);
  if (code === 0) return { kind: 'root', root: resolve(stdout.toString('utf8').replace(/\r?\n$/, '')) };
  // Git 2.35.2 to 2.37 words it as an unsafe repository.
  if (stderr.includes('detected dubious ownership') || stderr.includes('unsafe repository (')) return { kind: 'unsafe-repo', message: stderr.trim() };
  if (stderr.includes('not a git repository') || stderr.includes('must be run in a work tree')) return { kind: 'no-repo' };
  throw new ServiceError('GIT_FAILED', `could not open the repository at ${folder}`, stderr);
}

export async function requireRoot(folder: string): Promise<string> {
  const found = await findRoot(await folderPath(folder));
  if (found.kind !== 'root') throw new ServiceError('NOT_A_REPO', `${folder} is not a usable Git repository`);
  return found.root;
}

export async function initRepository({ folder, confirmed }: InitRequest): Promise<{ ok: true }> {
  const path = await folderPath(folder);
  const found = await findRoot(path);
  if (found.kind === 'root' && found.root !== path && !confirmed) {
    throw new ServiceError('NEEDS_CONFIRM', `${path} is inside the repository at ${found.root}`, found.root);
  }
  await git(path, ['init']);
  return { ok: true };
}

export async function readState(folder: string, viewId: string): Promise<StateAnswer> {
  const version = await gitVersion();
  if (version === null) return { kind: 'no-git' };
  const [major = 0, minor = 0] = version.split('.').map(Number);
  if (major < 2 || (major === 2 && minor < 30)) return { kind: 'old-git', version };

  const path = await folderPath(folder);
  const found = await findRoot(path);
  if (found.kind === 'root') return readRepo(found.root, path, MAX_FILES, viewId);
  if (found.kind !== 'no-repo') return found;
  const roots = await findRepositories(path);
  return roots.length > 0 ? readRepos(path, roots, viewId) : found;
}

/** Repository roots up to two folders down, in name order. */
async function findRepositories(folder: string, depth = 1): Promise<string[]> {
  // A folder that cannot be listed, such as a volume owned by root, has nothing to show.
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const roots: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    // One more than is read shows that some were left out.
    if (roots.length > MAX_REPOS) break;
    if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const child = join(folder, entry.name);
    const isRoot = await lstat(join(child, '.git')).then(
      () => true,
      () => false,
    );
    if (isRoot) roots.push(child);
    else if (depth < SCAN_DEPTH) roots.push(...(await findRepositories(child, depth + 1)));
  }
  return roots;
}

async function readRepos(folder: string, found: string[], viewId: string): Promise<StateAnswer> {
  const roots = found.slice(0, MAX_REPOS);
  // The repositories share the file limit, so the answer stays small enough to deliver.
  const limit = Math.floor(MAX_FILES / roots.length);
  const repos: RepoState[] = [];
  const failed: ReposState['failed'] = [];
  for (let start = 0; start < roots.length; start += REPOS_AT_ONCE) {
    const read = roots.slice(start, start + REPOS_AT_ONCE).map((root) =>
      // One broken repository does not hide the others.
      readRepo(root, folder, limit, viewId).catch((error) => {
        if (!(error instanceof ServiceError)) throw error;
        return { root, message: error.output?.trim() || error.message };
      }),
    );
    for (const result of await Promise.all(read)) {
      if ('kind' in result) repos.push(result);
      else failed.push(result);
    }
  }
  return withRevision({ kind: 'repos', folder, repos, failed, isCapped: found.length > roots.length });
}

function withRevision<Answer extends object>(answer: Answer): Answer & { revision: string } {
  return { ...answer, revision: createHash('sha1').update(JSON.stringify(answer)).digest('hex') };
}

async function readRepo(root: string, folder: string, limit: number, viewId: string): Promise<RepoState> {
  const [status, staged, unstaged, remotes, stashes, worktrees, allRefs] = await Promise.all([
    readStatus(root),
    readNumstat(root, ['--cached']),
    // One unreadable file fails the whole command, and the list is worth more than its counts.
    readNumstat(root, []).catch((error) => {
      if (error instanceof ServiceError) return new Map<string, Counts>();
      throw error;
    }),
    git(root, ['remote']),
    git(root, ['stash', 'list']),
    readWorktrees(root),
    git(root, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', 'refs/remotes', 'refs/tags']),
  ]);
  const refs = await readRefs(root, status.branch);
  const [undo, operation] = await Promise.all([readUndo(root), readOperation(root, status)]);

  // Conflicts come first so the limit never hides one.
  const conflicted = status.conflicted.slice(0, limit);
  const shownStaged = status.staged.slice(0, limit - conflicted.length);
  const shownUnstaged = status.unstaged.slice(0, limit - conflicted.length - shownStaged.length);

  const paused = autoFetchPause(root);
  const answer: Omit<RepoState, 'revision'> = {
    kind: 'repo',
    root,
    folder,
    head: { branch: status.branch, oid: status.oid },
    defaultBranch: refs.defaultBranch,
    upstream: status.counts && refs.upstream ? { ...refs.upstream, ...status.counts } : null,
    remotes: lines(remotes),
    worktrees,
    staged: shownStaged.map((entry) => ({ ...entry, ...staged.get(entry.path) })),
    unstaged: await describeUnstaged(root, shownUnstaged, unstaged),
    conflicted: await Promise.all(conflicted.map((entry) => describeConflicted(root, entry))),
    hidden:
      status.conflicted.length + status.staged.length + status.unstaged.length -
      conflicted.length - shownStaged.length - shownUnstaged.length,
    stashCount: lines(stashes).length,
    refs: sha1(allRefs),
    operation,
    job: latestJob(root),
    undo: undo?.viewId === viewId ? { id: undo.id, path: undo.path } : null,
    // While a job runs, the last edit is not yet what it will be.
    cleanup: operation || isJobAtWork(root) ? null : await readLastEdit(root, status),
    ...(paused ? { autoFetchPause: paused } : {}),
  };
  return withRevision(answer);
}

async function gitVersion(): Promise<string | null> {
  try {
    const output = await git(process.cwd(), ['--version']);
    return /\d+\.\d+(\.\d+)?/.exec(output.toString('utf8'))?.[0] ?? '0';
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

function lines(output: Buffer): string[] {
  return output.toString('utf8').split('\n').filter(Boolean);
}

export type Status = {
  oid: string | null;
  branch: string | null;
  counts: { ahead: number; behind: number } | null;
  staged: FileEntry[];
  unstaged: FileEntry[];
  conflicted: Omit<ConflictedEntry, 'markers'>[];
};

export async function readStatus(root: string): Promise<Status> {
  const items = nulItems(
    await git(root, [
      '-c', 'status.renames=true',
      'status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all', '--find-renames',
    ]),
  );
  const status: Status = { oid: null, branch: null, counts: null, staged: [], unstaged: [], conflicted: [] };
  const entry = (path: string, code: string, fingerprint: string, isSubmodule: boolean, origPath?: string): FileEntry => ({
    path,
    ...(code === 'R' && origPath ? { origPath } : {}),
    status: code === 'M' || code === 'D' || code === 'R' || code === 'T' ? code : 'A',
    kind: isSubmodule ? 'submodule' : 'file',
    additions: null,
    deletions: null,
    fingerprint,
  });

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index] ?? '';
    const fields = item.split(' ');
    const [type, xy = '', sub = ''] = fields;
    if (type === '#') {
      const [, name, value = '', behind = ''] = fields;
      if (name === 'branch.oid' && value !== '(initial)') status.oid = value;
      if (name === 'branch.head' && value !== '(detached)') status.branch = value;
      if (name === 'branch.ab') status.counts = { ahead: Number(value), behind: -Number(behind) };
    } else if (type === '?') {
      const path = item.slice(2);
      const isNested = path.endsWith('/');
      status.unstaged.push({
        path: isNested ? path.slice(0, -1) : path,
        status: '?',
        kind: isNested ? 'nested' : 'file',
        additions: null,
        deletions: null,
        fingerprint: '',
      });
    } else if (type === 'u') {
      status.conflicted.push({ path: fields.slice(10).join(' '), code: xy, fingerprint: fields.slice(3, 10).join(':') });
    } else if (type === '1' || type === '2') {
      const [x = '.', y = '.'] = xy;
      const headOid = fields[6] ?? '';
      const indexOid = fields[7] ?? '';
      const path = fields.slice(type === '1' ? 8 : 9).join(' ');
      // A rename record is followed by the old path as its own item.
      const origPath = type === '2' ? items[(index += 1)] : undefined;
      const isSubmodule = sub.startsWith('S');
      if (x !== '.') status.staged.push(entry(path, x, `${headOid}:${indexOid}`, isSubmodule, origPath));
      if (y !== '.') status.unstaged.push(entry(path, y, indexOid, isSubmodule, origPath));
    }
  }
  return status;
}

type Counts = Pick<FileEntry, 'additions' | 'deletions'>;

async function readNumstat(root: string, cached: string[]): Promise<Map<string, Counts>> {
  const items = nulItems(
    await git(root, ['diff', ...cached, '--numstat', '-z', '-M', '--no-ext-diff', '--no-textconv']),
  );
  const counts = new Map<string, Counts>();
  for (let index = 0; index < items.length; index += 1) {
    const [additions, deletions, ...rest] = (items[index] ?? '').split('\t');
    let path = rest.join('\t');
    // A rename has an empty path here, then the old and new paths as separate items.
    if (path === '') path = items[(index += 2)] ?? '';
    counts.set(path, {
      additions: additions === '-' ? null : Number(additions),
      deletions: deletions === '-' ? null : Number(deletions),
    });
  }
  return counts;
}

// Reading every untracked file on each poll would be slow, so a count is kept until the file changes.
const untrackedCounts = new Map<string, { fingerprint: string; additions: number | null }>();

async function countLines(file: string, fingerprint: string): Promise<number | null> {
  const known = untrackedCounts.get(file);
  if (known?.fingerprint === fingerprint) return known.additions;
  const info = await lstat(file);
  let additions: number | null = null;
  if (info.isSymbolicLink()) {
    additions = 1;
  } else if (info.size <= MAX_COUNTED_BYTES) {
    const content = await readFile(file);
    if (!isBinary(content)) {
      additions = content.reduce((count, byte) => count + (byte === 10 ? 1 : 0), 0);
      if (content.length > 0 && content.at(-1) !== 10) additions += 1;
    }
  }
  untrackedCounts.set(file, { fingerprint, additions });
  return additions;
}

/** Git's own test: a NUL byte near the start. */
export function isBinary(content: Buffer): boolean {
  return content.subarray(0, 8000).includes(0);
}

export async function describeUnstaged(root: string, entries: FileEntry[], counts: Map<string, Counts>): Promise<FileEntry[]> {
  const described: FileEntry[] = [];
  for (const entry of entries) {
    const file = join(root, entry.path);
    // A deleted file, or one removed since `status` ran, has no time or size.
    const info = await lstat(file).catch(() => null);
    let stamp = info ? `${info.mtimeMs}:${info.size}` : 'gone';
    // A commit inside a submodule changes neither its folder's time nor its size.
    if (entry.kind === 'submodule' && info?.isDirectory()) {
      stamp += `:${(await runGit(file, ['rev-parse', 'HEAD'])).stdout.toString('utf8').trim()}`;
    }
    const fingerprint = entry.fingerprint ? `${entry.fingerprint}:${stamp}` : stamp;
    if (entry.status !== '?') {
      described.push({ ...entry, ...counts.get(entry.path), fingerprint });
    } else if (entry.kind === 'nested' || stamp === 'gone') {
      described.push({ ...entry, fingerprint });
    } else {
      // A file that cannot be read is still listed, without a count.
      const additions = await countLines(file, fingerprint).catch(() => null);
      described.push({ ...entry, additions, deletions: 0, fingerprint });
    }
  }
  return described;
}

const markerCounts = new Map<string, { fingerprint: string; markers: number | null }>();

export async function describeConflicted(root: string, entry: Omit<ConflictedEntry, 'markers'>): Promise<ConflictedEntry> {
  const file = join(root, entry.path);
  const info = await lstat(file).catch(() => null);
  const fingerprint = `${entry.fingerprint}:${info ? `${info.mtimeMs}:${info.size}` : 'gone'}`;
  let known = markerCounts.get(file);
  if (known?.fingerprint !== fingerprint) {
    const content = info?.isFile() && info.size <= MAX_MARKED_BYTES ? await readFile(file).catch(() => null) : null;
    known = { fingerprint, markers: content && !isBinary(content) ? await countMarkers(root, entry.path, content) : null };
    markerCounts.set(file, known);
  }
  return { ...entry, ...known };
}

type WorktreeEntry = { path: string; branch: string | null; isMain: boolean; isPrunable: boolean; isLocked: boolean };

/** Reads `git worktree list --porcelain`, including folders that no longer exist. */
export function parseWorktrees(output: string): WorktreeEntry[] {
  const worktrees: WorktreeEntry[] = [];
  let isFirst = true;
  for (const block of output.split(/\r?\n\r?\n/)) {
    if (block.trim() === '') continue;
    const isMain = isFirst;
    isFirst = false;
    const fields = new Map(
      block.split(/\r?\n/).map((line) => {
        const space = line.indexOf(' ');
        return space < 0 ? [line, ''] : [line.slice(0, space), line.slice(space + 1)];
      }),
    );
    const path = fields.get('worktree');
    if (!path || fields.has('bare')) continue;
    worktrees.push({
      path: resolve(path),
      branch: fields.get('branch')?.replace('refs/heads/', '') ?? null,
      isMain,
      isPrunable: fields.has('prunable'),
      isLocked: fields.has('locked'),
    });
  }
  return worktrees;
}

async function readWorktrees(root: string): Promise<RepoState['worktrees']> {
  const output = (await git(root, ['worktree', 'list', '--porcelain'])).toString('utf8');
  const worktrees: RepoState['worktrees'] = [];
  for (const { path, branch, isMain, isPrunable } of parseWorktrees(output)) {
    // Git 2.30 lists a deleted or broken worktree without marking it, so check its `.git`.
    if (isPrunable) continue;
    const exists = await stat(join(path, '.git')).then(
      () => true,
      () => false,
    );
    if (exists) worktrees.push({ path, branch, isMain });
  }
  return worktrees;
}

/** Removes one linked worktree and its folder. Its branch stays, and uncommitted files are lost. */
export async function deleteWorktree(root: string, { path }: WorktreeDeleteRequest): Promise<void> {
  const output = (await git(root, ['worktree', 'list', '--porcelain'])).toString('utf8');
  const worktrees = parseWorktrees(output);
  const target = resolve(path);
  const entry = worktrees.find((worktree) => resolve(worktree.path) === target);
  if (!entry) throw new ServiceError('STALE', `${path} is not a worktree of this repository`);
  if (entry.isMain) throw new ServiceError('BAD_REQUEST', 'the main worktree cannot be deleted');
  if (entry.isLocked) throw new ServiceError('UNSUPPORTED', `${entry.path} is locked. Unlock it first`);
  // On Windows a process cannot delete the folder it runs in, so use another worktree when removing this one.
  const cwd = resolve(root) === target ? (worktrees.find((worktree) => worktree.path !== target && !worktree.isPrunable)?.path ?? root) : root;
  await git(cwd, ['worktree', 'remove', '--force', entry.path]);
}

async function readRefs(root: string, branch: string | null) {
  const current = branch === null ? null : `refs/heads/${branch}`;
  const output = await git(root, [
    'for-each-ref',
    '--format=%(refname)%00%(symref)%00%(upstream:remotename)%00%(upstream:remoteref)',
    ...(current ? [current] : []),
    'refs/remotes/origin/HEAD',
    'refs/heads/main',
    'refs/heads/master',
  ]);
  const refs = new Map(
    lines(output).map((line) => {
      const [name = '', symref = '', remote = '', remoteRef = ''] = line.split('\0');
      return [name, { symref, remote, remoteRef }];
    }),
  );
  const tracked = current ? refs.get(current) : undefined;
  // A remote of "." means the upstream is another local branch, which counts as unpublished.
  const upstream =
    tracked && tracked.remote && tracked.remote !== '.'
      ? { remote: tracked.remote, branch: tracked.remoteRef.replace('refs/heads/', '') }
      : null;
  const originHead = refs.get('refs/remotes/origin/HEAD')?.symref.replace('refs/remotes/origin/', '');
  const defaultBranch =
    originHead || (refs.has('refs/heads/main') ? 'main' : refs.has('refs/heads/master') ? 'master' : null);
  return { upstream, defaultBranch };
}

/** What Git logged for a ref, the newest first, each with the commit it led to. Git drops entries after about 90 days. */
async function readMoves(root: string, ref: string) {
  const { stdout } = await runGit(root, ['log', '-g', '--no-show-signature', '--format=%H %gs', ref, '--']);
  return lines(stdout).map((line) => ({ oid: line.slice(0, line.indexOf(' ')), what: line.slice(line.indexOf(' ') + 1) }));
}

/** What `branch` was made from, as far as Git's log still says: a branch, or another name for a commit. */
async function madeFrom(root: string, branch: string): Promise<string | null> {
  const first = (await readMoves(root, `refs/heads/${branch}`)).at(-1);
  const start = /^branch: Created from (.+)$/.exec(first?.what ?? '')?.[1];
  if (start !== 'HEAD') return start ?? null;
  // Made without naming a start, so HEAD's log says what was checked out. A later visit has another commit.
  const move = (await readMoves(root, 'HEAD')).findLast(({ oid, what }) => oid === first?.oid && what.endsWith(` to ${branch}`));
  return /^checkout: moving from (\S+) to /.exec(move?.what ?? '')?.[1] ?? null;
}

/** The remote copy of a branch, else the local one. `name` can also name it in full, or with another remote. */
async function copyOf(root: string, name: string): Promise<string | null> {
  const short = name.replace(/^(refs\/heads\/|refs\/remotes\/origin\/|origin\/)/, '');
  for (const candidate of [`refs/remotes/origin/${short}`, `refs/heads/${short}`, name]) {
    const ref = await branchRef(root, candidate);
    if (ref) return ref;
  }
  return null;
}

/**
 * The branch this one was made from, or the default branch where that leaves fewer commits to this one, such as
 * after a rebase onto it. On the default branch itself, its upstream.
 */
export async function defaultBase(root: string, branch: string | null): Promise<string | null> {
  const { defaultBranch } = await readRefs(root, branch);
  if (branch !== null && branch === defaultBranch) return branchRef(root, `${branch}@{upstream}`);
  const names = [branch === null ? null : await madeFrom(root, branch), defaultBranch];
  const refs: string[] = [];
  for (const name of names) {
    const ref = name ? await copyOf(root, name) : null;
    // A checkout of a remote branch is made from its own copy there, which says nothing about where it left.
    if (ref && !refs.includes(ref) && ref.replace(/^refs\/(heads|remotes\/[^/]+)\//, '') !== branch) refs.push(ref);
  }
  if (refs.length < 2) return refs[0] ?? null;
  const count = async (ref: string) => Number((await git(root, ['rev-list', '--count', `${ref}..HEAD`])).toString('utf8'));
  const [parent = 0, other = 0] = await Promise.all(refs.map(count));
  return (other < parent ? refs[1] : refs[0]) ?? null;
}
