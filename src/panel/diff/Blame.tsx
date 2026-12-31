import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import type { BlameAnswer, BlameCommit, BlameRequest, DiffRow } from '../../contract.ts';
import { ago } from '../history/labels.tsx';
import { t } from '../i18n.ts';
import { post, toFailure, type Host } from '../service.ts';
import { Code, tokensOf, useRows, useTextWidth, type ChangeNav } from './DiffView.tsx';
import { rowKey, type Jump } from './Find.tsx';
import type { Tokens } from './highlight.ts';

/** Who wrote the file of `request`, read again when `version` changes. Without a request nothing is read. */
export function useBlame(host: Host, request: BlameRequest | undefined, version: string) {
  const [answer, setAnswer] = useState<BlameAnswer>();
  const [failure, setFailure] = useState<string>();
  const [retries, setRetries] = useState(0);
  useEffect(() => {
    if (!request) return;
    let isCurrent = true;
    post<BlameAnswer>(host, '/blame', request).then(
      (next) => {
        if (!isCurrent) return;
        setAnswer(next);
        setFailure(undefined);
      },
      (error) => {
        if (!isCurrent) return;
        const { message, output } = toFailure(error);
        setFailure(output?.trim() || message);
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [host, Boolean(request), version, retries]);
  // Find and the syntax colours work on rows, as in a diff.
  const rows = useMemo<DiffRow[] | undefined>(
    () => (answer?.kind === 'text' ? answer.lines.map(({ text }, index) => ({ type: 'same', oldNo: index + 1, newNo: index + 1, text })) : undefined),
    [answer],
  );
  return { answer, rows, failure, retry: () => setRetries((count) => count + 1) };
}

/** The whole file, with who wrote each run of lines beside its first one. */
export function BlameView({ blame, rows, tokens, isWrapped, zoom, top, jump, onOpen }: {
  blame: Extract<BlameAnswer, { kind: 'text' }>;
  rows: DiffRow[];
  tokens: Tokens;
  isWrapped: boolean;
  zoom: number;
  /** The line at the top, which the view opens at and keeps up to date for the diff. */
  top: ChangeNav['top'];
  jump?: Jump;
  onOpen: (commit: BlameCommit & { oid: string }) => void;
}) {
  const { scroller, virtualizer } = useRows(rows.length, [], zoom);
  useLayoutEffect(() => {
    if (top.current?.side === 'new') virtualizer.scrollToIndex(top.current.no - 1, { align: 'start' });
  }, []);
  useEffect(() => {
    if (virtualizer.range) top.current = { side: 'new', no: virtualizer.range.startIndex + 1 };
  }, [virtualizer.range?.startIndex]);
  useLayoutEffect(() => {
    if (jump) virtualizer.scrollToIndex(rows.indexOf(jump.row), { align: 'center' });
  }, [jump?.id]);
  const texts = useMemo(() => rows.map(({ text }) => text), [rows]);
  const width = useTextWidth(scroller, texts);
  const commitAt = (index: number) => blame.commits[blame.lines[index]?.commit ?? -1];

  return (
    <div className={isWrapped ? 'code unified blame wrapped' : 'code unified blame'} data-testid="diff-view-blame" ref={scroller}>
      <div className="code-space" style={{ height: virtualizer.getTotalSize(), minWidth: isWrapped ? undefined : `calc(${width}px + ${6 * zoom}rem + var(--blame-width))` }}>
        {virtualizer.getVirtualItems().map((item) => {
          const row = rows[item.index];
          const commit = commitAt(item.index);
          if (!row || !commit) return null;
          const { oid, author, time, subject } = commit;
          const isFirst = item.index === 0 || commitAt(item.index - 1)?.oid !== oid;
          const title = oid
            ? `${oid.slice(0, 7)} · ${new Date(time * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' })} · ${subject}`
            : t('blame.notCommitted');
          const open = oid ? () => onOpen({ ...commit, oid }) : undefined;
          let who = null;
          if (isFirst) {
            who = oid ? (
              <>
                <span className="blame-author">{author}</span>
                <span>{ago(time)}</span>
              </>
            ) : (
              <span className="blame-author">{t('blame.notCommitted')}</span>
            );
          }
          return (
            <div key={item.key} data-index={item.index} ref={virtualizer.measureElement} className="code-line" style={{ transform: `translateY(${item.start}px)` }}>
              <div className="unified-row" data-run-start={isFirst && item.index > 0}>
                <span className="blame-gutter" title={title}>
                  {isFirst && open ? (
                    <button type="button" className="blame-run" data-testid={`diff-blame-run-${item.index + 1}`} aria-label={t('blame.openCommit', { author, ago: ago(time), oid: oid?.slice(0, 7) ?? '' })} onClick={open}>
                      {who}
                    </button>
                  ) : (
                    // The rest of the run opens the commit too, for the pointer only.
                    <span className="blame-run" data-testid={`diff-blame-line-${item.index + 1}`} onClick={open}>
                      {who}
                    </span>
                  )}
                  <span className="line-no">{item.index + 1}</span>
                </span>
                <span className="text" data-row={rowKey(row)}>
                  <Code tokens={tokensOf(row, tokens)} />
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
