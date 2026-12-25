import { RiArrowUpLine, RiCloseLine, RiErrorWarningLine, RiGitCommitLine, RiSearchLine } from '@remixicon/react';
import { moveListSelection, navigationKey } from '@openchamber/sdk/ui';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { BranchesAnswer, LogCommit, LogRequest } from '../../contract.ts';
import { PathLabel } from '../changes/labels.tsx';
import type { Repo } from '../changes/rows.ts';
import { ContextMenu, type MenuAt } from '../ContextMenu.tsx';
import { FileIcon } from '../icons/FileIcon.tsx';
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

type Row =
  | { kind: 'day'; key: string; label: string; /** The branch lines that pass it. */ through?: number[] }
  | { kind: 'commit'; key: string; commit: LogCommit; graph?: GraphRow };

/** The commits of one repository, newest first. It stands where the change list stands. */
export function HistoryList(props: {
  host: Host;
  repo: Repo;
  items: CommitItems;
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
  const [closeMenu] = useState(() => () => setMenu(undefined));
  const scroller = useRef<HTMLDivElement>(null);
  const focusKey = useRef<string>(null);
  // Once the list has held the kept commit, it closes like any other when it is gone.
  const wasKeptListed = useRef(false);

  const filter: LogFilter = {
    scope: scope === 'head' || scope === 'all' ? scope : { ref: scope },
    query: query || undefined,
    author: author || undefined,
    since,
    file: props.file,
  };
  const version = `${head.branch}:${head.oid}:${refs}`;
  const { log, failure, isLoading, reload, retry, readMore } = useLog(host, root, filter, version);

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

  const move = (event: KeyboardEvent) => {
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
    if (props.opensOnMove) onPick(next.row.commit);
  };

  const openMenu = (commit: LogCommit, x: number, y: number, origin: HTMLElement) =>
    setMenu({ x, y, origin, items: props.items(repo, commit).map((item) => ({ ...item, testId: `history-menu-${item.id}-button` })) });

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
  const number = (value: number) => value.toLocaleString('en-US');
  const found = `${number(count)}${log?.isDone ? '' : '+'}`;
  const noun = count === 1 && log?.isDone ? 'commit' : 'commits';
  let summary = '';
  if (log?.isFiltered) summary = `${found} matching ${noun}`;
  else if (log?.path !== undefined) summary = `${found} ${noun}`;
  else if (log) summary = `${number(count)} of ${number(log.total ?? count)} commits loaded`;

  const fileName = props.file && (log?.path ?? props.file.path);
  return (
    <>
      <div className="history-filters">
        <SearchField testId="history-search" value={search} onChange={setSearch} placeholder="Search message, author or hash" />
        <div className="history-selects">
          {fileName ? (
            <span className="history-file" data-testid="history-file-chip" title={fileName}>
              <FileIcon path={fileName} />
              <PathLabel path={fileName} />
              <IconButton testId="history-file-clear-button" label="Show all files" onClick={props.onClearFile}>
                <RiCloseLine />
              </IconButton>
            </span>
          ) : (
          <Select
            testId="history-scope-select"
            value={scope}
            searchable
            options={[
              { id: 'head', label: 'This branch' },
              { id: 'all', label: 'All branches' },
              ...(branches?.local.map(({ name }) => ({ id: `refs/heads/${name}`, label: name })) ?? []),
              ...(branches?.remote.map(({ name, remote }) => ({ id: `refs/remotes/${remote}/${name}`, label: `${remote}/${name}` })) ?? []),
            ]}
            onChange={setScope}
          />
          )}
          <Select
            testId="history-author-select"
            value={author}
            searchable
            options={[{ id: '', label: 'Anyone' }, ...authors.map((name) => ({ id: name, label: name }))]}
            onChange={setAuthor}
          />
          <Select
            testId="history-time-select"
            value={days}
            options={[
              { id: '', label: 'Any time' },
              { id: '7', label: 'Last 7 days' },
              { id: '30', label: 'Last 30 days' },
              { id: '365', label: 'Last year' },
            ]}
            onChange={(next) => {
              setDays(next);
              setSince(next ? Math.floor(Date.now() / 1000) - Number(next) * DAY : undefined);
            }}
          />
        </div>
      </div>
      {isOutdated && !isLoading ? (
        <button type="button" className="history-newer" data-testid="history-newest-button" onClick={showNewest}>
          <RiArrowUpLine /> The history changed. Show newest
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
                    title={row.commit.subject}
                    onClick={() => onPick(row.commit)}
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
                        <span className="commit-subject">{row.commit.subject || '(no message)'}</span>
                      </span>
                      <span className="commit-line commit-meta">
                        <span className="commit-author">{row.commit.author}</span>
                        <span>
                          · {ago(row.commit.time)}
                          <span className="commit-short-hash"> · {row.key.slice(0, 7)}</span>
                        </span>
                        <RefChips refs={row.commit.refs} max={1} />
                        {remotes.length > 0 && !row.commit.isPushed ? (
                          <RiArrowUpLine className="commit-unpushed" aria-label="Not pushed" data-testid={`history-unpushed-${row.key.slice(0, 7)}`} />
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
          <Empty testId="history-error" icon={<RiErrorWarningLine />} title="Couldn't load history" body={`${failure}${count ? ' The commits already shown stay.' : ''}`}>
            <Button testId="history-retry-button" label="Retry" variant="outline" size="sm" onClick={retry} />
          </Empty>
        ) : !log || (isLoading && !log.isDone) ? (
          <div className="loading">
            <Spinner testId="history-spinner" label={log ? 'Loading older commits…' : 'Loading history…'} />
          </div>
        ) : count === 0 && log.isFiltered ? (
          <Empty testId="history-no-match" icon={<RiSearchLine />} title="No commits match">
            <Button testId="history-clear-button" label="Clear filters" variant="outline" size="sm" onClick={clear} />
          </Empty>
        ) : count === 0 && log.path !== undefined ? (
          <Empty testId="history-file-empty" icon={<RiGitCommitLine />} title="No history yet" body={`${log.path} has not been committed yet.`} />
        ) : count === 0 ? (
          <Empty testId="history-empty" icon={<RiGitCommitLine />} title="No commits yet" />
        ) : log.isDone && log.isShallow ? (
          <Empty testId="history-shallow" icon={<RiErrorWarningLine />} title="History is truncated" body="This clone leaves out older commits. They are on the remote.">
            <Button testId="history-fetch-all-button" label="Fetch full history" variant="outline" size="sm" disabled={props.isBusy} onClick={() => void props.onFetchAll().then(reload)} />
          </Empty>
        ) : log.isDone && !log.isFiltered && log.path === undefined ? (
          <p className="list-note history-end" data-testid="history-end">
            First commit reached
          </p>
        ) : null}
        {menu ? <ContextMenu at={menu} onClose={closeMenu} /> : null}
      </div>
      {props.children}
      {/* The end of the whole list says so itself. */}
      {log && count > 0 && (log.isFiltered || log.path !== undefined || log.isCapped) ? (
        <div className="footer" data-testid="history-footer">
          <span>{log.isCapped ? `${summary}. Only the 1,000 most recent branches are read.` : summary}</span>
        </div>
      ) : null}
    </>
  );
}
