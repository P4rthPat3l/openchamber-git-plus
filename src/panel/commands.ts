import type { Branch, Operation, Stash, WebAnswer } from '../contract.ts';
import { pathsOf, type Actions } from './actions.ts';
import { isActionable, type ListFile, type Repo } from './changes/rows.ts';
import { fileList, output } from './details.tsx';
import { post, postPaths, toFailure, type Host } from './service.ts';
import type { Sync } from './sync.ts';
import type { ViewName } from './ViewTabs.tsx';

export type Commands = ReturnType<typeof repoCommands>;
export type RepoMenuItem = { id: string; startsGroup?: boolean; label: string; isDisabled: boolean; onPick: () => void };

const OPERATION_NAMES: Record<Operation['kind'], string> = {
  merge: 'Merge',
  rebase: 'Rebase',
  am: 'Patch series',
  'cherry-pick': 'Cherry-pick',
  revert: 'Revert',
  stash: 'Stash',
};
export const operationName = (kind: Operation['kind']) => OPERATION_NAMES[kind];

/** The button that finishes what is stopped. */
export const FINISH_LABELS: Record<Operation['kind'], string> = {
  merge: 'Commit merge',
  rebase: 'Continue rebase',
  am: 'Continue',
  'cherry-pick': 'Continue cherry-pick',
  revert: 'Commit revert',
  stash: 'Commit',
};

/** Why switching, syncing and stashing wait, or nothing when they can run. */
export function blockedBy({ state }: Repo): string | undefined {
  if (!state.operation) return undefined;
  if (state.operation.kind === 'stash') return 'Resolve the conflicts first.';
  return `Finish or abort the ${operationName(state.operation.kind).toLowerCase()} first.`;
}

