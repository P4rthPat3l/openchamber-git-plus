import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Job, PickRequest, ResetPreview, ResetPreviewRequest, ResetRequest } from '../contract.ts';
import { readHead } from './commit.ts';
import { emptyTree } from './diff.ts';
import { git, gitToEnd, nulItems, runGit, ServiceError, sha1 } from './git.ts';
import { readParents } from './history.ts';
import { startJob } from './jobs.ts';
import { refuseDuringOperation } from './operations.ts';
import { readStatus } from './state.ts';

const MAX_LISTED = 200;
// Paths go on the command line here, and Windows takes 32,767 characters.
const PATHS_PER_CALL = 50;

/** `unstashable` are the ones a stash leaves on disk. */
type Loss = { files: string[]; unstashable: string[]; id: string };

/** Moving a branch acts on what is checked out, so that has to be what the user saw. */
export async function requireHead(root: string, { branch, expectedHead }: { branch: string | null; expectedHead: string }): Promise<void> {
  await refuseDuringOperation(root);
  const status = await readStatus(root);
  if (status.branch !== branch || status.oid !== expectedHead) {
    throw new ServiceError('STALE', 'the branch or its last commit changed since you looked. Nothing was changed');
  }
}

/** The uncommitted work a hard reset to `oid` destroys. */
async function readLoss(root: string, oid: string): Promise<Loss> {
  const { staged, unstaged } = await readStatus(root);
  const isUntracked = new Set(unstaged.flatMap(({ path, status }) => (status === '?' ? [path] : [])));
  // A reset leaves the commit a submodule has checked out alone.
  const changed = unstaged.filter(({ status, kind }) => status !== '?' && kind !== 'submodule');
  const added = nulItems(await git(root, [...namesOnly, '--cached', '--diff-filter=D', oid]));
  const inTheWay = await untrackedAt(root, added);
  const files = [...new Set([...staged, ...changed].map(({ path }) => path).concat(inTheWay))].sort();
  return { files, unstashable: inTheWay.filter((path) => !isUntracked.has(path)), id: sha1(Buffer.from(files.join('\0'))) };
}

/**
 * Files that Git does not track, ignored ones too, which stand where one of `paths` would be written. Git
 * overwrites them without a word.
 */
export async function untrackedAt(root: string, paths: string[]): Promise<string[]> {
  const candidates = new Set<string>();
  for (const path of paths) {
    const parts = path.split('/');
    for (let depth = 1; depth <= parts.length; depth += 1) {
      const prefix = parts.slice(0, depth).join('/');
      const info = await lstat(join(root, prefix)).catch(() => null);
      if (info?.isDirectory() && depth < parts.length) continue;
      if (info) candidates.add(prefix);
      break;
    }
  }
  if (candidates.size === 0) return [];
  const { stdout } = await runGit(root, ['config', '--type=bool', '--get', 'core.ignorecase']);
  if (stdout.toString('utf8').trim() === 'true') {
    // The file on disk can be spelled in another case, which a path given to Git would not match.
    const wanted = [...candidates].map((path) => path.toLowerCase());
    const untracked = nulItems(await git(root, ['ls-files', '--others', '-z']));
    return untracked.filter((path) => wanted.some((at) => `${path.toLowerCase()}/`.startsWith(`${at}/`)));
  }
  const all = [...candidates];
  const found: string[] = [];
  for (let from = 0; from < all.length; from += PATHS_PER_CALL) {
    found.push(...nulItems(await git(root, ['ls-files', '--others', '-z', '--', ...all.slice(from, from + PATHS_PER_CALL)])));
  }
  return found;
}

const namesOnly = ['diff', '--name-only', '--no-renames', '--no-ext-diff', '-z'];

export async function previewReset(root: string, { oid }: ResetPreviewRequest): Promise<ResetPreview> {
  const count = async (...args: string[]) => Number((await git(root, ['rev-list', '--count', `${oid}..HEAD`, ...args])).toString('utf8'));
  const [commits, unpushed, { files, id }] = await Promise.all([count(), count('--not', '--remotes'), readLoss(root, oid)]);
  return { commits, isPushed: unpushed < commits, files: files.slice(0, MAX_LISTED), total: files.length, loss: id };
}

