import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Job, Operation, OperationRequest } from '../contract.ts';
import { cleanupSettings, clearRescheduled, isAboveStart, keepNextSquash, readCleanupRebase, readSteps, runCleanup } from './cleanup.ts';
import { git, gitFolder, runGit, ServiceError } from './git.ts';
import { isSettledByRerere, latestJob, startJob, type Outcome, type Run } from './jobs.ts';
import { isUnstartedRebase, quitUnstartedRebase } from './stash.ts';
import { readStatus, type Status } from './state.ts';

/** How many files each operation stopped on at first, so the panel can say how many are resolved. */
const totals = new Map<string, { id: string; total: number }>();

/** What Git started and has not finished, also when a terminal started it. */
export async function readOperation(root: string, status: Status): Promise<Operation | null> {
  const found = await findOperation(root, status);
  if (!found) {
    totals.delete(root);
    return null;
  }
  const id = `${found.kind}:${found.stopped?.oid ?? ''}:${status.oid}`;
  const known = totals.get(root);
  const total = Math.max(known?.id === id ? known.total : 0, status.conflicted.length);
  totals.set(root, { id, total });
  return { id, total, ...found };
}

async function findOperation(root: string, status: Status): Promise<Omit<Operation, 'id' | 'total'> | null> {
  const folder = await gitFolder(root);
  const has = (name: string) => existsSync(join(folder, name));
  const read = (name: string) => readText(folder, name);
  const isEmpty = status.staged.length === 0 && status.conflicted.length === 0;
  const here = status.branch ?? short(status.oid ?? '');

  if (has('rebase-apply/applying')) {
    return { kind: 'am', canAbort: true, canSkip: true, canContinue: false, current: here, incoming: 'the patch', message: null };
  }
  if (has('rebase-merge') || has('rebase-apply')) return readRebase(root, folder, isEmpty, here);
  if (has('MERGE_HEAD')) {
    const message = withoutConflicts(await read('MERGE_MSG'));
    const oid = (await read('MERGE_HEAD')).split('\n')[0] ?? '';
    const name = /^Merge (?:remote-tracking )?(?:branch|tag|commit) '([^']+)'/.exec(message)?.[1];
    return {
      kind: 'merge',
      canAbort: true,
      canSkip: false,
      canContinue: true,
      current: here,
      incoming: name ? shortRef(name) : await nameOf(root, oid),
      stopped: await commitLine(root, oid),
      message,
    };
  }
  for (const [kind, name] of [['cherry-pick', 'CHERRY_PICK_HEAD'], ['revert', 'REVERT_HEAD']] as const) {
    if (!has(name)) continue;
    const stopped = await commitLine(root, await read(name));
    return {
      kind,
      canAbort: true,
      canSkip: isEmpty,
      // Git makes no commit that changes nothing. Skip is the way on.
      canContinue: !isEmpty,
      current: here,
      incoming: kind === 'revert' ? `before ${short(stopped.oid)}` : short(stopped.oid),
      stopped,
      message: withoutConflicts(await read('MERGE_MSG')),
    };
  }
  // Between two commits of a series only its list of work is left, such as after a terminal committed one.
  const next = await read('sequencer/todo');
  if (next) {
    const kind = next.startsWith('revert') ? 'revert' : 'cherry-pick';
    return { kind, canAbort: true, canSkip: false, canContinue: true, current: here, incoming: 'the next commit', message: null };
  }
  if (status.conflicted.length === 0) return null;
  // `reset --merge` would also throw away unrelated staged work, so there is no safe way back.
  return { kind: 'stash', canAbort: false, canSkip: false, canContinue: false, current: here, incoming: 'the stash', message: null };
}

