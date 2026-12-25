import { copyFile, lstat, mkdtemp, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ChangedFile, CompareAnswer, CompareDiffRequest, CompareFile, CompareRequest, DiffAnswer, FileEntry } from '../contract.ts';
import { commitOf } from './branches.ts';
import { FROM_INPUT, nulList } from './changes.ts';
import { compare, deliverable, isUntracked, readChangedFiles, untrackedDiff } from './diff.ts';
import { git, runGit, ServiceError } from './git.ts';
import { describeUnstaged, readRefs, readStatus } from './state.ts';

export async function readCompare(root: string, { base, filter, limit, open }: CompareRequest): Promise<CompareAnswer> {
  const status = await readStatus(root);
  if (!status.oid) return { kind: 'no-commits' };
  const ref = base ?? (await defaultBase(root, status.branch));
  if (!ref) return { kind: 'no-base' };
  const { code, stdout, stderr } = await runGit(root, ['merge-base', await commitOf(root, ref), status.oid]);
  if (code === 1) return { kind: 'unrelated', base: ref };
  if (code !== 0) throw new ServiceError('GIT_FAILED', `could not compare with ${ref}`, stderr);
  const from = stdout.toString('utf8').trim();

  const untracked = status.unstaged.filter((entry) => entry.status === '?');
  const [commits, { tracked, added }] = await Promise.all([
    git(root, ['rev-list', '--count', `${from}..${status.oid}`]),
    readTracked(root, from, untracked),
  ]);
  // Counting the lines of a new file is remembered until the file changes.
  const newFiles = await describeUnstaged(root, untracked.filter(({ path }) => !added.has(path)), new Map());
  const all: (ChangedFile | FileEntry)[] = [...tracked, ...newFiles].sort((a, b) => (a.path < b.path ? -1 : 1));

  const wanted = filter?.trim().toLowerCase() ?? '';
  const matches = all.filter(({ path, origPath }) => `${path}\n${origPath ?? ''}`.toLowerCase().includes(wanted));
  const sum = (count: (file: ChangedFile) => number | null) => all.reduce((total, file) => total + (count(file) ?? 0), 0);
  const opened = open === undefined ? undefined : all.find(({ path }) => path === open);
  return {
    ...(open === undefined ? {} : { open: { path: open, file: opened ? await describe(root, opened) : null } }),
    kind: 'compared',
    base: ref,
    from,
    commits: Number(commits.toString('utf8')),
    files: await Promise.all(matches.slice(0, limit).map((file) => describe(root, file))),
    matching: matches.length,
    total: all.length,
    additions: sum(({ additions }) => additions),
    deletions: sum(({ deletions }) => deletions),
  };
}

/** The remote copy of the default branch, else the local one. On the default branch itself, its upstream. */
async function defaultBase(root: string, branch: string | null): Promise<string | null> {
  const { defaultBranch } = await readRefs(root, branch);
  if (!defaultBranch) return null;
  const remote = `refs/remotes/origin/${defaultBranch}`;
  const candidates = branch === defaultBranch ? [`${branch}@{upstream}`] : [remote, `refs/heads/${defaultBranch}`];
  for (const candidate of candidates) {
    const { code, stdout } = await runGit(root, ['rev-parse', '--verify', '--quiet', '--symbolic-full-name', candidate]);
    if (code === 0) return stdout.toString('utf8').trim();
  }
  return null;
}

/**
 * The tracked files that differ between `from` and the disk. A file taken out of the index that is still on
 * disk would show as deleted, so such files are put back into a copy of the index. `added` names them.
 */
async function readTracked(root: string, from: string, untracked: FileEntry[]) {
  return withIndexCopy(root, async (env) => {
    // Otherwise a file that was only touched is listed as changed. Unmerged files are left as they are.
    await git(root, ['update-index', '-q', '--unmerged', '--refresh'], undefined, env);
    const files = await readChangedFiles(root, [from], env);
    const onDisk = new Set(untracked.filter(({ kind }) => kind === 'file').map(({ path }) => path));
    const added = new Set(files.filter(({ path, status }) => status === 'D' && onDisk.has(path)).map(({ path }) => path));
    if (added.size === 0) return { tracked: files, added };
    await intendToAdd(root, [...added], env);
    return { tracked: await readChangedFiles(root, [from], env), added };
  });
}

// Only the names go into the index. Adding the content would write it to the repository and run its filters.
async function intendToAdd(root: string, paths: string[], env: NodeJS.ProcessEnv): Promise<void> {
  await git(root, ['add', '--intent-to-add', ...FROM_INPUT], nulList(paths), env);
}

/** Runs with a copy of the index, so that the real one is never written. */
async function withIndexCopy<Result>(root: string, run: (env: NodeJS.ProcessEnv) => Promise<Result>): Promise<Result> {
  const index = resolve(root, (await git(root, ['rev-parse', '--git-path', 'index'])).toString('utf8').replace(/\r?\n$/, ''));
  const folder = await mkdtemp(join(tmpdir(), 'git-plus-index-'));
  try {
    const copy = join(folder, 'index');
    // A worktree made without a checkout has no index, which Git reads as an empty one.
    const info = await stat(index).catch((error) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
      throw error;
    });
    if (info) {
      await copyFile(index, copy);
      // Git compares file times with that of the index. A newer copy would hide a change made just after staging.
      await utimes(copy, info.atime, info.mtime);
    }
    return await run({ GIT_INDEX_FILE: copy });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** The fingerprint changes when the diff of the file may have. */
async function describe(root: string, file: ChangedFile | FileEntry): Promise<CompareFile> {
  if ('fingerprint' in file) return file;
  // A deleted file has no time or size.
  const info = await lstat(join(root, file.path)).catch(() => null);
  let stamp = info ? `${info.mtimeMs}:${info.size}` : 'gone';
  // A commit inside a submodule changes neither its folder's time nor its size.
  if (info?.isDirectory()) stamp += `:${(await runGit(join(root, file.path), ['rev-parse', 'HEAD'])).stdout.toString('utf8').trim()}`;
  return { ...file, kind: 'file', fingerprint: `${file.status}:${file.additions}:${file.deletions}:${stamp}` };
}

export async function readCompareDiff(root: string, request: CompareDiffRequest): Promise<DiffAnswer> {
  const { from, path, force } = request;
  if (!(await isUntracked(root, path))) return deliverable(await compare(root, [from], request, true));
  const { code } = await runGit(root, ['rev-parse', '--verify', '--quiet', `${from}:${path}`]);
  if (code !== 0) return deliverable(await untrackedDiff(join(root, path), force));
  // It was taken out of the index, and the base has it.
  return withIndexCopy(root, async (env) => {
    await intendToAdd(root, [path], env);
    return deliverable(await compare(root, [from], request, true, env));
  });
}
