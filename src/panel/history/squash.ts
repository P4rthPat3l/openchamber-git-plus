import type { ReactNode } from 'react';
import type { CleanupPreview, CleanupRequest, LogCommit, StateAnswer } from '../../contract.ts';
import type { Actions } from '../actions.ts';
import type { Repo } from '../changes/rows.ts';
import { commitList, output } from '../details.tsx';
import { t } from '../i18n.ts';
import { isTooLong, post, toFailure, type Host } from '../service.ts';
import { commitEditNotes } from './notes.ts';

/**
 * Squashes the chosen commits of the current branch into one. They come newest first, and one alone joins the commit
 * before it. Without any, squashes every commit since the repository's base.
 */
export function squashCommits(options: {
  host: Host;
  viewId: string;
  actions: Actions;
  repo: Repo;
  commits?: LogCommit[];
  base?: string;
  onStopped: (root: string) => void;
}) {
  const { host, viewId, actions, repo, commits, base, onStopped } = options;
  const showError = (testId: 'squash-error-dialog' | 'squash-job-error-dialog', title: string, body: string, details?: ReactNode) =>
    actions.ask({ testId, title, body, details, confirmLabel: t('common.close'), onConfirm: () => {} });
  const { root } = repo.state;
  const only = commits?.length === 1 ? commits[0] : undefined;
  // The newest first.
  const chosen = only ? [only.oid, ...only.parents.slice(0, 1)] : commits?.map(({ oid }) => oid);
  void actions.write(t('squash.actionCheck'), async () => {
    let preview: CleanupPreview;
    try {
      const from = chosen ? { oid: chosen.at(-1) } : base ? { base } : {};
      preview = await post<CleanupPreview>(host, '/cleanup/preview', { repo: root, ...from });
    } catch (error) {
      const failure = toFailure(error);
      showError('squash-error-dialog', t('squash.cannotTitle'), failure.message, failure.output ? output(failure.output) : undefined);
      return;
    }

    const squashed = preview.commits.filter(({ oid }) => chosen?.includes(oid) ?? true);
    // The history can list another branch, whose commit is not among these.
    const missing = chosen?.find((id) => !squashed.some(({ oid }) => oid === id));
    if (missing) {
      showError('squash-error-dialog', t('squash.cannotTitle'), t('squash.notOnBranch', { oid: missing.slice(0, 7), branch: preview.branch }));
      return;
    }
    const kept = preview.commits.filter((commit) => !squashed.includes(commit));
    // The preview ends at the oldest chosen. What stands between chosen ones moves above the new commit.
    const moved = preview.commits.length - preview.commits.findIndex((commit) => commit === squashed[0]) - squashed.length;

    const apply = (message: string) => {
      const [oldest, ...rest] = squashed.toReversed();
      if (!oldest) return;
      const request: Omit<CleanupRequest, 'jobId'> = {
        repo: root,
        branch: preview.branch,
        expectedHead: preview.head,
        commits: [
          { oid: oldest.oid, action: 'keep' },
          ...rest.map((row, index) => ({
            oid: row.oid,
            action: 'squash' as const,
            ...(index === rest.length - 1 ? { message } : {}),
          })),
          ...kept.toReversed().map((row) => ({ oid: row.oid, action: 'keep' as const })),
        ],
      };
      if (isTooLong(request)) {
        showError('squash-error-dialog', t('squash.cannotTitle'), t('squash.tooLong'));
        return;
      }
      void actions.write(t('squash.action'), async () => {
        const result = await actions.runJob('/cleanup', 'cleanup', request);
        if (result.status === 'cancelled') return;
        const state = await post<StateAnswer>(host, '/state', { repo: root, viewId });
        const isStopped = state.kind === 'repo' && state.operation !== null;
        if (result.error && !isStopped) {
          showError('squash-job-error-dialog', t('squash.errorTitle'), result.error.message, output(result.error.output));
        } else if (isStopped) {
          onStopped(root);
        }
      });
    };

    const message = squashed
      .toReversed()
      .map(({ message: text }) => text)
      .join('\n\n');
    const notes = [t('squash.summary', { count: squashed.length }), moved > 0 ? t('squash.moved', { count: moved }) : '', ...commitEditNotes(repo, preview)];
    let title = t('squash.title', { branch: preview.branch });
    if (only) title = t('squash.olderTitle', { oid: only.oid.slice(0, 7) });
    else if (commits) title = t('squash.selectedTitle', { count: squashed.length });
    const included = squashed.map(({ oid, author, time, message: text }) => ({
      oid,
      author,
      time,
      subject: text.split('\n')[0] || t('history.noMessage'),
    }));
    actions.ask({
      testId: 'squash-dialog',
      title,
      body: `${notes.filter(Boolean).join(' ')}${actions.warning}`,
      details: commitList(included, included.length),
      fields: [{ id: 'message', label: t('squash.messageLabel'), value: message, isMultiline: true }],
      confirmLabel: t('squash.confirm'),
      onConfirm: ({ message: text = '' }) => apply(text),
    });
  });
}
