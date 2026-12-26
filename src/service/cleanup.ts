import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod';
import type { CleanupPreview, CleanupPreviewRequest, CleanupRequest, CleanupUndoRequest, Job, RepoState } from '../contract.ts';
import { git, gitFolder, gitToEnd, mergeBase, nulItems, runGit, ServiceError, sha1 } from './git.ts';
import { readUnpushed } from './history.ts';
import { isSettledByRerere, latestJob, startJob, type Outcome, type Run } from './jobs.ts';
import { refuseOverwrite, refuseUntracked, requireHead } from './reset.ts';
import { bringBack, isUnstartedRebase, quitUnstartedRebase, readStashes, stashedBy } from './stash.ts';
import { defaultBase, readStatus, type Status } from './state.ts';
import { dataFolder } from './undo.ts';

const MAX_COMMITS = 100;
const MAX_KEEPERS = 5;
// Git reads a comment from a line's start, so the character must start no line of any message.
const COMMENT_CHARS = [...';%@!^&|~:?*+=$,.'];

const record = z.object({
  id: z.string(),
  branch: z.string(),
  /** The commit the branch was at. */
  from: z.string(),
  /** The commit the edit starts on, or null from the first commit. */
  onto: z.string().nullable(),
  commentChar: z.string(),
  /** The entry of the stash list with the uncommitted work from before. `isRestored` is set when only its files came back. */
  stash: z.object({ oid: z.string(), isRestored: z.boolean() }).nullable(),
  /** The entries with the name Git+ stashes under from before it last did, none of which holds this work. */
  others: z.array(z.string()),
  /** The commit an Undo that has not ended started from. */
  undo: z.string().nullable(),
  /** The last step Git+ saw fail: the line next to do, what Git said, and the index Git left. */
  failure: z.object({ step: z.string(), output: z.string(), tree: z.string() }).nullable(),
  /** The record of the edit before, which counts again when this one is taken back before it finishes. */
  previous: z.string().nullable(),
});
type CleanupRecord = z.infer<typeof record>;

// One per worktree, on disk because the host stops the service while a panel is only hidden.
const dataFile = (root: string, extension: 'json' | 'list') => join(dataFolder('cleanup'), `${sha1(Buffer.from(root))}.${extension}`);

async function readRecord(root: string): Promise<CleanupRecord | null> {
  const content = await readFile(dataFile(root, 'json'), 'utf8').catch(() => null);
  return content === null ? null : record.parse(JSON.parse(content));
}

const writeRecord = (root: string, content: string) => writeFile(dataFile(root, 'json'), content, { mode: 0o600 });
const clearRecord = (root: string) => rm(dataFile(root, 'json'), { force: true });
const saveRecord = (root: string, saved: CleanupRecord) => writeRecord(root, JSON.stringify(saved));
const STASH_MESSAGE = 'Before editing commits';
/** Puts the uncommitted changes of tracked files into the stash list. Untracked files stay. */
const stashWork = (root: string) => stashedBy(root, ['stash', 'push', '-q', '-m', STASH_MESSAGE]);
const namedStashes = async (root: string) => (await readStashes(root)).filter(({ message }) => message.endsWith(`: ${STASH_MESSAGE}`)).map(({ oid }) => oid);

/** The entry Git+ made at `head` since it noted `others`, which it may have been stopped before it could record. */
async function findStash(root: string, head: string, others: string[]): Promise<string | null> {
  // The oldest first: a later one of that name is not of its making.
  for (const oid of (await namedStashes(root)).reverse()) {
    if (!others.includes(oid) && (await text(root, ['rev-parse', `${oid}^1`])) === head) return oid;
  }
  return null;
}

/** The entry of the stash list that still holds work of the edit, or of an Undo of it that was cut off. */
async function readStashOf(root: string, { stash, others, undo, from }: CleanupRecord): Promise<CleanupRecord['stash']> {
  if (stash && (await readStashes(root)).some(({ oid }) => oid === stash.oid)) return stash;
  const oid = await findStash(root, undo ?? from, others);
  return oid ? { oid, isRestored: false } : null;
}

/** Puts the data folder back as it was before an edit that changed nothing. It stays while it says where work is. */
async function forgetEdit(root: string, saved: CleanupRecord): Promise<void> {
  if (await readStashOf(root, saved)) return;
  await (saved.previous === null ? clearRecord(root) : writeRecord(root, saved.previous));
}

const text = async (root: string, args: string[], input?: string | Buffer) => (await git(root, args, input)).toString('utf8').trim();
const short = (oid: string) => oid.slice(0, 7);
const treeOf = (root: string, commit: string) => text(root, ['rev-parse', '--verify', `${commit}^{tree}`]);

