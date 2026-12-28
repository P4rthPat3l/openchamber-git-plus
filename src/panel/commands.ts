import type { Branch, Operation, Stash, WebAnswer } from '../contract.ts';
import { pathsOf, type Actions } from './actions.ts';
import { isActionable, type ListFile, type Repo } from './changes/rows.ts';
import { fileList, output } from './details.tsx';
import { t, type PanelKey } from './i18n.ts';
import { post, postPaths, toFailure, type Host } from './service.ts';
import type { Sync } from './sync.ts';
import type { ViewName } from './ViewTabs.tsx';
import { worktreeOptions } from './worktrees.ts';

export type Commands = ReturnType<typeof repoCommands>;
type RepoMenuItem = { id: string; startsGroup?: boolean; label: string; hint?: string; isDisabled: boolean; onPick: () => void };

const OPERATION_KEYS: Record<Operation['kind'], PanelKey> = {
  merge: 'operation.merge',
  rebase: 'operation.rebase',
  am: 'operation.am',
  'cherry-pick': 'operation.cherry-pick',
  revert: 'operation.revert',
  stash: 'operation.stash',
};
export const operationKey = (kind: Operation['kind']) => OPERATION_KEYS[kind];
const operationName = (kind: Operation['kind']) => t(OPERATION_KEYS[kind]);

const FINISH_KEYS: Record<Operation['kind'], PanelKey> = {
  merge: 'banner.continue.merge',
  rebase: 'banner.continue.rebase',
  am: 'banner.continue.am',
  'cherry-pick': 'banner.continue.cherry-pick',
  revert: 'banner.continue.revert',
  stash: 'banner.continue.stash',
};
export const finishKey = (kind: Operation['kind']) => FINISH_KEYS[kind];

/** Why switching, syncing and stashing wait, or nothing when they can run. */
export function blockedBy({ state }: Repo): string | undefined {
  if (!state.operation) return undefined;
  if (state.operation.kind === 'stash') return t('blocked.resolveConflicts');
  return t('blocked.finishOperation', { operation: operationName(state.operation.kind).toLocaleLowerCase() });
}

