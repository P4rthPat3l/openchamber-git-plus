import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Job, RemoteRequest, SyncRequest, WebAnswer } from '../contract.ts';
import { spawn } from 'node:child_process';
import { resumeAutoFetch, stopAutoFetch } from './auto-fetch.ts';
import { commitOf, git, gitEnv, runGit, ServiceError } from './git.ts';
import { AUTH_FAILED, startJob, type Outcome, type Run } from './jobs.ts';
import { readOperation, refuseDuringOperation } from './operations.ts';
import { parseWorktrees, readStatus } from './state.ts';

const MAX_PREVIEW = 100;

/** Refuses a name Git could read as an option or as something other than one branch. */
export async function requireBranchName(root: string, name: string): Promise<string> {
  const { code } = await runGit(root, ['check-ref-format', `refs/heads/${name}`]);
  if (code !== 0 || name.startsWith('-') || name === 'HEAD') throw new ServiceError('BAD_REQUEST', `${name} is not a valid branch name`);
  return name;
}

async function readRemotes(root: string): Promise<string[]> {
  return (await git(root, ['remote'])).toString('utf8').split('\n').filter(Boolean);
}

export async function requireRemote(root: string, name: string): Promise<string> {
  if (!(await readRemotes(root)).includes(name)) throw new ServiceError('BAD_REQUEST', `there is no remote named ${name}`);
  return name;
}

/** Pull works on what is checked out, so that has to be the branch the user saw. */
async function requireCheckedOut(root: string, branch: string): Promise<void> {
  if ((await readStatus(root)).branch !== branch) throw new ServiceError('STALE', `${branch} is no longer checked out`);
}

export function startSync(root: string, request: SyncRequest): Promise<Job> {
  return startJob(
    root,
    { jobId: request.jobId, kind: request.action, ...(request.action === 'update' ? { branch: request.branch } : {}) },
    async () => {
      // A fetch changes no branch or file, so it may run while a merge is open.
      if (!['fetch', 'unshallow', 'delete-remote'].includes(request.action)) await refuseDuringOperation(root);
      if (request.action === 'update') return prepareUpdate(root, request);
      const args = await commandFor(root, request);
      return async (run) => {
        // Both would lock the same remote-tracking branches.
        await stopAutoFetch();
        const { isDone, stdout, output } = await run(args);
        if (!isDone) return { error: failureOf(request.action, stdout, output) };
        // Signing in worked.
        resumeAutoFetch(root);
        return request.action === 'preview' ? { result: await readReplaced(root, request.branch) } : {};
      };
    },
  );
}

type CommandRequest = Exclude<SyncRequest, { action: 'update' }>;

async function commandFor(root: string, request: CommandRequest): Promise<string[]> {
  if (request.action === 'fetch') return ['fetch', '--all'];
  if (request.action === 'unshallow') return ['fetch', '--unshallow'];
  if (request.action === 'pull' || request.action === 'pull-rebase') {
    await requireCheckedOut(root, request.branch);
    if (request.action === 'pull-rebase') return ['pull', '--rebase'];
    return ['pull', '--no-edit', ...((await hasPullSettings(root, request.branch)) ? [] : ['--no-rebase'])];
  }

  const remote = await requireRemote(root, request.remote);
  if (request.action === 'publish') return ['push', '--porcelain', '-u', remote, await localBranch(root, request.branch)];

  const target = `refs/heads/${await requireBranchName(root, request.target)}`;
  if (request.action === 'preview') {
    await localBranch(root, request.branch);
    return ['fetch', remote, target];
  }
  // Refused when the remote has moved since the user looked.
  const lease = 'remoteOid' in request ? [`--force-with-lease=${target}:${request.remoteOid}`] : [];
  if (request.action === 'delete-remote') return ['push', '--porcelain', ...lease, remote, `:${target}`];
  if (request.action === 'force') return ['push', '--porcelain', ...lease, remote, `${request.oid}:${target}`];
  if (request.target !== request.branch && !request.confirmed) {
    throw new ServiceError('NEEDS_CONFIRM', `${request.branch} would be pushed to ${remote}/${request.target}`);
  }
  return ['push', '--porcelain', remote, `${await localBranch(root, request.branch)}:${target}`];
}

async function localBranch(root: string, name: string): Promise<string> {
  return `refs/heads/${await requireBranchName(root, name)}`;
}

/** Whether the user has told Git how to pull. Without that, Git refuses to pull when both sides have commits. */
async function hasPullSettings(root: string, branch: string): Promise<boolean> {
  for (const name of ['pull.rebase', 'pull.ff', `branch.${branch}.rebase`]) {
    if ((await runGit(root, ['config', '--get', name])).code === 0) return true;
  }
  return false;
}

