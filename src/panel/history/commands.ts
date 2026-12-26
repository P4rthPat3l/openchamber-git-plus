import type { CommitDetails, LogCommit, PickRequest, ResetPreview, ResetRequest, StateAnswer } from '../../contract.ts';
import { fileCountLabel, type Actions } from '../actions.ts';
import type { Repo } from '../changes/rows.ts';
import { blockedBy, type Commands } from '../commands.ts';
import { fileList, output } from '../details.tsx';
import { t, type PanelKey } from '../i18n.ts';
import { post, toFailure, type Host } from '../service.ts';

type CommitItem = { id: string; startsGroup?: boolean; label: string; hint?: string; isDisabled: boolean; isDestructive?: boolean; onPick: () => void };
export type CommitItems = (repo: Repo, commit: LogCommit) => CommitItem[];

type Mode = Extract<ResetRequest, { action: 'reset' }>['mode'];
// Named by where the changes end up, with Git's word for it below.
const MODES: { value: Mode; label: PanelKey; note: PanelKey }[] = [
  { value: 'mixed', label: 'history.mode.mixed', note: 'history.mode.mixedNote' },
  { value: 'soft', label: 'history.mode.soft', note: 'history.mode.softNote' },
  { value: 'hard', label: 'history.mode.hard', note: 'history.mode.hardNote' },
];
// With no commit to move, only uncommitted changes are left to decide about.
const MODES_AT_HEAD: typeof MODES = [
  { value: 'mixed', label: 'history.mode.unstage', note: 'history.mode.mixedNote' },
  { value: 'soft', label: 'history.mode.leave', note: 'history.mode.softNote' },
  { value: 'hard', label: 'history.mode.hard', note: 'history.mode.hardNote' },
];

