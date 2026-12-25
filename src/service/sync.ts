import type { Job, RemoteRequest, SyncRequest, WebAnswer } from '../contract.ts';
import { spawn } from 'node:child_process';
import { git, gitEnv, runGit, ServiceError } from './git.ts';
import { resumeAutoFetch, stopAutoFetch } from './auto-fetch.ts';
import { AUTH_FAILED, startJob } from './jobs.ts';
import { refuseDuringOperation } from './operations.ts';
import { readStatus } from './state.ts';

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
  return startJob(root, { jobId: request.jobId, kind: request.action }, async () => {
    // A fetch changes no branch or file, so it may run while a merge is open.
    if (!['fetch', 'unshallow', 'delete-remote'].includes(request.action)) await refuseDuringOperation(root);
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
  });
}

async function commandFor(root: string, request: SyncRequest): Promise<string[]> {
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
  const message = `git ${['fetch', 'unshallow', 'preview'].includes(action) ? 'fetch' : action.startsWith('pull') ? 'pull' : 'push'} failed`;
  if (AUTH_FAILED.test(output)) return { code: 'AUTH', message, output };
  // `[remote rejected]` is the server's own rule, which pulling first does not solve.
  if (/^!\t.*\t\[rejected\]/m.test(stdout)) return { code: 'REJECTED', message, output };
  return { code: 'GIT_FAILED', message, output };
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
