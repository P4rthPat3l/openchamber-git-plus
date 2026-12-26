import type { Job, NewBranchRequest, NewBranchResult } from '../contract.ts';
import { resumeAutoFetch, stopAutoFetch } from './auto-fetch.ts';
import { headOid } from './commit.ts';
import { gitToEnd, runGit, ServiceError } from './git.ts';
import { AUTH_FAILED, latestJob, startJob, type Outcome, type Run } from './jobs.ts';
import { refuseDuringOperation } from './operations.ts';
import { readStatus } from './state.ts';
import { requireBranchName, requireRemote } from './sync.ts';

async function refOid(root: string, ref: string): Promise<string | null> {
  const { code, stdout } = await runGit(root, ['rev-parse', '--verify', '--quiet', ref]);
  return code === 0 ? stdout.toString('utf8').trim() : null;
}

function errorOutput(error: unknown): string {
  if (error instanceof ServiceError) return error.output?.trim() || error.message;
  return error instanceof Error ? error.message : String(error);
}

/** Puts an empty branch back and removes it. A branch with a commit is never deleted. */
async function removeEmptyBranch(root: string, base: string, branch: string, startOid: string): Promise<string> {
  if ((await refOid(root, `refs/heads/${branch}`)) !== startOid) return '';
  if ((await readStatus(root)).branch === branch) {
    try {
      await gitToEnd(root, ['switch', '--no-overwrite-ignore', base]);
    } catch (error) {
      // A failing post-checkout hook leaves the branch switched.
      if ((await readStatus(root)).branch !== base) return errorOutput(error);
    }
  }
  if ((await readStatus(root)).branch === branch) return `could not switch back to ${base}`;
  try {
    await gitToEnd(root, ['branch', '-D', branch]);
    return '';
  } catch (error) {
    return errorOutput(error);
  }
}

async function returnToBase(root: string, base: string, branch: string): Promise<{ isReturned: boolean; returnOutput?: string }> {
  const before = await readStatus(root);
  if (before.branch === base) return { isReturned: true };
  if (before.branch !== branch) return { isReturned: false, returnOutput: `${before.branch ?? 'HEAD'} is checked out instead of ${branch}` };
  try {
    await gitToEnd(root, ['switch', '--no-overwrite-ignore', base]);
  } catch (error) {
    if ((await readStatus(root)).branch === base) return { isReturned: true };
    return { isReturned: false, returnOutput: errorOutput(error) };
  }
  return { isReturned: true };
}

function pushError(output: string): NonNullable<Job['error']> {
  return { code: AUTH_FAILED.test(output) ? 'AUTH' : 'GIT_FAILED', message: 'git push failed', output };
}

function trimUrl(url: string): string {
  return url.replace(/[.,;:)\]}]+$/, '');
}

/** A create-pull-request or create-merge-request link printed by the remote during a push. */
function pullRequestUrl(output: string): string | undefined {
  const lines = output.split(/\r?\n/).map((line) => line.replace(/^remote:\s?/, '').trim());
  for (let index = 0; index < lines.length; index += 1) {
    if (!/pull request|merge request/i.test(lines[index] ?? '')) continue;
    for (let next = index; next < Math.min(lines.length, index + 3); next += 1) {
      const match = /https?:\/\/[^\s<>"']+/.exec(lines[next] ?? '');
      if (match) return trimUrl(match[0]);
    }
  }
  for (const line of lines) {
    const match = /https?:\/\/[^\s<>"']+/.exec(line);
    if (match && /\/(?:pull\/new|merge_requests\/new|pull-requests\/new)(?:[/?#]|$)/.test(match[0])) return trimUrl(match[0]);
  }
  return undefined;
}

export function startNewBranch(root: string, request: NewBranchRequest): Promise<Job> {
  const { jobId, message, noVerify } = request;
  return startJob(root, { jobId, kind: 'new-branch', branch: request.branch }, async () => {
    const base = await requireBranchName(root, request.base);
    const branch = await requireBranchName(root, request.branch);
    const remote = await requireRemote(root, request.remote);
    await refuseDuringOperation(root);
    const status = await readStatus(root);
    if (status.branch !== base || status.oid !== request.expectedHead) {
      throw new ServiceError('STALE', `${base} is no longer checked out at the commit shown`);
    }
    if (status.conflicted.length > 0) {
      throw new ServiceError('CONFLICTED', `${status.conflicted[0]?.path ?? 'a file'} is in conflict. Resolve it first`);
    }
    if (status.staged.length === 0) throw new ServiceError('BAD_REQUEST', 'there is nothing staged to commit');
    if ((await refOid(root, `refs/heads/${branch}`)) !== null) throw new ServiceError('BAD_REQUEST', `branch ${branch} already exists`);
    const startOid = status.oid;

    return async (run: Run): Promise<Outcome> => {
      const created = await run(['switch', '--no-overwrite-ignore', '-c', branch, '--no-track']);
      if (!created.isDone) {
        const rollback = /already exists/i.test(created.output) ? '' : await removeEmptyBranch(root, base, branch, startOid);
        return {
          error: { code: 'GIT_FAILED', message: 'git switch failed', output: [created.output, rollback].filter(Boolean).join('\n') },
        };
      }

      const committed = await run(['commit', '-F', '-', ...(noVerify ? ['--no-verify'] : [])], message);
      const after = await headOid(root);
      if (after === null || after === startOid) {
        const rollback = await removeEmptyBranch(root, base, branch, startOid);
        return {
          error: { code: 'GIT_FAILED', message: 'nothing was committed', output: [committed.output, rollback].filter(Boolean).join('\n') },
        };
      }

      const isJobCancelled = () => latestJob(root)?.isCancelled === true;
      let isPushed = false;
      let isPushInterrupted = false;
      let pushFailure: NonNullable<Job['error']> | undefined;
      let url: string | undefined;

      if (!isJobCancelled()) {
        await stopAutoFetch();
        if (!isJobCancelled()) {
          const pushed = await run(['push', '--porcelain', '-u', remote, `refs/heads/${branch}`]);
          if (pushed.isDone) {
            isPushed = true;
            resumeAutoFetch(root);
            url = pullRequestUrl(pushed.output);
          } else if (isJobCancelled()) {
            isPushInterrupted = true;
          } else {
            pushFailure = pushError(pushed.output);
          }
        }
      }

      const returned = await returnToBase(root, base, branch);
      const newBranch: NewBranchResult = {
        base,
        remote,
        isPushed,
        isReturned: returned.isReturned,
        ...(isPushInterrupted ? { isPushInterrupted: true as const } : {}),
        ...(returned.returnOutput ? { returnOutput: returned.returnOutput } : {}),
        ...(url ? { pullRequestUrl: url } : {}),
      };

      let error: Job['error'];
      if (isJobCancelled() && !(isPushed && newBranch.isReturned)) {
        error = { code: 'GIT_FAILED', message: 'cancelled', output: '' };
      } else if (pushFailure) {
        error = pushFailure;
      } else if (!newBranch.isReturned) {
        error = { code: 'GIT_FAILED', message: `could not switch back to ${base}`, output: returned.returnOutput ?? '' };
      }
      return { committed: after, newBranch, ...(error ? { error } : {}) };
    };
  });
}
