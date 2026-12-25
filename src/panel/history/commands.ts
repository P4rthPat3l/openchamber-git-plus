import type { CommitDetails, LogCommit, PickRequest, ResetPreview, ResetRequest, StateAnswer } from '../../contract.ts';
import { fileCountLabel, type Actions } from '../actions.ts';
import type { Repo } from '../changes/rows.ts';
import { blockedBy, type Commands } from '../commands.ts';
import { fileList, output } from '../details.tsx';
import { post, toFailure, type Host } from '../service.ts';

type CommitItem = { id: string; startsGroup?: boolean; label: string; hint?: string; isDisabled: boolean; isDestructive?: boolean; onPick: () => void };
export type CommitItems = (repo: Repo, commit: LogCommit) => CommitItem[];

type Mode = Extract<ResetRequest, { action: 'reset' }>['mode'];
// Named by where the changes end up, with Git's word for it below.
const MODES: { value: Mode; label: string; note: string }[] = [
  { value: 'mixed', label: 'Move them to Changes', note: 'Mixed reset' },
  { value: 'soft', label: 'Move them to Staged changes', note: 'Soft reset' },
  { value: 'hard', label: 'Discard them', note: 'Hard reset. Uncommitted work is lost too.' },
];
// With no commit to move, only uncommitted changes are left to decide about.
const MODES_AT_HEAD: typeof MODES = [
  { value: 'mixed', label: 'Unstage them', note: 'Mixed reset' },
  { value: 'soft', label: 'Leave them as they are', note: 'Soft reset' },
  { value: 'hard', label: 'Discard them', note: 'Hard reset' },
];

