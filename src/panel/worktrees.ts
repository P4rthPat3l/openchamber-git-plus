import type { RepoState } from '../contract.ts';
import { t } from './i18n.ts';

type WorktreeEntry = RepoState['worktrees'][number];

/** Whether a folder is a worktree root or inside it, comparing paths as the host writes them. */
export function worktreeHoldsFolder(worktree: string, folder: string): boolean {
  const normalize = (path: string) => {
    const slashed = path.replaceAll('\\', '/').replace(/\/+$/, '');
    return /^([a-z]:|\/\/)/i.test(slashed) ? slashed.toLowerCase() : slashed;
  };
  return `${normalize(folder)}/`.startsWith(`${normalize(worktree)}/`);
}

/** Options for a worktree picker: a unique trailing path, and the branch or the main worktree as the hint. */
export function worktreeOptions(worktrees: WorktreeEntry[]) {
  const paths = worktrees.map(({ path }) => path);
  const parts = new Map(paths.map((path) => [path, path.split(/[\\/]/).filter(Boolean)]));
  return worktrees.map(({ path, branch, isMain }) => {
    const own = parts.get(path) ?? [];
    let count = 1;
    while (count < own.length) {
      const suffix = own.slice(-count).join('/');
      const isShared = paths.some((other) => other !== path && (parts.get(other) ?? []).slice(-count).join('/') === suffix);
      if (!isShared) break;
      count += 1;
    }
    const branchLabel = branch ?? t('header.detached');
    const hint = !isMain ? branchLabel : branch === 'main' ? t('worktree.main') : `${t('worktree.main')} · ${branchLabel}`;
    return { id: path, label: own.slice(-count).join('/') || path, hint };
  });
}
