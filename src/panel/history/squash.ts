import type { ReactNode } from 'react';
import type { CleanupPreview, CleanupRequest, StateAnswer } from '../../contract.ts';
import type { Actions } from '../actions.ts';
import type { Repo } from '../changes/rows.ts';
import { commitList, output } from '../details.tsx';
import { t } from '../i18n.ts';
import { isTooLong, post, toFailure, type Host } from '../service.ts';
import { commitEditNotes } from './notes.ts';

/** Squashes every commit since the repository's base into one. */
export function squashBranch(options: {
  host: Host;
  viewId: string;
  actions: Actions;
  repo: Repo;
  base?: string;
  onStopped: (root: string) => void;
}) {
  const { host, viewId, actions, repo, base, onStopped } = options;
  const showError = (testId: 'squash-error-dialog' | 'squash-job-error-dialog', title: string, body: string, details?: ReactNode) =>
    actions.ask({ testId, title, body, details, confirmLabel: t('common.close'), onConfirm: () => {} });
  const { root } = repo.state;
  void actions.write(t('squash.actionCheck'), async () => {
    let preview: CleanupPreview;
    try {
      preview = await post<CleanupPreview>(host, '/cleanup/preview', { repo: root, ...(base ? { base } : {}) });
    } catch (error) {
      const failure = toFailure(error);
      showError('squash-error-dialog', t('squash.cannotTitle'), failure.message, failure.output ? output(failure.output) : undefined);
      return;
    }

    const apply = (message: string) => {
      const [oldest, ...newer] = preview.commits.toReversed();
      if (!oldest) return;
      const request: Omit<CleanupRequest, 'jobId'> = {
        repo: root,
        branch: preview.branch,
        expectedHead: preview.head,
        commits: [
          { oid: oldest.oid, action: 'keep' },
          ...newer.map((row, index) => ({
            oid: row.oid,
            action: 'squash' as const,
            ...(index === newer.length - 1 ? { message } : {}),
          })),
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

    const message = preview.commits
      .toReversed()
      .map(({ message: text }) => text)
      .join('\n\n');
    const notes = [t('squash.summary', { count: preview.commits.length }), ...commitEditNotes(repo, preview)];
    const included = preview.commits.map(({ oid, author, time, message: text }) => ({
      oid,
      author,
      time,
      subject: text.split('\n')[0] || t('history.noMessage'),
    }));
    actions.ask({
      testId: 'squash-dialog',
      title: t('squash.title', { branch: preview.branch }),
      body: `${notes.filter(Boolean).join(' ')}${actions.warning}`,
      details: commitList(included, included.length),
      fields: [{ id: 'message', label: t('squash.messageLabel'), value: message, isMultiline: true }],
      confirmLabel: t('squash.confirm'),
      onConfirm: ({ message: text = '' }) => apply(text),
    });
  });
}
