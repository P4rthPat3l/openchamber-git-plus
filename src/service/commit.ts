import type { CommitRequest, HeadAnswer, Job, PromptAnswer } from '../contract.ts';
import { git, runGit, ServiceError } from './git.ts';
import { startJob } from './jobs.ts';

// No more of one file fits in the host's model call.
const MAX_FILE_DIFF = 60_000;
// Of all files together, so that the answer stays under the host's 8,000,000 bytes.
const MAX_DIFFS = 2_000_000;

export async function headOid(root: string): Promise<string | null> {
  const { code, stdout } = await runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  return code === 0 ? stdout.toString('utf8').trim() : null;
}

export function startCommit(root: string, request: CommitRequest): Promise<Job> {
  const { jobId, message, amend, noVerify, expectedHead } = request;
  return startJob(root, { jobId, kind: 'commit' }, async () => {
    const before = await headOid(root);
    if (amend && before !== expectedHead) throw new ServiceError('STALE', 'the last commit changed since you chose to amend it');
    return async (run) => {
      const args = ['commit', '-F', '-', ...(amend ? ['--amend'] : []), ...(noVerify ? ['--no-verify'] : [])];
      const { isDone, output } = await run(args, message);
      const after = await headOid(root);
      // A commit cancelled in its last hook still exists.
      if (after !== null && (isDone || after !== before)) return { committed: after };
      return { error: { code: 'GIT_FAILED', message: 'nothing was committed', output } };
    };
  });
}

export async function readHead(root: string): Promise<HeadAnswer> {
  const oid = await headOid(root);
  if (oid === null) return null;
  const [message, remoteBranches] = await Promise.all([
    git(root, ['log', '-1', '--no-show-signature', '--format=%B', oid]),
    git(root, ['branch', '-r', '--contains', oid]),
  ]);
  return { oid, message: message.toString('utf8').trim(), isPushed: remoteBranches.length > 0 };
}

export async function readPrompt(root: string): Promise<PromptAnswer> {
  const patch = await git(root, [
    '-c', 'core.quotePath=false',
    'diff', '--cached', '-M', '--no-ext-diff', '--no-textconv', '--no-color', '--src-prefix=a/', '--dst-prefix=b/',
  ]);
  let room = MAX_DIFFS;
  const files = patch.toString('utf8').split(/^(?=diff --git )/m).filter(Boolean).map((whole) => {
    const name = whole.slice(0, whole.indexOf('\n')).split(' b/').at(-1) ?? '';
    const diff = whole.slice(0, Math.min(MAX_FILE_DIFF, room));
    room -= diff.length;
    return { name, size: whole.length, diff };
  });
  return { files };
}
