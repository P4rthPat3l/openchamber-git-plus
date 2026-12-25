import { ServiceError } from './git.ts';

const locked = new Set<string>();

/** Runs one change to a repository at a time. A second one is refused instead of queued. */
export async function withLock<Result>(root: string, run: () => Promise<Result>): Promise<Result> {
  if (locked.has(root)) throw new ServiceError('BUSY', 'Git+ is already changing this repository');
  locked.add(root);
  try {
    return await run();
  } finally {
    locked.delete(root);
  }
}