function failureOf(action: SyncRequest['action'], stdout: string, output: string): NonNullable<Job['error']> {
  const message = `git ${['fetch', 'unshallow', 'preview', 'update'].includes(action) ? 'fetch' : action.startsWith('pull') ? 'pull' : 'push'} failed`;
  if (AUTH_FAILED.test(output)) return { code: 'AUTH', message, output };
  // `[remote rejected]` is the server's own rule, which pulling first does not solve.
  if (/^!\t.*\t\[rejected\]/m.test(stdout)) return { code: 'REJECTED', message, output };
  return { code: 'GIT_FAILED', message, output };
}

type UpdateRequest = Extract<SyncRequest, { action: 'update' }>;
type UpstreamRef = { remote: string; remoteRef: string; trackingRef: string };

function updateError(message: string, output = ''): Outcome {
  return { error: { code: 'GIT_FAILED', message, output } };
}

async function readBranchUpstream(root: string, branch: string): Promise<UpstreamRef | null> {
  const output = (
    await git(root, [
      'for-each-ref',
      '--format=%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)',
      `refs/heads/${branch}`,
    ])
  )
    .toString('utf8')
    .replace(/\r?\n$/, '');
  const [remote = '', remoteRef = '', trackingRef = ''] = output.split('\0');
  if (!remote || remote === '.' || !remoteRef.startsWith('refs/heads/') || !trackingRef.startsWith('refs/remotes/')) return null;
  return { remote, remoteRef, trackingRef };
}

async function worktreesWithBranch(root: string, branch: string): Promise<string[]> {
  const output = (await git(root, ['worktree', 'list', '--porcelain'])).toString('utf8');
  return parseWorktrees(output)
    .filter((entry) => entry.branch === branch)
    .map(({ path }) => path);
}

async function commitOrNull(root: string, ref: string): Promise<string | null> {
  try {
    return await commitOf(root, ref);
  } catch (error) {
    if (error instanceof ServiceError && error.code === 'BAD_REQUEST') return null;
    throw error;
  }
}

async function isAncestor(root: string, older: string, newer: string): Promise<boolean> {
  const { code, stderr } = await runGit(root, ['merge-base', '--is-ancestor', older, newer]);
  if (code === 0) return true;
  if (code === 1) return false;
  throw new ServiceError('GIT_FAILED', 'git merge-base failed', stderr);
}

async function commitCount(root: string, range: string): Promise<number> {
  const { code, stdout, stderr } = await runGit(root, ['rev-list', '--count', range]);
  if (code !== 0) throw new ServiceError('GIT_FAILED', 'git rev-list failed', stderr);
  return Number(stdout.toString('utf8').trim());
}

/**
 * Fast-forwards another local branch from the remote branch the menu showed. The fetch and any write run
 * through the job's `run`, so Cancel stops them. Only local reads run outside it.
 */
async function prepareUpdate(root: string, request: UpdateRequest): Promise<(run: Run) => Promise<Outcome>> {
  const branch = await requireBranchName(root, request.branch);
  const remote = await requireRemote(root, request.remote);
  const upstream = await requireBranchName(root, request.upstream);
  if ((await readStatus(root)).branch === branch) throw new ServiceError('STALE', `${branch} is now checked out`);
  if (!(await commitOrNull(root, `refs/heads/${branch}`))) throw new ServiceError('STALE', `${branch} no longer exists`);
  const found = await readBranchUpstream(root, branch);
  if (!found || found.remote !== remote || found.remoteRef !== `refs/heads/${upstream}`) {
    throw new ServiceError('STALE', `${branch} now tracks a different branch`);
  }

  return async (run) => {
    await stopAutoFetch();
    const fetched = await run(['fetch', remote, `+${found.remoteRef}:${found.trackingRef}`]);
    if (!fetched.isDone) return { error: failureOf('update', fetched.stdout, fetched.output) };
    // Signing in worked.
    resumeAutoFetch(root);

    // A terminal or another frame can move the branch while the fetch runs.
    if ((await readStatus(root)).branch === branch) return updateError(`${branch} is now checked out`);
    const after = await readBranchUpstream(root, branch);
    if (!after || after.remote !== remote || after.remoteRef !== found.remoteRef || after.trackingRef !== found.trackingRef) {
      return updateError(`${branch} now tracks a different branch`);
    }
    const localTip = await commitOrNull(root, `refs/heads/${branch}`);
    if (!localTip) return updateError(`${branch} no longer exists`);
    const remoteTip = await commitOrNull(root, found.trackingRef);
    if (!remoteTip) return updateError(`${remote}/${upstream} no longer exists`);

    if (localTip === remoteTip) return { update: { outcome: 'up-to-date', behind: 0, ahead: 0 } };

    if (await isAncestor(root, localTip, remoteTip)) {
      const behind = await commitCount(root, `${localTip}..${remoteTip}`);
      const worktrees = await worktreesWithBranch(root, branch);
      if (worktrees.some((path) => resolve(path) === resolve(root))) return updateError(`${branch} is now checked out`);
      if (worktrees.length > 1) {
        return { update: { outcome: 'blocked', behind, ahead: 0, worktrees, blockedBy: 'multiple' } };
      }
      const [tree] = worktrees;
      if (!tree) {
        const updated = await run([
          'update-ref', '-m', `Git+ update ${branch} to ${remote}/${upstream}`, `refs/heads/${branch}`, remoteTip, localTip,
        ]);
        if (!updated.isDone) return updateError('git update-ref failed', updated.output);
        return { update: { outcome: 'updated', behind, ahead: 0 } };
      }
      if (!existsSync(tree)) return updateError(`${branch} is checked out in ${tree}, which no longer exists`);
      const treeStatus = await readStatus(tree);
      const operation = await readOperation(tree, treeStatus);
      const hasChanges =
        treeStatus.staged.length > 0 ||
        treeStatus.conflicted.length > 0 ||
        treeStatus.unstaged.some(({ status }) => status !== '?');
      if (operation || hasChanges) {
        return {
          update: {
            outcome: 'blocked',
            behind,
            ahead: 0,
            worktrees: [tree],
            blockedBy: operation ? 'operation' : 'changes',
          },
        };
      }
      const merged = await run(['-C', tree, 'merge', '--ff-only', remoteTip]);
      if (!merged.isDone) return updateError('git merge failed', merged.output);
      return { update: { outcome: 'updated', behind, ahead: 0, worktrees: [tree] } };
    }

    if (await isAncestor(root, remoteTip, localTip)) {
      const ahead = await commitCount(root, `${remoteTip}..${localTip}`);
      return { update: { outcome: 'up-to-date', behind: 0, ahead } };
    }

    const behind = await commitCount(root, `${localTip}..${remoteTip}`);
    const ahead = await commitCount(root, `${remoteTip}..${localTip}`);
    const worktrees = await worktreesWithBranch(root, branch);
    return { update: { outcome: 'diverged', behind, ahead, ...(worktrees.length > 0 ? { worktrees } : {}) } };
  };
}

