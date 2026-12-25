import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { DiffAnswer, Stash, StashDiffRequest, StashFile, StashRequest } from '../contract.ts';
import { FROM_INPUT, nulList } from './changes.ts';
import { diffCommits, emptyTree, readChangedFiles } from './diff.ts';
import { git, gitToEnd, nulItems, runGit, ServiceError } from './git.ts';
import { refuseDuringOperation } from './operations.ts';
import { untrackedAt } from './reset.ts';
import { readStatus } from './state.ts';

export async function readStashes(root: string): Promise<Stash[]> {
  const items = nulItems(await git(root, ['stash', 'list', '-z', '--format=%H%n%ct%n%gs']));
  return items.map((item) => {
    const [oid = '', time = '', ...message] = item.split('\n');
    return { oid, time: Number(time), message: message.join('\n') };
  });
}

async function requireStash(root: string, oid: string): Promise<string> {
  const index = (await readStashes(root)).findIndex((stash) => stash.oid === oid);
  if (index < 0) throw new ServiceError('STALE', 'this stash is no longer in the list');
  return `stash@{${index}}`;
}

/** Runs a Git command that may stash uncommitted work, and says which new entry of the stash list holds it. */
export async function stashedBy(root: string, args: string[]): Promise<string | null> {
  const before = new Set((await readStashes(root)).map(({ oid }) => oid));
  await gitToEnd(root, ['-c', 'submodule.recurse=false', ...args]);
  return (await readStashes(root)).find(({ oid }) => !before.has(oid))?.oid ?? null;
}

/**
 * Puts stashed work back. `all` is as it was, staged and not, and the entry is dropped. Otherwise the entry stays:
 * with `files` the changes are back and what was staged is not, with `none` they are not back or are in conflict.
 * `beforeDrop` runs once all is back, and the entry stays when it throws.
 */
export async function bringBack(root: string, oid: string, beforeDrop?: () => Promise<unknown>): Promise<'all' | 'files' | 'none'> {
  // Taken out of the list meanwhile, so it is the user's to restore.
  if (!(await readStashes(root)).some((stash) => stash.oid === oid)) return 'all';
  const paths = ['diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', '--diff-filter=d'];
  const written = [...nulItems(await git(root, [...paths, `${oid}^1`, oid])), ...nulItems(await git(root, [...paths, `${oid}^1`, `${oid}^2`]))];
  // Git replaces an ignored file without a word.
  if ((await untrackedAt(root, written)).length > 0) return 'none';
  const { back } = await applyStash(root, oid);
  if (back === 'all') {
    await beforeDrop?.();
    await git(root, ['stash', 'drop', '-q', await requireStash(root, oid)]);
  }
  return back;
}

/**
 * Applies an entry of the stash list, with what was staged where Git can do that and nothing staged since is at risk.
 * `back` is `files` where what was staged in the entry may not be back, and `output` is what Git said last.
 */
async function applyStash(root: string, stash: string): Promise<{ back: 'all' | 'files' | 'none'; output: string }> {
  const apply = async (...index: string[]) => {
    // With `error` the index cannot be restored, and with `fix` it comes back changed.
    const settings = ['-c', 'submodule.recurse=false', '-c', 'apply.whitespace=nowarn'];
    const { code, stdout, stderr } = await runGit(root, [...settings, 'stash', 'apply', '-q', ...index, stash], undefined, 0);
    return { isDone: code === 0, output: stderr || stdout.toString('utf8') };
  };
  const isSame = async (...sides: string[]) => (await runGit(root, ['diff', '--quiet', '--no-ext-diff', '--ignore-submodules=none', ...sides, '--'])).code === 0;
  // With anything in the index that HEAD does not have, `--index` can reset it away and then refuse.
  const isIndexClean = await isSame('--cached', '--ita-visible-in-index', 'HEAD');
  if (isIndexClean) {
    const whole = await apply('--index');
    if (whole.isDone) return { back: 'all', output: whole.output };
    // Only after this refusal has Git written nothing.
    if (!whole.output.includes('conflicts in index')) return { back: 'none', output: whole.output };
  }
  const files = await apply();
  if (!files.isDone) return { back: 'none', output: files.output };
  // Without `--index` all is back only where the entry had nothing staged.
  const isAll = !isIndexClean && (await isSame(`${stash}^1`, `${stash}^2`));
  return { back: isAll ? 'all' : 'files', output: files.output };
}

