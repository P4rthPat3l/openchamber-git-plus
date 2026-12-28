import { gitCommonFolder, ServiceError } from './git.ts';

const locked = new Set<string>();

/** Runs one change to a repository at a time. A second one is refused instead of queued. */
export async function withLock<Result>(root: string, run: () => Promise<Result>): Promise<Result> {
  // Linked worktrees share the branches and refs they change, so one lock covers the whole repository.
  const key = gitCommonFolder(root);
  if (locked.has(key)) throw new ServiceError('BUSY', 'Git+ is already changing this repository');
  locked.add(key);
  try {
    return await run();
  } finally {
    locked.delete(key);
  }
}
