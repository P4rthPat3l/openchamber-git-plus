import {
  RiAddLine,
  RiArrowDownSLine,
  RiArrowGoBackLine,
  RiArrowLeftLine,
  RiArrowRightLine,
  RiArrowRightSLine,
  RiFolderLine,
  RiGitBranchLine,
  RiGitRepositoryLine,
  RiMoreLine,
  RiSubtractLine,
  RiUploadCloud2Line,
} from '@remixicon/react';
import { moveListSelection, navigationKey } from '@openchamber/sdk/ui';
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import { useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref } from 'react';
import type { RepoState } from '../../contract.ts';
import { fileCountLabel, type Actions, type Target } from '../actions.ts';
import { ContextMenu, longPressMenu, type MenuAt, type MenuItem } from '../ContextMenu.tsx';
import { sideLabels } from '../conflicts/labels.ts';
import { formatNumber, t } from '../i18n.ts';
import { FileIcon } from '../icons/FileIcon.tsx';
import { DiffCount, PathLabel, StatusLetter, SyncCounts } from './labels.tsx';
import { IconButton } from '../kit.tsx';
import { isActionable, isDiscardable, type ListFile, type ListGroup, type ListRow, type Selection } from './rows.ts';

const GROUP_LABELS = {
  conflicted: 'changes.group.conflicted',
  staged: 'changes.group.staged',
  unstaged: 'changes.group.changes',
} as const;

const canDiscard = (targets: Target[]) => targets.some(({ files }) => files.some(isDiscardable));

/** The rows that stay at the top while what is under them scrolls. */
const isHeading = (row: ListRow | undefined) => (row?.kind === 'group' && !row.repo) || (row?.kind === 'repo' && row.group === 'all');

type FileRow = Extract<ListRow, { kind: 'file' }>;

/** What a row needs to act on its files. */
type RowProps = {
  selection: Selection | null;
  marked: ReadonlySet<string>;
  isBusy: boolean;
  isFiltered: boolean;
  actions: Actions;
  onResolve: (root: string, path: string, side: 'current' | 'incoming') => void;
  onToggle: (key: string) => void;
  onBranches: (root: string, origin: HTMLElement) => void;
  onRepoMenu: (root: string, x: number, y: number, origin: HTMLElement) => void;
  onPublish: (root: string) => void;
  onPick: (row: FileRow, event: MouseEvent) => void;
  onMenu: (row: FileRow, x: number, y: number, origin: HTMLElement) => void;
  /** The files a row's own buttons work on: all marked ones of its group, when it is one of them. */
  filesFor: (row: FileRow) => Target[];
  markedTargetsFor: (group: ListGroup) => Target[];
};

/** Changes and staged changes scroll on their own. A low frame has room for one list, with both in it. */
export type ListPane = 'changes' | 'staged' | 'all';

/** What one list asks of the other. */
export type ListHandle = { enter: (end: 'first' | 'last') => void };

/**
 * A virtualized list of changed files. The group header at the top stays in place.
 * Arrow keys step through the files, and open each one when the diff sits beside the list.
 */