/**
 * The start of a Git command of the edit, with the settings it must not take from the user: they would open an
 * editor or a signing prompt, drop or move other commits and branches, or rewrite messages.
 */
export const cleanupSettings = ({ commentChar }: { commentChar: string }) =>
  [
    `core.commentChar=${commentChar}`,
    // Git keeps picked messages as they are with the first, and `git commit` cleans what Git composes with the second.
    'commit.cleanup=verbatim',
    'commit.cleanup=default',
    'commit.gpgSign=false',
    'rebase.updateRefs=false',
    'rebase.missingCommitsCheck=ignore',
    'core.logAllRefUpdates=true',
    'submodule.recurse=false',
    // Git's own stash is out of sight until the rebase ends. Git+ stashes before it starts.
    'rebase.autoStash=false',
    'i18n.commitEncoding=utf-8',
  ].flatMap((setting) => ['-c', setting]);

/** The newest commits of the branch in a straight line, each with its parents. */
async function readLine(root: string, count: number): Promise<{ oid: string; parents: string[] }[]> {
  const output = await text(root, ['rev-list', '--first-parent', '--parents', '-n', String(count), 'HEAD']);
  return output.split('\n').map((line) => {
    const [oid = '', ...parents] = line.split(' ');
    return { oid, parents };
  });
}

/** Refuses a range with a merge commit. */
function requireLinear(range: { oid: string; parents: string[] }[], message = (oid: string) => `${short(oid)} is a merge. Commits can be edited only above it`): void {
  const merge = range.find(({ parents }) => parents.length > 1);
  if (merge) throw new ServiceError('UNSUPPORTED', message(merge.oid));
}

type Commit = { headers: Buffer; message: string; encoding: string | undefined; parents: string[] };

/** A commit as Git stores it. Its header lines and message are read in the encoding it names. */
async function readCommitObject(root: string, oid: string): Promise<Commit> {
  const object = await git(root, ['cat-file', 'commit', oid]);
  const end = object.indexOf('\n\n');
  const headers = end < 0 ? object : object.subarray(0, end + 1);
  const latin = headers.toString('latin1');
  const encoding = /^encoding (.+)$/m.exec(latin)?.[1];
  const body = end < 0 ? Buffer.alloc(0) : object.subarray(end + 2);
  return {
    headers,
    message: decode(body, encoding),
    encoding,
    parents: [...latin.matchAll(/^parent (\S+)$/gm)].map(([, parent = '']) => parent),
  };
}

function decode(bytes: Buffer, encoding: string | undefined): string {
  if (!encoding) return bytes.toString('utf8');
  try {
    return new TextDecoder(encoding).decode(bytes);
  } catch {
    throw new ServiceError('UNSUPPORTED', `a commit is stored as ${encoding}, which Git+ cannot read`);
  }
}

/**
 * The same commit with another message, written beside it. It keeps the files, parent and author. A signature
 * would no longer match, so it is left out.
 */
async function writeCommit(root: string, { headers, encoding }: Commit, message: string): Promise<string> {
  const committer = await text(root, ['var', 'GIT_COMMITTER_IDENT']);
  let kept = encoding ? Buffer.from(decode(headers, encoding), 'utf8') : headers;
  const lines: Buffer[] = [];
  let isDropped = false;
  while (kept.length > 0) {
    const line = kept.subarray(0, kept.indexOf('\n') + 1);
    kept = kept.subarray(line.length);
    const start = line.subarray(0, 16).toString('latin1');
    // A line that starts with a space goes on from the header above it.
    if (!start.startsWith(' ')) isDropped = /^(gpgsig|gpgsig-sha256|mergetag|encoding) /.test(start);
    if (!isDropped) lines.push(start.startsWith('committer ') ? Buffer.from(`committer ${committer}\n`) : line);
  }
  const object = Buffer.concat([...lines, Buffer.from(`\n${message}`)]);
  return text(root, ['hash-object', '-t', 'commit', '-w', '--stdin'], object);
}