/** What can be done to one repository: its branches, stashes and a stopped operation. */
export function repoCommands(options: {
  host: Host;
  actions: Actions;
  sync: Sync;
  draft: string;
  clearDraft: () => void;
  openView: (root: string, view: ViewName) => void;
  openWorktree: (path: string) => void;
  isMulti: boolean;
}) {
  const { host, actions, sync, draft, clearDraft, isMulti } = options;
  const inRepo = (repo: Repo) => (isMulti ? t('operation.inRepo', { name: repo.name }) : '');
  const change = (repo: Repo, what: string, body: Record<string, unknown>) =>
    actions.write(what, () => post(host, '/branch', { repo: repo.state.root, ...body }));

  /** Commits everything with the message in the box, then switches. */
  const commitAndSwitch = (repo: Repo, body: Record<string, unknown>) =>
    actions.write('commit and switch', async () => {
      const { root, staged, unstaged, head } = repo.state;
      await postPaths(host, '/stage', root, pathsOf(unstaged.filter(isActionable)));
      const request = { repo: root, message: draft.trim(), amend: false, noVerify: false, expectedHead: head.oid };
      const job = await actions.runJob('/commit', 'commit', request);
      if (job.committed) {
        clearDraft();
        if (job.isCancelled) return;
        await post(host, '/branch', { repo: root, ...body });
      } else if (job.error) {
        actions.ask({
          testId: 'switch-error-dialog',
          title: t('commands.switchError.title', { repo: inRepo(repo) }),
          body: t('commands.switchError.body', { message: job.error.message, count: staged.length + unstaged.length }),
          details: output(job.error.output),
          confirmLabel: t('common.close'),
          onConfirm: () => {},
        });
      }
    });

  /** Changes what is checked out. `name` is what the user knows the target by. */
  const move = (repo: Repo, name: string, body: Record<string, unknown>) => {
    const send = async (stash: boolean) => {
      const failed = await actions.write(
        `switch to ${name}`,
        () => post(host, '/branch', { repo: repo.state.root, ...body, stash }),
        ['WOULD_OVERWRITE'],
      );
      if (failed?.code !== 'WOULD_OVERWRITE') return;
      actions.ask({
        testId: 'overwrite-dialog',
        title: t('commands.overwrite.title', { name }),
        body: t('commands.overwrite.body'),
        details: fileList(failed.output?.split('\n') ?? []),
        confirmLabel: t('commands.overwrite.confirm'),
        onConfirm: () => void send(true),
        other: { label: t('commands.overwrite.other'), isDisabled: !draft.trim(), onPick: () => void commitAndSwitch(repo, body) },
      });
    };
    actions.guard(t('commands.switch.guard', { repo: isMulti ? ` ${repo.name}` : '', name }), () => void send(false));
  };

  const switchTo = (repo: Repo, name: string, remote?: string) => move(repo, name, { action: 'switch', name, remote });
  const checkout = (repo: Repo, oid: string) => move(repo, oid.slice(0, 7), { action: 'detach', oid });

  const editUndo = (repo: Repo, what: string, isDismissed?: boolean) =>
    void actions.write(what, () => post(host, '/cleanup/undo', { repo: repo.state.root, id: repo.state.cleanup?.id, isDismissed }));
  const undoEdit = (repo: Repo) => actions.guard(t('commands.undoEdit.guard', { repo: inRepo(repo) }), () => editUndo(repo, 'undo the edit'));
  const closeEdit = (repo: Repo) => editUndo(repo, 'close the message', true);

  const create = (repo: Repo, from?: string, fromLabel = from) =>
    actions.ask({
      testId: 'create-branch-dialog',
      title: t('commands.create.title', { repo: inRepo(repo) }),
      body: t('commands.create.body', { from: fromLabel ?? repo.state.head.branch ?? t('commands.create.currentCommit'), warning: actions.warning }),
      fields: [{ id: 'name', label: t('commands.create.field'), value: '' }],
      confirmLabel: t('commands.create.confirm'),
      onConfirm: ({ name = '' }) => void change(repo, 'create the branch', { action: 'create', name: name.trim(), from }),
    });

  const rename = (repo: Repo, name: string) =>
    actions.ask({
      testId: 'rename-branch-dialog',
      title: t('commands.rename.title', { name }),
      body: t('commands.rename.body', { repo: isMulti ? t('commands.rename.inRepo', { name: repo.name }) : '' }),
      fields: [{ id: 'to', label: t('commands.rename.field'), value: name }],
      confirmLabel: t('branches.rename'),
      onConfirm: ({ to = '' }) => void change(repo, `rename ${name}`, { action: 'rename', name, to: to.trim() }),
    });

  const remove = (repo: Repo, name: string) => {
    const send = async (confirmed: boolean) => {
      const failed = await actions.write(
        `delete ${name}`,
        () => post(host, '/branch', { repo: repo.state.root, action: 'delete', name, confirmed }),
        ['NOT_MERGED'],
      );
      if (failed?.code !== 'NOT_MERGED') return;
      const count = Number(failed.output);
      actions.ask({
        testId: 'unmerged-dialog',
        title: t('commands.delete.unmerged.title', { name }),
        body: t('commands.delete.unmerged.body', { count }),
        confirmLabel: t('commands.delete.unmerged.confirm'),
        isDestructive: true,
        onConfirm: () => void send(true),
      });
    };
    actions.ask({
      testId: 'delete-branch-dialog',
      title: t('commands.delete.title', { name }),
      body: t('commands.delete.body', { repo: isMulti ? t('commands.delete.fromRepo', { name: repo.name }) : '' }),
      confirmLabel: t('branches.delete'),
      isDestructive: true,
      onConfirm: () => void send(false),
    });
  };

  const removeRemote = (repo: Repo, { name, oid, remote = '' }: Branch) =>
    actions.ask({
      testId: 'delete-remote-dialog',
      title: t('commands.deleteRemote.title', { name, remote }),
      body: t('commands.deleteRemote.body', { remote }),
      confirmLabel: t('commands.deleteRemote.confirm'),
      isDestructive: true,
      onConfirm: () => void sync.run(repo, { action: 'delete-remote', remote, target: name, remoteOid: oid }),
    });

  /** With `file`, stashes that file alone. */
  const stash = (repo: Repo, file?: ListFile) => {
    const filePath = file && isMulti ? `${repo.name}/${file.path}` : file?.path;
    return actions.ask({
      testId: 'stash-dialog',
      title: filePath ? t('commands.stash.titleFile', { path: filePath }) : t('commands.stash.title', { repo: inRepo(repo) }),
      body: t('commands.stash.body', { warning: actions.warning }),
      fields: [
        { id: 'message', label: t('common.message'), value: '', isOptional: true },
        ...(file ? [] : [{ id: 'untracked', label: t('commands.stash.untracked'), value: 'true', isToggle: true }]),
      ],
      confirmLabel: t('commands.stash.confirm'),
      onConfirm: ({ message, untracked }) =>
        void actions.write('stash', () =>
          post(host, '/stash', {
            repo: repo.state.root,
            action: 'push',
            message,
            includeUntracked: file ? file.status === '?' : untracked === 'true',
            paths: file && pathsOf([file]),
          }),
        ),
    });
  };

  /** Applies or pops. Conflicts are an outcome to report, and the stash then stays. */
  const restore = (repo: Repo, { oid }: Stash, action: 'apply' | 'pop') =>
    actions.guard(t(action === 'pop' ? 'commands.restore.popGuard' : 'commands.restore.applyGuard'), () => {
      void (async () => {
        const failed = await actions.write(
          `${action} the stash`,
          () => post(host, '/stash', { repo: repo.state.root, action, oid }),
          ['CONFLICTED', 'UNSTAGED'],
        );
        if (failed?.code === 'CONFLICTED') {
          await host.toast({ kind: 'info', message: t('commands.stash.conflictsToast') });
        }
        if (failed?.code === 'UNSTAGED') {
          await host.toast({ kind: 'info', message: t('commands.stash.unstagedToast') });
        }
      })();
    });

  const drop = (repo: Repo, { oid, message }: Stash) =>
    actions.ask({
      testId: 'drop-stash-dialog',
      title: t('commands.drop.title'),
      body: t('commands.drop.body', { message }),
      confirmLabel: t('commands.drop.confirm'),
      isDestructive: true,
      onConfirm: () => void actions.write('delete the stash', () => post(host, '/stash', { repo: repo.state.root, action: 'drop', oid })),
    });

  /** `continue` finishes it with Git's own message, where no commit box can offer another one. */
  const operate = (repo: Repo, action: 'abort' | 'skip' | 'continue') => {
    const { operation } = repo.state;
    if (!operation) return;
    const { id, message } = operation;
    const run = () =>
      void actions.write(action, async () => {
        const job = await actions.runJob('/operation', action, { repo: repo.state.root, action, id, message: message ?? undefined });
        if (job.status !== 'failed' || !job.error) return;
        actions.ask({
          testId: 'operation-error-dialog',
          title: t('commands.operationError.title', { action: t(`action.${action}`), repo: inRepo(repo) }),
          body: job.error.message,
          details: output(job.error.output),
          confirmLabel: t('common.close'),
          onConfirm: () => {},
        });
      });
    if (action === 'continue') return actions.guard(t('commands.continue.guard', { repo: inRepo(repo) }), run);
    // Clearing a rebase that never began loses nothing, so there is nothing to warn of.
    if (operation.isUnstarted) return actions.guard(t('commands.abort.unstartedGuard', { repo: inRepo(repo) }), run);
    const name = operationName(operation.kind).toLocaleLowerCase();
    if (action === 'skip') {
      return actions.ask({
        testId: 'skip-dialog',
        title: t('commands.skip.title', { name }),
        body: t('commands.skip.body', { warning: actions.warning, subject: operation.stopped ? t('commands.skip.subject', { subject: operation.stopped.subject }) : '' }),
        confirmLabel: t('banner.skip'),
        isDestructive: true,
        onConfirm: run,
      });
    }
    const { staged, unstaged, conflicted } = repo.state;
    const edited = new Set([...conflicted, ...staged, ...unstaged.filter(({ status }) => status !== '?')].map(({ path }) => path));
    actions.ask({
      testId: 'abort-dialog',
      title: t('commands.abort.title', { name, repo: inRepo(repo) }),
      body: t(edited.size > 0 ? 'commands.abort.bodyDirty' : 'commands.abort.body', { warning: actions.warning }),
      details: edited.size > 0 ? fileList([...edited]) : undefined,
      confirmLabel: t('banner.abort'),
      isDestructive: true,
      onConfirm: run,
    });
  };

  /** Fast-forwards another local branch from the upstream the branch menu showed. */
  const updateBranch = (repo: Repo, branch: Branch) => {
    const upstream = branch.upstream;
    if (!upstream) return;
    const upstreamName = `${upstream.remote}/${upstream.branch}`;
    void actions.write(t('sync.action.update'), async () => {
      const job = await sync.attempt(repo, {
        action: 'update',
        branch: branch.name,
        remote: upstream.remote,
        upstream: upstream.branch,
      });
      const result = job.status === 'done' && !job.isCancelled ? job.update : undefined;
      if (!result) return;
      if (result.outcome === 'updated') {
        const commits = t('count.commit', { count: result.behind });
        const message = result.worktrees?.[0]
          ? t('branches.updatedIn', { branch: branch.name, worktree: result.worktrees[0], upstream: upstreamName, commits })
          : t('branches.updated', { branch: branch.name, upstream: upstreamName, commits });
        void host.toast({ kind: 'success', message });
        return;
      }
      if (result.outcome === 'up-to-date') {
        void host.toast({ kind: 'info', message: t('branches.upToDate', { branch: branch.name, upstream: upstreamName }) });
        return;
      }
      if (result.outcome === 'blocked') {
        const worktree = result.worktrees?.[0] ?? '';
        const body =
          result.blockedBy === 'multiple'
            ? t('branches.blockedMultiple', { branch: branch.name, worktrees: (result.worktrees ?? []).join(', ') })
            : result.blockedBy === 'operation'
              ? t('branches.blockedOperation', { branch: branch.name, worktree })
              : t('branches.blockedChanges', { branch: branch.name, worktree });
        actions.ask({
          testId: 'update-blocked-dialog',
          title: t('branches.blockedTitle', { branch: branch.name }),
          body,
          confirmLabel: t('common.close'),
          hideCancel: true,
          onConfirm: () => {},
        });
        return;
      }
      const counts = {
        branch: branch.name,
        upstream: upstreamName,
        ahead: t('count.commit', { count: result.ahead }),
        behind: t('count.commit', { count: result.behind }),
      };
      const body = t('branches.divergedBody', counts);
      if (result.worktrees && result.worktrees.length > 0) {
        actions.ask({
          testId: 'update-diverged-dialog',
          title: t('branches.divergedTitle', { branch: branch.name, upstream: upstreamName }),
          body: `${body} ${t('branches.divergedWhere', { worktrees: result.worktrees.join(', ') })}`,
          confirmLabel: t('common.close'),
          hideCancel: true,
          onConfirm: () => {},
        });
        return;
      }
      actions.ask({
        testId: 'update-diverged-dialog',
        title: t('branches.divergedTitle', { branch: branch.name, upstream: upstreamName }),
        body,
        confirmLabel: t('branches.switchTo', { branch: branch.name }),
        hideCancel: true,
        other: { label: t('common.close'), onPick: () => {} },
        onConfirm: () => switchTo(repo, branch.name),
      });
    });
  };

  const openWeb = async (repo: Repo) => {
    const { root, upstream, remotes } = repo.state;
    try {
      const { url } = await post<WebAnswer>(host, '/web', { repo: root, remote: upstream?.remote ?? remotes[0] });
      await host.openUrl(url);
    } catch (error) {
      await actions.report('open the repository on the web', toFailure(error));
    }
  };

  /** The repository's entries in a menu. The views are left out where their tabs are in sight. */
  const menu = (repo: Repo, { hasTabs }: { hasTabs: boolean }): RepoMenuItem[] => {
    const { head, upstream, remotes, staged, unstaged, worktrees } = repo.state;
    const isBlocked = actions.isBusy || repo.state.job?.status === 'running';
    const isStopped = isBlocked || repo.state.operation !== null;
    const item = (id: string, label: string, isDisabled: boolean, onPick: () => void) => ({ id, label, isDisabled, onPick });
    const worktreeItems = isMulti && worktrees.length > 1
      ? worktreeOptions(worktrees)
          .filter(({ id }) => id !== repo.state.root)
          .map((option, index): RepoMenuItem => ({
            id: `worktree-${index + 1}`,
            label: t('worktree.open', { name: option.label }),
            hint: option.hint,
            isDisabled: isBlocked,
            onPick: () => options.openWorktree(option.id),
            ...(index === 0 ? { startsGroup: true } : {}),
          }))
      : [];
    return [
      item('pull', t('repo.menu.pull'), isStopped || !upstream, () => sync.pull(repo, 'pull')),
      item('pull-rebase', t('repo.menu.pullRebase'), isStopped || !upstream, () => sync.pull(repo, 'pull-rebase')),
      item('push', upstream ? t('repo.menu.push') : t('header.publish'), isStopped || !head.branch, () => sync.push(repo)),
      item('push-to', t('repo.menu.pushTo'), isStopped || !head.branch, () => sync.pushTo(repo)),
      item('fetch', t('repo.menu.fetchAll'), isBlocked || remotes.length === 0, () => void sync.run(repo, { action: 'fetch' })),
      { ...item('stash', t('repo.menu.stash'), isStopped || staged.length + unstaged.length === 0, () => stash(repo)), startsGroup: true },
      ...(hasTabs
        ? []
        : [
            item('history', t('tabs.history'), false, () => options.openView(repo.state.root, 'history')),
            item('stashes', t('tabs.stashes'), false, () => options.openView(repo.state.root, 'stashes')),
            item('branch', t('tabs.compare'), false, () => options.openView(repo.state.root, 'branch')),
          ]),
      ...worktreeItems,
      item('web', t('repo.menu.openWeb'), remotes.length === 0, () => void openWeb(repo)),
    ];
  };

  return { switchTo, checkout, create, rename, remove, removeRemote, updateBranch, stash, restore, drop, operate, menu, undoEdit, closeEdit, forcePush: (repo: Repo) => sync.forcePush(repo) };
}
