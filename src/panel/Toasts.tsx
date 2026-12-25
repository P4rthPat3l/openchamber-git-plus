import { RiCloseLine } from '@remixicon/react';
import { useState } from 'react';
import type { Actions } from './actions.ts';
import type { Repo } from './changes/rows.ts';
import { useI18n } from './i18n.ts';
import { IconButton, TextButton } from './kit.tsx';
import { post, type Host } from './service.ts';

/**
 * Undo for a discarded block. The host's toasts cannot hold buttons, and this one follows `/state`, so
 * it also shows when the answer of the discard was lost.
 */
export function Toasts({ host, repos, isMulti, actions, isBusy }: { host: Host; repos: Repo[]; isMulti: boolean; actions: Actions; isBusy: boolean }) {
  const { t } = useI18n();
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  // Text to copy from an undo that could not be applied.
  const [conflict, setConflict] = useState<string>();
  const dismiss = (id: string) => setDismissed((previous) => new Set(previous).add(id));

  const undo = async (root: string, id: string) => {
    const failure = await actions.write('undo the discard', () => post(host, '/undo', { repo: root, id }), ['UNDO_CONFLICT']);
    if (failure?.code !== 'UNDO_CONFLICT') return;
    dismiss(id);
    setConflict(failure.output ?? '');
  };

  return (
    <div className="toasts">
      {repos.flatMap(({ name, state: { root, undo: record } }) =>
        record && !dismissed.has(record.id)
          ? [
              <div key={`${root}:${record.id}`} className="toast" role="status" data-testid="undo-toast">
                <span className="toast-text">{t('toast.discardedIn', { path: isMulti ? `${name}/${record.path}` : record.path })}</span>
                <TextButton testId="undo-toast-undo-button" disabled={isBusy} onClick={() => void undo(root, record.id)}>
                  {t('common.undo')}
                </TextButton>
                <IconButton testId="undo-toast-dismiss-button" label={t('common.dismiss')} onClick={() => dismiss(record.id)}>
                  <RiCloseLine />
                </IconButton>
              </div>,
            ]
          : [],
      )}
      {conflict !== undefined ? (
        <div className="toast" role="status" data-testid="undo-conflict-toast">
          <span className="toast-text">{t('toast.undoConflict')}</span>
          {/* A discard that only brought lines back has nothing to copy. */}
          {conflict ? (
            <TextButton testId="undo-conflict-copy-button" onClick={() => void actions.copy(conflict)}>
              {t('toast.copyRemovedLines')}
            </TextButton>
          ) : null}
          <IconButton testId="undo-conflict-dismiss-button" label={t('common.dismiss')} onClick={() => setConflict(undefined)}>
            <RiCloseLine />
          </IconButton>
        </div>
      ) : null}
    </div>
  );
}
