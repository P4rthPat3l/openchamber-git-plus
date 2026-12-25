import type { Job, StateAnswer, SyncRequest } from '../contract.ts';
import type { Actions } from './actions.ts';
import type { Repo } from './changes/rows.ts';
import { commitList, output, signInHelp } from './details.tsx';
import { post, type Host } from './service.ts';

type Without<Request> = Request extends unknown ? Omit<Request, 'repo' | 'jobId'> : never;
export type SyncAction = Without<SyncRequest>;
export type PushAction = Extract<SyncAction, { action: 'push' | 'publish' }>;

export type Sync = ReturnType<typeof syncCommands>;

/** The words for a job that is running, and for one that failed. */
export const JOB_LABELS: Record<Job['kind'], string> = {
  commit: 'Committing…',
  fetch: 'Fetching…',
  unshallow: 'Fetching the full history…',
  pull: 'Pulling…',
  'pull-rebase': 'Pulling…',
  push: 'Pushing…',
  publish: 'Publishing…',
  preview: 'Checking the remote…',
  force: 'Force pushing…',
  'delete-remote': 'Deleting the remote branch…',
  abort: 'Aborting…',
  skip: 'Skipping…',
  continue: 'Continuing…',
  merge: 'Merging…',
  rebase: 'Rebasing…',
  cleanup: 'Editing commits…',
  'cherry-pick': 'Cherry-picking…',
  revert: 'Reverting…',
};
const VERBS: Record<SyncAction['action'], string> = {
  fetch: 'fetch',
  unshallow: 'fetch the full history',
  pull: 'pull',
  'pull-rebase': 'pull',
  push: 'push',
  publish: 'publish',
  preview: 'check the remote',
  force: 'force push',
  'delete-remote': 'delete the remote branch',
};

/** Whether what was to follow the job may run. A cancelled job can still have got its work done. */
const isFinished = (job: Job) => job.status === 'done' && !job.isCancelled;

/** A path as the user's shell takes it. A Windows shell has no single quotes. */
function quote(path: string): string {
  if (/^[\w./:\\-]+$/.test(path)) return path;
  return /^([a-z]:|\\\\)/i.test(path) ? `"${path}"` : `'${path.replaceAll("'", "'\\''")}'`;
}

