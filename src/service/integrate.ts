import type { IntegratePreview, IntegratePreviewRequest, IntegrateRequest, Job } from '../contract.ts';
import { commitOf } from './branches.ts';
import { emptyTree } from './diff.ts';
import { git, gitFolder, runGit, ServiceError } from './git.ts';
import { startJob } from './jobs.ts';
import { runToStop } from './operations.ts';
import { refuseOverwrite, requireHead } from './reset.ts';
import { isUnstartedRebase, quitUnstartedRebase } from './stash.ts';

type Source = { name: string; remote?: string };
const fullName = ({ name, remote }: Source) => (remote ? `refs/remotes/${remote}/${name}` : `refs/heads/${name}`);

/** What merging the branch, or rebasing onto it, would do to the current one. */
export async function previewIntegrate(root: string, { action, ...source }: IntegratePreviewRequest): Promise<IntegratePreview> {
  const oid = await commitOf(root, fullName(source));
  const count = async (...args: string[]) => Number((await git(root, ['rev-list', '--count', ...args])).toString('utf8'));
  const missing = await count(`HEAD..${oid}`);
  if (action === 'merge') return { oid, missing, commits: missing, pushed: 0, merges: 0 };
  // A rebase leaves out merges, and commits the other branch already has a copy of.
  const [commits, merges, all, unpushed] = await Promise.all([
    count('--no-merges', '--cherry-pick', '--right-only', `${oid}...HEAD`),
    count('--merges', `${oid}..HEAD`),
    count(`${oid}..HEAD`),
    count(`${oid}..HEAD`, '--not', '--remotes'),
  ]);
  return { oid, missing, commits, pushed: all - unpushed, merges };
}

export function startIntegrate(root: string, request: IntegrateRequest): Promise<Job> {
  const { jobId, action, oid } = request;
  return startJob(root, { jobId, kind: action }, async () => {
    await requireHead(root, request);
    const full = fullName(request);
    if ((await commitOf(root, full)) !== oid) throw new ServiceError('STALE', `${request.name} changed since you looked. Nothing was changed`);
    // Git writes the name into the merge message. A tag of the same name would win over the short one.
    const plain = full.replace(/^refs\/(?:heads|remotes)\//, '');
    const isPlain = (await runGit(root, ['rev-parse', '--verify', '--quiet', `${plain}^{commit}`])).stdout.toString('utf8').trim() === oid;
    const source = isPlain ? plain : full;

    if (action === 'rebase') {
      await refuseOverwrite(root, ['HEAD', oid]);
      return async (run) => {
        const outcome = await runToStop(root, run, ['rebase', '--merge', ...(request.autostash ? ['--autostash'] : []), source]);
        // A hook that fails or is cancelled here can leave the autostash outside the stash list.
        if (isUnstartedRebase(await gitFolder(root))) await quitUnstartedRebase(root);
        return outcome;
      };
    }
    const base = (await runGit(root, ['merge-base', 'HEAD', oid])).stdout.toString('utf8').trim();
    await refuseOverwrite(root, [base || (await emptyTree(root)), oid]);
    return (run) => runToStop(root, run, ['merge', '--no-edit', ...(request.noFf ? ['--no-ff'] : []), source]);
  });
}
