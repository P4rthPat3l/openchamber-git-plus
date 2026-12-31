import {
  RiArrowDownLine,
  RiArrowLeftLine,
  RiArrowUpLine,
  RiDeleteBinLine,
  RiFolderLine,
  RiGitCommitLine,
  RiRefreshLine,
  RiSearchLine,
} from '@remixicon/react';
import type { HostThemeMode } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { AutoFetchPause, ChangedFile, LogAnswer, LogCommit, LogRequest, RepoState } from '../contract.ts';
import { fileCountLabel, useActions, type Target } from './actions.ts';
import { useAgentGuard } from './agents.ts';
import { useAutoFetch } from './auto-fetch.ts';
import { Banners, JobBar, runningJob } from './Banners.tsx';
import { BranchMenu } from './BranchMenu.tsx';
import { ChangeList, type ListHandle, type ListPane } from './changes/ChangeList.tsx';
import { CompareList, type ComparePick } from './compare/CompareList.tsx';
import { CommitBox } from './changes/CommitBox.tsx';
import { useDraft } from './changes/draft.ts';
import { useCommitGeneration } from './changes/generation.ts';
import { isActionable, listGroups, listRows, type Grouping, type ListRow, type Repo, type Selection, type Sort } from './changes/rows.ts';
import { blockedBy, repoCommands } from './commands.ts';
import { dropFinished, type ChoiceStore } from './conflicts/choices.ts';
import { conflictCommands } from './conflicts/commands.ts';
import { ConflictPane } from './conflicts/ConflictPane.tsx';
import { ConflictOverview } from './conflicts/Overview.tsx';
import { ContextMenu, type MenuAt } from './ContextMenu.tsx';
import { Dialog } from './Dialog.tsx';
import { fileList } from './details.tsx';
import { DiffPane, type DiffMode } from './diff/DiffPane.tsx';
import { DEFAULT_DIFF_ZOOM, toDiffZoom } from './diff/zoom.ts';
import { commitItems } from './history/commands.ts';
import { EditCommits, hasEdits, type CommitEdit } from './history/EditCommits.tsx';
import { CommitPane } from './history/CommitPane.tsx';
import { HistoryList } from './history/HistoryList.tsx';
import { squashCommits } from './history/squash.ts';
import { BranchRow, FolderName, FolderSync } from './Header.tsx';
import { FileIconSprite, ThemeMode } from './icons/FileIcon.tsx';
import { normalizeLocale } from '../i18n/locale.ts';
import { setPanelLocale, useI18n } from './i18n.ts';
import { Button, Empty, IconButton, Menu, SearchField, Select, Spinner, TextButton, useMatches } from './kit.tsx';
import { baseName, nameIn } from './paths.ts';
import { useIsVisible, useRepoState } from './polling.ts';
import { Resizer } from './Resizer.tsx';
import { post, randomId, toFailure, type Host } from './service.ts';
import { ShortcutList } from './Shortcuts.tsx';
import { StashList, type StashPick } from './StashList.tsx';
import { Failure, NoRepository, StaleNote } from './States.tsx';
import { syncCommands } from './sync.ts';
import { Toasts, type BranchNotice } from './Toasts.tsx';
import { ViewTabs, type ViewName } from './ViewTabs.tsx';
import { worktreeHoldsFolder, worktreeOptions } from './worktrees.ts';

// Above this many files the list opens as a tree and shows its filter.
const MANY_FILES = 50;
// OpenChamber opens its side panel at 626 px, where the list and a 360 px diff still fit.
const WIDE = '(min-width: 600px)';
// A commit's files need this height to stand under the history. In a lower frame they take the place of the diff.
const TALL = '(min-height: 500px)';

type Layout = { mode: DiffMode; isWrapped: boolean; isSpaceHidden: boolean; diffZoom: number; /** The chosen base of each branch, by `baseKey`. */ bases: Record<string, string>; splitShare: number; isTree: boolean | null; sort: Sort; grouping: Grouping; listWidth: number | null; stagedHeight: number | null; commitHeight: number | null; detailsHeight: number | null };
const DEFAULT_LAYOUT: Layout = { mode: 'unified', isWrapped: false, isSpaceHidden: false, diffZoom: DEFAULT_DIFF_ZOOM, bases: {}, splitShare: 0.5, isTree: null, sort: 'path', grouping: 'staging', listWidth: null, stagedHeight: null, commitHeight: null, detailsHeight: null };

// Branch names have no colon.
const baseKey = ({ state }: Repo) => `${state.root}:${state.head.branch ?? ''}`;

/** The stored view comes from a previous version or another window, so each field is checked. */
function toLayout(stored: unknown): Layout {
  if (typeof stored !== 'object' || stored === null) return DEFAULT_LAYOUT;
  return {
    mode: 'mode' in stored && stored.mode === 'split' ? 'split' : 'unified',
    isWrapped: 'isWrapped' in stored && stored.isWrapped === true,
    isSpaceHidden: 'isSpaceHidden' in stored && stored.isSpaceHidden === true,
    diffZoom: 'diffZoom' in stored ? toDiffZoom(stored.diffZoom) : DEFAULT_DIFF_ZOOM,
    bases:
      'bases' in stored && typeof stored.bases === 'object' && stored.bases !== null
        ? Object.fromEntries(Object.entries(stored.bases).flatMap(([root, base]) => (typeof base === 'string' ? [[root, base]] : [])))
        : {},
    splitShare: 'splitShare' in stored && typeof stored.splitShare === 'number' ? stored.splitShare : 0.5,
    isTree: 'isTree' in stored && typeof stored.isTree === 'boolean' ? stored.isTree : null,
    sort: 'sort' in stored && stored.sort === 'status' ? 'status' : 'path',
    grouping: 'grouping' in stored && stored.grouping === 'repository' ? 'repository' : 'staging',
    listWidth: 'listWidth' in stored && typeof stored.listWidth === 'number' ? stored.listWidth : null,
    stagedHeight: 'stagedHeight' in stored && typeof stored.stagedHeight === 'number' ? stored.stagedHeight : null,
    commitHeight: 'commitHeight' in stored && typeof stored.commitHeight === 'number' ? stored.commitHeight : null,
    detailsHeight: 'detailsHeight' in stored && typeof stored.detailsHeight === 'number' ? stored.detailsHeight : null,
  };
}