/** What can be done to one repository: its branches, stashes and a stopped operation. */
export function repoCommands(options: {
  host: Host;
  actions: Actions;
  sync: Sync;
  draft: string;
  clearDraft: () => void;
  openView: (root: string, view: ViewName) => void;
  isMulti: boolean;
}) {
  const { host, actions, sync, draft, clearDraft, isMulti } = options;
  const inRepo = (repo: Repo) => (isMulti ? ` in ${repo.name}` : '');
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
          title: `Could not commit${inRepo(repo)}`,
          body: `${job.error.message}. ${staged.length + unstaged.length} changed files stay where they are.`,
          details: output(job.error.output),
          confirmLabel: 'Close',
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
        title: `Changes are in the way of ${name}`,
        body: 'Switching would overwrite these files. Stash them, or commit everything with the message in the commit box.',
        details: fileList(failed.output?.split('\n') ?? []),
        confirmLabel: 'Stash and switch',
        onConfirm: () => void send(true),
        other: { label: 'Commit and switch', isDisabled: !draft.trim(), onPick: () => void commitAndSwitch(repo, body) },
      });
    };
    actions.guard(`Switch${isMulti ? ` ${repo.name}` : ''} to ${name}?`, () => void send(false));
  };

  const switchTo = (repo: Repo, name: string, remote?: string) => move(repo, name, { action: 'switch', name, remote });
  const checkout = (repo: Repo, oid: string) => move(repo, oid.slice(0, 7), { action: 'detach', oid });

  const editUndo = (repo: Repo, what: string, isDismissed?: boolean) =>
    void actions.write(what, () => post(host, '/cleanup/undo', { repo: repo.state.root, id: repo.state.cleanup?.id, isDismissed }));
  const undoEdit = (repo: Repo) => actions.guard(`Undo the edit of commits${inRepo(repo)}?`, () => editUndo(repo, 'undo the edit'));
  const closeEdit = (repo: Repo) => editUndo(repo, 'close the message', true);

  const create = (repo: Repo, from?: string, fromLabel = from) =>
    actions.ask({
      testId: 'create-branch-dialog',
      title: `New branch${inRepo(repo)}`,
      body: `It starts at ${fromLabel ?? repo.state.head.branch ?? 'the current commit'} and is checked out.${actions.warning}`,
      fields: [{ id: 'name', label: 'Branch name', value: '' }],
      confirmLabel: 'Create branch',
      onConfirm: ({ name = '' }) => void change(repo, 'create the branch', { action: 'create', name: name.trim(), from }),
    });

  const rename = (repo: Repo, name: string) =>
    actions.ask({
      testId: 'rename-branch-dialog',
      title: `Rename ${name}`,
      body: `${isMulti ? `In ${repo.name}. ` : ''}A branch on a remote keeps its name.`,
      fields: [{ id: 'to', label: 'New name', value: name }],
      confirmLabel: 'Rename',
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
        title: `Delete ${name} and lose its commits?`,
        body: `${count.toLocaleString('en-US')} ${count === 1 ? 'commit is' : 'commits are'} on no other branch.`,
        confirmLabel: 'Delete anyway',
        isDestructive: true,
        onConfirm: () => void send(true),
      });
    };
    actions.ask({
      testId: 'delete-branch-dialog',
      title: `Delete ${name}?`,
      body: `The local branch is removed${isMulti ? ` from ${repo.name}` : ''}.`,
      confirmLabel: 'Delete',
      isDestructive: true,
      onConfirm: () => void send(false),
    });
  };

  const removeRemote = (repo: Repo, { name, oid, remote = '' }: Branch) =>
    actions.ask({
      testId: 'delete-remote-dialog',
      title: `Delete ${name} on ${remote}?`,
      body: `The branch is removed from the remote ${remote}, for everyone who uses it.`,
      confirmLabel: 'Delete on remote',
      isDestructive: true,
      onConfirm: () => void sync.run(repo, { action: 'delete-remote', remote, target: name, remoteOid: oid }),
    });

  /** With `file`, stashes that file alone. */
  const stash = (repo: Repo, file?: ListFile) => {
    const filePath = file && isMulti ? `${repo.name}/${file.path}` : file?.path;
    return actions.ask({
      testId: 'stash-dialog',
      title: filePath ? `Stash ${filePath}` : `Stash changes${inRepo(repo)}`,
      body: `The changes are put away and can be restored from Stashes.${actions.warning}`,
      fields: [
        { id: 'message', label: 'Message', value: '', isOptional: true },
        ...(file ? [] : [{ id: 'untracked', label: 'Include untracked files', value: 'true', isToggle: true }]),
      ],
      confirmLabel: 'Stash',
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
    actions.guard(action === 'pop' ? 'Apply and delete this stash?' : 'Apply this stash?', () => {
      void (async () => {
        const failed = await actions.write(
          `${action} the stash`,
          () => post(host, '/stash', { repo: repo.state.root, action, oid }),
          ['CONFLICTED', 'UNSTAGED'],
        );
        if (failed?.code === 'CONFLICTED') {
          await host.toast({ kind: 'info', message: 'The stash was applied with conflicts. It stays in the list.' });
        }
        if (failed?.code === 'UNSTAGED') {
          await host.toast({ kind: 'info', message: 'The files are back, but what was staged could not be restored. The stash stays in the list.' });
        }
      })();
    });

  const drop = (repo: Repo, { oid, message }: Stash) =>
    actions.ask({
      testId: 'drop-stash-dialog',
      title: 'Delete this stash?',
      body: `“${message}” is deleted and cannot be restored here.`,
      confirmLabel: 'Delete stash',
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
          title: `Could not ${action}${inRepo(repo)}`,
          body: job.error.message,
          details: output(job.error.output),
          confirmLabel: 'Close',
          onConfirm: () => {},
        });
      });
    if (action === 'continue') return actions.guard(`Continue${inRepo(repo)}?`, run);
    // Clearing a rebase that never began loses nothing, so there is nothing to warn of.
    if (operation.isUnstarted) return actions.guard(`Abort the rebase${inRepo(repo)}?`, run);
    const name = operationName(operation.kind).toLowerCase();
    if (action === 'skip') {
      return actions.ask({
        testId: 'skip-dialog',
        title: `Skip this commit of the ${name}?`,
        body: `${operation.stopped ? `“${operation.stopped.subject}”: its` : 'Its'} changes are left out, and conflict resolutions for it are lost.${actions.warning}`,
        confirmLabel: 'Skip',
        isDestructive: true,
        onConfirm: run,
      });
    }
    const { staged, unstaged, conflicted } = repo.state;
    const edited = new Set([...conflicted, ...staged, ...unstaged.filter(({ status }) => status !== '?')].map(({ path }) => path));
    actions.ask({
      testId: 'abort-dialog',
      title: `Abort the ${name}${inRepo(repo)}?`,
      body: `The repository returns to how it was before. ${edited.size > 0 ? 'Uncommitted changes to these files can be lost.' : ''}${actions.warning}`,
      details: edited.size > 0 ? fileList([...edited]) : undefined,
      confirmLabel: 'Abort',
      isDestructive: true,
      onConfirm: run,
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
    const { head, upstream, remotes, staged, unstaged } = repo.state;
    const isBlocked = actions.isBusy || repo.state.job?.status === 'running';
    const isStopped = isBlocked || repo.state.operation !== null;
    const item = (id: string, label: string, isDisabled: boolean, onPick: () => void) => ({ id, label, isDisabled, onPick });
    return [
      item('pull', 'Pull', isStopped || !upstream, () => sync.pull(repo, 'pull')),
      item('pull-rebase', 'Pull with rebase', isStopped || !upstream, () => sync.pull(repo, 'pull-rebase')),
      item('push', upstream ? 'Push' : 'Publish', isStopped || !head.branch, () => sync.push(repo)),
      item('push-to', 'Push to…', isStopped || !head.branch, () => sync.pushTo(repo)),
      item('fetch', 'Fetch all remotes', isBlocked || remotes.length === 0, () => void sync.run(repo, { action: 'fetch' })),
      { ...item('stash', 'Stash changes…', isStopped || staged.length + unstaged.length === 0, () => stash(repo)), startsGroup: true },
      ...(hasTabs
        ? []
        : [
            item('history', 'History', false, () => options.openView(repo.state.root, 'history')),
            item('stashes', 'Stashes', false, () => options.openView(repo.state.root, 'stashes')),
            item('branch', 'Compare', false, () => options.openView(repo.state.root, 'branch')),
          ]),
      item('web', 'Open repository on web', remotes.length === 0, () => void openWeb(repo)),
    ];
  };

  return { switchTo, checkout, create, rename, remove, removeRemote, stash, restore, drop, operate, menu, undoEdit, closeEdit };
}
