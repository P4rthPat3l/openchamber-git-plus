import { RiArrowDownLine, RiArrowDownSLine, RiArrowLeftLine, RiArrowUpLine, RiErrorWarningLine, RiGitCommitLine } from '@remixicon/react';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { CleanupPreview, CleanupRequest, StateAnswer } from '../../contract.ts';
import type { Actions } from '../actions.ts';
import type { Repo } from '../changes/rows.ts';
import { fileList, output } from '../details.tsx';
import { t, type PanelKey } from '../i18n.ts';
import { Button, Empty, IconButton, Spinner } from '../kit.tsx';
import { isTooLong, post, toFailure, type Host } from '../service.ts';
import { ago } from './labels.tsx';

type Action = CleanupRequest['commits'][number]['action'];
type Original = CleanupPreview['commits'][number];
/** `typed` is what was written in the field while this commit was the oldest of its group. It is never dropped. */
type Row = Original & { action: Action; typed?: string };
/** The edit that is open. It outlives its view, so that another folder does not lose it. */
export type CommitEdit = { folder: string | null; root: string; oid: string; loaded?: { preview: CleanupPreview; rows: Row[] } };

const ACTIONS: [Action, PanelKey][] = [
  ['keep', 'edit.action.keep'],
  ['reword', 'edit.action.reword'],
  ['squash', 'edit.action.squash'],
  ['drop', 'edit.action.drop'],
];

const subjectOf = (message: string) => message.split('\n')[0] || t('history.noMessage');
const startRows = (preview: CleanupPreview): Row[] => preview.commits.map((commit) => ({ ...commit, action: 'keep' }));

export const hasEdits = (edit: CommitEdit) =>
  edit.loaded?.rows.some((row, index) => row.action !== 'keep' || row.oid !== edit.loaded?.preview.commits[index]?.oid) === true;

/** What each commit that stays is made of, the oldest first, and the message each one with a field will have. */
function plan(rows: Row[]) {
  const groups: Row[][] = [];
  let orphan: Row | undefined;
  for (const row of rows.toReversed()) {
    if (row.action === 'drop') continue;
    const group = groups.at(-1);
    if (row.action !== 'squash') groups.push([row]);
    else if (group) group.push(row);
    else orphan ??= row;
  }
  const messages = new Map<string, { group: Row[]; text: string }>();
  for (const group of groups) {
    const [base, ...squashed] = group;
    // The field stands on the newest of the group, where reading it starts.
    const top = group.at(-1);
    if (!base || !top || top.action === 'keep') continue;
    // Typed text stays as it is. A message nobody typed in follows the members.
    const typed = base.action === 'keep' ? undefined : base.typed;
    const added = squashed.flatMap((row) => row.typed ?? (typed === undefined ? row.message : []));
    messages.set(top.oid, { group, text: [typed ?? base.message, ...added].join('\n\n') });
  }
  return { groups, messages, orphan };
}

type Props = {
  host: Host;
  repo: Repo;
  repoName?: string;
  viewId: string;
  edit: CommitEdit;
  onChange: (edit: CommitEdit) => void;
  /** Leaves the editor, asking first when there are edits. */
  onClose: () => void;
  /** The edit ran. `stopped` says where Git stopped, and is null where it did not. */
  onDone: (stopped: 'conflict' | 'no-conflict' | null) => void;
  onCancelJob: (id: string) => void;
  actions: Actions;
  isBusy: boolean;
  banners: ReactNode;
};