async function readRebase(root: string, folder: string, isEmpty: boolean, here: string): Promise<Omit<Operation, 'id' | 'total'>> {
  if (isUnstartedRebase(folder)) {
    return { kind: 'rebase', isUnstarted: true, canAbort: true, canSkip: false, canContinue: false, current: here, incoming: 'another branch', message: null };
  }
  const isMerge = existsSync(join(folder, 'rebase-merge'));
  const read = (name: string) => readText(folder, `${isMerge ? 'rebase-merge' : 'rebase-apply'}/${name}`);
  const branch = await read('head-name');
  const oid = await readText(folder, 'REBASE_HEAD');
  const stopped = oid ? await commitLine(root, oid) : undefined;
  const cleanup = isMerge ? await readCleanupRebase(root, folder) : null;
  const steps = cleanup ? await readSteps(folder) : null;
  // A step that Git could not run stays in the list, to run again.
  const isRescheduled = steps?.rescheduled !== undefined;
  // Git notes the commit it stops on. Without that, a step to run again or a job at work, it was ended part way,
  // and going on could drop a commit.
  const isCutOff = cleanup !== null && !isRescheduled && latestJob(root)?.status !== 'running' && !existsSync(join(folder, 'rebase-merge/stopped-sha'));
  const failure = isRescheduled && cleanup?.failure?.step === steps?.following ? cleanup?.failure?.output : undefined;
  const squash = !isEmpty && !isCutOff && !isRescheduled ? steps : null;
  const step = isEmpty || isCutOff || isRescheduled ? null : await stepToCommit(folder);
  let message: string | null = null;
  let isMessageFixed = false;
  if (squash?.command === 'fixup' && squash.picked) {
    // The commit picked before has the message the user gave to all that is squashed into it.
    message = await messageOf(root, squash.picked);
    isMessageFixed = squash.next === 'fixup';
  } else if (step && oid) {
    const parts = step === 'amend' ? ['HEAD'] : step === 'squash' ? ['HEAD', oid] : [oid];
    message = (await Promise.all(parts.map((part) => messageOf(root, part)))).join('\n\n');
  }
  return {
    kind: 'rebase',
    canAbort: true,
    // Git runs a rescheduled step again on Skip too.
    canSkip: !isCutOff && !isRescheduled,
    canContinue: !isCutOff,
    current: cleanup ? 'the edited commits' : await nameOf(root, await read('onto'), branch),
    incoming: stopped ? short(stopped.oid) : 'the next commit',
    branch: branch.startsWith('refs/heads/') ? shortRef(branch) : undefined,
    stopped,
    step: { at: Number(await read(isMerge ? 'msgnum' : 'next')), of: Number(await read(isMerge ? 'end' : 'last')) },
    message,
    ...(cleanup ? { isCleanup: true as const } : {}),
    ...(isRescheduled ? { isRescheduled: true as const, failure } : {}),
    ...(isMessageFixed ? { isMessageFixed: true as const } : {}),
  };
}

/**
 * How the stopped step of a rebase becomes a commit: a new one, or a change to the one before it. Nothing for a
 * step that `rebase --continue` commits by itself, with a message it writes.
 */
async function stepToCommit(folder: string): Promise<'commit' | 'amend' | 'squash' | null> {
  // A commit made in a terminal takes this file away. What is staged after it is not the stopped commit.
  if (!existsSync(join(folder, 'MERGE_MSG'))) return null;
  const commandOf = (line = '') => line.split(' ')[0] ?? '';
  const last = (await readText(folder, 'rebase-merge/done')).split('\n').at(-1);
  const command = commandOf(last);
  const joins = ['fixup', 'f', 'squash', 's'];
  if (joins.includes(command)) {
    // Git collects the messages of several in a row and writes them at the last, over any other message.
    const joined = (await readText(folder, 'rebase-merge/current-fixups')).split('\n').length;
    const next = (await readText(folder, 'rebase-merge/git-rebase-todo')).split('\n').find((line) => line && !line.startsWith('#'));
    // `fixup -C` replaces the message with its own.
    if (joined > 1 || joins.includes(commandOf(next)) || / -[cC] /.test(last ?? '')) return null;
    return command.startsWith('f') ? 'amend' : 'squash';
  }
  // Git has made the commit of an `edit` step that stopped without a conflict, and adds staged changes to it.
  if (existsSync(join(folder, 'rebase-merge/amend'))) return null;
  return ['pick', 'p', 'reword', 'r', 'edit', 'e'].includes(command) ? 'commit' : null;
}

