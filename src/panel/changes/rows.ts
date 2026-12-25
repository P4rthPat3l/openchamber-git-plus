import type { FileEntry, Group, RepoState } from '../../contract.ts';
import type { Target } from '../actions.ts';
import { conflictNote } from '../conflicts/labels.ts';

export type ListGroup = Group | 'conflicted';
export type ListFile = Pick<FileEntry, 'path' | 'origPath' | 'kind' | 'additions' | 'deletions'> & {
  status: FileEntry['status'] | 'U';
  /** What is in conflict, for a file that is. */
  conflict?: { code: string; note: string };
};
export type Sort = 'path' | 'status';
/** With several repositories: one section for changes and one for what is staged, or both inside each repository. */
export type Grouping = 'staging' | 'repository';

/** A repository and the name it goes by, which is its path inside the open folder. */
export type Repo = { name: string; state: RepoState };
export type Selection = { root: string; group: ListGroup; path: string };

type Section = ListGroup | 'clean';
// `id` tells apart equal paths from different repositories.
type Entry = { key: string; group: ListGroup; root: string; id: string; depth: number };

export type ListRow =
  // `targets` is what the row's buttons work on. It is empty where there are none.
  | {
      kind: 'group';
      key: string;
      group: Section;
      count: number;
      /** How many repositories they are in, where the folder holds several. */
      repoCount?: number;
      /** The one repository they are in, when grouped by repository. */
      repo?: { name: string; root: string };
      isOpen: boolean;
      targets: Target[];
    }
  | {
      kind: 'repo';
      key: string;
      /** `all` when grouped by repository, where the row stands above every group. */
      group: Section | 'all';
      name: string;
      state: RepoState;
      count: number;
      isOpen: boolean;
      targets: Target[];
      /** A repository in both lists shows what it has to sync once, in the first. */
      hasSync: boolean;
    }
  | (Entry & { kind: 'folder'; label: string; count: number; isOpen: boolean; targets: Target[] })
  | (Entry & { kind: 'file'; label: string; from?: string; file: ListFile })
  | { kind: 'failed'; key: string; name: string; message: string }
  | { kind: 'hidden'; key: string; count: number }
  | { kind: 'capped'; key: string; count: number };

/** The files of each group, in the order the list shows them. */
export function listGroups(state: RepoState, filter: string): { group: ListGroup; files: ListFile[] }[] {
  const wanted = filter.toLowerCase();
  const conflicted: ListFile[] = state.conflicted.map((entry) => ({
    path: entry.path,
    conflict: { code: entry.code, note: state.operation ? conflictNote(entry, state.operation) : '' },
    status: 'U',
    kind: 'file',
    additions: null,
    deletions: null,
  }));
  return (
    [
      { group: 'conflicted', files: conflicted },
      { group: 'staged', files: state.staged },
      { group: 'unstaged', files: state.unstaged },
    ] as const
  ).map(({ group, files }) => ({
    group,
    files: files.filter((file) => `${file.path}\n${file.origPath ?? ''}`.toLowerCase().includes(wanted)),
  }));
}

/** A conflicted file and a nested repository cannot be staged or discarded here. */
export const isActionable = (file: ListFile) => file.kind !== 'nested' && file.status !== 'U';

const targetsOf = (parts: { state: { root: string }; files: ListFile[] }[]): Target[] =>
  parts.flatMap(({ state, files }) => {
    const usable = files.filter(isActionable);
    return usable.length > 0 ? [{ root: state.root, files: usable }] : [];
  });

/** Git cannot put a submodule's content back from here. */
export const isDiscardable = (file: ListFile) => file.kind === 'file';