/** Whether Git was stopped before a rebase had begun, such as by its `pre-rebase` hook. Only its stash is there. */
export const isUnstartedRebase = (folder: string) =>
  !existsSync(join(folder, 'rebase-apply/applying')) &&
  ['rebase-merge', 'rebase-apply'].some((name) => existsSync(join(folder, name)) && !existsSync(join(folder, name, 'head-name')));

/** `--quit` moves what such a rebase had stashed into the stash list, from where it is put back. */
export async function quitUnstartedRebase(root: string): Promise<void> {
  const stashed = await stashedBy(root, ['rebase', '--quit']);
  if (stashed) await bringBack(root, stashed);
}

/** The two trees to compare. Untracked files sit in a third parent of their own. */
async function sides(root: string, oid: string, isUntracked: boolean): Promise<[string, string] | null> {
  if (!isUntracked) return [`${oid}^1`, oid];
  const { code } = await runGit(root, ['rev-parse', '--verify', '--quiet', `${oid}^3`]);
  return code === 0 ? [await emptyTree(root), `${oid}^3`] : null;
}

export async function readStashFiles(root: string, oid: string): Promise<StashFile[]> {
  await requireStash(root, oid);
  const files: StashFile[] = [];
  for (const isUntracked of [false, true]) {
    const pair = await sides(root, oid, isUntracked);
    if (!pair) continue;
    files.push(...(await readChangedFiles(root, pair)).map((file) => ({ ...file, isUntracked })));
  }
  return files;
}

export async function readStashDiff(root: string, request: StashDiffRequest): Promise<DiffAnswer> {
  await requireStash(root, request.oid);
  const pair = await sides(root, request.oid, request.isUntracked);
  if (!pair) throw new ServiceError('STALE', 'this stash has no untracked files');
  return diffCommits(root, pair, request);
}

export async function changeStash(root: string, request: StashRequest): Promise<void> {
  if (request.action === 'push') {
    await refuseDuringOperation(root);
    const { message, includeUntracked, paths } = request;
    const before = (await readStashes(root)).length;
    await gitToEnd(
      root,
      ['stash', 'push', ...(includeUntracked ? ['--include-untracked'] : []), ...(message?.trim() ? ['-m', message.trim()] : []), ...(paths ? FROM_INPUT : [])],
      paths && nulList(paths.map((path) => `:(literal)${path}`)),
    );
    // Git reports success when it found nothing to keep.
    if ((await readStashes(root)).length === before) throw new ServiceError('GIT_FAILED', 'there was nothing to stash');
    return;
  }
  const stash = await requireStash(root, request.oid);
  if (request.action === 'drop') {
    await git(root, ['stash', 'drop', '-q', stash]);
    return;
  }
  await refuseDuringOperation(root);
  const { back, output } = await applyStash(root, stash);
  if (back === 'none') {
    if ((await readStatus(root)).conflicted.length > 0) {
      throw new ServiceError('CONFLICTED', 'the stash was applied with conflicts, and stays in the list');
    }
    throw new ServiceError('GIT_FAILED', 'git stash failed', output);
  }
  // A popped stash goes only when all of it is back.
  if (back === 'files') throw new ServiceError('UNSTAGED', 'the files are back, but what was staged could not be restored. The stash stays in the list');
  if (request.action === 'pop') await git(root, ['stash', 'drop', '-q', await requireStash(root, request.oid)]);
}
