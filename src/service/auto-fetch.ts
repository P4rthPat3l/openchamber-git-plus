import type { AutoFetchPause } from '../contract.ts';
import { git, nulItems, runGit } from './git.ts';
import { AUTH_FAILED, isAnyJobRunning, kill, spawnGit } from './jobs.ts';

const EVERY_MS = 10 * 60_000;
// For each remote.
const LIMIT_MS = 10 * 60_000;
// The panel asks every minute, so a repository that waits longer is no longer shown or wanted.
const WAIT_MS = 90_000;
// Commits and remote-tracking branches only, whatever the user's settings say a fetch also does.
const ARGS = ['fetch', '--no-write-fetch-head', '--no-auto-maintenance', '--no-prune', '--no-tags', '--no-recurse-submodules', '--'];

// All of it is lost with the service, and then the next request simply fetches.
const lastStarts = new Map<string, number>();
const paused = new Map<string, AutoFetchPause>();
// When each waiting repository was last asked for.
const waiting = new Map<string, number>();
let queue = Promise.resolve();
let current: { root: string; stop: AbortController; ended: Promise<void> } | undefined;

export const autoFetchPause = (root: string) => paused.get(root);

export function resumeAutoFetch(root: string): void {
  paused.delete(root);
}

/** Fetches in the background when the repository is due for it. Repositories take turns. */
export function startAutoFetch(root: string, { isResumed = false, limitMs = LIMIT_MS } = {}): void {
  if (isResumed) {
    resumeAutoFetch(root);
    lastStarts.delete(root);
  }
  const isDue = Date.now() - (lastStarts.get(root) ?? -EVERY_MS) >= EVERY_MS;
  // A job of any repository, because linked worktrees share the branches a fetch would lock.
  if (!isDue || paused.has(root) || current?.root === root || isAnyJobRunning()) return;
  const isQueued = waiting.has(root);
  waiting.set(root, Date.now());
  if (isQueued) return;
  // Such as a folder that was deleted meanwhile. The other repositories still get their turn.
  queue = queue.then(() => fetchInTurn(root, limitMs)).catch((error) => console.error(`failed to fetch ${root} in the background`, error));
}

async function fetchInTurn(root: string, limitMs: number): Promise<void> {
  // A fetch, pull or push that started meanwhile has emptied the queue.
  const askedAt = waiting.get(root);
  waiting.delete(root);
  if (askedAt === undefined || Date.now() - askedAt > WAIT_MS || isAnyJobRunning()) return;
  lastStarts.set(root, Date.now());
  const stop = new AbortController();
  current = { root, stop, ended: fetchRemotes(root, stop.signal, limitMs) };
  try {
    await current.ended;
  } finally {
    current = undefined;
  }
}

/** One command for each remote, because Git 2.30 writes `FETCH_HEAD` under `--all` even when told not to. */
async function fetchRemotes(root: string, signal: AbortSignal, limitMs: number): Promise<void> {
  const [remotes, skipped] = await Promise.all([git(root, ['remote']), remotesToSkip(root)]);
  for (const remote of remotes.toString('utf8').split('\n').filter(Boolean)) {
    if (skipped.has(remote)) continue;
    if (signal.aborted) return;
    // An empty name keeps Git from opening the user's password window.
    const { child, result } = spawnGit(root, [...ARGS, remote], undefined, { GIT_ASKPASS: '' });
    signal.addEventListener('abort', () => kill(child));
    // Without a pause it would start over every ten minutes and never finish.
    const limit = setTimeout(() => {
      paused.set(root, 'too-long');
      kill(child);
    }, limitMs);
    const { isDone, output } = await result.finally(() => clearTimeout(limit));
    if (!isDone && AUTH_FAILED.test(output)) paused.set(root, 'sign-in');
  }
}

/** Those left out of `fetch --all`, and those whose fetch would move more than remote-tracking branches. */
async function remotesToSkip(root: string): Promise<Set<string>> {
  // Each exits with 1 when nothing matches.
  const [flags, refspecs] = await Promise.all([
    runGit(root, ['config', '-z', '--type=bool', '--get-regexp', '^remote\\..*\\.skip(fetchall|defaultupdate)$']),
    runGit(root, ['config', '-z', '--get-regexp', '^remote\\..*\\.fetch$']),
  ]);
  const remotesWhere = (stdout: Buffer, isMatch: (value: string) => boolean) =>
    nulItems(stdout).flatMap((item) => {
      const split = item.indexOf('\n');
      const key = item.slice(0, split);
      return isMatch(item.slice(split + 1)) ? [key.slice('remote.'.length, key.lastIndexOf('.'))] : [];
    });
  return new Set([
    ...remotesWhere(flags.stdout, (value) => value === 'true'),
    ...remotesWhere(refspecs.stdout, (refspec) => {
      const [, target] = refspec.split(':');
      return !!target && !target.startsWith('refs/remotes/');
    }),
  ]);
}

/**
 * Empties the queue and stops the fetch that is running, whichever repository it is in, because linked
 * worktrees share their branches. What was stopped is due again.
 */
export async function stopAutoFetch(): Promise<void> {
  waiting.clear();
  if (!current) return;
  const { root, stop, ended } = current;
  lastStarts.delete(root);
  stop.abort();
  // A failure to start it has already been reported by its turn.
  await ended.catch(() => {});
}