/** What can be staged, and what is staged. Grouped by repository, both are in the first list. */
export function listRows(options: {
  repos: Repo[];
  failed: { name: string; message: string }[];
  isMulti: boolean;
  isCapped: boolean;
  filter: string;
  sort: Sort;
  isTree: boolean;
  grouping: Grouping;
  closed: ReadonlySet<string>;
}): { changes: ListRow[]; staged: ListRow[] } {
  const { repos, failed, isMulti, isCapped, filter, sort, isTree, closed } = options;
  const isByRepo = isMulti && options.grouping === 'repository';
  const compare = (a: ListFile, b: ListFile) =>
    (sort === 'status' ? a.status.localeCompare(b.status) : 0) || a.path.localeCompare(b.path);
  const listed = repos.map((repo) => ({ ...repo, groups: listGroups(repo.state, filter) }));
  const synced = new Set<string>();

  const addFiles = (rows: ListRow[], group: ListGroup, name: string, root: string, files: ListFile[]) => {
    const at = { group, root, prefix: isMulti ? `${name}/` : '', depth: isMulti ? 1 : 0 };
    const sorted = files.toSorted(compare);
    if (isTree) return addFolder(rows, at, buildTree(sorted), '', closed);
    for (const file of sorted) rows.push({ ...fileRow(at, file, file.path), from: file.origPath });
  };

  const rowsByRepo = (): ListRow[] =>
    listed.flatMap(({ name, state, groups }): ListRow[] => {
      const parts = groups.filter(({ files }) => files.length > 0);
      if (parts.length === 0) return [];
      const { root } = state;
      const key = `all:${root}`;
      const isRepoOpen = !closed.has(key);
      const count = parts.reduce((sum, { files }) => sum + files.length, 0);
      const rows: ListRow[] = [{ kind: 'repo', key, group: 'all', name, state, count, isOpen: isRepoOpen, targets: [], hasSync: true }];
      for (const { group, files } of isRepoOpen ? parts : []) {
        // The key a repository has inside a section, so that what is folded stays folded in either grouping.
        const groupKey = `${group}:${root}`;
        const isOpen = !closed.has(groupKey);
        rows.push({ kind: 'group', key: groupKey, group, count: files.length, repo: { name, root }, isOpen, targets: targetsOf([{ state, files }]) });
        if (isOpen) addFiles(rows, group, name, root, files);
      }
      return rows;
    });

  const rowsOf = (group: ListGroup): ListRow[] => {
    const rows: ListRow[] = [];
    const parts = listed.flatMap((repo) => {
      const files = repo.groups.find((entry) => entry.group === group)?.files ?? [];
      return files.length > 0 ? [{ ...repo, files }] : [];
    });
    if (parts.length === 0) return rows;
    const isOpen = !closed.has(group);
    const count = parts.reduce((sum, { files }) => sum + files.length, 0);
    rows.push({ kind: 'group', key: group, group, count, repoCount: isMulti ? parts.length : undefined, isOpen, targets: targetsOf(parts) });
    if (!isOpen) return rows;

    for (const { name, state, files } of parts) {
      const key = `${group}:${state.root}`;
      if (isMulti) {
        const isRepoOpen = !closed.has(key);
        rows.push({ kind: 'repo', key, group, name, state, count: files.length, isOpen: isRepoOpen, targets: targetsOf([{ state, files }]), hasSync: !synced.has(state.root) });
        synced.add(state.root);
        if (!isRepoOpen) continue;
      }
      addFiles(rows, group, name, state.root, files);
    }
    return rows;
  };
  const changes = isByRepo ? rowsByRepo() : [...rowsOf('conflicted'), ...rowsOf('unstaged')];
  const staged = isByRepo ? [] : rowsOf('staged');

  const clean = isMulti && !filter ? listed.filter(({ groups }) => groups.every(({ files }) => files.length === 0)) : [];
  if (clean.length > 0) {
    // Closed to begin with, unless there is nothing else to show. Its header flips either way.
    const isOpen = (changes.length + staged.length === 0) !== closed.has('clean');
    changes.push({ kind: 'group', key: 'clean', group: 'clean', count: clean.length, isOpen, targets: [] });
    for (const { name, state } of isOpen ? clean : []) {
      changes.push({ kind: 'repo', key: `clean:${state.root}`, group: 'clean', name, state, count: 0, isOpen: false, targets: [], hasSync: true });
    }
  }
  for (const { name, message } of failed) changes.push({ kind: 'failed', key: `failed:${name}`, name, message });
  const hidden = repos.reduce((sum, { state }) => sum + state.hidden, 0);
  if (hidden > 0 && !filter) changes.push({ kind: 'hidden', key: 'hidden', count: hidden });
  if (isCapped) changes.push({ kind: 'capped', key: 'capped', count: repos.length + failed.length });
  return { changes, staged };
}

type Place = { group: ListGroup; root: string; prefix: string; depth: number };

function fileRow({ group, root, prefix, depth }: Place, file: ListFile, label: string): Extract<ListRow, { kind: 'file' }> {
  return { kind: 'file', key: `${group}:${root}:${file.path}`, group, root, id: `${prefix}${file.path}`, depth, label, file };
}

type Folder = { folders: Map<string, Folder>; files: ListFile[]; count: number };

function buildTree(files: ListFile[]): Folder {
  const root: Folder = { folders: new Map(), files: [], count: 0 };
  for (const file of files) {
    let folder = root;
    for (const name of file.path.split('/').slice(0, -1)) {
      let child = folder.folders.get(name);
      if (!child) {
        child = { folders: new Map(), files: [], count: 0 };
        folder.folders.set(name, child);
      }
      child.count += 1;
      folder = child;
    }
    folder.files.push(file);
  }
  return root;
}

const filesIn = (folder: Folder): ListFile[] => [...folder.files, ...[...folder.folders.values()].flatMap(filesIn)];

function addFolder(rows: ListRow[], at: Place, folder: Folder, parent: string, closed: ReadonlySet<string>) {
  for (const [name, first] of [...folder.folders].sort(([a], [b]) => a.localeCompare(b))) {
    // A chain of folders that each hold only one folder reads as a single row.
    let label = name;
    let child = first;
    let only = [...child.folders][0];
    while (only && child.folders.size === 1 && child.files.length === 0) {
      label = `${label}/${only[0]}`;
      child = only[1];
      only = [...child.folders][0];
    }
    const path = `${parent}${label}`;
    const key = `${at.group}:${at.root}:${path}/`;
    const isOpen = !closed.has(key);
    const id = `${at.prefix}${path}`;
    const targets = targetsOf([{ state: { root: at.root }, files: filesIn(child) }]);
    rows.push({ kind: 'folder', key, group: at.group, root: at.root, id, depth: at.depth, label, count: child.count, isOpen, targets });
    if (isOpen) addFolder(rows, { ...at, depth: at.depth + 1 }, child, `${path}/`, closed);
  }
  for (const file of folder.files) rows.push(fileRow(at, file, file.path.slice(parent.length)));
}
