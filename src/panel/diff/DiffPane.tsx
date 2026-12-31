import {
  RiAddLine,
  RiAlertLine,
  RiArrowGoBackLine,
  RiArrowLeftLine,
  RiErrorWarningLine,
  RiFileCodeLine,
  RiFileLine,
  RiFolderLine,
  RiImageLine,
  RiLayoutColumnLine,
  RiSpace,
  RiSubtractLine,
  RiTextWrap,
  RiUserSearchLine,
} from '@remixicon/react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import type { BlockRequest, ChangedFile, DiffAnswer, DiffRow, FileEntry, Group } from '../../contract.ts';
import type { Actions } from '../actions.ts';
import { DiffCount, PathLabel, StatusLetter } from '../changes/labels.tsx';
import { isActionable, isDiscardable, type ListFile } from '../changes/rows.ts';
import { FileIcon } from '../icons/FileIcon.tsx';
import { formatNumber, t, type PanelKey } from '../i18n.ts';
import { Banner, Button, Empty, IconButton, Spinner, TextButton } from '../kit.tsx';
import { fileSize } from '../paths.ts';
import { isTooLong, post, toFailure, type Host, type ServiceFailure } from '../service.ts';
import { BlameView, useBlame } from './Blame.tsx';
import { ConnectedView } from './ConnectedView.tsx';
import { UnifiedView, WrappedSplitView, type BlockControls, type ChangeNav, type ColumnTitle, type Divider, type SelectLine } from './DiffView.tsx';
import { rowKey, useFind } from './Find.tsx';
import { highlightRows } from './highlight.ts';
import { Images } from './Images.tsx';
import { blockRange, splitLines, unifiedLines } from './layout.ts';
import { DEFAULT_DIFF_ZOOM, stepDiffZoom } from './zoom.ts';

export type DiffMode = 'unified' | 'split';
// Narrower than this, each side holds too few characters to read.
const MIN_SPLIT_WIDTH = 480;
// One mouse wheel notch is 100 pixels; a trackpad pinch adds up to it in small moves.
const WHEEL_ZOOM_STEP = 50;
const NO_ROWS: DiffRow[] = [];
/** The chosen lines of one block, in the version of the diff they were chosen in. `anchor` is where a range starts. */
type Chosen = { version: string; block: number; keys: ReadonlySet<string>; anchor: string };
const NONE: ReadonlySet<string> = new Set();
const versionOf = (answer: DiffAnswer) => (answer.kind === 'text' ? `${answer.version.old}:${answer.version.new}` : '');

/** Focuses the button of a line, after `show` has scrolled to it if it is not wholly in view. */
function focusLine(pane: HTMLElement, key: string, show: () => void) {
  const view = pane.querySelector<HTMLElement>('.code');
  if (!view) return;
  const drawn = () => pane.querySelector<HTMLElement>(`[data-line="${key}"]`);
  const line = drawn();
  const [box, frame] = [line?.getBoundingClientRect(), view.getBoundingClientRect()];
  if (box && box.top >= frame.top && box.bottom <= frame.bottom) return line?.focus({ preventScroll: true });
  show();
  if (line) return line.focus({ preventScroll: true });
  // A line far away is drawn only once the view has scrolled to it.
  const observer = new MutationObserver(() => {
    const next = drawn();
    if (!next) return;
    observer.disconnect();
    next.focus({ preventScroll: true });
  });
  observer.observe(view, { childList: true, subtree: true });
}

type Shown = {
  root: string;
  /** Set when the folder holds several repositories. */
  repoName?: string;
  group: Group | 'stash' | 'commit' | 'branch';
  /** The stash a file is read from. Its diff is read only. */
  stash?: { oid: string; isUntracked: boolean };
  /** The commit a file is read from, and the parent it is compared with. Its diff is read only. */
  commit?: { oid: string; parent?: string };
  /** Where the branch left its base, which a file is compared with. Its diff is read only. */
  compare?: { from: string };
  /** The commit checked out, where the file is read from disk. Who wrote its lines changes with it. */
  head?: string | null;
  file: ListFile & Partial<Pick<FileEntry, 'fingerprint'>>;
  isPartlyStaged: boolean;
};