/** The range's commits, kept refs, signing state and how many a remote already holds. */
async function previewRange(root: string, branch: string, range: { oid: string; parents: string[] }[]): Promise<CleanupPreview> {
  const { oid: oldest = '', parents = [] } = range.at(-1) ?? {};
  const newest = range[0]?.oid ?? '';
  const fields = ['%H', '%aN', '%ct', '%B'].join('%n');
  const [log, keepers, raw, signing, unpushed] = await Promise.all([
    git(root, ['log', '-z', '--no-walk=unsorted', '--no-show-signature', '--encoding=UTF-8', `--format=${fields}`, '--stdin'], range.map((commit) => commit.oid).join('\n')),
    // Branches and tags that hold one of these keep the commits as they are.
    text(root, ['for-each-ref', `--contains=${oldest}`, '--format=%(refname)', 'refs/heads', 'refs/tags']),
    // The commits as stored, to see which are signed without checking a signature.
    git(root, ['rev-list', '--header', '--no-walk', '--stdin'], range.map((commit) => commit.oid).join('\n')),
    runGit(root, ['config', '--type=bool', 'commit.gpgSign']),
    readUnpushed(root, [newest]),
  ]);
  return {
    branch,
    head: newest,
    commits: nulItems(log).map((entry) => {
      const [id = '', author = '', time = '', ...message] = entry.split('\n');
      return { oid: id, author, time: Number(time), message: message.join('\n').trim() };
    }),
    keptBy: keepers
      .split('\n')
      .filter((ref) => ref && ref !== `refs/heads/${branch}`)
      .slice(0, MAX_KEEPERS)
      .map((ref) => ref.replace(/^refs\/(heads|tags)\//, '')),
    hasSigning: signing.stdout.toString('utf8').trim() === 'true' || /^gpgsig/m.test(raw.toString('latin1')),
    pushed: unpushed === 'all' ? 0 : range.filter(({ oid }) => !unpushed.has(oid)).length,
    hasOlder: parents.length > 0,
  };
}

/** The commits from HEAD down to `oid`, for the editor. */
export async function previewCleanup(root: string, request: CleanupPreviewRequest): Promise<CleanupPreview> {
  if ('oid' in request) {
    const { oid } = request;
    const { branch } = await readStatus(root);
    if (branch === null) throw new ServiceError('UNSUPPORTED', 'HEAD is detached. Check out a branch first');
    const line = await readLine(root, MAX_COMMITS);
    const end = line.findIndex((commit) => commit.oid === oid);
    if (end < 0) throw new ServiceError('UNSUPPORTED', `${short(oid)} is not among the last ${MAX_COMMITS} commits of ${branch}`);
    const range = line.slice(0, end + 1);
    requireLinear(range);
    return previewRange(root, branch, range);
  }

  const { branch, oid: head } = await readStatus(root);
  if (branch === null) throw new ServiceError('UNSUPPORTED', 'HEAD is detached. Check out a branch first');
  if (head === null) throw new ServiceError('UNSUPPORTED', 'there are no commits yet to squash');
  const baseRef = request.base ?? (await defaultBase(root, branch));
  if (!baseRef) throw new ServiceError('UNSUPPORTED', `${branch} has no base branch to squash against`);
  const baseName = baseRef.replace(/^refs\/(heads|remotes)\//, '');
  const from = await mergeBase(root, baseRef, head);
  if (from === null) throw new ServiceError('UNSUPPORTED', `${branch} and ${baseName} share no history. Nothing to squash`);
  const count = Number((await git(root, ['rev-list', '--count', `${from}..${head}`])).toString('utf8').trim());
  if (count < 2) throw new ServiceError('UNSUPPORTED', `${branch} has ${count === 0 ? 'no commits' : 'only one commit'} since ${baseName}. Nothing to squash`);
  if (count > MAX_COMMITS) {
    throw new ServiceError('UNSUPPORTED', `${branch} has ${count} commits since ${baseName}. Git+ can squash at most ${MAX_COMMITS} at a time`);
  }
  const range = (await text(root, ['rev-list', '--parents', `${from}..${head}`])).split('\n').map((line) => {
    const [oid = '', ...parents] = line.split(' ');
    return { oid, parents };
  });
  requireLinear(range, (oid) => `${short(oid)} is a merge. Squash into one works only on a branch without merges`);
  return { ...(await previewRange(root, branch, range)), base: baseRef, from };
}

/** The list Git works through, with the commits whose message changes written anew. */
async function planRebase(root: string, commits: CleanupRequest['commits'], originals: Map<string, Commit>) {
  const groups: { oid: string; message?: string; squashed: string[] }[] = [];
  for (const entry of commits) {
    if (entry.action === 'drop') continue;
    if (entry.action === 'squash') {
      const group = groups.at(-1);
      if (!group) throw new ServiceError('BAD_REQUEST', 'the oldest commit that stays has nothing to be squashed into');
      group.squashed.push(entry.oid);
      // A missing message keeps the group's message.
      if (entry.message !== undefined) group.message = entry.message;
    } else {
      groups.push({ oid: entry.oid, message: entry.action === 'reword' ? entry.message : undefined, squashed: [] });
    }
  }
  if (groups.length === 0) throw new ServiceError('BAD_REQUEST', 'at least one commit has to stay. Reset the branch to drop them all');
  if (groups.some(({ squashed, message }) => squashed.length > 0 && message === undefined)) {
    throw new ServiceError('BAD_REQUEST', 'the squashed commit needs a message');
  }

  const todo: string[] = [];
  const messages = [...originals.values()].map(({ message }) => message);
  let isChanged = false;
  for (const { oid, message, squashed } of groups) {
    const original = originals.get(oid);
    let pick = oid;
    if (original && message !== undefined) {
      // As `git commit` cleans a message: no trailing spaces or repeated blank lines. Lines with # stay.
      const clean = (await git(root, ['stripspace'], message.replaceAll('\r\n', '\n'))).toString('utf8');
      if (!clean) throw new ServiceError('BAD_REQUEST', 'the commit needs a message');
      messages.push(clean);
      if (clean !== original.message) pick = await writeCommit(root, original, clean);
    }
    isChanged ||= pick !== oid || squashed.length > 0;
    todo.push(`pick ${pick}`, ...squashed.map((other) => `fixup ${other}`));
  }
  return { todo, messages, isChanged };
}

/** A path as one word of the shell that Git runs an editor with, on Windows too. */
const shellQuoted = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;

/**
 * Refuses, before anything is written, what a stash cannot hold or give back, and marked files that Git would
 * write over: any that is assume-unchanged, and a skip-worktree one among `paths`, which without them is every file.
 */
async function refuseUnkeepable(root: string, paths: string[] | null): Promise<void> {
  const { staged, unstaged } = await readStatus(root);
  const intended = unstaged.find(({ status }) => status === 'A' || status === 'R');
  if (intended) throw new ServiceError('UNSUPPORTED', `${intended.path} was added with git add -N, which Git cannot stash. Stage it or unstage it first`);
  const submodule = staged.find(({ kind }) => kind === 'submodule');
  if (submodule) throw new ServiceError('UNSUPPORTED', `${submodule.path} is a submodule with a staged change, which Git cannot stash. Commit or unstage it first`);

  const changed = [...staged, ...unstaged.filter(({ status }) => status !== '?')].flatMap(({ path, origPath }) => (origPath ? [origPath, path] : [path]));
  // A file Git does not track, where a changed one was, would be written over by stashing.
  await refuseUntracked(root, changed);

  const touched = paths && [...paths, ...changed];
  const isTouched = (file: string) => !touched || touched.some((path) => file === path || file.startsWith(`${path}/`));
  for (const item of nulItems(await git(root, ['ls-files', '-v', '-z']))) {
    const [tag = '', file] = [item[0], item.slice(2)];
    // A small letter is assume-unchanged. `git reset --hard`, which stashing and Abort run, ignores that mark.
    if (tag !== tag.toUpperCase()) throw new ServiceError('UNSUPPORTED', `${file} is marked assume-unchanged, and Git would write over it. Clear the mark first`);
    if (tag === 'S' && isTouched(file)) throw new ServiceError('UNSUPPORTED', `${file} is marked skip-worktree, and this would touch it. Clear the mark first`);
  }
}

/** Once the rebase is over, brings the stashed work back. */
async function restoreWork(root: string, saved: CleanupRecord): Promise<void> {
  if (!saved.stash) return;
  const back = await bringBack(root, saved.stash.oid);
  if (back === 'files') await saveRecord(root, { ...saved, stash: { ...saved.stash, isRestored: true } });
}

export function startCleanup(root: string, request: CleanupRequest): Promise<Job> {
  const { jobId, branch, commits } = request;
  return startJob(root, { jobId, kind: 'cleanup' }, async () => {
    await requireHead(root, request);
    const range = await readLine(root, commits.length);
    const wanted = new Set(commits.map(({ oid }) => oid));
    if (wanted.size !== commits.length || range.length !== commits.length || !range.every(({ oid }) => wanted.has(oid))) {
      throw new ServiceError('STALE', 'the commits changed since you looked. Nothing was changed');
    }
    requireLinear(range);
    const originals = new Map<string, Commit>();
    for (const { oid, parents } of range) {
      const commit = await readCommitObject(root, oid);
      // Git hides the parents a shallow clone does not have, and a rebase would cut the history there.
      if (commit.parents.join() !== parents.join()) throw new ServiceError('UNSUPPORTED', `the history before ${short(oid)} is not all here`);
      originals.set(oid, commit);
    }
    const isSameOrder = commits.every(({ oid }, index) => range.at(-1 - index)?.oid === oid);
    const isKept = commits.every(({ action }) => action === 'keep' || action === 'reword');
    // Refused before any commit is written.
    if (commits.find(({ action }) => action !== 'drop')?.action === 'squash') {
      throw new ServiceError('BAD_REQUEST', 'the oldest commit that stays has nothing to be squashed into');
    }
    const paths = await git(root, ['diff-tree', '-r', '--root', '--no-commit-id', '--name-only', '--no-renames', '-z', '--stdin'], range.map(({ oid }) => oid).join('\n'));
    const onto = range.at(-1)?.parents[0] ?? null;
    // Every file of every commit: in another order one can be written that the branch no longer has at the end.
    const written = [...new Set(nulItems(paths))];
    await refuseUntracked(root, written);
    // From the first commit Git removes every file and writes it anew.
    await refuseUnkeepable(root, onto === null ? null : written);

    const { todo, messages, isChanged } = await planRebase(root, commits, originals);
    if (isSameOrder && isKept && !isChanged) throw new ServiceError('BAD_REQUEST', 'there is nothing to change');
    const commentChar = COMMENT_CHARS.find((char) => messages.every((message) => !message.startsWith(char) && !message.includes(`\n${char}`)));
    if (!commentChar) throw new ServiceError('UNSUPPORTED', 'these messages use every character Git could mark a comment with');

    const before = await readRecord(root);
    const previous = before && JSON.stringify({ ...before, previous: null });
    const others = await namedStashes(root);
    const saved: CleanupRecord = { id: randomUUID(), branch, from: request.expectedHead, onto, commentChar, stash: null, others, undo: null, failure: null, previous };
    await mkdir(dataFolder('cleanup'), { recursive: true });
    const list = dataFile(root, 'list');
    await writeFile(list, `${todo.join('\n')}\n`);
    await saveRecord(root, saved);

    return async (run) => {
      // In the stash list from here on, whatever becomes of this run.
      const stashed = await stashWork(root).catch(async (error: unknown) => {
        await forgetEdit(root, saved);
        throw error;
      });
      const kept: CleanupRecord = { ...saved, stash: stashed ? { oid: stashed, isRestored: false } : null };
      await saveRecord(root, kept);
      const args = ['rebase', '-i', '--no-autosquash', '--no-rebase-merges', '--empty=keep', '--no-gpg-sign', onto ?? '--root'];
      const env = { GIT_SEQUENCE_EDITOR: `cp ${shellQuoted(list)}` };
      const outcome = await runCleanup(root, run, kept, args, env);
      const folder = await gitFolder(root);
      const isOpen = existsSync(join(folder, 'rebase-merge'));
      // Cancelled part way, a step could be half done. Going back is the only safe way.
      if (latestJob(root)?.isCancelled && isOpen) {
        if (isUnstartedRebase(folder)) await quitUnstartedRebase(root);
        else await gitToEnd(root, [...cleanupSettings(kept), 'rebase', '--abort']);
        await restoreWork(root, kept);
        await forgetEdit(root, kept);
      } else if (outcome.error && !isOpen) {
        await forgetEdit(root, kept);
      }
      return outcome;
    };
  });
}

const readRebaseFile = (folder: string, name: string) =>
  readFile(join(folder, 'rebase-merge', name), 'utf8').then((content) => content.trim(), () => '');

/**
 * The steps of the rebase that stopped: the one it is at, the commit picked last, and the one that follows. A step
 * that could not run is put back in front of those to do, and is then `rescheduled`. Git before 2.31 also writes
 * another line after it in the list of those done.
 */
export async function readSteps(folder: string) {
  const [done, todo] = await Promise.all([readRebaseFile(folder, 'done'), readRebaseFile(folder, 'git-rebase-todo')]);
  const steps = done.split('\n');
  const step = steps.at(-1) ?? '';
  const following = todo.split('\n').find((line) => line && !line.startsWith('#')) ?? '';
  const [command = ''] = step.split(' ');
  const [next, nextOid] = following.split(' ');
  const picked = steps.findLast((line) => line.startsWith('pick '))?.split(' ')[1];
  // No commit is in the list twice, so one to do that is already among those done was put back.
  const isPutBack = steps.some((line) => line.startsWith(`${next} ${nextOid}`));
  return { command, picked, next, following, rescheduled: isPutBack ? nextOid : undefined };
}

/** The record of the edit, while the rebase in this worktree is the one it started. */
export async function readCleanupRebase(root: string, folder: string): Promise<CleanupRecord | null> {
  const saved = await readRecord(root);
  if (!saved) return null;
  const [from, name, onto] = await Promise.all(['orig-head', 'head-name', 'onto'].map((file) => readRebaseFile(folder, file)));
  const isOwn = from === saved.from && name === `refs/heads/${saved.branch}` && (saved.onto === null || onto === saved.onto);
  return isOwn ? saved : null;
}

const startOf = async (folder: string, onto: string | null) => onto ?? (await readFile(join(folder, 'rebase-merge/squash-onto'), 'utf8').then((text) => text.trim(), () => ''));

/**
 * Whether HEAD is a commit the edit made. One at or below the commit the edit starts on, where a `reset` in a
 * terminal can put it, is not to be changed: it can be on a remote.
 */
export async function isAboveStart(root: string, folder: string, onto: string | null): Promise<boolean> {
  if ((await text(root, ['rev-parse', 'HEAD'])) === (await startOf(folder, onto))) return false;
  return onto === null || (await runGit(root, ['merge-base', '--is-ancestor', onto, 'HEAD'])).code === 0;
}

/** What Git last wrote down for HEAD, when it did so after the step the rebase is at had begun. */
async function movedSinceStep(root: string, folder: string): Promise<string | null> {
  const [log, done] = await Promise.all([join(folder, 'logs/HEAD'), join(folder, 'rebase-merge/done')].map((file) => stat(file).catch(() => null)));
  if (!log || !done || log.mtimeMs <= done.mtimeMs) return null;
  return text(root, ['log', '-g', '-1', '--no-show-signature', '--encoding=UTF-8', '--format=%gs', 'HEAD', '--']);
}

/**
 * Before Git goes on past the commit it stopped on. A commit to be squashed into that one would join whatever
 * HEAD is, so it stays a squash only where its target is surely there: the stopped commit was committed, or it
 * was itself one of the squash and nothing has moved. Otherwise it becomes a commit of its own.
 */
export async function keepNextSquash(root: string, folder: string, onto: string | null): Promise<void> {
  const { command, next, rescheduled } = await readSteps(folder);
  if (next !== 'fixup') return;
  const moved = await movedSinceStep(root, folder);
  // A squash that could not run has the target Git was about to give it.
  const hasTarget = moved === null ? command === 'fixup' || rescheduled !== undefined : /^commit(?: \(cherry-pick\))?: /.test(moved);
  if (hasTarget && (await isAboveStart(root, folder, onto))) return;
  const todo = join(folder, 'rebase-merge/git-rebase-todo');
  await writeFile(todo, (await readFile(todo, 'utf8')).replace(/^fixup /m, 'pick '));
}

/**
 * A step that could not run, such as for a failing hook, can leave its own result staged, and Git will not run
 * it again over that. It is discarded only when the index is still exactly as Git left it.
 */
export async function clearRescheduled(root: string, { failure }: CleanupRecord, rescheduled: string): Promise<void> {
  const staged = nulItems(await git(root, ['diff', '--cached', '--name-only', '--no-renames', '-z']));
  if (staged.length === 0) return;
  const [own, tree, unstaged] = await Promise.all([
    git(root, ['diff-tree', '-r', '--root', '--no-commit-id', '--name-only', '--no-renames', '-z', rescheduled]),
    text(root, ['write-tree']),
    git(root, ['diff', '--name-only', '--no-ext-diff', '--ignore-submodules', '-z']),
  ]);
  const paths = new Set(nulItems(own));
  if (tree !== failure?.tree || unstaged.length > 0 || !staged.every((path) => paths.has(path))) {
    throw new ServiceError('WOULD_OVERWRITE', 'this step has to run again over uncommitted changes. Commit or stash them first, or Abort');
  }
  await gitToEnd(root, ['read-tree', '--reset', '-u', '--no-recurse-submodules', 'HEAD']);
}

/** Git's words without its advice and its progress. */
const failureOf = (output: string) =>
  output
    .split(/[\r\n]+/)
    .filter((line) => !/^(hint:|Rebasing \(|Could not apply )/.test(line))
    .join('\n')
    .trim();

/** Runs a step of the edit. A squash that leaves a commit without changes is finished, as Git stops there. */
export async function runCleanup(root: string, run: Run, saved: CleanupRecord, args: string[], env?: NodeJS.ProcessEnv): Promise<Outcome> {
  const settings = cleanupSettings(saved);
  let result = await run([...settings, ...args], undefined, env);
  const folder = await gitFolder(root);
  while (!result.isDone && /would make\s+it empty/.test(result.output)) {
    const { picked } = await readSteps(folder);
    if (!picked) break;
    const amend = await run([...settings, 'commit', '--amend', '--allow-empty', '--no-verify', '--no-gpg-sign', '-C', picked]);
    if (!amend.isDone) break;
    result = await run([...settings, 'rebase', '--continue']);
  }
  const isStopped = result.isDone || isSettledByRerere(result.output) || (await git(root, ['ls-files', '--unmerged'])).length > 0;
  // Git warns of the second `commit.cleanup` above, which only `git commit` takes.
  const output = result.output.replace(/^warning: invalid commit message cleanup mode 'default'\n?/gm, '');
  if (!existsSync(join(folder, 'rebase-merge'))) {
    await restoreWork(root, saved);
    if (args.includes('--abort')) await forgetEdit(root, saved);
  } else if (!isStopped && !result.isCut) {
    const { following } = await readSteps(folder);
    await saveRecord(root, { ...saved, failure: { step: following, output: failureOf(output), tree: await text(root, ['write-tree']) } });
  }
  return isStopped ? {} : { error: { code: 'GIT_FAILED', message: 'git rebase failed', output } };
}

/** Whether the branch is where the finished edit left it, so that Undo can take it back. A rebase finished in a terminal counts. */
async function isFinishedEdit(root: string, saved: CleanupRecord): Promise<boolean> {
  const { code, stdout } = await runGit(root, ['log', '-g', '-2', '--no-show-signature', '--format=%H %gs', `refs/heads/${saved.branch}`, '--']);
  if (code !== 0) return false;
  const [last = '', before = ''] = stdout.toString('utf8').split('\n');
  const onto = /^\S+ rebase.*\(finish\): refs\/heads\/\S+ onto (\S+)/.exec(last)?.[1];
  return onto !== undefined && (saved.onto === null || onto === saved.onto) && before.split(' ')[0] === saved.from;
}

/** Whether a commit that Undo would take off the branch is on a remote. */
async function isOnRemote(root: string, from: string, tip: string): Promise<boolean> {
  const count = async (...args: string[]) => Number(await text(root, ['rev-list', '--count', `${from}..${tip}`, ...args]));
  const [all, unpushed] = await Promise.all([count(), count('--not', '--remotes')]);
  return unpushed < all;
}

/** Whether an Undo was cut off while HEAD stood detached at the commit from before the edit. */
async function isCutUndo(root: string, { branch, from, undo }: CleanupRecord, head: Pick<Status, 'branch' | 'oid'>): Promise<boolean> {
  if (undo === null || head.branch !== null || head.oid !== from) return false;
  const tip = (await runGit(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).stdout.toString('utf8').trim();
  return tip === undo || tip === from;
}

/** The last edit of the checked out branch, while it can be undone or has work in the stash list. */
export async function readLastEdit(root: string, head: Pick<Status, 'branch' | 'oid'>): Promise<RepoState['cleanup']> {
  const saved = await readRecord(root);
  if (!saved) return null;
  const isCut = await isCutUndo(root, saved, head);
  if (!isCut && saved.branch !== head.branch) return null;
  const isUndoable = (isCut || (await isFinishedEdit(root, saved))) && !(await isOnRemote(root, saved.from, `refs/heads/${saved.branch}`));
  const from = isUndoable ? saved.from : null;
  const held = await readStashOf(root, saved);
  const stash = held ? (held.isRestored ? 'unstaged' : 'kept') : null;
  return from || stash ? { id: saved.id, from, stash, ...(isCut && from ? { unfinished: saved.branch } : {}) } : null;
}

export async function undoCleanup(root: string, { id, isDismissed }: CleanupUndoRequest): Promise<void> {
  if (isDismissed) {
    if ((await readRecord(root))?.id === id) await clearRecord(root);
    return;
  }
  const status = await readStatus(root);
  const { branch, oid } = status;
  const saved = await readRecord(root);
  const isCut = saved !== null && (await isCutUndo(root, saved, status));
  if (saved?.id !== id || oid === null || !(isCut || (saved.branch === branch && (await isFinishedEdit(root, saved))))) {
    throw new ServiceError('STALE', 'this edit can no longer be undone. Nothing was changed');
  }
  await requireHead(root, { branch, expectedHead: oid });
  if (await isOnRemote(root, saved.from, `refs/heads/${saved.branch}`)) {
    throw new ServiceError('STALE', 'these commits are on a remote. Revert them instead');
  }
  const tree = await treeOf(root, saved.from).catch(() => null);
  if (!tree) throw new ServiceError('STALE', 'Git no longer has the commits from before the edit');
  if (isCut) return finishUndo(root, saved, tree);

  // What an Undo that was cut off here had stashed.
  const left = saved.undo === oid ? await findStash(root, oid, saved.others) : null;
  // Noted before anything is written, so that each later step can be recognised.
  const marked = { ...saved, undo: oid, others: (await namedStashes(root)).filter((other) => other !== left) };
  await saveRecord(root, marked);
  const moveHere = () => moveBranch(root, saved, oid);
  try {
    // With the same files only the branch has to move, and what is staged stays staged.
    if (tree === (await treeOf(root, oid))) await moveHere();
    else if (await isCheckedOut(root, tree)) {
      await moveHere();
      if (left) await bringBackWhole(root, left);
    } else await checkOutKeeping(root, marked, oid, left);
  } catch (error) {
    await endUndo(root, marked, false);
    throw error;
  }
  await endUndo(root, marked, true);
}

/** Records an Undo that has ended. The record stays while an entry of the stash list still holds work. */
async function endUndo(root: string, saved: CleanupRecord, isUndone: boolean): Promise<void> {
  // With HEAD left detached, the record is the way back.
  if ((await readStatus(root)).branch === null) return;
  const stash = await readStashOf(root, saved);
  if (isUndone && !stash) await clearRecord(root);
  else await saveRecord(root, { ...saved, stash, undo: null });
}

/** Finishes an Undo that was cut off with HEAD detached. Moving the branch and HEAD leaves every file as it is. */
async function finishUndo(root: string, saved: CleanupRecord, tree: string): Promise<void> {
  const tip = await text(root, ['rev-parse', '--verify', `refs/heads/${saved.branch}`]);
  if (saved.undo !== null && tip !== saved.from) await moveBranch(root, saved, saved.undo);
  await git(root, ['symbolic-ref', 'HEAD', `refs/heads/${saved.branch}`]);
  const left = saved.undo === null ? null : await findStash(root, saved.undo, saved.others);
  if (left && (await isCheckedOut(root, tree))) await bringBackWhole(root, left);
  await endUndo(root, saved, true);
}

/** Moves the branch back, only off the commit Undo saw it at, so that one that landed meanwhile stays on it. */
async function moveBranch(root: string, { branch, from }: CleanupRecord, seen: string): Promise<void> {
  const ref = `refs/heads/${branch}`;
  try {
    await git(root, ['update-ref', '-m', `reset: moving to ${from}`, ref, from, seen]);
  } catch (error) {
    if ((await text(root, ['rev-parse', ref])) === seen) throw error;
    throw new ServiceError('STALE', `${branch} moved while Undo was running, so no commit was taken off it. Your changes are kept`);
  }
}
const readTree = (root: string, ...args: string[]) => gitToEnd(root, ['read-tree', '-u', '--no-recurse-submodules', ...args]);

/** Whether index and tracked files are already those of `tree`, as a cut off Undo leaves them. */
async function isCheckedOut(root: string, tree: string): Promise<boolean> {
  if ((await runGit(root, ['diff-index', '--cached', '--quiet', tree, '--'])).code !== 0) return false;
  const { unstaged } = await readStatus(root);
  return unstaged.every(({ status, kind }) => status === '?' || kind === 'submodule');
}

/** Brings stashed work back into a clean tree as it was, or leaves the tree clean and the work in the list. */
async function bringBackWhole(root: string, stashed: string): Promise<void> {
  // Only what bringing it back wrote is in the way, and all of that is in the entry.
  if ((await bringBack(root, stashed)) !== 'all') await readTree(root, '--reset', 'HEAD');
}

/**
 * Writes the files from before the edit while the branch stays put, with the uncommitted work stashed meanwhile.
 * Git brings a stash back only where the index is that of HEAD, so HEAD stands detached at that commit for it.
 * Where the work does not fit, or the branch is no longer at `head`, the files are those of the branch again. `left`
 * is the entry to use when there is no new work.
 */
async function checkOutKeeping(root: string, saved: CleanupRecord, head: string, left: string | null): Promise<void> {
  await refuseOverwrite(root, ['HEAD', saved.from]);
  const differing = await git(root, ['diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', 'HEAD', saved.from]);
  await refuseUnkeepable(root, nulItems(differing));
  const stashed = (await stashWork(root)) ?? left;
  try {
    await readTree(root, '-m', 'HEAD', saved.from);
  } catch (error) {
    if (stashed) await bringBack(root, stashed);
    throw error;
  }
  /** From the old files to those of whatever the branch is at, and the work onto them. */
  const putBack = async () => {
    await readTree(root, '-m', saved.from, 'HEAD');
    if (stashed) await bringBack(root, stashed);
  };
  if (!stashed) {
    await moveBranch(root, saved, head).catch(async (error: unknown) => {
      await putBack();
      throw error;
    });
    return;
  }
  let isBack = false;
  try {
    await git(root, ['update-ref', '--no-deref', 'HEAD', saved.from, head]);
    // The branch moves before HEAD follows it again: cut off in between, the work never looks like changes to the edit.
    isBack = (await bringBack(root, stashed, () => moveBranch(root, saved, head))) === 'all';
  } finally {
    // Only what bringing the work back wrote is in the way, and all of that is in the entry.
    if (!isBack) await readTree(root, '--reset', 'HEAD');
    await git(root, ['symbolic-ref', 'HEAD', `refs/heads/${saved.branch}`]);
    if (!isBack) await putBack();
  }
  if (!isBack) {
    throw new ServiceError('WOULD_OVERWRITE', 'your uncommitted changes do not fit the commits from before the edit. Commit or stash them first. Nothing was changed');
  }
}