export function App({ host }: { host: Host }) {
  const { t } = useI18n();
  // `undefined` until the host says which folder is open.
  const [hostFolder, setHostFolder] = useState<string | null>();
  const [themeMode, setThemeMode] = useState<HostThemeMode>('dark');
  const [worktree, setWorktree] = useState<{ of: string; path: string; isMulti?: boolean }>();
  const [selection, setSelection] = useState<(Selection & { folder: string | null }) | null>(null);
  const [layout, setLayout] = useState(DEFAULT_LAYOUT);
  // The sizes while an edge is being dragged, which are stored on release.
  const [draggedWidth, setDraggedWidth] = useState<number>();
  const [draggedDetails, setDraggedDetails] = useState<number>();
  const [draggedStaged, setDraggedStaged] = useState<number>();
  const [filter, setFilter] = useState('');
  const [isFilterOpen, setFilterOpen] = useState(false);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [nested, setNested] = useState<{ folder: string; parent: string }>();
  // Menus, the history and the stashes belong to the folder and repository they were opened for.
  const [branchMenu, setBranchMenu] = useState<{ folder: string | null; root: string; origin: HTMLElement }>();
  const [repoMenu, setRepoMenu] = useState<{ folder: string | null; at: MenuAt }>();
  const [repoView, setRepoView] = useState<{ folder: string | null; root: string; name: ViewName }>();
  const [viewVisit, setViewVisit] = useState(0);
  const focusViewTab = useRef<ViewName | null>(null);
  const [shortcutsAt, setShortcutsAt] = useState<{ folder: string | null }>();
  const [stashPick, setStashPick] = useState<StashPick | null>(null);
  const [commitPick, setCommitPick] = useState<LogCommit | null>(null);
  // The file the history is narrowed to.
  const [fileHistory, setFileHistory] = useState<LogRequest['file']>();
  // A commit opened from the lines of a file. `visit` starts the history and the commit afresh.
  const [opened, setOpened] = useState<{ oid: string; file: ChangedFile; visit: number }>();
  const [comparePick, setComparePick] = useState<ComparePick | null>(null);
  const [commitEdit, setCommitEdit] = useState<CommitEdit | null>(null);
  const [choiceStore] = useState<ChoiceStore>(() => new Map());
  const isWide = useMatches(WIDE);
  const isTall = useMatches(TALL);
  // The part of the frame that shows the diff of a commit.
  const [diffSlot, setDiffSlot] = useState<HTMLElement | null>(null);
  // Below this the header's menu stands in for the tabs.
  const hasTabs = useMatches('(min-height: 301px)');
  const [closeBranchMenu] = useState(() => () => setBranchMenu(undefined));
  const [closeRepoMenu] = useState(() => () => setRepoMenu(undefined));
  // Undo is offered only to the frame that discarded.
  const [viewId] = useState(randomId);

  useEffect(
    () =>
      host.onReady((context) => {
        applyHostReady(context, document.documentElement);
        setPanelLocale(normalizeLocale(context.locale));
        setThemeMode(context.theme.mode);
        setHostFolder(context.directory);
      }),
    [host],
  );
  useEffect(() => host.onDirectory(setHostFolder), [host]);
  useEffect(() => host.onLocale?.((locale) => setPanelLocale(normalizeLocale(locale))), [host]);
  useEffect(() => {
    // Without a stored view the defaults apply.
    host.storage.get('view').then(
      (stored) => setLayout(toLayout(stored)),
      (error) => host.toast({ kind: 'error', message: t('toast.couldNotReadSettings', { message: toFailure(error).message }) }),
    );
  }, [host]);

  // A chosen worktree lasts until the chat's folder changes.
  if (worktree && worktree.of !== hostFolder) setWorktree(undefined);
  const folder = worktree && worktree.of === hostFolder ? worktree.path : (hostFolder ?? null);
  // The result toast of Commit on a new branch belongs to the folder it ran in.
  const [branchNotice, setBranchNotice] = useState<{ folder: string | null; notice: BranchNotice } | null>(null);
  useEffect(() => setBranchNotice(null), [folder]);
  // The question belongs to the folder it was asked about.
  const isAsking = nested !== undefined && nested.folder === folder;
  const { ref: appRef, isVisible } = useIsVisible();
  const { answer, failure, isSlow, refresh } = useRepoState(host, folder, viewId, isVisible);
  // `repo` is the open folder's own repository. `repos` also covers the ones inside a plain folder.
  const repo = answer?.kind === 'repo' ? answer : undefined;
  const isMulti = answer?.kind === 'repos';
  const hasList = repo !== undefined || isMulti;
  const repos = useMemo<Repo[]>(() => {
    if (answer?.kind === 'repo') return [{ name: baseName(answer.root), state: answer }];
    if (answer?.kind !== 'repos') return [];
    return answer.repos.map((state) => ({ name: nameIn(answer.folder, state.root), state }));
  }, [answer]);

  useEffect(() => dropFinished(choiceStore, repos), [choiceStore, repos]);

  // A partly staged file is in two groups and counts once.
  const changedCount = repos.reduce(
    (total, { state }) => total + new Set([...state.staged, ...state.unstaged, ...state.conflicted].map(({ path }) => path)).size,
    0,
  );
  useEffect(() => {
    // OpenChamber clears the badge when the panel opens, so send the count again on every state change, not only
    // when the number changes. An edit to a file that was already changed keeps the same count.
    host.setBadge(changedCount || null).catch((error) =>
      host.toast({ kind: 'error', message: t('toast.couldNotShowBadge', { message: toFailure(error).message }) }),
    );
  }, [host, changedCount, repos]);

  const fetched = repos.filter(({ state }) => state.remotes.length > 0);
  const autoFetch = useAutoFetch(host, fetched.map(({ state }) => state.root), isVisible);

  // An agent is looked for in the repository, or in the whole folder when it holds several.
  const agent = useAgentGuard(host, repo?.root ?? (answer?.kind === 'repos' ? answer.folder : null));
  const actions = useActions(host, viewId, folder, refresh, agent.isGuarded, (root) =>
    isMulti ? repos.find(({ state }) => state.root === root)?.name : undefined,
  );
  const isBusy = actions.isBusy || repos.some(({ state }) => state.job?.status === 'running');
  const draftFolder = answer?.kind === 'repo' ? answer.root : answer?.kind === 'repos' ? answer.folder : null;
  const [draft, setDraft] = useDraft(host, draftFolder);
  const generation = useCommitGeneration(host, hostFolder, draftFolder, setDraft);
  const sync = syncCommands(host, viewId, actions, isMulti);
  const showView = (root: string, name: ViewName) => {
    setStashPick(null);
    setCommitPick(null);
    setComparePick(null);
    setFileHistory(undefined);
    setRepoView(isMulti ? { folder, root, name } : name === 'changes' ? undefined : { folder, root, name });
    focusViewTab.current = name === 'changes' ? null : name;
    setViewVisit((count) => count + 1);
  };
  // A repo view opened from a menu loses its origin, so its active tab takes the focus.
  useEffect(() => {
    const target = focusViewTab.current;
    if (!target) return;
    focusViewTab.current = null;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      document.querySelector<HTMLElement>(`[data-testid="view-tab-${target}"]`)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [viewVisit]);
  /** Closes the editor of commits before going elsewhere, and asks first when that loses edits. */
  const leaveEdit = (then: () => void) => {
    const close = () => {
      setCommitEdit(null);
      then();
    };
    // One that is out of sight, such as after another folder was open, waits where it is.
    if (commitEdit && !shownEdit) return then();
    // Once it is being applied there is nothing left to discard.
    const isApplying = actions.job?.kind === 'cleanup' && actions.job.root === commitEdit?.root;
    if (!commitEdit || isApplying || !hasEdits(commitEdit)) return close();
    actions.ask({
      testId: 'leave-edit-dialog',
      title: t('commit.discardEdits.title'),
      body: t('commit.discardEdits.body'),
      confirmLabel: t('commit.discardEdits.confirm'),
      isDestructive: true,
      onConfirm: close,
    });
  };
  const openView = (root: string, name: ViewName) => leaveEdit(() => showView(root, name));
  /** A later rename is followed from `from`, the commit the file was picked in. */
  const openFileHistory = (root: string, { path, origPath }: Pick<ChangedFile, 'path' | 'origPath'>, from: string | null) =>
    leaveEdit(() => {
      showView(root, 'history');
      setFileHistory({ path, origPath, from: from ?? undefined });
    });
  const editCommits = (root: string, oid: string) =>
    leaveEdit(() => {
      setCommitPick(null);
      setCommitEdit({ folder, root, oid });
    });
  const squash = (repo: Repo, commits?: LogCommit[]) =>
    leaveEdit(() => squashCommits({ host, viewId, actions, repo, commits, base: layout.bases[baseKey(repo)], onStopped: (root) => showView(root, 'changes') }));
  // What the user is looking at, so that an answer that comes late does not take them away from it.
  const place = useRef('');
  place.current = JSON.stringify([folder, repoView, selection, commitPick?.oid, comparePick?.file.path, stashPick?.oid, stashPick?.file.path]);
  const openCommit = async (root: string, oid: string, file: ChangedFile) => {
    const from = place.current;
    try {
      // Read from its own tip, it is the first commit of the answer.
      const { commits } = await post<LogAnswer>(host, '/log', { repo: root, scope: 'head', tips: [oid], skip: 0 });
      if (place.current !== from) return;
      leaveEdit(() => {
        showView(root, 'history');
        setOpened((last) => ({ oid, file, visit: (last?.visit ?? 0) + 1 }));
        setCommitPick(commits[0] ?? null);
      });
    } catch (error) {
      if (place.current !== from) return;
      await host.toast({ kind: 'error', message: t('toast.couldNotOpenCommit', { oid: oid.slice(0, 7), message: toFailure(error).message }) });
    }
  };
  // The line that was activated is gone with its view, so the focus moves to the commit it opened.
  useEffect(() => {
    if (opened) document.querySelector<HTMLElement>('[data-testid="commit-back-button"], [data-testid="diff-back-button"], [data-testid="commit-pane"]')?.focus();
  }, [opened?.visit]);
  const clearPicks = () => {
    setStashPick(null);
    setCommitPick(null);
    setComparePick(null);
    setFileHistory(undefined);
  };
  const leaveWorktree = () => {
    setWorktree(undefined);
    setRepoView(undefined);
    clearPicks();
  };
  const openWorktree = (path: string) => {
    if (!hostFolder || isBusy) return;
    clearPicks();
    setWorktree({ of: hostFolder, path, isMulti: true });
    setRepoView(undefined);
  };
  const deleteWorktree = (repo: RepoState) => {
    if (isBusy) return;
    const files = [...new Set([...repo.conflicted, ...repo.staged, ...repo.unstaged].map(({ path }) => path))];
    const total = files.length + repo.hidden;
    const listed = files.slice(0, 200);
    const extra = total - listed.length;
    const details =
      listed.length > 0
        ? fileList([...listed, ...(extra > 0 ? [t('history.andMore', { files: fileCountLabel(extra) })] : [])])
        : undefined;
    const name = baseName(repo.root);
    actions.ask({
      testId: 'worktree-delete-dialog',
      title: t('worktree.delete.title', { name }),
      body: `${t('worktree.delete.body', { path: repo.root })} ${total > 0 ? t('worktree.delete.changes', { files: fileCountLabel(total) }) : t('worktree.delete.clean')}${actions.warning}`,
      details,
      confirmLabel: t('worktree.delete.confirm'),
      isDestructive: true,
      onConfirm: () => {
        void actions.write(t('worktree.delete.action'), async () => {
          await post(host, '/worktree/delete', { repo: repo.root, path: repo.root });
          leaveWorktree();
          void host.toast({ kind: 'success', message: t('worktree.delete.done', { name }) });
        });
      },
    });
  };
  const commands = repoCommands({
    host,
    actions,
    sync,
    draft,
    clearDraft: () => setDraft(''),
    openView,
    isMulti,
    openWorktree,
  });
  const conflicts = conflictCommands({ host, actions });
  const items = commitItems({ host, viewId, actions, commands, edit: editCommits, squash: (repo, commit) => squash(repo, [commit]) });
  // Unlike a question, a menu or another view does not come back with its folder.
  if (branchMenu && branchMenu.folder !== folder) setBranchMenu(undefined);
  if (repoMenu && repoMenu.folder !== folder) setRepoMenu(undefined);
  if (shortcutsAt && shortcutsAt.folder !== folder) setShortcutsAt(undefined);
  if (repoView && repoView.folder !== folder) setRepoView(undefined);
  const repoAt = (root: string | undefined) => repos.find(({ state }) => state.root === root);
  const pickedView = repoView?.folder === folder ? repoView : undefined;
  const pickedRepo = pickedView ? repoAt(pickedView.root) : undefined;
  const viewed: Repo | undefined = isMulti ? (pickedRepo ?? repos[0]) : repo ? repos[0] : undefined;
  const view: ViewName = isMulti ? (pickedRepo && pickedView ? pickedView.name : 'changes') : viewed && repoView ? repoView.name : 'changes';
  const switchWorktree = (path: string) => {
    if (!hostFolder || isBusy) return;
    const nextView = view;
    clearPicks();
    setWorktree({ of: hostFolder, path, ...(worktree?.isMulti ? { isMulti: true } : {}) });
    if (nextView === 'changes') {
      setRepoView(undefined);
      return;
    }
    setRepoView({ folder: path, root: path, name: nextView });
    focusViewTab.current = nextView;
    setViewVisit((count) => count + 1);
  };
  const branchRepo = repoAt(branchMenu?.root);
  const cleanRepo = repo ? repos[0] : undefined;
  // Jobs this panel started, then those `/state` found, such as after Git+ was reopened.
  const jobs = [
    ...(actions.job ? [actions.job] : []),
    ...repos.flatMap(({ state }) =>
      state.job?.status === 'running'
        ? [{ root: state.root, id: state.job.id, kind: state.job.kind, ...(state.job.branch ? { branch: state.job.branch } : {}) }]
        : [],
    ),
  ];
  const cancelJob = (root: string, id: string) =>
    post(host, '/job/cancel', { repo: root, id }).catch((error) => actions.report('cancel', toFailure(error)));

  const openRepoMenu = (root: string, x: number, y: number, origin: HTMLElement) => {
    const repo = repoAt(root);
    if (!repo) return;
    const items = commands
      .menu(repo, { hasTabs: false })
      .map((item) => ({ ...item, testId: `repo-menu-${item.id}-button` }));
    setRepoMenu({ folder, at: { x, y, origin, items } });
  };

  const changeLayout = (next: Partial<Layout>) => {
    const changed = { ...layout, ...next };
    setLayout(changed);
    host.storage.set('view', changed).catch((error) =>
      host.toast({ kind: 'error', message: t('toast.couldNotSaveSettings', { message: toFailure(error).message }) }),
    );
  };

  const initialize = async (target: string, confirmed: boolean) => {
    setNested(undefined);
    try {
      await post(host, '/init', { folder: target, confirmed });
      refresh();
    } catch (error) {
      const { code, message, output } = toFailure(error);
      if (code === 'NEEDS_CONFIRM' && output) setNested({ folder: target, parent: output });
      else await host.toast({ kind: 'error', message: t('toast.couldNotInitialize', { target, message: output ?? message }) });
    }
  };

  const changeCount = (filtered: string) =>
    repos.reduce((total, { state }) => total + listGroups(state, filtered).reduce((sum, { files }) => sum + files.length, 0), 0);
  const fileCount = changeCount('');
  const matches = changeCount(filter);
  const isTree = layout.isTree ?? fileCount > MANY_FILES;
  const { changes: changeRows, staged: stagedRows } = useMemo(() => {
    const failed =
      answer?.kind === 'repos' ? answer.failed.map(({ root, message }) => ({ name: nameIn(answer.folder, root), message })) : [];
    const isCapped = answer?.kind === 'repos' && answer.isCapped;
    return listRows({ repos, failed, isMulti, isCapped, filter, sort: layout.sort, isTree, grouping: layout.grouping, closed });
  }, [answer, repos, isMulti, filter, layout.sort, layout.grouping, isTree, closed]);

  // The entry is looked up again on each poll.
  const picked = selection?.folder === folder ? repos.find(({ state }) => state.root === selection.root) : undefined;
  const selected =
    picked && selection
      ? listGroups(picked.state, '').find(({ group }) => group === selection.group)?.files.find((file) => file.path === selection.path)
      : undefined;
  // Where the focus goes once the control that had it is gone: the first of these that takes it.
  const focusNext = useRef<string[]>(null);
  const listRow = '.content > .list .row-open';
  const changesList = useRef<ListHandle>(null);
  const stagedList = useRef<ListHandle>(null);
  // A diff closes with its file, and never carries over to another folder.
  if (selection && (selection.folder !== folder || (hasList && !selected))) {
    // Such as when its last changed lines were staged, which took the diff and the focus with it.
    // A settled conflict is followed by the next one, below.
    if (selection.folder === folder && selection.group !== 'conflicted') {
      focusNext.current = [`${listRow}[title="${CSS.escape(selection.path)}"]`, listRow, '[data-testid="commit-message"]'];
    }
    setSelection(null);
  }
  useEffect(() => {
    if (!focusNext.current || isBusy) return;
    const move = () => {
      // A banner button that is about to go still holds the focus.
      const isFree = document.activeElement === document.body || document.activeElement?.closest('.banner');
      for (const selector of isFree ? (focusNext.current ?? []) : []) {
        const target = document.querySelector<HTMLElement>(selector);
        target?.focus();
        if (target && document.activeElement === target) return void (focusNext.current = null);
      }
      if (!isFree) focusNext.current = null;
    };
    move();
    // A list draws its rows after it is shown itself.
    const drawn = new MutationObserver(move);
    drawn.observe(document.body, { childList: true, subtree: true });
    return () => drawn.disconnect();
  });
  const conflictedEntry = selection?.group === 'conflicted' ? picked?.state.conflicted.find(({ path }) => path === selection.path) : undefined;
  const conflicted =
    view === 'changes' && picked?.state.operation && conflictedEntry
      ? { repo: picked, repoName: isMulti ? picked.name : undefined, operation: picked.state.operation, entry: conflictedEntry }
      : null;
  const shown =
    picked && selected && selection && selection.group !== 'conflicted'
      ? {
          root: picked.state.root,
          repoName: isMulti ? picked.name : undefined,
          group: selection.group,
          file: selected,
          isPartlyStaged: picked.state.staged.some((file) => file.path === selected.path),
          head: picked.state.head.oid,
        }
      : null;
  // A settled file leaves with the control that had the focus, which the next one in conflict takes, else the list.
  const openConflict = useRef<{ root: string; path: string; next: string | undefined }>(null);
  useEffect(() => {
    if (conflicted) {
      const { conflicted: all, root } = conflicted.repo.state;
      const at = all.findIndex(({ path }) => path === conflicted.entry.path);
      openConflict.current = { root, path: conflicted.entry.path, next: (all[at + 1] ?? all[at - 1])?.path };
      return;
    }
    const last = openConflict.current;
    openConflict.current = null;
    if (!last || repoAt(last.root)?.state.conflicted.some(({ path }) => path === last.path)) return;
    if (document.activeElement !== document.body) return;
    // Once nothing is left in Changes, the staged files are the first list.
    const list = document.querySelector('.content > .list');
    const row = [...(list?.querySelectorAll<HTMLElement>('[data-testid^="changes-file-row-conflicted-"]') ?? [])].find((button) => button.title === last.next);
    // A merge that changed nothing leaves no list, so the commit that finishes it takes the focus.
    (row ?? list?.querySelector<HTMLElement>('.row-open') ?? document.querySelector<HTMLElement>('[data-testid="commit-message"]'))?.focus();
  });
  // A typed filter always has its box, so it can be seen and cleared.
  const showsFilter = view === 'changes' && (isFilterOpen || filter !== '' || fileCount > MANY_FILES);

  const closeFilter = () => {
    setFilter('');
    setFilterOpen(false);
  };
  const toggle = (key: string) => {
    const next = new Set(closed);
    if (!next.delete(key)) next.add(key);
    setClosed(next);
  };

  // The changed files the filter lets through, which Stage all and commit stages.
  const stageable: Target[] = repos.flatMap(({ state }) => {
    const files = listGroups(state, filter).find(({ group }) => group === 'unstaged')?.files.filter(isActionable) ?? [];
    return files.length > 0 ? [{ root: state.root, files }] : [];
  });

  // Each view shows its own diffs, never one of the change list.
  const stashDiff = stashPick
    ? {
        root: stashPick.root,
        repoName: isMulti ? viewed?.name : undefined,
        group: 'stash' as const,
        file: { ...stashPick.file, kind: 'file' as const },
        stash: { oid: stashPick.oid, isUntracked: stashPick.file.isUntracked },
        isPartlyStaged: false,
      }
    : null;
  const compareDiff = comparePick
    ? {
        root: comparePick.root,
        repoName: isMulti ? viewed?.name : undefined,
        group: 'branch' as const,
        file: comparePick.file,
        compare: { from: comparePick.from },
        isPartlyStaged: false,
        head: viewed?.state.head.oid,
      }
    : null;
  const shownDiff = view === 'changes' ? shown : view === 'stashes' ? stashDiff : view === 'branch' ? compareDiff : null;
  const shownCommit = view === 'history' ? commitPick : null;
  const shownEdit = view === 'history' && commitEdit && commitEdit.folder === folder && commitEdit.root === viewed?.state.root ? commitEdit : null;
  const closeDiff = () => (view === 'stashes' ? setStashPick(null) : view === 'branch' ? setComparePick(null) : setSelection(null));
  /** Undo and Close take their banner away, and the focus goes to the list. */
  const fromBanner = <Result,>(act: (repo: Repo) => Result, isUndo?: boolean) => (repo: Repo) => {
    // After Undo the history is read anew, and the commit it goes back to is a row it did not have.
    const restored = isUndo ? repo.state.cleanup?.from?.slice(0, 7) : undefined;
    focusNext.current = [listRow, `[data-testid^="history-commit-row-${restored ?? ''}"]`, '[data-testid="commit-message"]'];
    return act(repo);
  };
  const banners = (
    <Banners
      repos={repos}
      isMulti={isMulti}
      isBusy={isBusy}
      isAboveList={view === 'changes'}
      commands={{ ...commands, undoEdit: fromBanner(commands.undoEdit, true), closeEdit: fromBanner(commands.closeEdit) }}
      onStashes={(root) => openView(root, 'stashes')}
    />
  );
  const isStopped = repos.some(({ state }) => state.operation !== null);
  const showWorktreeBar =
    (repo !== undefined && repo.worktrees.length > 1) ||
    (worktree !== undefined && (repo !== undefined ? worktree.isMulti === true : answer !== undefined || failure !== undefined));
  const showWorktreeBack = worktree !== undefined && showWorktreeBar && (repo === undefined || worktree.isMulti === true);
  const shownWorktree = repo?.worktrees.find(({ path }) => path === repo.root);
  const canDeleteWorktree =
    showWorktreeBar &&
    repo !== undefined &&
    shownWorktree !== undefined &&
    !shownWorktree.isMain &&
    hostFolder !== null &&
    hostFolder !== undefined &&
    !worktreeHoldsFolder(repo.root, hostFolder);
  const isSplit = hasList && isWide;
  // A narrow diff covers the sidebar.
  const isCovered = !isWide && (shownDiff !== null || shownCommit !== null || shownEdit !== null || conflicted !== null);
  const listWidth = draggedWidth ?? layout.listWidth;

  const paneProps = {
    host,
    // What covers the sidebar also covers its banners.
    banners: isWide ? null : banners,
    mode: layout.mode,
    viewId,
    isBusy,
    actions,
    onMode: (mode: DiffMode) => changeLayout({ mode }),
    isWrapped: layout.isWrapped,
    onWrap: (isWrapped: boolean) => changeLayout({ isWrapped }),
    isSpaceHidden: layout.isSpaceHidden,
    onHideSpace: (isSpaceHidden: boolean) => changeLayout({ isSpaceHidden }),
    diffZoom: layout.diffZoom,
    onDiffZoom: (diffZoom: number) => changeLayout({ diffZoom }),
    divider: { share: layout.splitShare, onChange: (splitShare: number) => changeLayout({ splitShare }) },
    onOpenCommit: (root: string, oid: string, file: ChangedFile) => void openCommit(root, oid, file),
  };

  const isCommitBeside = isWide && isTall;
  const detailsHeight = draggedDetails ?? layout.detailsHeight;
  const detailsStyle: CSSProperties & { '--details-height'?: string } = detailsHeight === null ? {} : { '--details-height': `${detailsHeight}px` };
  const commitPane =
    viewed && shownCommit ? (
      <CommitPane
        key={`${viewed.state.root}:${shownCommit.oid}:${opened?.visit}`}
        {...paneProps}
        repo={viewed}
        repoName={isMulti ? viewed.name : undefined}
        commit={shownCommit}
        items={items}
        openAt={opened?.oid === shownCommit.oid ? opened.file : shownCommit.file}
        onHistory={(file) => openFileHistory(viewed.state.root, file, shownCommit.oid)}
        diffSlot={isCommitBeside ? diffSlot : undefined}
        onBack={isWide ? undefined : () => setCommitPick(null)}
      />
    ) : null;

  const list = (pane: ListPane, rows: ListRow[]) => (
    <ChangeList
      key={`${folder}:${pane}`}
      ref={pane === 'staged' ? stagedList : changesList}
      pane={pane}
      rows={rows}
      height={pane === 'staged' && changeRows.length > 0 ? (draggedStaged ?? layout.stagedHeight) : null}
      onLeave={(step) => {
        // Only the two ends that touch lead on.
        if (pane === 'changes' && step === 'next') stagedList.current?.enter('first');
        if (pane === 'staged' && step === 'previous') changesList.current?.enter('last');
      }}
      selection={selection}
      onSelect={(next) => {
        setSelection({ ...next, folder });
        if (isMulti) setRepoView({ folder, root: next.root, name: 'changes' });
      }}
      onToggle={toggle}
      isTree={isTree}
      opensOnMove={isWide}
      isFiltered={filter !== ''}
      isBusy={isBusy}
      actions={actions}
      onStash={(root, file) => {
        const target = repoAt(root);
        if (target) commands.stash(target, file);
      }}
      onHistory={(root, file) => openFileHistory(root, file, repoAt(root)?.state.head.oid ?? null)}
      onResolve={(root, path, side) => {
        const target = repoAt(root);
        if (target) conflicts.resolve(target, path, side);
      }}
      onBranches={(root, origin) => setBranchMenu({ folder, root, origin })}
      onRepoMenu={openRepoMenu}
      onPublish={(root) => {
        const target = repoAt(root);
        if (target && !isBusy) sync.push(target);
      }}
    />
  );

  const job = runningJob(jobs, view === 'changes');
  const jobBar = job ? <JobBar job={job} onCancel={(root, id) => void cancelJob(root, id)} /> : undefined;
  const { behind, ahead } = cleanRepo?.state.upstream ?? { behind: 0, ahead: 0 };
  // The kit's menu draws a hint that its types leave out. It ticks the choice in use.
  const choice = (id: string, label: string, isChosen: boolean) => ({ id, label, hint: isChosen ? '✓' : undefined });
  // Fixed texts, so that a repository name cannot widen the menu past the frame.
  const pauses = new Set(autoFetch.isOn ? fetched.map(({ state }) => state.autoFetchPause) : []);
  const pausedItem = (reason: AutoFetchPause, label: string) => (pauses.has(reason) ? [{ id: `auto-fetch-paused-${reason}`, label, disabled: true }] : []);
  // The list of several repositories has a menu on each of them, where it is clear which one is meant.
  const menuRepo = repo ? repos[0] : isMulti && view !== 'changes' ? viewed : undefined;
  const menuItems = hasList
    ? [
        { id: 'refresh', label: t('common.refresh') },
        { separator: true as const },
        ...(isMulti
          ? [
              choice('group-staging', t('menu.groupStaging'), layout.grouping === 'staging'),
              choice('group-repository', t('menu.groupRepository'), layout.grouping === 'repository'),
              { separator: true as const },
            ]
          : []),
        choice('list', t('menu.viewList'), !isTree),
        choice('tree', t('menu.viewTree'), isTree),
        { separator: true as const },
        choice('path', t('menu.sortPath'), layout.sort === 'path'),
        choice('status', t('menu.sortStatus'), layout.sort === 'status'),
        { separator: true as const },
        choice('auto-fetch', t('menu.autoFetch'), autoFetch.isOn),
        ...pausedItem('sign-in', t('menu.pausedSignIn')),
        ...pausedItem('too-long', t('menu.pausedTooLong')),
        ...(repo && repo.folder !== repo.root ? [{ separator: true as const }, { id: 'init', label: t('states.notRepo.initialize') }] : []),
        ...(menuRepo
          ? [
              { separator: true as const },
              ...commands.menu(menuRepo, { hasTabs }).flatMap(({ id, label, isDisabled, startsGroup, hint }) => [
                ...(startsGroup ? [{ separator: true as const }] : []),
                { id, label, disabled: isDisabled, ...(hint ? { hint } : {}) },
              ]),
            ]
          : []),
        { separator: true as const },
        { id: 'shortcuts', label: t('shortcuts.title') },
      ]
    : [];

  return (
    <ThemeMode value={themeMode}>
      <div className="app" data-testid="app" ref={appRef}>
        <FileIconSprite />
        <aside
          className={hasList ? 'sidebar' : 'sidebar sidebar-alone'}
          // The clamp leaves room for the diff, however wide the list was on another screen.
          style={isSplit && listWidth !== null ? { width: `clamp(200px, ${listWidth}px, min(560px, 100% - 360px))` } : undefined}
          inert={isCovered}
        >
          <div className="header">
            {repo && repos[0] ? (
              <BranchRow
                repo={repos[0]}
                isBusy={isBusy}
                sync={sync}
                job={jobBar}
                onBranches={(origin) => setBranchMenu({ folder, root: repo.root, origin })}
              />
            ) : isMulti && viewed && view !== 'changes' ? (
              <>
                <span className="header-repo">
                  <Select
                    testId="view-repo-select"
                    label={t('header.repositoryLabel', { name: viewed.name })}
                    value={viewed.state.root}
                    options={repos.map(({ name, state }) => ({ id: state.root, label: name, hint: state.head.branch ?? t('header.detached') }))}
                    onChange={(root) => openView(root, view)}
                  />
                </span>
                <BranchRow
                  repo={viewed}
                  isBusy={isBusy}
                  sync={sync}
                  job={jobBar}
                  onBranches={(origin) => setBranchMenu({ folder, root: viewed.state.root, origin })}
                />
              </>
            ) : isMulti && folder ? (
              <>
                <FolderName folder={folder} />
                {jobBar ?? <FolderSync repos={repos} isBusy={isBusy} sync={sync} onMenu={(at) => setRepoMenu({ folder, at })} />}
              </>
            ) : null}
            {hasList && view === 'changes' ? (
              <IconButton
                testId="changes-filter-button"
                label={t('changes.filter.button')}
                isPressed={showsFilter}
                onClick={() => (isFilterOpen ? closeFilter() : setFilterOpen(true))}
              >
                <RiSearchLine />
              </IconButton>
            ) : null}
            {menuItems.length ? null : (
              <IconButton testId="header-refresh-button" label={t('common.refresh')} onClick={refresh}>
                <RiRefreshLine />
              </IconButton>
            )}
            {menuItems.length ? (
              <Menu
                testId="header-menu"
                ariaLabel={t('menu.moreActions')}
                label="⋯"
                variant="ghost"
                size="sm"
                items={menuItems}
                onSelect={(id) => {
                  if (id === 'refresh') refresh();
                  else if (id === 'list' || id === 'tree') changeLayout({ isTree: id === 'tree' });
                  else if (id === 'group-staging' || id === 'group-repository') changeLayout({ grouping: id === 'group-staging' ? 'staging' : 'repository' });
                  else if (id === 'path' || id === 'status') changeLayout({ sort: id });
                  else if (id === 'auto-fetch') autoFetch.toggle();
                  else if (id === 'shortcuts') setShortcutsAt({ folder });
                  else if (id === 'init') {
                    if (folder) void initialize(folder, false);
                  } else if (menuRepo) {
                    commands.menu(menuRepo, { hasTabs }).find((item) => item.id === id)?.onPick();
                  }
                }}
              />
            ) : null}
          </div>

          {showWorktreeBar ? (
            <div className="worktrees">
              {repo && repo.worktrees.length > 1 ? (
                <Select
                  testId="worktree-select"
                  label={t('worktree.label')}
                  value={repo.root}
                  options={worktreeOptions(repo.worktrees)}
                  disabled={isBusy}
                  onChange={switchWorktree}
                />
              ) : null}
              {canDeleteWorktree ? (
                <IconButton
                  testId="worktree-delete-button"
                  label={t('worktree.delete.confirm')}
                  disabled={isBusy}
                  onClick={() => {
                    if (repo) deleteWorktree(repo);
                  }}
                >
                  <RiDeleteBinLine />
                </IconButton>
              ) : null}
              {showWorktreeBack ? (
                <IconButton testId="worktree-back-button" label={t('worktree.back')} disabled={isBusy} onClick={leaveWorktree}>
                  <RiArrowLeftLine />
                </IconButton>
              ) : null}
            </div>
          ) : null}

          {repo || (isMulti && viewed) ? (
            <div className="views">
              <ViewTabs
                active={view}
                // Over the changes of several repositories, one of them has no count to show.
                stashCount={repo || view !== 'changes' ? (viewed?.state.stashCount ?? 0) : 0}
                onChange={(name) => openView(viewed?.state.root ?? repo?.root ?? '', name)}
              />
            </div>
          ) : null}

          {showsFilter ? (
            <div className="filter" onKeyDown={(event) => event.key === 'Escape' && !filter && closeFilter()}>
              <SearchField
                testId="changes-filter"
                value={filter}
                onChange={setFilter}
                placeholder={t('changes.filter', { count: fileCount })}
                autofocus={isFilterOpen}
              />
              {/* Without a match the list says so itself. */}
              {filter && matches > 0 ? (
                <p className="filter-note" data-testid="changes-match-count">
                  {t('changes.matchCount', { count: matches })}
                </p>
              ) : null}
            </div>
          ) : null}

          {hasList && agent.isRunning ? (
            <p className="agent-note" data-testid="agent-banner" role="status">
              <span className="agent-dot" aria-hidden="true" />
              {t('agent.working')}
            </p>
          ) : null}

          {/* A narrow diff covers the sidebar, and shows them itself. */}
          {hasList && !isCovered ? <div className="banners">{banners}</div> : null}

          {isSlow && hasList ? <div className="progress" data-testid="repo-refreshing" role="status" aria-label={t('changes.refreshing')} /> : null}
          <div className="content">
            {viewed && view === 'stashes' ? (
              <StashList
                key={`${folder}:${viewed.state.root}`}
                host={host}
                repo={viewed}
                isBusy={isBusy}
                commands={commands}
                picked={stashPick}
                onPick={setStashPick}
              />
            ) : viewed && view === 'branch' ? (
              <CompareList
                key={`${folder}:${viewed.state.root}`}
                host={host}
                repo={viewed}
                base={layout.bases[baseKey(viewed)]}
                onBase={(base) => {
                  setComparePick(null);
                  changeLayout({ bases: { ...layout.bases, [baseKey(viewed)]: base } });
                }}
                picked={comparePick}
                onPick={setComparePick}
                opensOnMove={isWide}
                onHistory={(file) => openFileHistory(viewed.state.root, file, viewed.state.head.oid)}
              />
            ) : viewed && view === 'history' ? (
              <HistoryList
                key={`${folder}:${viewed.state.root}:${opened?.visit}`}
                host={host}
                repo={viewed}
                items={items}
                base={layout.bases[baseKey(viewed)]}
                onBase={(base) => {
                  setCommitPick(null);
                  setComparePick(null);
                  changeLayout({ bases: { ...layout.bases, [baseKey(viewed)]: base } });
                }}
                onSquash={(commits) => squash(viewed, commits)}
                picked={commitPick}
                onPick={(commit) =>
                  leaveEdit(() => {
                    // A commit picked in the list opens as the list shows it.
                    if (commit?.oid !== commitPick?.oid) setOpened((last) => last && { ...last, oid: '' });
                    setCommitPick(commit);
                  })
                }
                file={fileHistory}
                onClearFile={() => setFileHistory(undefined)}
                keptOid={opened?.oid}
                opensOnMove={isWide}
                isBusy={isBusy}
                onFetchAll={() => sync.run(viewed, { action: 'unshallow' })}
              >
                {commitPane && isCommitBeside ? (
                  <>
                    <Resizer
                      testId="commit-details-resizer"
                      label={t('resizer.commitDetails')}
                      axis="y"
                      onDrag={setDraggedDetails}
                      onResize={(height) => {
                        setDraggedDetails(undefined);
                        changeLayout({ detailsHeight: height });
                      }}
                    />
                    <div className="commit-beside" style={detailsStyle}>
                      {commitPane}
                    </div>
                  </>
                ) : null}
              </HistoryList>
            ) : changeRows.length + stagedRows.length > 0 ? (
              !isTall ? (
                list('all', [...changeRows, ...stagedRows])
              ) : (
                <>
                  {changeRows.length > 0 ? list('changes', changeRows) : null}
                  {changeRows.length > 0 && stagedRows.length > 0 ? (
                    <Resizer
                      testId="staged-resizer"
                      label={t('resizer.stagedChanges')}
                      axis="y"
                      onDrag={setDraggedStaged}
                      onResize={(stagedHeight) => {
                        setDraggedStaged(undefined);
                        changeLayout({ stagedHeight });
                      }}
                    />
                  ) : null}
                  {stagedRows.length > 0 ? list('staged', stagedRows) : null}
                </>
              )
            ) : hasList && filter && fileCount > 0 ? (
              <Empty testId="changes-no-match" icon={<RiSearchLine />} title={t('changes.noMatch', { filter })} body={t('changes.noMatch.body')}>
                <Button testId="changes-clear-search-button" label={t('changes.clearSearch')} variant="outline" size="sm" onClick={() => setFilter('')} />
              </Empty>
            ) : hasList ? (
              <Empty
                testId="changes-clean"
                icon={<RiGitCommitLine className="empty-icon-large" />}
                title={isStopped ? t('changes.clean.titleStopped') : t('changes.clean.title')}
                body={isStopped ? t('changes.clean.bodyStopped') : t('changes.clean.body')}
              >
                {cleanRepo ? (
                  <>
                    {behind > 0 ? (
                      <TextButton testId="changes-clean-pull-button" isPrimary disabled={isBusy || blockedBy(cleanRepo) !== undefined} onClick={() => sync.pull(cleanRepo, 'pull')}>
                        <RiArrowDownLine />
                        {t('changes.clean.pull', { commits: t('count.commit', { count: behind }) })}
                      </TextButton>
                    ) : null}
                    {ahead > 0 ? (
                      <TextButton testId="changes-clean-push-button" isPrimary={behind === 0} disabled={isBusy || blockedBy(cleanRepo) !== undefined} onClick={() => sync.push(cleanRepo)}>
                        <RiArrowUpLine />
                        {t('changes.clean.push', { commits: t('count.commit', { count: ahead }) })}
                      </TextButton>
                    ) : null}
                    {behind + ahead === 0 && cleanRepo.state.remotes.length > 0 ? (
                      <Button testId="changes-clean-fetch-button" label={t('header.fetch')} variant="outline" size="sm" disabled={isBusy} onClick={() => void sync.run(cleanRepo, { action: 'fetch' })} />
                    ) : null}
                  </>
                ) : null}
              </Empty>
            ) : hostFolder === null ? (
              <Empty testId="repo-no-folder" icon={<RiFolderLine />} title={t('changes.noFolder.title')} />
            ) : answer ? (
              <NoRepository host={host} answer={answer} onRefresh={refresh} onInitialize={() => folder && void initialize(folder, false)} />
            ) : failure ? (
              <Failure host={host} failure={failure} onRetry={refresh} />
            ) : (
              <div className="loading" data-testid="repo-loading">
                <Spinner testId="repo-spinner" label={t('changes.loading')} />
              </div>
            )}
          </div>

          {hasList && folder ? (
            // It stays mounted under the other views, so a commit that is running or failed is not lost.
            <div className="commit-area" hidden={view !== 'changes'}>
              <CommitBox
                key={folder}
                host={host}
                repos={repos}
                draft={draft}
                setDraft={setDraft}
                sync={sync}
                conflicts={conflicts}
                shown={stageable}
                isSingle={!isMulti}
                isBusy={isBusy}
                actions={actions}
                height={layout.commitHeight}
                onHeight={(commitHeight) => changeLayout({ commitHeight })}
                isHidden={view !== 'changes'}
                isGenerating={generation.isGenerating}
                onGenerate={generation.start}
                onNotice={(notice) => setBranchNotice({ folder, notice })}
              />
            </div>
          ) : null}

          {failure && hasList ? <StaleNote failure={failure} /> : null}
        </aside>

        {isSplit ? (
          <Resizer
            testId="list-resizer"
            label={t('resizer.fileList')}
            axis="x"
            onDrag={setDraggedWidth}
            onResize={(width) => {
              setDraggedWidth(undefined);
              changeLayout({ listWidth: width });
            }}
          />
        ) : null}

        {hasList && (isWide || isCovered) ? (
          <main className="main" ref={setDiffSlot}>
            {shownEdit && viewed ? (
              <EditCommits
                key={`${shownEdit.root}:${shownEdit.oid}`}
                {...paneProps}
                repo={viewed}
                repoName={isMulti ? viewed.name : undefined}
                edit={shownEdit}
                onChange={setCommitEdit}
                onClose={() =>
                  leaveEdit(() =>
                    // The row the editor was opened from takes the focus back.
                    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid="history-commit-row-${shownEdit.oid.slice(0, 7)}"]`)?.focus()),
                  )
                }
                onDone={(stopped) => {
                  setCommitEdit(null);
                  focusNext.current = [
                    stopped === 'conflict'
                      ? '[data-testid^="changes-file-row-conflicted-"]'
                      : stopped
                        ? '[data-testid^="operation-abort-button"]'
                        : '[data-testid^="edited-undo-button"]',
                  ];
                  // Conflicts are resolved in the list of changes.
                  if (stopped) showView(shownEdit.root, 'changes');
                }}
                onCancelJob={(id) => void cancelJob(shownEdit.root, id)}
              />
            ) : commitPane ? (
              isCommitBeside ? null : commitPane
            ) : view === 'history' ? (
              <Empty testId="commit-none" icon={<RiGitCommitLine />} title={t('commit.selectCommit')} />
            ) : conflicted ? (
              <ConflictPane
                key={`${conflicted.repo.state.root}:${conflicted.operation.id}:${conflicted.entry.path}`}
                {...paneProps}
                {...conflicted}
                conflicts={conflicts}
                choiceStore={choiceStore}
                onBack={isWide ? undefined : closeDiff}
              />
            ) : view === 'changes' && !shown && repos.some(({ state }) => state.conflicted.length > 0) ? (
              <ConflictOverview
                repos={repos}
                isMulti={isMulti}
                isBusy={isBusy}
                conflicts={conflicts}
                onOpen={(root, path) => setSelection({ folder, root, group: 'conflicted', path })}
              />
            ) : (
              <DiffPane {...paneProps} shown={shownDiff} onBack={isWide ? undefined : closeDiff} hasNoFiles={view === 'changes' && fileCount === 0} />
            )}
          </main>
        ) : null}

        {branchRepo && branchMenu ? (
          <BranchMenu
            key={`${folder}:${branchMenu.root}`}
            host={host}
            repo={branchRepo}
            isBusy={isBusy}
            commands={commands}
            conflicts={conflicts}
            origin={branchMenu.origin}
            onClose={closeBranchMenu}
          />
        ) : null}
        {repoMenu ? <ContextMenu at={repoMenu.at} onClose={closeRepoMenu} /> : null}

        {shortcutsAt ? (
          <Dialog
            testId="shortcuts-dialog"
            title={t('shortcuts.title')}
            body={t('shortcuts.body')}
            details={<ShortcutList />}
            confirmLabel={t('common.close')}
            hideCancel
            onConfirm={() => setShortcutsAt(undefined)}
            onCancel={() => setShortcutsAt(undefined)}
          />
        ) : null}

        <Toasts
          key={folder}
          host={host}
          repos={repos}
          isMulti={isMulti}
          actions={actions}
          isBusy={isBusy}
          notice={branchNotice?.folder === folder ? branchNotice.notice : null}
          onDismissNotice={() => setBranchNotice(null)}
        />

        {actions.question ? (
          <Dialog key={actions.question.id} {...actions.question} onCancel={() => actions.question && actions.dismiss(actions.question.id)} />
        ) : null}

        {isAsking ? (
          <Dialog
            testId="init-dialog"
            title={t('init.title')}
            body={t('init.body', { parent: nested.parent })}
            confirmLabel={t('init.confirm')}
            onConfirm={() => void initialize(nested.folder, true)}
            onCancel={() => setNested(undefined)}
          />
        ) : null}
      </div>
    </ThemeMode>
  );
}