/** What can be done with one commit of the history. */
export function commitItems(options: {
  host: Host;
  viewId: string;
  actions: Actions;
  commands: Commands;
  edit: (root: string, oid: string) => void;
}): CommitItems {
  const { host, viewId, actions, commands } = options;
  /** The branch and commit the question was about, so an answer never moves another branch. */
  const seen = ({ state }: Repo) => ({ repo: state.root, branch: state.head.branch, expectedHead: state.head.oid });

  const copyMessage = async (repo: Repo, { oid }: LogCommit) => {
    try {
      const { message } = await post<CommitDetails>(host, '/commit/read', { repo: repo.state.root, oid, skip: 0 });
      await actions.copy(message);
    } catch (error) {
      await actions.report('read the message', toFailure(error));
    }
  };

  const pick = (repo: Repo, { oid }: LogCommit, action: PickRequest['action']) =>
    void actions.write(action, async () => {
      const job = await actions.runJob('/pick', action, { ...seen(repo), action, oid });
      if (job.status !== 'failed' || !job.error) return;
      // One that stopped part way shows in the banner, and needs no message of its own.
      const state = await post<StateAnswer>(host, '/state', { repo: repo.state.root, viewId });
      if (state.kind === 'repo' && state.operation) return;
      actions.ask({
        testId: 'pick-error-dialog',
        title: `Could not ${action} ${oid.slice(0, 7)}`,
        body: job.error.message,
        details: output(job.error.output),
        confirmLabel: 'Close',
        onConfirm: () => {},
      });
    });

  const reset = async (repo: Repo, { oid, subject }: LogCommit) => {
    const short = oid.slice(0, 7);
    const branch = repo.state.head.branch ?? 'HEAD';
    let preview: ResetPreview;
    try {
      preview = await post<ResetPreview>(host, '/reset/preview', { repo: repo.state.root, oid });
    } catch (error) {
      return void actions.report('check what a reset changes', toFailure(error));
    }
    const { commits, isPushed, files, total, loss } = preview;
    const send = (mode: Mode, stash?: boolean) =>
      void actions.write('reset', () => post(host, '/reset', { ...seen(repo), action: 'reset', mode, oid, loss, stash }));

    const askHard = () =>
      actions.ask({
        testId: 'reset-hard-dialog',
        title: `Discard uncommitted work in ${fileCountLabel(total)}?`,
        body: `The hard reset also destroys what is not committed in these files.${actions.warning}`,
        details: fileList(total > files.length ? [...files, `and ${fileCountLabel(total - files.length)} more`] : files),
        fields: [{ id: 'stash', label: 'Stash uncommitted changes first', value: 'true', isToggle: true }],
        confirmLabel: 'Reset hard',
        isDestructive: true,
        onConfirm: ({ stash }) => send('hard', stash === 'true'),
      });

    const leaving = commits
      ? `${commits.toLocaleString('en-US')} ${commits === 1 ? 'commit leaves' : 'commits leave'} this branch. “${subject}” becomes the newest one.${isPushed ? ' Some of them are on a remote, so you will need to force push.' : ''}`
      : 'No commit leaves this branch. Only uncommitted changes are affected.';
    const changes = commits === 0 ? 'Uncommitted changes' : `Changes from ${commits === 1 ? 'that commit' : 'those commits'}`;
    actions.ask({
      testId: 'reset-dialog',
      title: `Reset ${branch} to ${short}?`,
      body: `${leaving}${actions.warning}`,
      fields: [{ id: 'mode', label: changes, value: 'mixed', choices: commits ? MODES : MODES_AT_HEAD }],
      confirmLabel: 'Reset branch',
      isDestructive: true,
      onConfirm: ({ mode }) => {
        if (mode !== 'hard') return send(mode === 'soft' ? 'soft' : 'mixed');
        if (total > 0) askHard();
        else send('hard');
      },
    });
  };

  return (repo, commit) => {
    const { oid, subject, isPushed } = commit;
    const { head } = repo.state;
    const short = oid.slice(0, 7);
    const isBlocked = actions.isBusy || repo.state.job?.status === 'running' || blockedBy(repo) !== undefined;
    const isHead = oid === head.oid;
    const ask = (testId: string, title: string, body: string, confirmLabel: string, onConfirm: () => void) =>
      actions.ask({ testId, title, body: `${body}${actions.warning}`, confirmLabel, onConfirm });
    // Why this commit cannot be edited, as far as the list can tell.
    const fixed = isPushed ? 'Pushed' : commit.parents.length > 1 ? 'Merge' : head.branch === null ? 'No branch' : undefined;
    return [
      { id: 'copy-hash', label: 'Copy commit hash', isDisabled: false, onPick: () => void actions.copy(oid) },
      { id: 'copy-message', label: 'Copy message', isDisabled: false, onPick: () => void copyMessage(repo, commit) },
      { id: 'branch', startsGroup: true, label: 'New branch from here…', isDisabled: isBlocked, onPick: () => commands.create(repo, oid, short) },
      {
        id: 'checkout',
        label: 'Check out this commit',
        isDisabled: isBlocked || (isHead && head.branch === null),
        onPick: () =>
          actions.ask({
            testId: 'checkout-dialog',
            title: `Check out ${short}?`,
            body: 'HEAD will be detached. Create a branch if you plan to commit here.',
            confirmLabel: 'Check out',
            onConfirm: () => commands.checkout(repo, oid),
            other: { label: 'New branch', onPick: () => commands.create(repo, oid, short) },
          }),
      },
      {
        id: 'cherry-pick',
        label: 'Cherry-pick',
        isDisabled: isBlocked || isHead,
        onPick: () =>
          ask('cherry-pick-dialog', `Cherry-pick ${short}?`, `Copies “${subject}” onto ${head.branch ?? 'the detached HEAD'}.`, 'Cherry-pick', () =>
            pick(repo, commit, 'cherry-pick'),
          ),
      },
      {
        id: 'revert',
        label: 'Revert commit',
        isDisabled: isBlocked,
        onPick: () =>
          ask('revert-dialog', `Revert ${short}?`, `Adds a new commit that undoes “${subject}”. History is not rewritten.`, 'Revert', () =>
            pick(repo, commit, 'revert'),
          ),
      },
      ...(isHead
        ? [
            {
              id: 'undo',
              startsGroup: true,
              label: 'Undo last commit',
              isDisabled: isBlocked || isPushed || commit.parents.length > 1 || head.branch === null,
              onPick: () =>
                ask('undo-commit-dialog', 'Undo last commit?', `${short} is removed and its changes return to Staged changes.`, 'Undo commit', () =>
                  void actions.write('undo the commit', () => post(host, '/reset', { ...seen(repo), action: 'undo' })),
                ),
            },
          ]
        : []),
      { id: 'edit', startsGroup: !isHead, label: 'Edit commits from here…', hint: fixed, isDisabled: isBlocked || fixed !== undefined, onPick: () => options.edit(repo.state.root, oid) },
      { id: 'reset', label: 'Reset branch to here…', isDisabled: isBlocked, isDestructive: true, onPick: () => void reset(repo, commit) },
    ];
  };
}