/** The commits of the branch that was just fetched which a force push would drop. */
async function readReplaced(root: string, branch: string): Promise<NonNullable<Job['result']>> {
  const remoteOid = (await git(root, ['rev-parse', '--verify', 'FETCH_HEAD'])).toString('utf8').trim();
  const oid = (await git(root, ['rev-parse', '--verify', `refs/heads/${branch}`])).toString('utf8').trim();
  const [log, total] = await Promise.all([
    git(root, ['log', `--max-count=${MAX_PREVIEW}`, '--no-show-signature', '--format=%H%x00%s%x00%an%x00%ct', `${oid}..${remoteOid}`]),
    git(root, ['rev-list', '--count', `${oid}..${remoteOid}`]),
  ]);
  const commits = log.toString('utf8').split('\n').filter(Boolean).map((line) => {
    const [commit = '', subject = '', author = '', time = ''] = line.split('\0');
    return { oid: commit, subject, author, time: Number(time) };
  });
  return { oid, remoteOid, commits, total: Number(total.toString('utf8')) };
}

export async function addRemote(root: string, { name, url }: RemoteRequest): Promise<void> {
  await requireBranchName(root, name);
  if (url.startsWith('-')) throw new ServiceError('BAD_REQUEST', `${url} is not a repository address`);
  await git(root, ['remote', 'add', name, url]);
}

/** The web page of a remote, which hosts serve at the same path as the repository. */
export async function readWebUrl(root: string, remote: string): Promise<WebAnswer> {
  await requireRemote(root, remote);
  const address = (await git(root, ['remote', 'get-url', remote])).toString('utf8').trim();
  const unsupported = new ServiceError('UNSUPPORTED', `${remote} has no web page`);
  const withoutSuffix = (path: string) => path.replace(/^\/+/, '').replace(/\/$/, '').replace(/\.git$/, '');

  if (/^https?:\/\//i.test(address)) {
    const { protocol, host, pathname } = new URL(address);
    return { url: `${protocol}//${host}/${withoutSuffix(pathname)}` };
  }
  const match = /^ssh:\/\/(?:[^@/]+@)?([\w.-]+)(?::\d+)?\/(.+)$/i.exec(address) ?? /^(?:[^@/:]+@)?([\w.-]{2,}):(?!\/\/)(.+)$/.exec(address);
  const [, alias = '', path = ''] = match ?? [];
  if (!match || alias.startsWith('-')) throw unsupported;
  // GitHub, GitLab and Bitbucket take SSH over port 443 under a name of its own.
  const host = (await sshHost(alias)).replace(/^(?:alt)?ssh\./, '');
  return { url: `https://${host}/${withoutSuffix(path)}` };
}

/** The real host behind a name from the user's SSH settings. */
function sshHost(alias: string): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn('ssh', ['-G', alias], { env: gitEnv(), stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, windowsHide: true });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
    // Without `ssh` the name is all there is.
    child.on('error', () => resolve(alias));
    child.on('close', () => resolve(/^hostname (\S+)$/m.exec(output)?.[1] ?? alias));
  });
}