type Props = {
  host: Host;
  shown: Shown | null;
  mode: DiffMode;
  banners: ReactNode;
  viewId: string;
  isBusy: boolean;
  actions: Actions;
  onMode: (mode: DiffMode) => void;
  /** Long lines wrap. Otherwise they scroll sideways. */
  isWrapped: boolean;
  onWrap: (isWrapped: boolean) => void;
  /** Lines that differ only in whitespace read as unchanged. */
  isSpaceHidden: boolean;
  onHideSpace: (isSpaceHidden: boolean) => void;
  /** How large the diff body stands, as a multiple of the app's code size. */
  diffZoom: number;
  onDiffZoom: (diffZoom: number) => void;
  divider: Divider;
  /** Opens a commit in History, with the diff of one of its files. */
  onOpenCommit: (root: string, oid: string, file: ChangedFile) => void;
  onBack?: () => void;
  /** The list beside it is empty and says so, and there is nothing to select. */
  hasNoFiles?: boolean;
};

export function DiffPane(props: Props) {
  if (!props.shown) {
    return (
      <div className="pane" data-testid="diff-pane">
        {props.banners}
        {props.hasNoFiles ? null : <Empty testId="diff-empty" icon={<RiFileCodeLine />} title={t('diff.selectFile')} />}
      </div>
    );
  }
  // A new file starts at the top. A reload of the same file keeps its place.
  const { root, group, stash, commit, compare, file } = props.shown;
  const source = compare ? compare.from : commit ? `${commit.oid}:${commit.parent}` : `${stash?.oid}:${stash?.isUntracked}`;
  return <FileDiff key={`${root}:${group}:${source}:${file.path}`} {...props} shown={props.shown} />;
}