/** The newest commits of a branch, to reword, squash, drop and reorder. Nothing changes before Apply. */
export function EditCommits({ host, repo, repoName, viewId, edit, onChange, onClose, onDone, onCancelJob, actions, isBusy, banners }: Props) {
  const { root, head } = repo.state;
  const { oid, loaded } = edit;
  const [failure, setFailure] = useState<string>();
  const [retries, setRetries] = useState(0);
  const list = useRef<HTMLOListElement>(null);
  // The control that had the focus in a row that is being moved.
  const focused = useRef<string>(null);

  useEffect(() => {
    if (loaded) return;
    let isCurrent = true;
    setFailure(undefined);
    post<CleanupPreview>(host, '/cleanup/preview', { repo: root, oid }).then(
      (preview) => isCurrent && onChange({ ...edit, loaded: { preview, rows: startRows(preview) } }),
      (error) => isCurrent && setFailure(toFailure(error).message),
    );
    return () => {
      isCurrent = false;
    };
  }, [host, root, oid, loaded === undefined, retries]);

  const isLoaded = loaded !== undefined;
  useEffect(() => {
    if (isLoaded) list.current?.querySelector('select')?.focus();
  }, [isLoaded]);
  useLayoutEffect(() => {
    if (!focused.current) return;
    const control = list.current?.querySelector<HTMLButtonElement>(`[data-testid="${focused.current}"]`);
    // At an end of the list the button for this way is off, and the row's choice takes over.
    const target = control?.disabled ? control.closest('li')?.querySelector('select') : control;
    target?.focus();
    target?.scrollIntoView({ block: 'nearest' });
    focused.current = null;
  });

  const rows = loaded?.rows ?? [];
  const { groups, messages, orphan } = plan(rows);
  const change = (next: Row[]) => loaded && onChange({ ...edit, loaded: { ...loaded, rows: next } });
  const set = (index: number, row: Partial<Row>) => change(rows.map((other, at) => (at === index ? { ...other, ...row } : other)));
  /** What is typed is the message of the whole group, so it is held by the oldest, which then is a reword. */
  const type = ([base, ...squashed]: Row[], typed: string) =>
    change(
      rows.map((row) => {
        if (row === base) return { ...row, typed, action: row.action === 'keep' ? 'reword' : row.action };
        return squashed.includes(row) ? { ...row, typed: undefined } : row;
      }),
    );
  const move = (index: number, by: 1 | -1, control: string) => {
    const row = rows[index];
    const other = rows[index + by];
    if (!row || !other) return;
    focused.current = control;
    change(rows.with(index, other).with(index + by, row));
  };

  const dropped = rows.filter(({ action }) => action === 'drop');
  const reworded = rows.filter(({ action }) => action === 'reword').length;
  let summary = t(rows.length === 1 ? 'edit.summary.one' : 'edit.summary.many', { commits: t('count.commit', { count: rows.length }), groups: groups.length });
  if (groups.length === rows.length) {
    if (reworded) summary = t(reworded === 1 ? 'edit.summary.rewordOne' : 'edit.summary.rewordMany', { commits: t('count.commit', { count: reworded }) });
    else summary = hasEdits(edit) ? t('edit.summary.reordered') : t('edit.summary.noChanges');
  }
  const request: Omit<CleanupRequest, 'jobId'> | undefined = loaded && {
    repo: root,
    branch: loaded.preview.branch,
    expectedHead: loaded.preview.head,
    commits: rows.toReversed().map(({ oid: id, action }) => {
      if (action === 'keep' || action === 'drop') return { oid: id, action };
      // Every commit of a group sends the group's message.
      const group = groups.find((members) => members.some((row) => row.oid === id));
      const top = group?.at(-1)?.oid ?? id;
      return { oid: id, action, message: messages.get(top)?.text ?? '' };
    }),
  };

  const isMoved = loaded !== undefined && (head.oid !== loaded.preview.head || head.branch !== loaded.preview.branch);
  const job = actions.job?.kind === 'cleanup' && actions.job.root === root ? actions.job : undefined;
  // Apply goes while the job runs, so the focus moves to Cancel, and back when the editor stays.
  const ranJob = useRef(false);
  useEffect(() => {
    if (!job && (!ranJob.current || isBusy)) return;
    ranJob.current = job !== undefined;
    const button = document.querySelector<HTMLElement>(`[data-testid="edit-commits-${job ? 'stop' : 'apply'}-button"] button`);
    if (document.activeElement === document.body) button?.focus();
  }, [job?.id, isBusy]);
  /** Why Apply cannot be used yet. */
  let reason: string | undefined;
  if (groups.length === 0 && loaded) reason = t('edit.reason.keepOne');
  else if (orphan) reason = t('edit.reason.orphan');
  else if ([...messages.values()].some(({ text }) => !text.trim())) reason = t('edit.reason.message');
  else if (request && isTooLong(request)) reason = t('edit.reason.tooLong');

  const run = () =>
    void actions.write('edit the commits', async () => {
      if (!request) return;
      const result = await actions.runJob('/cleanup', 'cleanup', request);
      if (result.status === 'cancelled') return;
      const state = await post<StateAnswer>(host, '/state', { repo: root, viewId });
      const isStopped = state.kind === 'repo' && state.operation !== null;
      if (result.error && !isStopped) {
        actions.ask({
          testId: 'edit-commits-error-dialog',
          title: t('edit.errorTitle'),
          body: result.error.message,
          details: output(result.error.output),
          confirmLabel: t('common.close'),
          onConfirm: () => {},
        });
      } else if (!isStopped) onDone(null);
      else onDone(state.conflicted.length > 0 ? 'conflict' : 'no-conflict');
    });

  const apply = () => {
    const { keptBy = [], hasSigning } = loaded?.preview ?? {};
    const isDirty = repo.state.staged.length > 0 || repo.state.unstaged.some(({ status }) => status !== '?');
    const notes = [
      `${summary}.`,
      dropped.length ? t(dropped.length === 1 ? 'edit.notes.droppedOne' : 'edit.notes.droppedMany', { count: dropped.length }) : '',
      isDirty ? t('edit.notes.dirty') : '',
      hasSigning ? t('edit.notes.signing') : '',
      keptBy.length ? t(keptBy.length === 1 ? 'edit.notes.keptOne' : 'edit.notes.keptMany', { names: keptBy.join(', ') }) : '',
    ];
    actions.ask({
      testId: 'edit-commits-dialog',
      title: t('edit.confirmTitle', { branch: loaded?.preview.branch ?? '' }),
      body: `${notes.filter(Boolean).join(' ')}${actions.warning}`,
      details: dropped.length ? fileList(dropped.map((row) => `${row.oid.slice(0, 7)} ${subjectOf(row.message)}`)) : undefined,
      confirmLabel: t('edit.confirm'),
      isDestructive: dropped.length > 0,
      onConfirm: run,
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLLIElement>, index: number) => {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || !(event.target instanceof HTMLElement)) return;
    event.preventDefault();
    move(index, event.key === 'ArrowUp' ? -1 : 1, event.target.dataset.testid ?? '');
  };

  const renderRow = (row: Row, index: number) => {
    const short = row.oid.slice(0, 7);
    const message = messages.get(row.oid);
    const group = groups.find((members) => members.includes(row));
    let note: string | undefined;
    if (row === orphan) note = t('edit.note.orphan');
    else if (row.action === 'squash' && !message) note = t('edit.note.squashMessage');
    else if (row.action === 'reword' && !message) note = t('edit.note.rewordMessage');
    else if (row.action === 'keep' && group && group.length > 1) note = t('edit.note.squashedAbove');
    return (
      <li key={row.oid} className="edit-row" data-action={row.action} data-testid={`edit-commits-row-${short}`} onKeyDown={(event) => onKeyDown(event, index)}>
        <p className="edit-row-subject" title={row.message}>
          {subjectOf(row.message)}
        </p>
        <div className="edit-row-tools">
          <span className="edit-action">
            <select
              className="oc-sdk oc-sdk-input"
              data-testid={`edit-commits-action-${short}`}
              aria-label={t('edit.actionLabel', { oid: short })}
              value={row.action}
              disabled={isBusy}
              onChange={(event) => {
                const next = ACTIONS.find(([action]) => action === event.target.value)?.[0];
                if (next) set(index, { action: next });
              }}
            >
              {ACTIONS.map(([action, label]) => (
                <option key={action} value={action}>
                  {t(label)}
                </option>
              ))}
            </select>
            <RiArrowDownSLine aria-hidden />
          </span>
          <span className="edit-row-meta" title={`${row.author} · ${new Date(row.time * 1000).toLocaleString()}`}>
            {short}
            <span className="edit-row-by">
              {' '}
              · {row.author} · {ago(row.time)}
            </span>
          </span>
          <IconButton testId={`edit-commits-up-button-${short}`} label={t('edit.moveUp')} disabled={isBusy || index === 0} onClick={() => move(index, -1, `edit-commits-up-button-${short}`)}>
            <RiArrowUpLine />
          </IconButton>
          <IconButton
            testId={`edit-commits-down-button-${short}`}
            label={t('edit.moveDown')}
            disabled={isBusy || index === rows.length - 1}
            onClick={() => move(index, 1, `edit-commits-down-button-${short}`)}
          >
            <RiArrowDownLine />
          </IconButton>
        </div>
        {note ? <p className="edit-row-note">{note}</p> : null}
        {message ? (
          <textarea
            className="oc-sdk oc-sdk-input edit-row-message"
            data-testid={`edit-commits-message-${short}`}
            aria-label={t('edit.messageLabel', { oid: short })}
            value={message.text}
            readOnly={isBusy}
            onChange={(event) => type(message.group, event.target.value)}
          />
        ) : null}
      </li>
    );
  };

  return (
    <div className="pane edit-commits" data-testid="edit-commits">
      <div className="pane-header">
        <IconButton testId="edit-commits-back-button" label={t('history.back')} onClick={onClose}>
          <RiArrowLeftLine />
        </IconButton>
        <RiGitCommitLine />
        {repoName ? <span className="pane-repo">{repoName}</span> : null}
        <span className="pane-title">
          <span className="edit-title">{loaded ? t('edit.titleBranch', { branch: loaded.preview.branch }) : t('edit.title')}</span>
        </span>
      </div>
      {banners}
      {failure ? (
        <Empty testId="edit-commits-failure" icon={<RiErrorWarningLine />} title={t('edit.cannotTitle')} body={failure}>
          <Button testId="edit-commits-retry-button" label={t('common.retry')} variant="outline" size="sm" onClick={() => setRetries((count) => count + 1)} />
        </Empty>
      ) : !loaded ? (
        <div className="loading" data-testid="edit-commits-loading">
          <Spinner testId="edit-commits-spinner" label={t('edit.loading')} />
        </div>
      ) : (
        <>
          <ol className="edit-list" aria-label={t('edit.listLabel')} ref={list}>
            {rows.map(renderRow)}
          </ol>
          <div className="edit-foot">
            {isMoved && !job ? (
              <div className="edit-moved" role="alert" data-testid="edit-commits-moved">
                <span>{t('edit.moved')}</span>
                <Button testId="edit-commits-reload-button" label={t('edit.reload')} variant="outline" size="sm" onClick={() => onChange({ ...edit, loaded: undefined })} />
              </div>
            ) : null}
            <p className="edit-summary" role="status">
              <span data-testid="edit-commits-summary">{summary}</span>
              {reason ? (
                <span className="edit-reason" data-testid="edit-commits-reason">
                  {reason}
                </span>
              ) : null}
            </p>
            {job ? (
              // Without keys React would turn the focused Cancel of the job into the one that leaves the editor.
              <div key="job" className="edit-actions">
                <Spinner testId="edit-commits-job" label={t('jobs.cleanup')} />
                <Button testId="edit-commits-stop-button" label={t('common.cancel')} variant="outline" size="sm" onClick={() => onCancelJob(job.id)} />
              </div>
            ) : (
              <div key="edit" className="edit-actions">
                <Button
                  testId="edit-commits-reset-button"
                  label={t('edit.reset')}
                  variant="ghost"
                  size="sm"
                  disabled={isBusy || !hasEdits(edit)}
                  onClick={() => change(startRows(loaded.preview))}
                />
                <Button testId="edit-commits-cancel-button" label={t('common.cancel')} variant="outline" size="sm" onClick={onClose} />
                <Button
                  testId="edit-commits-apply-button"
                  label={t('edit.apply')}
                  variant="default"
                  size="sm"
                  disabled={isBusy || isMoved || reason !== undefined || !hasEdits(edit)}
                  onClick={apply}
                />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
