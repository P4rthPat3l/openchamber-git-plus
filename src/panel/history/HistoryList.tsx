import { RiArrowUpLine, RiCloseLine, RiErrorWarningLine, RiGitBranchLine, RiGitCommitLine, RiSearchLine } from '@remixicon/react';
import { moveListSelection, navigationKey } from '@openchamber/sdk/ui';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { BranchesAnswer, LogCommit, LogRequest } from '../../contract.ts';
import { PathLabel } from '../changes/labels.tsx';
import type { Repo } from '../changes/rows.ts';
import { blockedBy } from '../commands.ts';
import { ContextMenu, longPressMenu, type MenuAt } from '../ContextMenu.tsx';
import { FileIcon } from '../icons/FileIcon.tsx';
import { formatNumber, t } from '../i18n.ts';
import { Button, Empty, IconButton, SearchField, Select, Spinner } from '../kit.tsx';
import { post, type Host } from '../service.ts';
import type { CommitItems } from './commands.ts';
import { lanesBelow, layoutGraph, type GraphRow } from './graph.ts';
import { ago, dayLabel, GraphCell, GraphGap, RefChips } from './labels.tsx';
import { useLog, type LogFilter } from './log.ts';

const TYPING_MS = 250;
const DAY = 24 * 60 * 60;
// The next page is asked for this many rows before the end.
const AHEAD = 20;
const shortName = (ref: string) => ref.replace(/^refs\/(heads|remotes)\//, '');

type Row =
  | { kind: 'day'; key: string; label: string; /** The branch lines that pass it. */ through?: number[] }
  | { kind: 'commit'; key: string; commit: LogCommit; graph?: GraphRow };

/** The commits of one repository, newest first. It stands where the change list stands. */
export function HistoryList(props: {
  host: Host;
  repo: Repo;
  items: CommitItems;
  /** The chosen base of the repository, shared with Compare. */
  base: string | undefined;
  onBase: (base: string) => void;
  /** Without commits, every commit since the base. */
  onSquash: (commits?: LogCommit[]) => void;
  picked: LogCommit | null;
  /** Nothing closes the commit when it has left the list. */
  onPick: (commit: LogCommit | null) => void;
  /** Beside the list, a commit follows the arrow keys. */
  opensOnMove: boolean;
  isBusy: boolean;
  onFetchAll: () => Promise<unknown>;
  /** Only the history of this file is listed. */
  file: LogRequest['file'];
  onClearFile: () => void;
  /** A commit opened from elsewhere, which stays open while the list has not reached it. */
  keptOid: string | undefined;
  /** The picked commit, where it stands under the list. */
  children: ReactNode;
}) {
  const { host, repo, picked, onPick } = props;
  const { root, head, refs, remotes } = repo.state;
  const [scope, setScope] = useState('head');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [author, setAuthor] = useState('');
  const [days, setDays] = useState('');
  // Fixed when it is chosen, or each render would ask for another history.
  const [since, setSince] = useState<number>();
  const [branches, setBranches] = useState<BranchesAnswer>();
  const [authors, setAuthors] = useState<string[]>([]);
  const [menu, setMenu] = useState<MenuAt>();
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<string>(null);
  const [closeMenu] = useState(() => () => setMenu(undefined));
  const scroller = useRef<HTMLDivElement>(null);
  const focusKey = useRef<string>(null);
  // Once the list has held the kept commit, it closes like any other when it is gone.
  const wasKeptListed = useRef(false);

  const filter: LogFilter = {
    scope: scope === 'head' || scope === 'all' || scope === 'since' ? scope : { ref: scope },
    query: query || undefined,
    author: author || undefined,
    since,
    file: props.file,
    ...(scope === 'since' ? { base: props.base } : {}),
  };
  const version = `${head.branch}:${head.oid}:${refs}`;
  const { log, failure, isLoading, reload, retry, readMore } = useLog(host, root, filter, version);
  // A choice of commits ends when the list it was made in changes.
  const listKey = JSON.stringify([head.branch, head.oid, scope, query, author, since, props.file?.path, props.base]);
  const [markedIn, setMarkedIn] = useState(listKey);
  if (markedIn !== listKey) {
    setMarkedIn(listKey);
    setMarked(new Set());
  }
  const selected = marked.size > 1 ? (log?.commits.filter(({ oid }) => marked.has(oid)) ?? []) : [];
  const isSelecting = selected.length > 1;
  const isSquashBlocked = props.isBusy || head.branch === null || blockedBy(repo) !== undefined;

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), TYPING_MS);
    return () => window.clearTimeout(timer);
  }, [search]);

  const tips = log?.tips;
  const tipsKey = tips?.join();
  useEffect(() => {
    // Without them the filter keeps the choices it had, and the search still finds an author.
    if (!tips?.length) return;
    let isCurrent = true;
    post<string[]>(host, '/authors', { repo: root, tips }).then((next) => isCurrent && setAuthors(next), () => {});
    return () => {
      isCurrent = false;
    };
  }, [host, root, tipsKey]);
  useEffect(() => {
    post<BranchesAnswer>(host, '/branches', { repo: root }).then(setBranches, () => {});
  }, [host, root, version]);

  // At the top a changed history shows by itself. Further down it would move the rows being read.
  const isOutdated = log !== undefined && log.version !== version;
  useEffect(() => {
    if (isOutdated && (scroller.current?.scrollTop ?? 0) === 0) reload();
  }, [isOutdated, version]);

  const rows = useMemo<Row[]>(() => {
    if (!log) return [];
    // Between filtered commits the lines would be false.
    const graph = log.isFiltered || log.path !== undefined ? [] : layoutGraph(log.commits);
    let day = '';
    return log.commits.flatMap((commit, index): Row[] => {
      const label = dayLabel(commit.time);
      const row: Row = { kind: 'commit', key: commit.oid, commit, graph: graph[index] };
      if (label === day) return [row];
      day = label;
      const above = graph[index - 1];
      return [{ kind: 'day', key: `day:${commit.oid}`, label, through: row.graph && (above ? lanesBelow(above) : []) }, row];
    });
  }, [log]);
  const lanes = rows.reduce((most, row) => (row.kind === 'commit' && row.graph ? Math.max(most, row.graph.lane + 1, ...row.graph.passing.map(({ from }) => from + 1)) : most), 1);

  // A commit that was undone or filtered out closes. Any other follows what is new about it, such as that it was pushed.
  useEffect(() => {
    if (!log || !picked) return;
    const isLoaded = log.isDone || picked.time > (log.commits.at(-1)?.time ?? 0);
    const found = log.commits.find(({ oid }) => oid === picked.oid);
    const isKept = picked.oid === props.keptOid;
    if (found && isKept) wasKeptListed.current = true;
    if (found ? found !== picked : isLoaded && (!isKept || wasKeptListed.current)) onPick(found ?? null);
  }, [log]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => (rows[index]?.kind === 'day' ? 24 : 40),
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: 10,
  });
  const shown = virtualizer.getVirtualItems();
  const isNearEnd = (shown.at(-1)?.index ?? 0) >= rows.length - AHEAD;
  useEffect(() => {
    if (isNearEnd) readMore?.();
  });

  const focusPending = () => {
    if (!focusKey.current) return;
    const row = scroller.current?.querySelector<HTMLElement>(`[data-key="${focusKey.current}"]`);
    if (!row) return;
    row.focus({ preventScroll: true });
    focusKey.current = null;
  };
  useLayoutEffect(focusPending);

  /** Marks every commit from the anchor to this one. A new choice starts at `from`. */
  const markTo = (oid: string, from: string) => {
    if (marked.size === 0) anchor.current = from;
    const ids = log?.commits.map((commit) => commit.oid) ?? [];
    const end = ids.indexOf(oid);
    const start = ids.indexOf(anchor.current ?? oid);
    const first = start < 0 ? end : start;
    setMarked(new Set(ids.slice(Math.min(first, end), Math.max(first, end) + 1)));
  };

  const pick = (commit: LogCommit, event: MouseEvent) => {
    if (event.shiftKey) return markTo(commit.oid, picked?.oid ?? commit.oid);
    anchor.current = commit.oid;
    if (event.ctrlKey || event.metaKey) {
      const next = new Set(marked);
      // The open commit is the first one picked.
      if (next.size === 0 && picked) next.add(picked.oid);
      if (!next.delete(commit.oid)) next.add(commit.oid);
      return setMarked(next);
    }
    setMarked(new Set());
    onPick(commit);
  };

  const clearSelection = () => {
    setMarked(new Set());
    scroller.current?.querySelector<HTMLElement>(`[data-key="${anchor.current}"]`)?.focus();
  };

  const move = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && marked.size > 0) {
      event.preventDefault();
      return setMarked(new Set());
    }
    const step = navigationKey(event);
    if (!step) return;
    const commits = rows.flatMap((row) => (row.kind === 'commit' ? [{ id: row.key, row }] : []));
    const from = event.target instanceof HTMLElement ? (event.target.dataset.key ?? null) : null;
    const next = commits.find(({ id }) => id === moveListSelection(commits, from, step));
    if (!next) return;
    event.preventDefault();
    focusKey.current = next.id;
    virtualizer.scrollToIndex(rows.indexOf(next.row));
    focusPending();
    if (event.shiftKey && from) return markTo(next.id, from);
    anchor.current = next.id;
    if (props.opensOnMove) {
      setMarked(new Set());
      onPick(next.row.commit);
    }
  };

  const openMenu = (commit: LogCommit, x: number, y: number, origin: HTMLElement) => {
    if (!marked.has(commit.oid)) setMarked(new Set());
    const items =
      isSelecting && marked.has(commit.oid)
        ? [
            {
              id: 'squash-selected',
              label: t('squash.selected', { count: selected.length }),
              hint: head.branch === null ? t('history.fixed.noBranch') : undefined,
              isDisabled: isSquashBlocked,
              onPick: () => props.onSquash(selected),
            },
          ]
        : props.items(repo, commit);
    setMenu({ x, y, origin, items: items.map((item) => ({ ...item, testId: `history-menu-${item.id}-button` })) });
  };

  const showNewest = () => {
    scroller.current?.scrollTo({ top: 0 });
    reload();
  };
  const clear = () => {
    setSearch('');
    setQuery('');
    setAuthor('');
    setDays('');
    setSince(undefined);
  };

  const count = log?.commits.length ?? 0;
  const number = (value: number) => formatNumber(value);
  const found = `${number(count)}${log?.isDone ? '' : '+'}`;
  let summary = '';
  if (log?.isFiltered) summary = t(count === 1 && log.isDone ? 'history.summary.filteredOne' : 'history.summary.filteredMany', { found });
  else if (log?.path !== undefined) summary = t(count === 1 && log.isDone ? 'history.summary.fileOne' : 'history.summary.fileMany', { found });
  else if (log) summary = t('history.summary.loaded', { count, total: log.total ?? count });

  const fileName = props.file && (log?.path ?? props.file.path);
  const baseOptions = [
    ...(branches?.local.map(({ name }) => ({ id: `refs/heads/${name}`, label: name })) ?? []),
    ...(branches?.remote.map(({ name, remote }) => ({ id: `refs/remotes/${remote}/${name}`, label: `${remote}/${name}` })) ?? []),
  ];
  const fileShown = Boolean(fileName);
  return (
    <>
      <div className="history-filters">
        <SearchField testId="history-search" value={search} onChange={setSearch} placeholder={t('history.searchPlaceholder')} />
        <div className="history-selects">
          {fileName ? (
            <span className="history-file" data-testid="history-file-chip" title={fileName}>
              <FileIcon path={fileName} />
              <PathLabel path={fileName} />
              <IconButton testId="history-file-clear-button" label={t('history.showAllFiles')} onClick={props.onClearFile}>
                <RiCloseLine />
              </IconButton>
            </span>
          ) : (
          <Select
            testId="history-scope-select"
            value={scope}
            searchable
            options={[
              { id: 'head', label: t('history.scope.thisBranch') },
              { id: 'since', label: t('history.scope.sinceBase') },
              { id: 'all', label: t('history.scope.allBranches') },
              ...(branches?.local.map(({ name }) => ({ id: `refs/heads/${name}`, label: name })) ?? []),
              ...(branches?.remote.map(({ name, remote }) => ({ id: `refs/remotes/${remote}/${name}`, label: `${remote}/${name}` })) ?? []),
            ]}
            onChange={setScope}
          />
          )}
          {scope === 'since' && !fileShown ? (
            <span className="history-base">
              <Select
                testId="history-base-select"
                value={props.base ?? log?.base ?? null}
                searchable
                options={baseOptions}
                onChange={props.onBase}
              />
            </span>
          ) : null}
          <Select
            testId="history-author-select"
            value={author}
            searchable
            options={[{ id: '', label: t('history.anyone') }, ...authors.map((name) => ({ id: name, label: name }))]}
            onChange={setAuthor}
          />
          <Select
            testId="history-time-select"
            value={days}
            options={[
              { id: '', label: t('history.time.any') },
              { id: '7', label: t('history.last7Days') },
              { id: '30', label: t('history.time.last30') },
              { id: '365', label: t('history.time.lastYear') },
            ]}
            onChange={(next) => {
              setDays(next);
              setSince(next ? Math.floor(Date.now() / 1000) - Number(next) * DAY : undefined);
            }}
          />
        </div>
        {scope === 'since' && !fileShown && log?.branchTotal !== undefined && log.branchTotal >= 2 ? (
          <div className="history-squash">
            <Button
              testId="history-squash-button"
              label={t('squash.button', { count: log.branchTotal })}
              variant="outline"
              size="sm"
              disabled={props.isBusy}
              onClick={() => props.onSquash()}
            />
          </div>
        ) : null}
        {isSelecting ? (
          <div className="history-selection">
            <Button
              testId="history-squash-selected-button"
              label={t('squash.selected', { count: selected.length })}
              variant="outline"
              size="sm"
              disabled={isSquashBlocked}
              onClick={() => props.onSquash(selected)}
            />
            <Button testId="history-selection-clear-button" label={t('diff.clearLines')} variant="ghost" size="sm" onClick={clearSelection} />
          </div>
        ) : null}
      </div>
      {isOutdated && !isLoading ? (
        <button type="button" className="history-newer" data-testid="history-newest-button" onClick={showNewest}>
          <RiArrowUpLine /> {t('history.changed')}
        </button>
      ) : null}
      <div className="list history" data-testid="history-list" ref={scroller} onKeyDown={move}>
        <div className="list-space" style={{ height: virtualizer.getTotalSize() }}>
          {shown.map((item) => {
            const row = rows[item.index];
            if (!row) return null;
            return (
              <div key={item.key} data-index={item.index} ref={virtualizer.measureElement} className="list-item" style={{ transform: `translateY(${item.start}px)` }}>
                {row.kind === 'day' ? (
                  <p className="history-day">
                    {row.through ? <GraphGap through={row.through} lanes={lanes} /> : null}
                    {row.label}
                  </p>
                ) : (
                  <button
                    type="button"
                    className="commit-row"
                    data-key={row.key}
                    data-testid={`history-commit-row-${row.key.slice(0, 7)}`}
                    aria-current={picked?.oid === row.key}
                    aria-pressed={marked.size > 0 ? marked.has(row.key) : undefined}
                    title={row.commit.subject}
                    onClick={(event) => pick(row.commit, event)}
                    {...longPressMenu((x, y, origin) => openMenu(row.commit, x, y, origin))}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      openMenu(row.commit, event.clientX, event.clientY, event.currentTarget);
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
                      event.preventDefault();
                      const box = event.currentTarget.getBoundingClientRect();
                      openMenu(row.commit, box.left + 24, box.bottom, event.currentTarget);
                    }}
                  >
                    {row.graph ? <GraphCell row={row.graph} lanes={lanes} /> : null}
                    <span className="commit-text">
                      <span className="commit-line">
                        <span className="commit-subject">{row.commit.subject || t('history.noMessage')}</span>
                      </span>
                      <span className="commit-line commit-meta">
                        <span className="commit-author">{row.commit.author}</span>
                        <span>
                          · {ago(row.commit.time)}
                          <span className="commit-short-hash"> · {row.key.slice(0, 7)}</span>
                        </span>
                        <RefChips refs={row.commit.refs} max={1} />
                        {remotes.length > 0 && !row.commit.isPushed ? (
                          <RiArrowUpLine className="commit-unpushed" aria-label={t('history.notPushed')} data-testid={`history-unpushed-${row.key.slice(0, 7)}`} />
                        ) : null}
                      </span>
                    </span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {failure ? (
          <Empty testId="history-error" icon={<RiErrorWarningLine />} title={t('history.loadError')} body={`${failure}${count ? ` ${t('history.loadErrorStays')}` : ''}`}>
            <Button testId="history-retry-button" label={t('common.retry')} variant="outline" size="sm" onClick={retry} />
          </Empty>
        ) : !log || (isLoading && !log.isDone) ? (
          <div className="loading">
            <Spinner testId="history-spinner" label={log ? t('history.loadingOlder') : t('history.loading')} />
          </div>
        ) : scope === 'since' && !fileShown && log.base === null ? (
          <Empty testId="history-no-base" icon={<RiGitBranchLine />} title={t('history.noBase.title')} body={t('history.noBase.body')} />
        ) : scope === 'since' && !fileShown && log.from === null ? (
          <Empty
            testId="history-unrelated"
            icon={<RiGitBranchLine />}
            title={t('history.unrelated.title')}
            body={t('history.unrelated.body', { branch: head.branch ?? 'HEAD', base: shortName(log.base ?? '') })}
          />
        ) : count === 0 && log.isFiltered ? (
          <Empty testId="history-no-match" icon={<RiSearchLine />} title={t('history.noMatch')}>
            <Button testId="history-clear-button" label={t('history.clearFilters')} variant="outline" size="sm" onClick={clear} />
          </Empty>
        ) : count === 0 && log.path !== undefined ? (
          <Empty testId="history-file-empty" icon={<RiGitCommitLine />} title={t('history.fileEmpty')} body={t('history.fileEmptyBody', { path: log.path })} />
        ) : count === 0 && scope === 'since' && !fileShown && log.base !== undefined ? (
          <Empty testId="history-since-empty" icon={<RiGitCommitLine />} title={t('history.sinceEmpty.title', { base: shortName(log.base ?? '') })} />
        ) : count === 0 ? (
          <Empty testId="history-empty" icon={<RiGitCommitLine />} title={t('history.empty')} />
        ) : log.isDone && log.isShallow ? (
          <Empty testId="history-shallow" icon={<RiErrorWarningLine />} title={t('history.shallow.title')} body={t('history.shallow.body')}>
            <Button testId="history-fetch-all-button" label={t('history.shallow.fetch')} variant="outline" size="sm" disabled={props.isBusy} onClick={() => void props.onFetchAll().then(reload)} />
          </Empty>
        ) : log.isDone && !log.isFiltered && log.path === undefined && scope === 'since' && !fileShown ? (
          <p className="list-note history-end" data-testid="history-since-end">
            {t('history.sinceEnd', { base: shortName(log.base ?? '') })}
          </p>
        ) : log.isDone && !log.isFiltered && log.path === undefined && scope !== 'since' ? (
          <p className="list-note history-end" data-testid="history-end">
            {t('history.firstCommit')}
          </p>
        ) : null}
        {menu ? <ContextMenu at={menu} onClose={closeMenu} /> : null}
      </div>
      {props.children}
      {/* The end of the whole list says so itself. */}
      {log && count > 0 && (log.isFiltered || log.path !== undefined || log.isCapped) ? (
        <div className="footer" data-testid="history-footer">
          <span>{log.isCapped ? t('history.capped', { summary }) : summary}</span>
        </div>
      ) : null}
    </>
  );
}