export function ChangeList(props: {
  ref: Ref<ListHandle>;
  pane: ListPane;
  rows: ListRow[];
  /** The dragged height of the staged list. Without it the list is as tall as its files, within its share. */
  height?: number | null;
  /** An arrow key went past the last or first file. */
  onLeave: (to: 'next' | 'previous') => void;
  selection: Selection | null;
  onSelect: (selection: Selection) => void;
  onToggle: (key: string) => void;
  isTree: boolean;
  opensOnMove: boolean;
  isFiltered: boolean;
  isBusy: boolean;
  actions: Actions;
  onStash: (root: string, file: ListFile) => void;
  onHistory: (root: string, file: ListFile) => void;
  onResolve: (root: string, path: string, side: 'current' | 'incoming') => void;
  onBranches: (root: string, origin: HTMLElement) => void;
  onRepoMenu: (root: string, x: number, y: number, origin: HTMLElement) => void;
  onPublish: (root: string) => void;
}) {
  const { rows, actions } = props;
  // Rows picked with Ctrl or Shift, and the one a Shift click reaches from.
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<string>(null);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const fileRows = rows.filter((row) => row.kind === 'file');
  const closeMenu = useRef(() => setMenu(null)).current;

  const { selection } = props;
  // The row of the open file, which is in this list or in the other one.
  const openKey = selection && `${selection.group}:${selection.root}:${selection.path}`;
  const isOpenHere = fileRows.some(({ key }) => key === openKey);
  // Opening a file of the other list ends the choice made here. A file that was open before the choice does not.
  const [lastOpenKey, setLastOpenKey] = useState(openKey);
  if (openKey !== lastOpenKey) {
    setLastOpenKey(openKey);
    if (openKey && !isOpenHere) setMarked(new Set());
  }

  const open = (row: FileRow) => props.onSelect({ root: row.root, group: row.group, path: row.file.path });

  const pick = (row: FileRow, event: MouseEvent) => {
    if (event.shiftKey) {
      const from = fileRows.findIndex(({ key }) => key === anchor.current);
      const to = fileRows.indexOf(row);
      const range = fileRows.slice(Math.min(from < 0 ? to : from, to), Math.max(from, to) + 1);
      return setMarked(new Set(range.map(({ key }) => key)));
    }
    anchor.current = row.key;
    if (event.ctrlKey || event.metaKey) {
      const next = new Set(marked);
      // The open file is the first one picked.
      if (next.size === 0 && openKey && isOpenHere) next.add(openKey);
      if (!next.delete(row.key)) next.add(row.key);
      return setMarked(next);
    }
    setMarked(new Set([row.key]));
    open(row);
  };

  const rowsFor = (row: FileRow) =>
    marked.has(row.key) ? fileRows.filter((other) => marked.has(other.key) && other.group === row.group) : [row];

  const toTargets = (chosen: FileRow[]): Target[] => {
    const roots = new Map<string, Target>();
    for (const { root, file } of chosen) {
      if (!isActionable(file)) continue;
      const target = roots.get(root) ?? { root, files: [] };
      target.files.push(file);
      roots.set(root, target);
    }
    return [...roots.values()];
  };

  const targetsFor = (row: FileRow): Target[] => toTargets(rowsFor(row));
  const markedTargetsFor = (group: ListGroup): Target[] =>
    toTargets(fileRows.filter((other) => other.group === group && marked.has(other.key)));

  const openMenu = (row: FileRow, x: number, y: number, origin: HTMLElement) => {
    const chosen = rowsFor(row);
    const targets = targetsFor(row);
    const count = targets.reduce((sum, { files }) => sum + files.length, 0);
    const many = count > 1 ? ` ${fileCountLabel(count)}` : '';
    const paths = chosen.map(({ id }) => id).join('\n');
    const items: MenuItem[] = [];
    if (count > 0 && !props.isBusy && (row.group === 'staged' || row.group === 'unstaged')) {
      const group = row.group;
      items.push({
        id: 'move',
        testId: `context-menu-${group === 'staged' ? 'unstage' : 'stage'}-button`,
        label: (group === 'staged' ? t('changes.action.unstage') : t('changes.action.stage')) + many,
        shortcut: 'Space',
        onPick: () => void actions.move(group, targets),
      });
      const discards = targets.flatMap((target) => target.files).filter(isDiscardable).length;
      if (group === 'unstaged' && discards > 0) {
        items.push({
          id: 'discard',
          testId: 'context-menu-discard-button',
          label: discards > 1 ? t('changes.discardChangesTo', { count: discards }) : t('diff.discardChanges'),
          isDestructive: true,
          onPick: () => actions.discard(targets),
        });
      }
      // `git stash push` does not find a path that the index no longer has.
      const isGone = row.group === 'staged' && (row.file.status === 'D' || row.file.status === 'R');
      if (chosen.length === 1 && isActionable(row.file) && !isGone) {
        items.push({ id: 'stash', testId: 'context-menu-stash-button', label: t('changes.stashFile'), onPick: () => props.onStash(row.root, row.file) });
      }
      if (chosen.length === 1 && row.file.status === '?') {
        items.push({
          id: 'ignore',
          testId: 'context-menu-ignore-button',
          label: t('changes.ignoreFile'),
          onPick: () => void actions.ignore(row.root, row.file.path),
        });
      }
    }
    const labels = sideLabels(row.file.conflict?.code ?? '');
    if (labels && chosen.length === 1 && !props.isBusy) {
      for (const side of ['current', 'incoming'] as const) {
        items.push({
          id: side,
          testId: `context-menu-${side}-button`,
          label: labels[side],
          isDestructive: labels.deletes === side,
          onPick: () => props.onResolve(row.root, row.file.path, side),
        });
      }
    }
    const second = items.length;
    if (chosen.length === 1 && row.file.kind !== 'nested') {
      items.push({ id: 'history', testId: 'context-menu-history-button', label: t('changes.showHistory'), onPick: () => props.onHistory(row.root, row.file) });
    }
    items.push(
      { id: 'copy', testId: 'context-menu-copy-button', label: chosen.length > 1 ? t('changes.copyPaths') : t('changes.copyPath'), onPick: () => void actions.copy(paths) },
      { id: 'attach', testId: 'context-menu-attach-button', label: t('changes.attachChat'), onPick: () => void actions.attach(paths) },
    );
    // What changes the files stands apart from what only looks at them.
    const first = items[second];
    if (first && second > 0) first.startsGroup = true;
    setMenu({ x, y, origin, items });
  };
  // A row the arrow keys moved to, which may not be drawn yet.
  const focusKey = useRef<string>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const groupAt = (index: number) => {
    let header = index;
    while (header > 0 && !isHeading(rows[header])) header -= 1;
    return header;
  };
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    // A list that appears has its rows at once. The focus that follows a staged file can then reach them.
    initialRect: { width: 0, height: window.innerHeight },
    estimateSize: () => 33,
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: 10,
    // Keeps a row that scrolls into view below the pinned group header.
    scrollPaddingStart: 36,
    rangeExtractor: (range: Range) => [...new Set([groupAt(range.startIndex), ...defaultRangeExtractor(range)])],
  });
  const items = virtualizer.getVirtualItems();
  // Read after the items, which bring the range up to date with the rows.
  const stuck = groupAt(virtualizer.range?.startIndex ?? 0);

  const focusPending = () => {
    if (!focusKey.current) return;
    const row = scroller.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(focusKey.current)}"]`);
    if (!row) return;
    row.focus({ preventScroll: true });
    focusKey.current = null;
  };
  useLayoutEffect(focusPending);

  /** Moves the keyboard to a file, which may not be drawn yet. */
  const goTo = (row: FileRow) => {
    focusKey.current = row.key;
    virtualizer.scrollToIndex(rows.indexOf(row));
    focusPending();
    setMarked(new Set());
    anchor.current = row.key;
    if (props.opensOnMove) open(row);
  };
  useImperativeHandle(props.ref, () => ({
    enter: (end) => {
      const row = fileRows.at(end === 'first' ? 0 : -1);
      if (row) goTo(row);
    },
  }));

  const move = (event: KeyboardEvent) => {
    const step = navigationKey(event);
    if (!step) return;
    const files = rows.flatMap((row) => (row.kind === 'file' ? [{ id: row.key, row }] : []));
    const origin = event.target instanceof HTMLElement ? event.target.closest('.file-row') : null;
    const from = origin?.querySelector<HTMLElement>('[data-key]')?.dataset.key ?? null;
    const id = moveListSelection(files, from, step);
    const found = files.find((file) => file.id === id);
    if (!found) return;
    event.preventDefault();
    if (found.id === from && (step === 'next' || step === 'previous')) return props.onLeave(step);
    goTo(found.row);
  };

  const size: CSSProperties & { '--rows': string; '--staged-height'?: string } = { '--rows': `${virtualizer.getTotalSize()}px` };
  if (props.height != null) size['--staged-height'] = `${props.height}px`;

  return (
    <div
      className={`list list-${props.pane}${props.isTree ? ' list-tree' : ''}`}
      style={size}
      data-many={marked.size > 1}
      data-testid={props.pane === 'staged' ? 'staged-list' : 'changes-list'}
      ref={scroller}
      onKeyDown={move}
    >
      <div className="list-space" style={{ height: virtualizer.getTotalSize() }}>
        {items.map((item) => {
          const row = rows[item.index];
          if (!row) return null;
          return (
            <div
              key={item.key}
              data-index={item.index}
              ref={virtualizer.measureElement}
              className={`list-item${item.index === stuck ? ' list-item-stuck' : ''}${isHeading(rows[item.index + 1]) ? ' list-item-end' : ''}${item.index > 0 && row.kind === 'repo' && row.group === 'all' ? ' list-item-divided' : ''}`}
              style={item.index === stuck ? undefined : { transform: `translateY(${item.start}px)` }}
            >
              <Row
                row={row}
                {...props}
                marked={marked}
                onPick={pick}
                onMenu={openMenu}
                filesFor={targetsFor}
                markedTargetsFor={markedTargetsFor}
              />
            </div>
          );
        })}
      </div>
      {menu ? <ContextMenu at={menu} onClose={closeMenu} /> : null}
    </div>
  );
}