export async function resetTo(root: string, request: ResetRequest): Promise<void> {
  await requireHead(root, request);
  if (request.action === 'undo') return undoCommit(root, request);
  const { mode, oid } = request;
  if (mode === 'hard') {
    const { files, unstashable, id } = await readLoss(root, oid);
    if (id !== request.loss) throw new ServiceError('STALE', 'the files a hard reset destroys changed since you looked. Nothing was changed');
    if (request.stash && unstashable.length > 0) {
      throw new ServiceError('WOULD_OVERWRITE', `a stash does not keep ignored files or nested repositories, and these would be overwritten: ${unstashable.join(', ')}. Move them away first`);
    }
    if (request.stash && files.length > 0) {
      await gitToEnd(root, ['stash', 'push', '--include-untracked', '-m', `Before resetting to ${oid.slice(0, 7)}`]);
    }
  }
  // Work inside a submodule is neither named nor stashed, so it is left alone, whatever the user's settings say.
  await gitToEnd(root, ['reset', '-q', `--${mode}`, '--no-recurse-submodules', oid]);
}

async function undoCommit(root: string, { branch, expectedHead }: { branch: string | null; expectedHead: string }): Promise<void> {
  if ((await readHead(root))?.isPushed) throw new ServiceError('STALE', 'this commit is on a remote. Revert it instead');
  // Read from the commit itself, because a shallow clone hides the parents it does not have.
  const [header = ''] = (await git(root, ['cat-file', 'commit', expectedHead])).toString('utf8').split('\n\n');
  const parents = header.match(/^parent /gm)?.length ?? 0;
  // Its changes could be committed again, but not the line to the merged branch.
  if (parents > 1) throw new ServiceError('UNSUPPORTED', 'a merge cannot be undone here. Reset the branch instead');
  if (parents === 1) {
    await git(root, ['reset', '-q', '--soft', `${expectedHead}~1`]);
    return;
  }
  // Without a branch this would delete HEAD itself.
  if (branch === null) throw new ServiceError('UNSUPPORTED', 'the first commit can only be undone on a branch');
  await git(root, ['update-ref', '-d', 'HEAD', expectedHead]);
}

/** Refuses a change from one commit to another that would write over files Git does not track, which it may do silently. */
export async function refuseOverwrite(root: string, sides: string[]): Promise<void> {
  await refuseUntracked(root, nulItems(await git(root, [...namesOnly, '--diff-filter=d', ...sides])));
}

export async function refuseUntracked(root: string, paths: string[]): Promise<void> {
  const inTheWay = await untrackedAt(root, paths);
  if (inTheWay.length > 0) {
    throw new ServiceError('WOULD_OVERWRITE', `these files are not in Git and would be overwritten: ${inTheWay.join(', ')}. Move them away first`);
  }
}

export function startPick(root: string, request: PickRequest): Promise<Job> {
  const { jobId, action, oid } = request;
  return startJob(root, { jobId, kind: action }, async () => {
    await requireHead(root, request);
    if (action === 'cherry-pick' && (await runGit(root, ['merge-base', '--is-ancestor', oid, 'HEAD'])).code === 0) {
      throw new ServiceError('BAD_REQUEST', 'this commit is already on the branch');
    }
    // A merge has several parents, and its changes are the ones against the first.
    const parents = await readParents(root, oid);
    const mainline = parents.length > 1 ? ['-m', '1'] : [];
    const sides = [parents[0] ?? (await emptyTree(root)), oid];
    if (action === 'revert') sides.reverse();
    await refuseOverwrite(root, sides);
    return async (run) => {
      const { isDone, output } = await run([action, ...(action === 'revert' ? ['--no-edit'] : []), ...mainline, oid]);
      return isDone ? {} : { error: { code: 'GIT_FAILED', message: `git ${action} failed`, output } };
    };
  });
}