/** What can be done with one commit of the history. */
export function commitItems(options: {
  host: Host;
  viewId: string;
  actions: Actions;
  commands: Commands;
  edit: (root: string, oid: string) => void;
  squash: (repo: Repo, commit: LogCommit) => void;
}): CommitItems {
  const { host, viewId, actions, commands } = options;
  /** The branch and commit the question was about, so an answer never moves another branch. */
  const seen = ({ state }: Repo) => ({ repo: state.root, branch: state.head.branch, expectedHead: state.head.oid });

  const copyMessage = async (repo: Repo, { oid }: LogCommit) => {
    try {
      const { message } = await post<CommitDetails>(host, '/commit/read', { repo: repo.state.root, oid, skip: 0 });
      await actions.copy(message);
    } catch (error) {
      await actions.report(t('history.action.readMessage'), toFailure(error));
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
        title: t('history.pickError', { action: t(action === 'cherry-pick' ? 'operation.cherry-pick' : 'operation.revert'), oid: oid.slice(0, 7) }),
        body: job.error.message,
        details: output(job.error.output),
        confirmLabel: t('common.close'),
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
      return void actions.report(t('history.action.checkReset'), toFailure(error));
    }
    const { commits, isPushed, files, total, loss } = preview;
    const send = (mode: Mode, stash?: boolean) =>
      void actions.write('reset', () => post(host, '/reset', { ...seen(repo), action: 'reset', mode, oid, loss, stash }));

    const askHard = () =>
      actions.ask({
        testId: 'reset-hard-dialog',
        title: t('history.resetHard.title', { files: fileCountLabel(total) }),
        body: t('history.resetHard.body', { warning: actions.warning }),
        details: fileList(total > files.length ? [...files, t('history.andMore', { files: fileCountLabel(total - files.length) })] : files),
        fields: [{ id: 'stash', label: t('history.resetHard.stash'), value: 'true', isToggle: true }],
        confirmLabel: t('history.resetHard.confirm'),
        isDestructive: true,
        onConfirm: ({ stash }) => send('hard', stash === 'true'),
      });

    const leaving = commits
      ? t(commits === 1 ? 'history.leaving.one' : 'history.leaving.many', { count: commits, subject, pushed: isPushed ? t('history.leaving.pushed') : '' })
      : t('history.leaving.none');
    const changes = commits === 0 ? t('history.changes.uncommitted') : t(commits === 1 ? 'history.changes.one' : 'history.changes.many');
    actions.ask({
      testId: 'reset-dialog',
      title: t('history.reset.title', { branch, oid: short }),
      body: `${leaving}${actions.warning}`,
      fields: [{ id: 'mode', label: changes, value: 'mixed', choices: (commits ? MODES : MODES_AT_HEAD).map((m) => ({ value: m.value, label: t(m.label), note: t(m.note) })) }],
      confirmLabel: t('history.reset.confirm'),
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
    const fixed = commit.parents.length > 1 ? t('history.fixed.merge') : head.branch === null ? t('history.fixed.noBranch') : undefined;
    return [
      { id: 'copy-hash', label: t('history.menu.copyHash'), isDisabled: false, onPick: () => void actions.copy(oid) },
      { id: 'copy-message', label: t('history.menu.copyMessage'), isDisabled: false, onPick: () => void copyMessage(repo, commit) },
      { id: 'branch', startsGroup: true, label: t('history.menu.newBranch'), isDisabled: isBlocked, onPick: () => commands.create(repo, oid, short) },
      {
        id: 'checkout',
        label: t('history.menu.checkout'),
        isDisabled: isBlocked || (isHead && head.branch === null),
        onPick: () =>
          actions.ask({
            testId: 'checkout-dialog',
            title: t('history.checkout.title', { oid: short }),
            body: t('history.checkout.body'),
            confirmLabel: t('history.checkout.confirm'),
            onConfirm: () => commands.checkout(repo, oid),
            other: { label: t('history.checkout.newBranch'), onPick: () => commands.create(repo, oid, short) },
          }),
      },
      {
        id: 'cherry-pick',
        label: t('operation.cherry-pick'),
        isDisabled: isBlocked || isHead,
        onPick: () =>
          ask('cherry-pick-dialog', t('history.cherryPick.title', { oid: short }), t('history.cherryPick.body', { subject, branch: head.branch ?? t('history.detachedHead') }), t('operation.cherry-pick'), () =>
            pick(repo, commit, 'cherry-pick'),
          ),
      },
      {
        id: 'revert',
        label: t('history.menu.revert'),
        isDisabled: isBlocked,
        onPick: () =>
          ask('revert-dialog', t('history.revert.title', { oid: short }), t('history.revert.body', { subject }), t('operation.revert'), () =>
            pick(repo, commit, 'revert'),
          ),
      },
      ...(isHead
        ? [
            {
              id: 'undo',
              startsGroup: true,
              label: t('history.menu.undoLast'),
              isDisabled: isBlocked || isPushed || commit.parents.length > 1 || head.branch === null,
              onPick: () =>
                ask('undo-commit-dialog', t('history.undo.title'), t('history.undo.body', { oid: short }), t('history.undo.confirm'), () =>
                  void actions.write('undo the commit', () => post(host, '/reset', { ...seen(repo), action: 'undo' })),
                ),
            },
          ]
        : []),
      // The first commit has none to be squashed into.
      ...(commit.parents.length === 0
        ? []
        : [{ id: 'squash', startsGroup: !isHead, label: t('history.menu.squash'), hint: fixed, isDisabled: isBlocked || fixed !== undefined, onPick: () => options.squash(repo, commit) }]),
      { id: 'edit', startsGroup: !isHead && commit.parents.length === 0, label: t('history.menu.edit'), hint: fixed, isDisabled: isBlocked || fixed !== undefined, onPick: () => options.edit(repo.state.root, oid) },
      { id: 'reset', label: t('history.menu.reset'), isDisabled: isBlocked, isDestructive: true, onPick: () => void reset(repo, commit) },
    ];
  };
}