function Row({ row, ...props }: { row: ListRow } & RowProps) {
  const { selection, onToggle, actions, isBusy } = props;
  if (row.kind === 'hidden') {
    return (
      <p className="list-note" data-testid="changes-hidden-count">
        {row.count.toLocaleString('en-US')} more files are not shown.
      </p>
    );
  }
  if (row.kind === 'capped') {
    return (
      <p className="list-note" data-testid="changes-repos-capped">
        {t('count.repoMore', { count: row.count })}
      </p>
    );
  }
  if (row.kind === 'failed') {
    return (
      <p className="list-note list-note-error" data-testid={`changes-repo-error-${row.name}`} title={row.message}>
        {t('changes.repoError', { name: row.name })} {row.message}
      </p>
    );
  }
  const chevron = <RiArrowRightSLine className="chevron" />;
  if (row.kind === 'repo') {
    const { state, group, name } = row;
    const isClean = group === 'clean';
    const branch = state.head.branch ?? t('header.detachedAt', { oid: state.head.oid?.slice(0, 7) ?? '' });
    const label = (
      <>
        {isClean ? <RiGitRepositoryLine /> : chevron}
        <span className="repo-name">{name}</span>
      </>
    );
    return (
      <div
        className={isClean ? 'repo-row repo-clean row' : 'repo-row row'}
        data-testid={isClean ? `changes-repo-clean-${name}` : undefined}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onRepoMenu(state.root, event.clientX, event.clientY, event.currentTarget.querySelector('button') ?? event.currentTarget);
        }}
      >
        {isClean ? (
          <span className="repo-toggle">{label}</span>
        ) : (
          <button
            type="button"
            className="row-open repo-toggle"
            aria-expanded={row.isOpen}
            title={`${name}\n${branch}`}
            data-testid={`changes-repo-toggle-${group}-${name}`}
            onClick={() => onToggle(row.key)}
          >
            {label}
          </button>
        )}
        <button
          type="button"
          className="repo-branch-button"
          data-testid={`changes-repo-branches-button-${group}-${name}`}
          aria-label={t('header.branchAria', { name, branch })}
          aria-haspopup="dialog"
          title={t('header.repoBranches', { name })}
          onClick={(event) => props.onBranches(state.root, event.currentTarget)}
        >
          <RiGitBranchLine aria-hidden />
          <span className="repo-branch" data-testid={`changes-repo-branch-${group}-${name}`}>
            {branch}
          </span>
        </button>
        <span className="repo-end">
          {row.hasSync ? <RepoActivity name={name} state={state} group={group} isBusy={isBusy} onPublish={props.onPublish} /> : null}
          {row.isOpen || isClean ? null : <FoldedCount row={row} />}
        </span>
        <span className="row-actions">
          <IconButton
            testId={`changes-repo-menu-button-${group}-${name}`}
            label={t('header.repoMore', { name })}
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              props.onRepoMenu(state.root, box.left, box.bottom + 4, event.currentTarget);
            }}
          >
            <RiMoreLine />
          </IconButton>
          <RowGroupActions testId="changes-repo" record={`${group}-${name}`} group={group} label={t('changes.inRepo', { name })} targets={row.targets} {...props} />
        </span>
      </div>
    );
  }
  if (row.kind === 'group') {
    const suffix = row.repo ? `-${row.repo.name}` : '';
    const toggle = {
      type: 'button',
      'aria-expanded': row.isOpen,
      'data-testid': `changes-group-toggle-${row.group}${suffix}`,
      onClick: () => onToggle(row.key),
    } as const;
    if (row.group === 'clean') {
      return (
        <button {...toggle} className="tree-row clean-row muted">
          {chevron}
          {t('changes.reposWithoutChanges', { count: row.count })}
        </button>
      );
    }
    const { group, targets, repoCount, repo } = row;
    const move = group === 'staged' ? t('changes.action.unstage') : t('changes.action.stage');
    const isMovable = (group === 'staged' || group === 'unstaged') && targets.length > 0;
    const chosen = isMovable ? props.markedTargetsFor(group) : [];
    const countOf = (targets: Target[]) => targets.reduce((sum, { files }) => sum + files.length, 0);
    // Grouped by repository, a choice can spread over several headings, and each acts on its own files.
    const selected = chosen.filter(({ root }) => !repo || root === repo.root);
    const selectedCount = countOf(selected);
    // One commit goes to each repository, so the staged ones say how many that is.
    const where = group === 'staged' && repoCount ? t(repoCount === 1 ? 'changes.inOneRepo' : 'changes.inRepos', { repos: repoCount }) : '';
    return (
      <div className={repo ? 'group-row group-row-nested row' : 'group-row row'} data-group={group}>
        <button {...toggle} className="row-open group-toggle">
          <span className="group-label">{t(GROUP_LABELS[group])}</span>
          <span className="group-count">
            {formatNumber(row.count)}
            {where}
          </span>
          <RiArrowDownSLine className="chevron" />
        </button>
        {isMovable ? (
          <span className="group-actions">
            {countOf(chosen) > 1 && selectedCount > 0 ? (
              <button
                type="button"
                className="group-move"
                title={selectedCount === 1 ? t('changes.selectedOneTitle', { action: move }) : t('changes.selectedManyTitle', { action: move, count: selectedCount })}
                data-testid={`changes-group-${move.toLowerCase()}-selected-button${suffix}`}
                disabled={isBusy}
                onClick={() => void actions.move(group, selected)}
              >
                {group === 'staged' ? <RiSubtractLine /> : <RiAddLine />}
                {move} {selectedCount}
              </button>
            ) : (
              <>
                {/* Across several repositories, each one's own row discards it. */}
                {group === 'unstaged' && repoCount === undefined && canDiscard(targets) ? (
                  <IconButton testId={`changes-group-discard-button${suffix}`} label={repo ? t('changes.discardAllIn', { name: repo.name }) : t('changes.discardAll')} disabled={isBusy} onClick={() => actions.discard(targets)}>
                    <RiArrowGoBackLine />
                  </IconButton>
                ) : null}
                <IconButton
                  testId={`changes-group-${move.toLowerCase()}-button${suffix}`}
                  label={repo ? t('changes.allIn', { action: move, name: repo.name }) : t('changes.allAction', { action: move })}
                  disabled={isBusy}
                  onClick={() => (repo ? void actions.move(group, targets) : actions.moveAll(group, targets, props.isFiltered))}
                >
                  {group === 'staged' ? <RiSubtractLine /> : <RiAddLine />}
                </IconButton>
              </>
            )}
          </span>
        ) : null}
      </div>
    );
  }
  const indent: CSSProperties & { '--depth': number } = { '--depth': row.depth };
  if (row.kind === 'folder') {
    return (
      <div className="tree-row muted row" style={indent}>
        <button
          type="button"
          className="row-open"
          aria-expanded={row.isOpen}
          data-testid={`changes-folder-toggle-${row.group}-${row.id}`}
          onClick={() => onToggle(row.key)}
        >
          {chevron}
          <span className="path-name">{row.label}</span>
          {row.isOpen ? null : <span className="counts row-end row-count">{row.count}</span>}
        </button>
        {row.targets.length > 0 ? (
          <span className="row-actions">
            <RowGroupActions testId="changes-folder" record={`${row.group}-${row.id}`} group={row.group} label={t('changes.inRepo', { name: row.id })} targets={row.targets} {...props} />
          </span>
        ) : null}
      </div>
    );
  }
  const { file, group, root } = row;
  const isSelected = selection?.root === root && selection.group === group && selection.path === file.path;
  const isMarked = props.marked.has(row.key);
  const sides = sideLabels(file.conflict?.code ?? '');
  const hasActions = (group === 'staged' || group === 'unstaged') && isActionable(file);
  const act = (run: (targets: Target[]) => void) => {
    if (!isBusy) run(props.filesFor(row));
  };
  const move = group === 'staged' ? t('changes.action.unstage') : t('changes.action.stage');
  return (
    <div
      className="file-row row"
      style={indent}
      data-selected={isMarked}
      onContextMenu={(event) => {
        event.preventDefault();
        const origin = event.currentTarget.querySelector('button');
        if (origin) props.onMenu(row, event.clientX, event.clientY, origin);
      }}
    >
      <button
        type="button"
        className="row-open"
        data-key={row.key}
        data-selected={isMarked}
        aria-current={isSelected}
        title={file.kind === 'nested' ? t('changes.nestedRepoTitle', { path: file.path }) : file.origPath ? `${file.origPath} → ${file.path}` : file.path}
        data-testid={`changes-file-row-${group}-${row.id}`}
        onClick={(event) => props.onPick(row, event)}
        {...longPressMenu((x, y, origin) => props.onMenu(row, x, y, origin))}
        onKeyDown={(event) => {
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
            event.preventDefault();
            const box = event.currentTarget.getBoundingClientRect();
            props.onMenu(row, box.left + 24, box.bottom, event.currentTarget);
          } else if (event.key === ' ' && hasActions) {
            event.preventDefault();
            act((targets) => void actions.move(group, targets));
          }
        }}
      >
        <StatusLetter status={file.status} />
        {file.kind === 'nested' ? <RiFolderLine /> : <FileIcon path={file.path} />}
        {file.conflict ? (
          <span className="conflict-file">
            <PathLabel path={row.label} status={file.status} />
            <span className="muted">{file.conflict.note}</span>
          </span>
        ) : (
          <PathLabel path={row.label} from={row.from} status={file.status} />
        )}
        <span className="row-count">
          <DiffCount additions={file.additions} deletions={file.deletions} />
        </span>
      </button>
      {sides ? (
        <span className="row-actions">
          <IconButton testId={`changes-file-current-button-${row.id}`} label={sides.current} disabled={isBusy} onClick={() => props.onResolve(root, file.path, 'current')}>
            <RiArrowLeftLine />
          </IconButton>
          <IconButton testId={`changes-file-incoming-button-${row.id}`} label={sides.incoming} disabled={isBusy} onClick={() => props.onResolve(root, file.path, 'incoming')}>
            <RiArrowRightLine />
          </IconButton>
        </span>
      ) : null}
      {hasActions ? (
        <span className="row-actions">
          {group === 'unstaged' && isDiscardable(file) ? (
            <IconButton testId={`changes-file-discard-button-${row.id}`} label={t('diff.discardChanges')} disabled={isBusy} onClick={() => act(actions.discard)}>
              <RiArrowGoBackLine />
            </IconButton>
          ) : null}
          <IconButton
            testId={`changes-file-${move.toLowerCase()}-button-${row.id}`}
            label={move}
            disabled={isBusy}
            onClick={() => act((targets) => void actions.move(group, targets))}
          >
            {group === 'staged' ? <RiSubtractLine /> : <RiAddLine />}
          </IconButton>
        </span>
      ) : null}
    </div>
  );
}