function useHasSplitRoom() {
  const ref = useRef<HTMLDivElement>(null);
  const [hasRoom, setHasRoom] = useState(false);
  useLayoutEffect(() => {
    const pane = ref.current;
    if (!pane) return;
    const measure = () => setHasRoom(pane.clientWidth >= MIN_SPLIT_WIDTH);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);
  return { ref, hasRoom };
}

const BACK_LABELS: Record<Shown['group'], PanelKey> = {
  unstaged: 'diff.back.changes',
  staged: 'diff.back.changes',
  stash: 'diff.back.stashes',
  commit: 'diff.back.commit',
  branch: 'diff.back.compare',
};

function FileDiff({ host, shown, viewId, isBusy, actions, onMode, isWrapped, onWrap, isSpaceHidden, onHideSpace, diffZoom, onDiffZoom, divider, onOpenCommit, onBack, ...props }: Props & { shown: Shown }) {
  const { ref, hasRoom } = useHasSplitRoom();
  const { root, repoName, group, stash, commit, compare, file, isPartlyStaged } = shown;
  const isEditable = group === 'staged' || group === 'unstaged';
  const isMovable = isEditable && isActionable(file);
  const hasTextDiff = file.kind !== 'nested';
  const [isForced, setForced] = useState(false);
  const [retries, setRetries] = useState(0);
  const [change, setChange] = useState(0);
  const top = useRef<ChangeNav['top']['current']>(null);
  const [navSlot, setNavSlot] = useState<HTMLElement | null>(null);
  // Kept with how it was asked, as the block buttons belong to the answer and not to the button.
  const [loaded, setLoaded] = useState<{ answer: DiffAnswer; isSpaceHidden: boolean }>();
  const answer = loaded?.answer;
  const bodyRef = useRef<HTMLDivElement>(null);
  const [failure, setFailure] = useState<ServiceFailure>();
  // Why the last block action was refused.
  const [refused, setRefused] = useState<'STALE' | 'UNSUPPORTED' | 'TOO_LONG'>();
  const [chosen, setChosen] = useState<Chosen>();
  // Set after an action on chosen lines: where the first of them stood, and in which version of the diff.
  const refocus = useRef<{ index: number; version: string }>(null);

  useEffect(() => {
    if (!hasTextDiff) return;
    let isCurrent = true;
    const request = { repo: root, path: file.path, origPath: file.origPath, force: isForced, ignoreWhitespace: isSpaceHidden };
    const [route, source] = compare
      ? ['/compare/diff', compare]
      : stash ? ['/stash/diff', stash] : commit ? ['/commit/diff', commit] : ['/diff', { group }];
    post<DiffAnswer>(host, route, { ...request, ...source }).then(
      (next) => {
        if (!isCurrent) return;
        setLoaded({ answer: next, isSpaceHidden });
        setFailure(undefined);
        // A choice is of line numbers, which mean something else in other content.
        setChosen((last) => (last?.version === versionOf(next) ? last : undefined));
      },
      (error) => isCurrent && setFailure(toFailure(error)),
    );
    return () => {
      isCurrent = false;
    };
  }, [host, root, group, file.path, file.origPath, file.fingerprint, hasTextDiff, isForced, isSpaceHidden, retries]);

  const rows = answer?.kind === 'text' ? answer.rows : undefined;
  // A new or deleted file has nothing to stand beside.
  const canSplit = hasRoom && rows?.some(({ type }) => type !== rows[0]?.type || type === 'same') === true;
  const mode = canSplit ? props.mode : 'unified';
  const unified = useMemo(() => (rows && mode === 'unified' ? unifiedLines(rows) : []), [rows, mode]);
  const split = useMemo(() => (rows && mode === 'split' ? splitLines(rows) : []), [rows, mode]);
  const tokens = useMemo(() => highlightRows(file.path, rows ?? []), [file.path, rows]);
  const titles = columnTitles(group, isPartlyStaged);

  // New, deleted and staged files have no lines of an earlier writer to name.
  const isBlamable = (group === 'unstaged' || group === 'branch' || group === 'commit') && hasTextDiff && !['A', '?', 'D'].includes(file.status);
  const [isBlameOn, setBlameOn] = useState(false);
  const isBlame = isBlameOn && isBlamable;
  const blame = useBlame(
    host,
    isBlame ? { repo: root, path: file.path, oid: commit?.oid } : undefined,
    `${shown.head}:${file.fingerprint}`,
  );
  const blameTokens = useMemo(() => highlightRows(file.path, blame.rows ?? []), [file.path, blame.rows]);
  const showsBlameButton = isBlamable && (isBlame || answer?.kind === 'text' || answer?.kind === 'large');
  const showsCode = isBlame
    ? !blame.failure && blame.answer?.kind === 'text' && (blame.rows?.length ?? 0) > 0
    : !failure && answer?.kind === 'text' && !answer.isWhitespaceOnly && answer.rows.length > 0;
  const zoomLabel = `${Math.round(diffZoom * 100)}%`;
  const zoomOut = stepDiffZoom(diffZoom, -1);
  const zoomIn = stepDiffZoom(diffZoom, 1);
  // Ctrl or Cmd plus the wheel is caught here, so the app keeps its own size around the diff.
  useEffect(() => {
    const pane = ref.current;
    if (!pane || !showsCode) return;
    let distance = 0;
    const wheel = (event: WheelEvent) => {
      if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      event.preventDefault();
      if (event.deltaY === 0) return;
      const delta = event.deltaY * (event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? 400 : 1);
      if (Math.sign(delta) !== Math.sign(distance)) distance = 0;
      distance += delta;
      if (Math.abs(distance) < WHEEL_ZOOM_STEP) return;
      distance = 0;
      const next = stepDiffZoom(diffZoom, delta < 0 ? 1 : -1);
      if (next !== diffZoom) onDiffZoom(next);
    };
    pane.addEventListener('wheel', wheel, { passive: false });
    return () => pane.removeEventListener('wheel', wheel);
  }, [showsCode, diffZoom, onDiffZoom, ref]);
  // The lines the view shows, in the order Find steps through them.
  const diffRows = useMemo(
    () =>
      mode === 'unified'
        ? unified.flatMap((line) => (line.kind === 'row' ? [line.row] : []))
        : split.flatMap(({ old, new: added }) => (old === added ? (old ?? []) : [old, added].flatMap((row) => row ?? []))),
    [mode, unified, split],
  );
  const find = useFind(isBlame ? (blame.rows ?? NO_ROWS) : diffRows, bodyRef);

  const SideBySide = isWrapped ? WrappedSplitView : ConnectedView;

  const copyPath = () =>
    host.writeClipboard(file.path).catch((error) => host.toast({ kind: 'error', message: t('diff.copyPathError', { path: file.path, message: toFailure(error).message }) }));
  const copyButton = <Button testId="diff-copy-path-button" label={t('diff.copyPath')} variant="outline" size="sm" onClick={() => void copyPath()} />;

  const nav = { slot: navSlot, change, onChange: setChange, top };

  // Only a modified text file has blocks that can be taken apart. Without whitespace they are not the ones Git would stage.
  const hasBlocks =
    isEditable && !isSpaceHidden && !loaded?.isSpaceHidden && file.kind === 'file' && file.status === 'M' && answer?.kind === 'text' && answer.version.old !== null;
  const selection = hasBlocks && !isBlame ? chosen : undefined;
  const chosenRows = selection ? diffRows.filter((row) => selection.keys.has(rowKey(row))) : [];

  const runBlock = async (block: number, action: BlockRequest['action'], lines?: BlockRequest['lines']) => {
    if (answer?.kind !== 'text' || answer.version.old === null || !isEditable) return;
    const request: BlockRequest = {
      repo: root,
      path: file.path,
      group,
      action,
      version: { old: answer.version.old, new: answer.version.new },
      block: blockRange(answer.rows, block),
      lines,
      viewId,
    };
    if (isTooLong(request)) {
      refocus.current = null;
      return setRefused('TOO_LONG');
    }
    setRefused(undefined);
    const failed = await actions.write(`${action} the ${lines ? 'lines' : 'block'}`, () => post(host, '/block', request), ['STALE', 'UNSUPPORTED']);
    if (failed) refocus.current = null;
    if (failed?.code === 'STALE' || failed?.code === 'UNSUPPORTED') setRefused(failed.code);
    else if (!failed) setChosen(undefined);
  };

  /**
   * The changed lines from the anchor to a line of its block. Side by side the range goes by the rows as they
   * stand: within one side only that side's lines, and from one side to the other both sides of those rows.
   */
  const rangeBetween = (anchor: string, row: DiffRow) => {
    const isOfBlock = (other: DiffRow | undefined): other is DiffRow => other !== undefined && other.type !== 'same' && row.type !== 'same' && other.block === row.block;
    const lines = mode === 'split' ? split.map(({ old, new: added }) => [old, added].filter(isOfBlock)) : (rows ?? []).filter(isOfBlock).map((other) => [other]);
    const at = (key: string) => lines.findIndex((line) => line.some((other) => rowKey(other) === key));
    const [from = 0, to = 0] = [at(anchor), at(rowKey(row))].sort((a, b) => a - b);
    const start = lines.flat().find((other) => rowKey(other) === anchor);
    const isOneSide = mode === 'split' && start?.type === row.type;
    return lines.slice(from, to + 1).flat().filter((other) => !isOneSide || other.type === row.type);
  };

  const pickLine: SelectLine = (row, isRange) => {
    if (row.type === 'same' || !answer) return;
    const [version, key] = [versionOf(answer), rowKey(row)];
    setChosen((last) => {
      // A choice stays inside one block.
      const within = last?.version === version && last.block === row.block ? last : undefined;
      const keys = new Set(within?.keys);
      if (isRange && within) {
        for (const other of rangeBetween(within.anchor, row)) keys.add(rowKey(other));
      } else if (!keys.delete(key)) keys.add(key);
      if (keys.size === 0) return undefined;
      return { version, block: row.block, keys, anchor: isRange && within ? within.anchor : key };
    });
  };
  const latestPick = useRef(pickLine);
  latestPick.current = pickLine;
  const [onSelect] = useState(() => (...args: Parameters<SelectLine>) => latestPick.current(...args));

  const blocks: BlockControls | undefined = hasBlocks
    ? {
        group,
        isBusy,
        onAction: (block, action) => {
          if (action === 'discard') actions.discardPart(root, file.path, 'this block', () => void runBlock(block, action));
          else void runBlock(block, action);
        },
        selected: selection?.keys ?? NONE,
        onSelect,
      }
    : undefined;

  const lineCount = count(chosenRows.length, 'line');
  const runLines = (action: BlockRequest['action']) => {
    if (!selection) return;
    const lines = {
      old: chosenRows.flatMap((row) => (row.type === 'old' ? [row.oldNo] : [])),
      new: chosenRows.flatMap((row) => (row.type === 'new' ? [row.newNo] : [])),
    };
    // All of a block goes as the block, which keeps a large one within the size of a request.
    const isAll = rows?.filter((row) => row.type !== 'same' && row.block === selection.block).length === chosenRows.length;
    const index = rows?.findIndex((row) => selection.keys.has(rowKey(row))) ?? 0;
    const run = () => {
      refocus.current = { index, version: selection.version };
      void runBlock(selection.block, action, isAll ? undefined : lines);
    };
    if (action === 'discard') actions.discardPart(root, file.path, lineCount, run);
    else run();
  };
  const goToLine = (row: DiffRow) => {
    if (ref.current) focusLine(ref.current, rowKey(row), () => find.show(row));
  };
  const clearLines = () => {
    setChosen(undefined);
    setRefused((last) => (last === 'TOO_LONG' ? undefined : last));
    const anchor = diffRows.find((row) => rowKey(row) === selection?.anchor);
    if (anchor) goToLine(anchor);
  };
  // The bar is gone after its action, so the focus goes to the changed line now nearest to where it acted.
  useEffect(() => {
    const [pending, body] = [refocus.current, bodyRef.current];
    // A dialog that is still open would not let the focus out.
    if (!pending || !body || document.querySelector('dialog[open]')) return;
    const active = document.activeElement;
    // The user has moved on.
    if (active && active !== document.body && active !== body && !active.closest('.line-bar')) {
      refocus.current = null;
      return;
    }
    // Until the changed file has been read, the focus waits on the diff.
    if (!answer || versionOf(answer) === pending.version) return body.focus();
    refocus.current = null;
    const changed = (rows ?? []).flatMap((row, index) => (row.type === 'same' ? [] : [{ row, index, away: Math.abs(index - pending.index) }]));
    // Of two equally near, the one that follows.
    const nearest = changed.sort((a, b) => a.away - b.away || b.index - a.index)[0];
    if (nearest && hasBlocks) goToLine(nearest.row);
    else body.focus();
  });
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const pane = ref.current;
    if (!pane || !target || target.closest('.find-bar')) return;
    if (event.key === 'Escape' && selection) {
      // Find leaves this press alone, and closes with the next one.
      event.preventDefault();
      clearLines();
      return;
    }
    const row = diffRows.find((other) => rowKey(other) === target.dataset.line);
    if (!row || row.type === 'same') return;
    // From a line number, Tab goes to what can be done with the chosen lines, past all the other lines.
    if (event.key === 'Tab' && !event.shiftKey && selection) {
      event.preventDefault();
      pane.querySelector<HTMLElement>('.line-bar button:not(:disabled)')?.focus();
      return;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const by = event.key === 'ArrowUp' ? -1 : 1;
    // Side by side, the arrows stay on their side.
    const lines = diffRows.filter((other) => (mode === 'split' ? other.type === row.type : other.type !== 'same'));
    const next = lines[lines.indexOf(row) + by];
    if (!next || next.type === 'same') return;
    if (event.shiftKey && next.block === row.block) {
      if (selection?.block !== row.block) onSelect(row, false);
      onSelect(next, true);
    }
    goToLine(next);
  };
  let body: ReactNode;

  const blameBody = () => {
    if (blame.failure) {
      return (
        <Empty testId="blame-error" icon={<RiErrorWarningLine />} title={t('blame.errorTitle')} body={blame.failure}>
          <Button testId="blame-retry-button" label={t('common.retry')} variant="outline" size="sm" onClick={blame.retry} />
        </Empty>
      );
    }
    const result = blame.answer;
    if (!result) {
      return (
        <div className="loading" data-testid="blame-loading">
          <Spinner testId="blame-spinner" label={t('blame.loading')} />
        </div>
      );
    }
    if (result.kind === 'binary') {
      return <Empty testId="blame-binary" icon={<RiImageLine />} title={t('diff.binaryNotShown')} body={`${file.path} · ${fileSize(result.bytes)}.`} />;
    }
    if (result.kind === 'too-large') {
      return <Empty testId="blame-too-large" icon={<RiFileLine />} title={t('blame.tooLargeTitle')} body={t('diff.tooBigBody', { path: file.path })} />;
    }
    if (result.kind === 'not-a-file') return <Empty testId="blame-not-a-file" icon={<RiFolderLine />} title={t('blame.filesOnly')} />;
    if (!blame.rows?.length) return <Empty testId="blame-empty" icon={<RiFileLine />} title={t('blame.empty')} />;
    return (
      <BlameView
        key={`${isWrapped}:${diffZoom}`}
        blame={result}
        rows={blame.rows}
        tokens={blameTokens}
        isWrapped={isWrapped}
        zoom={diffZoom}
        top={top}
        jump={find.jump}
        onOpen={({ oid, path, previousPath }) =>
          onOpenCommit(root, oid, {
            path,
            ...(previousPath && previousPath !== path ? { origPath: previousPath } : {}),
            status: !previousPath ? 'A' : previousPath === path ? 'M' : 'R',
            additions: null,
            deletions: null,
          })
        }
      />
    );
  };

  if (isBlame) {
    body = blameBody();
  } else if (file.kind === 'nested') {
    body = <Empty testId="diff-nested" icon={<RiFolderLine />} title={t('changes.nestedRepo')} />;
  } else if (failure) {
    body = (
      <Empty testId="diff-error" icon={<RiAlertLine />} title={t('diff.loadErrorTitle')} body={failure.message}>
        <Button testId="diff-retry-button" label={t('common.retry')} variant="outline" size="sm" onClick={() => setRetries((count) => count + 1)} />
      </Empty>
    );
  } else if (!answer) {
    body = (
      <div className="loading" data-testid="diff-loading">
        <Spinner testId="diff-spinner" label={t('diff.loading')} />
      </div>
    );
  } else if (answer.kind === 'text' && answer.isWhitespaceOnly) {
    body = (
      <Empty testId="diff-whitespace-only" icon={<RiSpace />} title={t('diff.whitespaceOnlyTitle')} body={t('diff.whitespaceOnlyBody')}>
        <Button testId="diff-show-whitespace-button" label={t('diff.showWhitespace')} variant="outline" size="sm" onClick={() => onHideSpace(false)} />
      </Empty>
    );
  } else if (answer.kind === 'text' && answer.rows.length === 0) {
    body = (
      <Empty
        testId="diff-unchanged"
        icon={<RiFileLine />}
        title={t('diff.noTextChanges')}
        body={answer.renamedFrom ? t('diff.renamedSame', { from: answer.renamedFrom }) : undefined}
      />
    );
  } else if (answer.kind === 'text') {
    body = (
      <>
        {answer.lineEndings ? (
          <div className="diff-note">
            <Banner testId="diff-line-endings" tone="warning" title={t('diff.lineEndings', { endings: answer.lineEndings })} />
          </div>
        ) : null}
        {refused === 'STALE' ? (
          <div className="diff-note diff-refused" data-testid="diff-stale">
            <span>{t('diff.stale')}</span>
            <Button
              testId="diff-reload-button"
              label={t('diff.reload')}
              variant="outline"
              size="sm"
              onClick={() => {
                setRefused(undefined);
                setRetries((count) => count + 1);
              }}
            />
          </div>
        ) : null}
        {refused === 'TOO_LONG' ? (
          <div className="diff-note">
            <Banner testId="diff-too-long" tone="warning" title={t('diff.tooLong')} />
          </div>
        ) : null}
        {refused === 'UNSUPPORTED' ? (
          <div className="diff-note">
            <Banner testId="diff-unsupported" tone="warning" title={t('diff.unsupported')} />
          </div>
        ) : null}
        {/* The heights measured for wrapped lines do not hold for other lines, so switching starts a new view. */}
        {mode === 'unified' ? (
          <UnifiedView key={`${isWrapped}:${loaded?.isSpaceHidden}:${diffZoom}`} isWrapped={isWrapped} zoom={diffZoom} lines={unified} tokens={tokens} nav={nav} blocks={blocks} jump={find.jump} />
        ) : (
          <SideBySide
            key={`${String(loaded?.isSpaceHidden)}:${diffZoom}`}
            lines={split}
            tokens={tokens}
            left={titles.left}
            right={titles.right}
            divider={divider}
            nav={nav}
            blocks={blocks}
            jump={find.jump}
            zoom={diffZoom}
          />
        )}
      </>
    );
  } else if (answer.kind === 'large') {
    body = (
      <Empty
        testId="diff-large"
        icon={<RiFileLine />}
        title={t('diff.largeTitle')}
        body={t('diff.largeBody', { count: answer.changedLines })}
      >
        <Button testId="diff-load-button" label={t('diff.load')} variant="outline" size="sm" onClick={() => setForced(true)} />
      </Empty>
    );
  } else if (answer.kind === 'too-large') {
    body = (
      <Empty testId="diff-too-large" icon={<RiFileLine />} title={t('diff.tooLargeTitle')} body={t('diff.tooBigBody', { path: file.path })}>
        {copyButton}
      </Empty>
    );
  } else if (answer.kind === 'binary' && answer.images) {
    const { old, new: added } = answer.images;
    body = (
      <Images
        path={file.path}
        sides={[
          ...(old ? [{ id: 'old' as const, title: titles.left.name, image: old }] : []),
          ...(added ? [{ id: 'new' as const, title: titles.right.name, image: added }] : []),
        ]}
      />
    );
  } else if (answer.kind === 'binary') {
    body = (
      <Empty
        testId="diff-binary"
        icon={<RiFileLine />}
        title={t('diff.binaryNotShown')}
        body={t('diff.binaryBody', { path: file.path, size: fileSize(answer.bytes) })}
      >
        {copyButton}
      </Empty>
    );
  } else if (answer.kind === 'mode') {
    body = <Empty testId="diff-mode" icon={<RiFileLine />} title={t('diff.modeTitle')} body={t(answer.to === '100755' ? 'diff.modeNow' : 'diff.modeNot', { from: answer.from, to: answer.to })} />;
  } else {
    const { title, commits } = submoduleChange(file.path, answer.from, answer.to);
    body = <Empty testId="diff-submodule" icon={<RiFolderLine />} title={title} body={t('diff.submoduleBody', { commits })} />;
  }

  const target = [{ root, files: [file] }];
  // With no line left it stays, so that hiding can be turned off.
  const showsSpaceButton = answer?.kind === 'text' && (answer.rows.length > 0 || isSpaceHidden);
  const zoomStyle: CSSProperties & { '--diff-zoom': string } = { '--diff-zoom': String(diffZoom) };

  return (
    <div className="pane" data-testid="diff-pane" ref={ref} onKeyDown={onKeyDown} style={zoomStyle}>
      <div className="pane-header">
        {onBack ? (
          <IconButton testId="diff-back-button" label={t(BACK_LABELS[group])} onClick={onBack}>
            <RiArrowLeftLine />
          </IconButton>
        ) : null}
        <StatusLetter status={file.status} />
        <FileIcon path={file.path} />
        {repoName ? (
          <span className="pane-repo" data-testid="diff-repo">
            {repoName}
          </span>
        ) : null}
        <span className="pane-title" data-testid="diff-title" title={file.path}>
          <PathLabel path={file.path} from={file.origPath} status={file.status} />
        </span>
        <span className="pane-tools diff-tools">
          <DiffCount additions={file.additions} deletions={file.deletions} />
          <span className="change-nav" ref={setNavSlot} />
          <span className="pane-views">
            {(isBlame ? blame.rows?.length : rows?.length) ? (
              <IconButton testId="diff-wrap-button" label={t('diff.wrap')} isPressed={isWrapped} onClick={() => onWrap(!isWrapped)}>
                <RiTextWrap />
              </IconButton>
            ) : null}
            {/* What Blame has no use for is off but keeps its place, so that the button that ends it stays under the pointer. */}
            {showsSpaceButton ? (
              <IconButton testId="diff-whitespace-button" label={t('diff.hideWhitespace')} disabled={isBlame} isPressed={isSpaceHidden} onClick={() => onHideSpace(!isSpaceHidden)}>
                <RiSpace />
              </IconButton>
            ) : null}
            {canSplit ? (
              <IconButton
                testId="diff-split-button"
                label={t('diff.sideBySide')}
                disabled={isBlame}
                isPressed={mode === 'split'}
                onClick={() => onMode(mode === 'split' ? 'unified' : 'split')}
              >
                <RiLayoutColumnLine />
              </IconButton>
            ) : null}
            {showsBlameButton ? (
              <IconButton testId="diff-blame-button" label={t('diff.blame')} isPressed={isBlame} onClick={() => setBlameOn(!isBlame)}>
                <RiUserSearchLine />
              </IconButton>
            ) : null}
            {showsCode ? (
              <span className="zoom-controls" role="group" aria-label={t('diff.zoom')}>
                <IconButton testId="diff-zoom-out-button" label={t('diff.zoomOut')} disabled={zoomOut === diffZoom} onClick={() => onDiffZoom(zoomOut)}>
                  <RiSubtractLine />
                </IconButton>
                <button
                  type="button"
                  className="zoom-value"
                  data-testid="diff-zoom-reset-button"
                  title={t('diff.zoomReset', { percent: zoomLabel })}
                  aria-label={t('diff.zoomReset', { percent: zoomLabel })}
                  onClick={() => onDiffZoom(DEFAULT_DIFF_ZOOM)}
                >
                  {zoomLabel}
                </button>
                <IconButton testId="diff-zoom-in-button" label={t('diff.zoomIn')} disabled={zoomIn === diffZoom} onClick={() => onDiffZoom(zoomIn)}>
                  <RiAddLine />
                </IconButton>
              </span>
            ) : null}
          </span>
          {isMovable ? (
            <span className="pane-stage">
              {group === 'unstaged' && isDiscardable(file) ? (
                <IconButton testId="diff-discard-button" label={t('diff.discardChanges')} disabled={isBusy} onClick={() => actions.discard(target)}>
                  <RiArrowGoBackLine />
                </IconButton>
              ) : null}
              <button
                type="button"
                className="stage-button"
                data-testid={group === 'staged' ? 'diff-unstage-button' : 'diff-stage-button'}
                aria-label={t(group === 'staged' ? 'diff.unstageFile' : 'diff.stageFile')}
                title={t(group === 'staged' ? 'diff.unstageFile' : 'diff.stageFile')}
                disabled={isBusy}
                onClick={() => void actions.move(group, target)}
              >
                {group === 'staged' ? <RiSubtractLine /> : <RiAddLine />}
                <span className="stage-word">{group === 'staged' ? t('changes.action.unstage') : t('changes.action.stage')}</span>
              </button>
            </span>
          ) : null}
        </span>
        {/* In the place of the tools, so that nothing in the diff moves and no button appears under the pointer. */}
        {selection ? (
          <div className="line-bar" role="toolbar" aria-label={t('diff.selectedLines')} data-testid="diff-line-bar">
            {group === 'staged' ? (
              <TextButton testId="diff-line-unstage-button" isPrimary label={t('diff.unstageLines', { count: lineCount })} disabled={isBusy} onClick={() => runLines('unstage')}>
                <LineAction verb={t('changes.action.unstage')} count={chosenRows.length} />
              </TextButton>
            ) : (
              <>
                <TextButton testId="diff-line-stage-button" isPrimary label={t('diff.stageLines', { count: lineCount })} disabled={isBusy} onClick={() => runLines('stage')}>
                  <LineAction verb={t('changes.action.stage')} count={chosenRows.length} />
                </TextButton>
                <TextButton testId="diff-line-discard-button" label={t('diff.discardLines', { count: lineCount })} disabled={isBusy} onClick={() => runLines('discard')}>
                  <LineAction verb={t('changes.action.discard')} count={chosenRows.length} />
                </TextButton>
              </>
            )}
            <TextButton testId="diff-line-clear-button" onClick={clearLines}>
              {t('diff.clearLines')}
            </TextButton>
          </div>
        ) : null}
      </div>
      {props.banners}
      <div className="pane-body" tabIndex={-1} ref={bodyRef}>
        {find.bar}
        {body}
      </div>
    </div>
  );
}

/** Staged compares the last commit with the index, and Changes compares the index with the file. */
function columnTitles(group: Shown['group'], isPartlyStaged: boolean): { left: ColumnTitle; right: ColumnTitle } {
  const head: ColumnTitle = { name: t('diff.col.lastCommit'), note: 'HEAD' };
  const index: ColumnTitle = { name: t('diff.col.stagedVersion'), note: 'Index' };
  if (group === 'commit') return { left: { name: t('diff.col.before'), note: t('diff.note.parent') }, right: { name: t('diff.col.after'), note: t('diff.note.thisCommit') } };
  if (group === 'stash') return { left: { name: t('diff.col.before'), note: t('diff.note.parent') }, right: { name: t('diff.col.stashedVersion') } };
  const right: ColumnTitle = { name: t('diff.col.yourFile'), note: t('diff.note.workingTree') };
  if (group === 'branch') return { left: { name: t('diff.col.branchStart'), note: t('diff.note.mergeBase') }, right };
  if (group === 'staged') return { left: head, right: index };
  return { left: isPartlyStaged ? index : head, right };
}

/** An empty side is a submodule that was added or removed. Equal sides have edits that are not committed. */
function submoduleChange(path: string, from: string, to: string): { title: string; commits: string } {
  if (!from) return { title: t('diff.submodule.added', { path }), commits: t('diff.submodule.at', { oid: to }) };
  if (!to) return { title: t('diff.submodule.removed', { path }), commits: t('diff.submodule.wasAt', { oid: from }) };
  if (from === to) return { title: t('diff.submodule.edited', { path }), commits: t('diff.submodule.stillAt', { oid: to }) };
  return { title: t('diff.submodule.moved', { path }), commits: `${from} → ${to}.` };
}

/** A narrow header has no room for the word after the number. The button's label keeps it. */
function LineAction({ verb, count: amount }: { verb: string; count: number }) {
  return (
    <span>
      {verb} {formatNumber(amount)}
      <span className="line-word"> {t('diff.lineCount', { count: amount })}</span>
    </span>
  );
}

function count(amount: number, noun: string): string {
  return `${amount.toLocaleString('en-US')} ${noun}${amount === 1 ? '' : 's'}`;
}
