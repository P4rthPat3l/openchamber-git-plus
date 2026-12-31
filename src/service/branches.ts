import type { Branch, BranchesAnswer, BranchRequest } from '../contract.ts';
import { branchRef, commitOf, git, gitToEnd, runGit, ServiceError } from './git.ts';
import { refuseDuringOperation } from './operations.ts';
import { bringBack } from './stash.ts';
import { readStatus } from './state.ts';
import { requireBranchName, requireRemote } from './sync.ts';

export async function readBranches(root: string): Promise<BranchesAnswer> {
  const [heads, remotes, names] = await Promise.all([
    git(root, [
      'for-each-ref', '--sort=-committerdate',
      '--format=%(refname:lstrip=2)%00%(objectname)%00%(committerdate:unix)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)%00%(upstream:track)%00%(worktreepath)', 'refs/heads',
    ]),
    // `origin/HEAD` only points at another branch.
    git(root, [
      'for-each-ref', '--sort=-committerdate',
      '--format=%(refname:lstrip=2)%00%(objectname)%00%(committerdate:unix)%00%(symref)', 'refs/remotes',
    ]),
    git(root, ['remote']),
  ]);
  const lines = (output: Buffer) => output.toString('utf8').split('\n').filter(Boolean);
  // A remote's name can hold a slash, so the longest one that fits is its remote.
  const known = lines(names).sort((a, b) => b.length - a.length);
  return {
    local: lines(heads).map((line): Branch => {
      const [name = '', oid = '', time = '', remote = '', remoteRef = '', trackingRef = '', track = '', worktree] =
        line.split('\0');
      const upstream =
        remote && remote !== '.' && remoteRef.startsWith('refs/heads/') && trackingRef.startsWith('refs/remotes/')
          ? {
              remote,
              branch: remoteRef.slice('refs/heads/'.length),
              ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0),
              behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
            }
          : undefined;
      return { name, oid, time: Number(time), ...(upstream ? { upstream } : {}), worktree: worktree || undefined };
    }),
    remote: lines(remotes).flatMap((line): Branch[] => {
      const [full = '', oid = '', time = '', symref] = line.split('\0');
      const remote = known.find((candidate) => full.startsWith(`${candidate}/`));
      return symref || !remote ? [] : [{ name: full.slice(remote.length + 1), oid, time: Number(time), remote }];
    }),
  };
}

export async function changeBranch(root: string, request: BranchRequest): Promise<void> {
  if (request.action === 'detach') {
    await refuseDuringOperation(root);
    const args = ['--detach', request.oid];
    if (request.stash) await stashAndSwitch(root, request.oid.slice(0, 7), args);
    else await switchTo(root, args);
    return;
  }
  const name = await requireBranchName(root, request.name);
  if (request.action === 'rename') {
    await git(root, ['branch', '-m', name, await requireBranchName(root, request.to)]);
  } else if (request.action === 'delete') {
    await deleteBranch(root, name, request.confirmed ?? false);
  } else {
    await refuseDuringOperation(root);
    if (request.action === 'create') {
      // Git logs the start as it is given, and the base of the new branch is read from that. So a branch goes by name.
      const from = request.from ? [(await branchRef(root, request.from)) ?? (await commitOf(root, request.from))] : [];
      // Never tracks the branch it was made from, or a plain push would go there.
      await switchTo(root, ['-c', name, '--no-track', ...from]);
      return;
    }
    const args = request.remote
      ? ['-c', name, '--track', `refs/remotes/${await requireRemote(root, request.remote)}/${name}`]
      : ['--no-guess', name];
    if (request.stash) await stashAndSwitch(root, name, args);
    else await switchTo(root, args);
  }
}

async function stashAndSwitch(root: string, name: string, args: string[]): Promise<void> {
  const newest = async () => (await runGit(root, ['rev-parse', '--verify', '--quiet', 'refs/stash'])).stdout.toString('utf8').trim();
  const before = await newest();
  await gitToEnd(root, ['stash', 'push', '--include-untracked', '-m', `Before switching to ${name}`]);
  const stashed = await newest();
  try {
    await switchTo(root, args);
  } catch (error) {
    // With nothing to stash, popping would take an older stash.
    if (stashed === before) throw error;
    // The branch may be checked out in another worktree. The user's changes go back to where they were.
    if ((await bringBack(root, stashed)) !== 'all') throw new ServiceError('GIT_FAILED', `could not switch to ${name}. Your changes are in the stash list`);
    throw error;
  }
}

async function switchTo(root: string, args: string[]): Promise<void> {
  try {
    // Git would replace ignored files, such as a local .env, without a word.
    await gitToEnd(root, ['switch', '--no-overwrite-ignore', ...args]);
  } catch (error) {
    if (error instanceof ServiceError && error.output?.includes('would be overwritten by checkout')) {
      const files = error.output.split('\n').filter((line) => line.startsWith('\t')).map((line) => line.trim());
      // Everything else in the way is a change, and shows in the status.
      const { staged, unstaged } = await readStatus(root);
      const changed = new Set([...staged, ...unstaged].map(({ path }) => path));
      const ignored = files.filter((file) => !changed.has(file));
      if (ignored.length > 0) {
        // Neither a stash nor a commit takes these out of the way.
        throw new ServiceError('GIT_FAILED', `Git ignores these files and would replace them: ${ignored.join(', ')}. Move them away first`);
      }
      throw new ServiceError('WOULD_OVERWRITE', 'uncommitted changes are in the way', files.join('\n'));
    }
    throw error;
  }
}

async function deleteBranch(root: string, name: string, isConfirmed: boolean): Promise<void> {
  if (!isConfirmed) {
    const ref = `refs/heads/${name}`;
    // `git branch -d` compares with the upstream alone. What matters is whether any other branch or tag has the commits.
    const output = await git(root, ['rev-list', '--count', ref, '--not', `--exclude=${ref}`, '--all']);
    const count = Number(output.toString('utf8'));
    if (count > 0) throw new ServiceError('NOT_MERGED', `${name} has commits that exist nowhere else`, String(count));
  }
  await git(root, ['branch', '-D', name]);
}