/** What a folded repository holds. Above both groups it says how much of it is staged. */
function FoldedCount({ row }: { row: Extract<ListRow, { kind: 'repo' }> }) {
  if (row.group !== 'all') return <span className="muted counts row-count">{row.count}</span>;
  const { staged, unstaged, conflicted } = row.state;
  return (
    <span className="muted counts row-count">
      {conflicted.length > 0 ? <span className="conflicted-count">{t('count.filesInConflict', { count: conflicted.length })}</span> : null}
      {staged.length > 0 ? <span className="staged-count">{t('changes.stagedCount', { count: staged.length })}</span> : null}
      {unstaged.length > 0 ? (
        <span>
          {t('changes.changesCount', { count: unstaged.length })}
        </span>
      ) : null}
    </span>
  );
}

/** What a repository row shows beside its branch: publish, or the commits to pull and push. */
function RepoActivity({ name, state, group, isBusy, onPublish }: { name: string; state: RepoState; group: string; isBusy: boolean; onPublish: (root: string) => void }) {
  if (state.head.branch === null || state.upstream !== null) {
    return (
      <span className="row-count">
        <SyncCounts upstream={state.upstream} testId={`changes-repo-sync-${group}-${name}`} />
      </span>
    );
  }
  return (
    <button
      type="button"
      className="repo-publish"
      data-testid={`changes-repo-publish-button-${group}-${name}`}
      aria-label={t('header.publishName', { name })}
      title={t('header.publishThisBranch')}
      disabled={isBusy}
      onClick={() => onPublish(state.root)}
    >
      <RiUploadCloud2Line aria-hidden="true" />
    </button>
  );
}

/** The discard and the stage or unstage button of a folder or repository row. */
function RowGroupActions(
  props: RowProps & { testId: string; record: string; group: string; label: string; targets: Target[] },
): ReactNode {
  const { group, targets, actions } = props;
  if ((group !== 'staged' && group !== 'unstaged') || targets.length === 0) return null;
  const move = group === 'staged' ? t('changes.action.unstage') : t('changes.action.stage');
  return (
    <>
      {group === 'unstaged' && canDiscard(targets) ? (
        <IconButton
          testId={`${props.testId}-discard-button-${props.record}`}
          label={t('changes.discardAllProp', { label: props.label })}
          disabled={props.isBusy}
          onClick={() => actions.discard(targets)}
        >
          <RiArrowGoBackLine />
        </IconButton>
      ) : null}
      <IconButton
        testId={`${props.testId}-${move.toLowerCase()}-button-${props.record}`}
        label={t('changes.allActionProp', { action: move, label: props.label })}
        disabled={props.isBusy}
        onClick={() => void actions.move(group, targets)}
      >
        {group === 'staged' ? <RiSubtractLine /> : <RiAddLine />}
      </IconButton>
    </>
  );
}