export function syncCommands(host: Host, viewId: string, actions: Actions, isMulti: boolean) {
  // With one repository its name only makes a title longer.
  const named = (repo: Repo, word: string) => (isMulti ? ` ${word} ${repo.name}` : '');

  const addRemote = (repo: Repo, then: (remote: string) => void) =>
    actions.ask({
      testId: 'remote-dialog',
      title: `Add a remote${named(repo, 'to')}`,
      body: 'This repository has no remote to publish to.',
      fields: [
        { id: 'name', label: 'Name', value: 'origin' },
        { id: 'url', label: 'Repository address', value: '' },
      ],
      confirmLabel: 'Add remote',
      onConfirm: ({ name = '', url = '' }) => {
        void (async () => {
          const failed = await actions.write('add the remote', () => post(host, '/remote', { repo: repo.state.root, name: name.trim(), url }));
          if (!failed) then(name.trim());
        })();
      },
    });

  /** Where a push of the current branch goes. It asks when the repository does not settle that. */
  const destination = (repo: Repo, then: (action: PushAction) => void) => {
    const { upstream, remotes } = repo.state;
    const { branch } = repo.state.head;
    if (branch === null) return;
    const publish = (remote: string) => then({ action: 'publish', branch, remote });
    if (upstream) {
      const push = { action: 'push', branch, remote: upstream.remote, target: upstream.branch } as const;
      if (upstream.branch === branch) return then(push);
      return actions.ask({
        testId: 'other-name-dialog',
        title: `Where should ${isMulti ? repo.name : 'this branch'} push?`,
        body: `${branch} tracks ${upstream.remote}/${upstream.branch}.`,
        confirmLabel: `Push to ${upstream.branch}`,
        onConfirm: () => then({ ...push, confirmed: true }),
        other: { label: `Publish as ${branch}`, onPick: () => publish(upstream.remote) },
      });
    }
    const [first, second] = remotes;
    if (first === undefined) return addRemote(repo, publish);
    if (second === undefined) return publish(first);
    actions.ask({
      testId: 'publish-dialog',
      title: `Publish ${branch}${named(repo, 'of')}`,
      body: 'Choose where to publish the branch.',
      fields: [{ id: 'remote', label: 'Remote', value: first, options: remotes }],
      confirmLabel: 'Publish',
      onConfirm: ({ remote = first }) => publish(remote),
    });
  };

  /** A pull that stopped part way shows in the banner, and needs no message of its own. */
  const isStopped = async (root: string) => {
    const state = await post<StateAnswer>(host, '/state', { repo: root, viewId });
    return state.kind === 'repo' && state.operation !== null;
  };

  const showFailure = (repo: Repo, action: SyncAction, error: NonNullable<Job['error']>, lookAgain?: () => void) => {
    const { root } = repo.state;
    const title = `Could not ${VERBS[action.action]}${named(repo, action.action === 'unshallow' ? 'of' : 'in')}`;
    if (error.code === 'AUTH') {
      const command = `git -C ${quote(root)} ${action.action === 'unshallow' ? 'fetch --unshallow' : action.action === 'preview' || action.action === 'fetch' ? 'fetch' : action.action.startsWith('pull') ? 'pull' : 'push'}`;
      return actions.ask({
        testId: 'auth-dialog',
        title,
        body: 'Signing in to the remote failed. Run this in a terminal, which can ask for your password.',
        details: signInHelp(command, error.output),
        confirmLabel: 'Copy command',
        onConfirm: () => void actions.copy(command),
      });
    }
    if (error.code === 'REJECTED' && action.action === 'force') {
      return actions.ask({
        testId: 'moved-dialog',
        title: 'The remote branch moved',
        body: 'Someone pushed to it after you looked. Nothing was replaced.',
        confirmLabel: 'Look again',
        onConfirm: () => lookAgain?.(),
      });
    }
    if (error.code === 'REJECTED' && action.action === 'push') {
      return actions.ask({
        testId: 'rejected-dialog',
        title: `Push rejected${named(repo, 'in')}`,
        body: `${action.remote}/${action.target} has commits that you do not have. Nothing was pushed.`,
        details: output(error.output),
        confirmLabel: 'Pull and push',
        onConfirm: () => pullAndPush(repo, action),
        other: { label: 'Force push…', onPick: () => forcePush(repo, action) },
      });
    }
    actions.ask({
      testId: 'sync-error-dialog',
      title,
      body: error.message,
      details: output(error.output),
      confirmLabel: 'Copy output',
      // The host refuses more than 32,000 characters.
      onConfirm: () => void actions.copy(`${error.message}\n${error.output}`.slice(-32_000)),
    });
  };

  /** One job, with its failure shown. Call it inside `actions.write`. */
  const attempt = async (repo: Repo, action: SyncAction, lookAgain?: () => void): Promise<Job> => {
    const { root } = repo.state;
    const job = await actions.runJob('/sync', action.action, { repo: root, ...action });
    if (job.status === 'failed' && job.error) {
      const isPull = action.action === 'pull' || action.action === 'pull-rebase';
      if (!(isPull && (await isStopped(root)))) showFailure(repo, action, job.error, lookAgain);
    }
    return job;
  };

  const run = (repo: Repo, action: SyncAction) => actions.write(VERBS[action.action], () => attempt(repo, action));

  const push = (repo: Repo) => destination(repo, (action) => void run(repo, action));

  const pull = (repo: Repo, action: 'pull' | 'pull-rebase') => actions.guard(`Pull${named(repo, 'into') || ' now'}?`, () => {
      const { branch } = repo.state.head;
      if (branch !== null) void run(repo, { action, branch });
    });

  const pullAndPush = (repo: Repo, action: PushAction) =>
    actions.guard(`Pull${named(repo, 'into') || ' now'}?`, () => {
      void actions.write('pull and push', async () => {
        if (isFinished(await attempt(repo, { action: 'pull', branch: action.branch }))) await attempt(repo, action);
      });
    });

  /** Lists what would be lost before anything is replaced. */
  const forcePush = (repo: Repo, push: Extract<PushAction, { action: 'push' }>) => {
    const { branch, remote, target } = push;
    void actions.write('check the remote', async () => {
      const job = await attempt(repo, { action: 'preview', branch, remote, target });
      if (!isFinished(job) || !job.result) return;
      const { oid, remoteOid, commits, total } = job.result;
      actions.ask({
        testId: 'force-dialog',
        title: `Force push${isMulti ? ` ${repo.name}` : ''}?`,
        body:
          total === 0
            ? `No commits of ${remote}/${target} would be lost.`
            : `This removes ${total.toLocaleString('en-US')} ${total === 1 ? 'commit' : 'commits'} from ${remote}/${target}.`,
        details: commitList(commits, total),
        confirmLabel: 'Force push',
        isDestructive: true,
        onConfirm: () =>
          void actions.write('force push', () => attempt(repo, { action: 'force', oid, remote, target, remoteOid }, () => forcePush(repo, push))),
      });
    });
  };

  const pushTo = (repo: Repo) => {
    const { head, upstream, remotes } = repo.state;
    const [first] = remotes;
    const { branch } = head;
    if (first === undefined || branch === null) return push(repo);
    actions.ask({
      testId: 'push-to-dialog',
      title: `Push ${branch}${named(repo, 'of')} to…`,
      body: remotes.length > 1 ? undefined : `The branch goes to ${first}.`,
      fields: [
        ...(remotes.length > 1 ? [{ id: 'remote', label: 'Remote', value: upstream?.remote ?? first, options: remotes }] : []),
        { id: 'target', label: 'Branch', value: upstream?.branch ?? branch },
      ],
      confirmLabel: 'Push',
      // Both were just chosen here, so another name needs no second question.
      onConfirm: ({ remote = first, target = '' }) => void run(repo, { action: 'push', branch, remote, target: target.trim(), confirmed: true }),
    });
  };

  return { destination, attempt, run, push, pull, pushTo };
}