const readText = (folder: string, name: string) => readFile(join(folder, name), 'utf8').then((text) => text.trim(), () => '');
const short = (oid: string) => oid.slice(0, 7);
const shortRef = (name: string) => name.replace(/^refs\/(?:heads|remotes)\//, '');
// Whatever encoding the settings name for commits, Git+ reads and writes UTF-8.
const readCommitText = async (root: string, format: string, oid: string) =>
  (await git(root, ['log', '-1', '--no-show-signature', '--encoding=UTF-8', `--format=${format}`, oid])).toString('utf8').trim();
const messageOf = (root: string, oid: string) => readCommitText(root, '%B', oid);

async function commitLine(root: string, oid: string): Promise<NonNullable<Operation['stopped']>> {
  return { oid, subject: await readCommitText(root, '%s', oid) };
}

/** Git's note of the files in conflict is not part of the message. */
const withoutConflicts = (message: string) => message.replace(/\n+(?:\S+ -+ >8 -+\n[^]*|\S+ Conflicts:\n(?:\S+\t.*\n?)*)$/, '');

/** A branch at this commit, its short hash without one. `except` is the full name of a branch that does not count. */
async function nameOf(root: string, oid: string, except?: string): Promise<string> {
  // Git removes the files of a rebase one by one as it ends, and they are read meanwhile.
  if (!oid) return 'another branch';
  const refs = (await git(root, ['for-each-ref', `--points-at=${oid}`, '--format=%(refname)', 'refs/heads', 'refs/remotes'])).toString('utf8').split('\n');
  const name = refs.find((ref) => ref && ref !== except && !ref.endsWith('/HEAD'));
  return name ? shortRef(name) : short(oid);
}

export async function refuseDuringOperation(root: string): Promise<void> {
  const operation = await readOperation(root, await readStatus(root));
  if (operation) throw new ServiceError('BUSY', `finish or abort the ${operation.kind === 'am' ? 'patch series' : operation.kind} first`);
}

export function startOperation(root: string, request: OperationRequest): Promise<Job> {
  const { jobId, action } = request;
  return startJob(root, { jobId, kind: action }, async () => {
    const status = await readStatus(root);
    const operation = await readOperation(root, status);
    const isAllowed = { abort: operation?.canAbort, skip: operation?.canSkip, continue: operation?.canContinue }[action];
    if (!operation || operation.kind === 'stash' || !isAllowed) throw new ServiceError('STALE', `there is nothing to ${action}`);
    // Each command has the name of its operation.
    const { kind } = operation;
    if (request.action !== 'abort' && request.id !== operation.id) {
      throw new ServiceError('STALE', `the ${kind} moved on since you looked. Nothing was changed`);
    }
    const folder = await gitFolder(root);
    if (kind === 'rebase' && operation.isUnstarted) return () => quitUnstartedRebase(root).then(() => ({}));
    const cleanup = kind === 'rebase' ? await readCleanupRebase(root, folder) : null;
    const go = (run: Run, args: string[]) => (cleanup ? runCleanup(root, run, cleanup, args) : runToStop(root, run, args));
    if (request.action !== 'continue') {
      if (cleanup && action === 'skip') await keepNextSquash(root, folder, cleanup.onto);
      return (run) => go(run, [kind, `--${action}`]);
    }

    if (status.conflicted.length > 0) throw new ServiceError('CONFLICTED', `${status.conflicted[0]?.path} is in conflict. Resolve it first`);
    const commit = operation.message === null ? null : await commitCommand(root, operation, request, cleanup);
    const rescheduled = cleanup && operation.isRescheduled ? (await readSteps(folder)).rescheduled : undefined;
    if (cleanup && rescheduled) await clearRescheduled(root, cleanup, rescheduled);
    // With nothing to commit, going on leaves the stopped commit out, or runs the one that could not.
    if (cleanup && !commit) await keepNextSquash(root, folder, cleanup.onto);
    return async (run) => {
      if (commit) {
        const { isDone, output } = await run(commit.args, commit.message);
        if (!isDone) return { error: { code: 'GIT_FAILED', message: 'nothing was committed', output } };
      }
      const isOpen = kind === 'rebase' || existsSync(join(folder, 'sequencer/todo'));
      return isOpen ? go(run, [kind, '--continue']) : {};
    };
  });
}

async function commitCommand(
  root: string,
  { kind, stopped }: Operation,
  request: Extract<OperationRequest, { action: 'continue' }>,
  /** Set for an edit of commits. */
  cleanup: Awaited<ReturnType<typeof readCleanupRebase>>,
) {
  const { message, noVerify } = request;
  if (!message) throw new ServiceError('BAD_REQUEST', 'the commit needs a message');
  // Lines with # are part of a message that was typed, whatever the settings say.
  const settings = cleanup ? cleanupSettings(cleanup) : ['-c', 'i18n.commitEncoding=utf-8'];
  const own = cleanup ? ['--cleanup=whitespace', '--no-gpg-sign'] : [];
  const args = [...settings, 'commit', '-F', '-', ...own, ...(noVerify ? ['--no-verify'] : [])];
  if (kind === 'rebase' && stopped) {
    const folder = await gitFolder(root);
    const isNewCommit = (await stepToCommit(folder)) === 'commit';
    // Onto the first commit Git starts from an empty one of its own, which has to be replaced and not built on.
    const isFirst = cleanup !== null && (await readText(folder, 'rebase-merge/squash-onto')) === (await git(root, ['rev-parse', 'HEAD'])).toString('utf8').trim();
    if (isNewCommit) {
      const [author = '', date = ''] = (await readCommitText(root, '%an <%ae>%x00%aI', stopped.oid)).split('\0');
      args.push('--author', author, '--date', date);
    }
    // A `reset` in a terminal can leave HEAD on a commit from before the edit, which stays as it is.
    const isAmend = !isNewCommit && (!cleanup || (await isAboveStart(root, folder, cleanup.onto)));
    if (isAmend || isFirst) args.push('--amend', ...(cleanup ? ['--allow-empty'] : []));
  }
  return { args, message };
}

/** Runs a command that can stop on a conflict. The state shows that, so it is not reported as a failure. */
export async function runToStop(root: string, run: Run, args: string[]): Promise<Outcome> {
  const { isDone, output } = await run(args);
  if (isDone || isSettledByRerere(output) || (await runGit(root, ['ls-files', '--unmerged'])).stdout.length > 0) return {};
  return { error: { code: 'GIT_FAILED', message: `git ${args[0]} failed`, output } };
}
