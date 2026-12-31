import type { Branch, FileEntry, RepoState } from '../../contract.ts';
import { t } from '../i18n.ts';
import type { ListFile } from './rows.ts';

const STATUS_KEYS = {
  M: 'status.modified',
  T: 'status.typeChanged',
  A: 'status.newFile',
  D: 'status.deleted',
  R: 'status.renamed',
  U: 'status.conflicted',
  '?': 'status.untracked',
} as const satisfies Record<ListFile['status'], string>;

export function StatusLetter({ status }: Pick<ListFile, 'status'>) {
  const name = t(STATUS_KEYS[status]);
  return (
    <span className="status" data-status={status} title={name} aria-label={name}>
      {status === 'U' ? '!' : status}
    </span>
  );
}

/** The file name in full, then its folder in a muted colour. */
export function PathLabel({ path, from, status }: { path: string; from?: string; status?: ListFile['status'] }) {
  const slash = path.lastIndexOf('/');
  return (
    <span className="path" data-status={status}>
      {from ? (
        <>
          <Folder path={from} />
          <span className="path-arrow"> → </span>
        </>
      ) : null}
      <span className="path-name">{path.slice(slash + 1)}</span>
      {slash > 0 ? <Folder path={path.slice(0, slash)} /> : null}
    </span>
  );
}

/** Where room is short the last part stays, as it tells files apart, and what leads to it goes first. */
function Folder({ path }: { path: string }) {
  const slash = path.lastIndexOf('/');
  return (
    <span className="path-folder">
      {slash > 0 ? <span className="path-start">{path.slice(0, slash)}</span> : null}
      <span className="path-end">{path.slice(Math.max(slash, 0))}</span>
    </span>
  );
}

export function DiffCount({ additions, deletions }: Pick<FileEntry, 'additions' | 'deletions'>) {
  if (!additions && !deletions) return null;
  return (
    <span className="counts">
      {additions ? <span className="additions">+{additions}</span> : null}
      {deletions ? <span className="deletions">−{deletions}</span> : null}
    </span>
  );
}

/** Commits to pull and to push. Nothing shows for a branch level with its upstream. */
export function SyncCounts({ upstream, testId }: { upstream: RepoState['upstream'] | Branch['upstream']; testId?: string }) {
  if (!upstream || (!upstream.ahead && !upstream.behind)) return null;
  const ref = `${upstream.remote}/${upstream.branch}`;
  const parts = [
    upstream.behind ? t('sync.behind', { commits: t('count.commit', { count: upstream.behind }), remote: ref }) : null,
    upstream.ahead ? t('sync.ahead', { commits: t('count.commit', { count: upstream.ahead }), remote: ref }) : null,
  ].filter((part): part is string => part !== null);
  return (
    <span className="counts muted" role="group" title={parts.join(', ')} aria-label={parts.join(', ')} data-testid={testId}>
      {upstream.behind ? <span aria-hidden="true">↓{upstream.behind}</span> : null}
      {upstream.ahead ? <span aria-hidden="true">↑{upstream.ahead}</span> : null}
    </span>
  );
}
