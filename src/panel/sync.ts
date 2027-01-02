import type { Job, StateAnswer, SyncRequest } from '../contract.ts';
import type { Actions } from './actions.ts';
import type { Repo } from './changes/rows.ts';
import { commitList, output, signInHelp } from './details.tsx';
import { t, type PanelKey } from './i18n.ts';
import { post, type Host } from './service.ts';

type Without<Request> = Request extends unknown ? Omit<Request, 'repo' | 'jobId'> : never;
export type SyncAction = Without<SyncRequest>;
export type PushAction = Extract<SyncAction, { action: 'push' | 'publish' }>;

export type Sync = ReturnType<typeof syncCommands>;

/** The words for a job that is running, and for one that failed. */
export const JOB_LABELS: Record<Job['kind'], PanelKey> = {
  commit: 'jobs.commit',
  'new-branch': 'jobs.newBranch',
  fetch: 'jobs.fetch',
  unshallow: 'jobs.unshallow',
  pull: 'jobs.pull',
  'pull-rebase': 'jobs.pull',
  update: 'jobs.update',
  push: 'jobs.push',
  publish: 'jobs.publish',
  preview: 'jobs.preview',
  force: 'jobs.force',
  'delete-remote': 'jobs.deleteRemote',
  abort: 'jobs.abort',
  skip: 'jobs.skip',
  continue: 'jobs.continue',
  merge: 'jobs.merge',
  rebase: 'jobs.rebase',
  cleanup: 'jobs.cleanup',
  'cherry-pick': 'jobs.cherryPick',
  revert: 'jobs.revert',
};

const VERBS: Record<SyncAction['action'], PanelKey> = {
  fetch: 'sync.action.fetch',
  unshallow: 'sync.action.unshallow',
  pull: 'sync.action.pull',
  'pull-rebase': 'sync.action.pull',
  update: 'sync.action.update',
  push: 'sync.action.push',
  publish: 'sync.action.publish',
  preview: 'sync.action.preview',
  force: 'sync.action.force',
  'delete-remote': 'sync.action.deleteRemote',
};

/** Whether what was to follow the job may run. A cancelled job can still have got its work done. */
const isFinished = (job: Job) => job.status === 'done' && !job.isCancelled;

/** A path as the user's shell takes it. A Windows shell has no single quotes. */
export function quote(path: string): string {
  if (/^[\w./:\\-]+$/.test(path)) return path;
  return /^([a-z]:|\\\\)/i.test(path) ? `"${path}"` : `'${path.replaceAll("'", "'\\''")}'`;
}

export function syncCommands(host: Host, viewId: string, actions: Actions, isMulti: boolean) {
  const repoName = (repo: Repo) => (isMulti ? repo.name : undefined);
  const addRemote = (repo: Repo, then: (remote: string) => void) =>
    actions.ask({
      testId: 'remote-dialog',
      title: isMulti ? t('sync.addRemoteTitleRepo', { name: repo.name }) : t('sync.addRemoteTitle'),
      body: t('sync.addRemoteBody'),
      fields: [
        { id: 'name', label: t('common.name'), value: 'origin' },
        { id: 'url', label: t('sync.repositoryAddress'), value: '' },
      ],
      confirmLabel: t('sync.addRemoteConfirm'),
      onConfirm: ({ name = '', url = '' }) => {
        void (async () => {
          const failed = await actions.write(t('sync.action.addRemote'), () => post(host, '/remote', { repo: repo.state.root, name: name.trim(), url }));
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
        title: isMulti ? t('sync.pushWhereRepo', { name: repo.name }) : t('sync.pushWhere'),
        body: t('sync.tracks', { branch, remote: upstream.remote, upstream: upstream.branch }),
        confirmLabel: t('sync.pushToBranch', { branch: upstream.branch }),
        onConfirm: () => then({ ...push, confirmed: true }),
        other: { label: t('sync.publishAs', { branch }), onPick: () => publish(upstream.remote) },
      });
    }
    const [first, second] = remotes;
    if (first === undefined) return addRemote(repo, publish);
    if (second === undefined) return publish(first);
    actions.ask({
      testId: 'publish-dialog',
      title: isMulti ? t('sync.publishTitleRepo', { branch, name: repo.name }) : t('sync.publishTitle', { branch }),
      body: t('sync.publishBody'),
      fields: [{ id: 'remote', label: t('common.remote'), value: first, options: remotes }],
      confirmLabel: t('header.publish'),
      onConfirm: ({ remote = first }) => publish(remote),
    });
  };

  /** A pull that stopped part way shows in the banner, and needs no message of its own. */
  const isStopped = async (root: string) => {
    const state = await post<StateAnswer>(host, '/state', { repo: root, viewId });
    return state.kind === 'repo' && state.operation !== null;
  };

  const runForce = (repo: Repo, push: Extract<PushAction, { action: 'push' }>, result: NonNullable<Job['result']>, lookAgain?: () => void) =>
    void actions.write(t('sync.action.forcePush'), () =>
      attempt(repo, { action: 'force', oid: result.oid, remote: push.remote, target: push.target, remoteOid: result.remoteOid }, lookAgain),
    );

  const showFailure = async (repo: Repo, action: SyncAction, error: NonNullable<Job['error']>, lookAgain?: () => void): Promise<void> => {
    const { root } = repo.state;
    const name = repoName(repo);
    const title = name ? t('sync.couldNotRepo', { action: t(VERBS[action.action]), name }) : t('sync.couldNot', { action: t(VERBS[action.action]) });
    if (error.code === 'AUTH') {
      const command = `git -C ${quote(root)} ${
        action.action === 'unshallow'
          ? 'fetch --unshallow'
          : action.action === 'update'
            ? `fetch ${action.remote} ${action.upstream}`
            : action.action === 'preview' || action.action === 'fetch'
              ? 'fetch'
              : action.action.startsWith('pull')
                ? 'pull'
                : 'push'
      }`;
      actions.ask({
        testId: 'auth-dialog',
        title,
        body: t('sync.authBody'),
        details: signInHelp(command, error.output),
        confirmLabel: t('sync.copyCommand'),
        onConfirm: () => void actions.copy(command),
      });
      return;
    }
    if (error.code === 'REJECTED' && action.action === 'force') {
      actions.ask({
        testId: 'moved-dialog',
        title: t('sync.movedTitle'),
        body: t('sync.movedBody'),
        confirmLabel: t('sync.lookAgain'),
        onConfirm: () => lookAgain?.(),
      });
      return;
    }
    if (error.code === 'REJECTED' && action.action === 'push') {
      const { branch, remote, target } = action;
      const push = { action: 'push', branch, remote, target } as const;
      // Read what a force push would replace now, so choosing Force push needs no second confirmation.
      const preview = await attempt(repo, { action: 'preview', branch, remote, target });
      if (preview.status === 'failed') return;
      const replaced = isFinished(preview) ? preview.result : undefined;
      const rejectedBody = t('sync.rejectedBody', { remote: `${remote}/${target}` });
      const forceBody = replaced
        ? replaced.total === 0
          ? t('sync.forceNone', { remote, target })
          : t('sync.forceMany', { count: replaced.total, remote, target })
        : '';
      actions.ask({
        testId: 'rejected-dialog',
        title: name ? t('sync.rejectedTitleRepo', { name }) : t('sync.rejectedTitle'),
        body: forceBody ? `${rejectedBody} ${forceBody}` : rejectedBody,
        details: replaced ? commitList(replaced.commits, replaced.total) : output(error.output),
        confirmLabel: t('sync.pullAndPush'),
        onConfirm: () => pullAndPush(repo, action),
        other: {
          label: t('sync.forcePush'),
          onPick: () => (replaced ? runForce(repo, push, replaced, () => forcePushTo(repo, push)) : forcePushTo(repo, push)),
        },
      });
      return;
    }
    actions.ask({
      testId: 'sync-error-dialog',
      title,
      body: error.message,
      details: output(error.output),
      confirmLabel: t('commit.copyOutput'),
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
      if (!(isPull && (await isStopped(root)))) await showFailure(repo, action, job.error, lookAgain);
    }
    return job;
  };

  const run = (repo: Repo, action: SyncAction) => actions.write(t(VERBS[action.action]), () => attempt(repo, action));

  const push = (repo: Repo) => destination(repo, (action) => void run(repo, action));

  const pull = (repo: Repo, action: 'pull' | 'pull-rebase') =>
    actions.guard(isMulti ? t('sync.pullGuardRepo', { name: repo.name }) : t('sync.pullGuard'), () => {
      const { branch } = repo.state.head;
      if (branch !== null) void run(repo, { action, branch });
    });

  const pullAndPush = (repo: Repo, action: PushAction) =>
    actions.guard(isMulti ? t('sync.pullGuardRepo', { name: repo.name }) : t('sync.pullGuard'), () => {
      void actions.write(t('sync.action.pullAndPush'), async () => {
        if (isFinished(await attempt(repo, { action: 'pull', branch: action.branch }))) await attempt(repo, action);
      });
    });

  /** Lists what would be lost before anything is replaced. */
  const forcePushTo = (repo: Repo, push: Extract<PushAction, { action: 'push' }>) => {
    const { branch, remote, target } = push;
    void actions.write(t('sync.action.checkRemote'), async () => {
      const job = await attempt(repo, { action: 'preview', branch, remote, target });
      const result = job.result;
      if (!isFinished(job) || !result) return;
      const { commits, total } = result;
      actions.ask({
        testId: 'force-dialog',
        title: isMulti ? t('sync.forcePushTitleRepo', { name: repo.name }) : t('sync.forcePushTitle'),
        body: total === 0 ? t('sync.forceNone', { remote, target }) : t('sync.forceMany', { count: total, remote, target }),
        details: commitList(commits, total),
        confirmLabel: t('sync.forcePush'),
        isDestructive: true,
        onConfirm: () => runForce(repo, push, result, () => forcePushTo(repo, push)),
      });
    });
  };

  /** Force pushes the current branch to its configured upstream. */
  const forcePush = (repo: Repo) => {
    const { head, upstream } = repo.state;
    if (!head.branch || !upstream) return;
    forcePushTo(repo, { action: 'push', branch: head.branch, remote: upstream.remote, target: upstream.branch });
  };

  const pushTo = (repo: Repo) => {
    const { head, upstream, remotes } = repo.state;
    const [first] = remotes;
    const { branch } = head;
    if (first === undefined || branch === null) return push(repo);
    actions.ask({
      testId: 'push-to-dialog',
      title: isMulti ? t('sync.pushToTitleRepo', { branch, name: repo.name }) : t('sync.pushToTitle', { branch }),
      body: remotes.length > 1 ? undefined : t('sync.pushToBody', { remote: first }),
      fields: [
        ...(remotes.length > 1 ? [{ id: 'remote', label: t('common.remote'), value: upstream?.remote ?? first, options: remotes }] : []),
        { id: 'target', label: t('common.branch'), value: upstream?.branch ?? branch },
      ],
      confirmLabel: t('common.push'),
      // Both were just chosen here, so another name needs no second question.
      onConfirm: ({ remote = first, target = '' }) => void run(repo, { action: 'push', branch, remote, target: target.trim(), confirmed: true }),
    });
  };

  return { destination, attempt, run, push, pull, pushTo, forcePush, addRemote };
}
