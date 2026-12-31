import { isAbsolute } from 'node:path';
import * as z from 'zod';

const folder = z.string().min(1);
const oid = z.string().regex(/^[0-9a-f]{40,64}$/);

// Paths are relative to the repository root. Anything that could leave it is refused.
// Only Windows reads a backslash as a separator. Elsewhere it is part of a file name.
const repoPath = z
  .string()
  .min(1)
  .refine((path) => !isAbsolute(path) && !path.split(process.platform === 'win32' ? /[\\/]/ : '/').includes('..'), {
    message: 'must be a path inside the repository',
  });

// One open Git+ frame. Undo is offered only to the frame that discarded.
const viewId = z.string().min(1);

export const stateRequest = z.object({ repo: folder, viewId });
export const diffRequest = z.object({
  repo: folder,
  path: repoPath,
  origPath: repoPath.optional(),
  group: z.enum(['staged', 'unstaged']),
  force: z.boolean().optional(),
  ignoreWhitespace: z.boolean().optional(),
});
export const initRequest = z.object({ folder, confirmed: z.boolean().optional() });
export const worktreeDeleteRequest = z.object({ repo: folder, path: folder });

/** Stage, unstage and discard. A renamed file sends both of its paths. */
export const pathsRequest = z.object({ repo: folder, paths: z.array(repoPath).min(1) });
const lineCount = z.number().int().min(0);
export const blockRequest = z.object({
  repo: folder,
  path: repoPath,
  group: z.enum(['staged', 'unstaged']),
  action: z.enum(['stage', 'unstage', 'discard']),
  /** The `version` of the diff the block was picked from. */
  version: z.object({ old: z.string(), new: z.string() }),
  /** Line numbers as in a `-U0` hunk header: for an empty side, the line before the block. */
  block: z.object({ oldStart: lineCount, oldCount: lineCount, newStart: lineCount, newCount: lineCount }),
  /** The line numbers inside `block` to act on, when not all of it. */
  lines: z.object({ old: z.array(lineCount), new: z.array(lineCount) }).optional(),
  viewId,
});
export const undoRequest = z.object({ repo: folder, id: z.string().min(1) });
export const ignoreRequest = z.object({ repo: folder, path: repoPath });
export const repoRequest = z.object({ repo: folder });
/** `isResumed` also fetches a repository that is paused or not yet due. */
export const autoFetchRequest = z.object({ repo: folder, isResumed: z.boolean().optional() });
export type AutoFetchPause = 'sign-in' | 'too-long';
export const commitRequest = z.object({
  repo: folder,
  /** Made by the panel, so it knows its job even when the answer is lost. */
  jobId: z.string().min(1),
  message: z.string().trim().min(1),
  amend: z.boolean(),
  noVerify: z.boolean(),
  /** The commit an amend replaces. */
  expectedHead: z.string().nullable(),
});
const refName = z.string().min(1);
const jobId = z.string().min(1);
/** Commit the staged files on a new branch, push it and return to the base branch. */
export const newBranchRequest = z.object({
  repo: folder,
  jobId,
  /** The branch and commit the panel showed, so a moved repository is refused. */
  base: refName,
  expectedHead: oid,
  branch: refName,
  remote: refName,
  message: z.string().trim().min(1),
  noVerify: z.boolean(),
});
export type NewBranchRequest = z.infer<typeof newBranchRequest>;
/**
 * The commands that talk to a remote. Each one is a job. They name the branch or commit the user saw, because
 * a terminal or an agent can check out another one in the meantime.
 */
export const syncRequest = z.discriminatedUnion('action', [
  z.object({ repo: folder, jobId, action: z.literal('fetch') }),
  /** Fetches what a shallow clone left out. */
  z.object({ repo: folder, jobId, action: z.literal('unshallow') }),
  z.object({ repo: folder, jobId, action: z.literal('pull'), branch: refName }),
  z.object({ repo: folder, jobId, action: z.literal('pull-rebase'), branch: refName }),
  /** Fast-forwards a local branch from the upstream the branch menu showed. */
  z.object({ repo: folder, jobId, action: z.literal('update'), branch: refName, remote: refName, upstream: refName }),
  // Pushing to a branch with another name needs `confirmed`.
  z.object({ repo: folder, jobId, action: z.literal('push'), branch: refName, remote: refName, target: refName, confirmed: z.boolean().optional() }),
  z.object({ repo: folder, jobId, action: z.literal('publish'), branch: refName, remote: refName }),
  /** Fetches the branch a force push would replace. The job's `result` lists the commits that would go. */
  z.object({ repo: folder, jobId, action: z.literal('preview'), branch: refName, remote: refName, target: refName }),
  z.object({ repo: folder, jobId, action: z.literal('force'), oid, remote: refName, target: refName, remoteOid: oid }),
  z.object({ repo: folder, jobId, action: z.literal('delete-remote'), remote: refName, target: refName, remoteOid: oid }),
]);
export const branchRequest = z.discriminatedUnion('action', [
  /** Makes a branch at `from`, or at the current commit, and switches to it. */
  z.object({ repo: folder, action: z.literal('create'), name: refName, from: refName.optional() }),
  /** With `remote`, makes a local branch that tracks `<remote>/<name>`. With `stash`, stashes all changes first. */
  z.object({ repo: folder, action: z.literal('switch'), name: refName, remote: refName.optional(), stash: z.boolean().optional() }),
  /** Checks out a commit without a branch. */
  z.object({ repo: folder, action: z.literal('detach'), oid, stash: z.boolean().optional() }),
  z.object({ repo: folder, action: z.literal('rename'), name: refName, to: refName }),
  z.object({ repo: folder, action: z.literal('delete'), name: refName, confirmed: z.boolean().optional() }),
]);
export const remoteRequest = z.object({ repo: folder, name: refName, url: z.string().trim().min(1) });
export const webRequest = z.object({ repo: folder, remote: refName });
export const stashRequest = z.discriminatedUnion('action', [
  z.object({
    repo: folder,
    action: z.literal('push'),
    message: z.string().optional(),
    includeUntracked: z.boolean(),
    paths: z.array(repoPath).min(1).optional(),
  }),
  z.object({ repo: folder, action: z.enum(['apply', 'pop', 'drop']), oid }),
]);
export const stashFilesRequest = z.object({ repo: folder, oid });
export const stashDiffRequest = z.object({
  repo: folder,
  oid,
  path: repoPath,
  origPath: repoPath.optional(),
  isUntracked: z.boolean(),
  force: z.boolean().optional(),
  ignoreWhitespace: z.boolean().optional(),
});
export const operationRequest = z.discriminatedUnion('action', [
  z.object({ repo: folder, jobId, action: z.literal('abort') }),
  /** `id` is the one of the `Operation` the user saw, as a terminal or an agent can move it on. */
  z.object({ repo: folder, jobId, action: z.literal('skip'), id: z.string() }),
  z.object({
    repo: folder,
    jobId,
    action: z.literal('continue'),
    id: z.string(),
    /** Left out where the operation has none. */
    message: z.string().trim().min(1).optional(),
    noVerify: z.boolean().optional(),
  }),
]);
export const conflictRequest = z.object({ repo: folder, path: repoPath });
const conflicted = {
  repo: folder,
  /** The one of the `Operation` the user saw. The same file can be in another conflict by now. */
  id: z.string(),
  path: repoPath,
};
/** What one conflict becomes. Typed text gets the line endings of the file, and empty text leaves nothing. */
const conflictPart = z.union([z.enum(['current', 'incoming', 'both']), z.object({ text: z.string() })]);
export const resolveRequest = z.discriminatedUnion('choice', [
  z.object({
    ...conflicted,
    /** A side takes its version of what is in conflict. `resolved` stages the file as it is on disk. */
    choice: z.enum(['current', 'incoming', 'resolved']),
    /** The `fingerprint` of a file whose edits may be lost. It protects edits made after the question. */
    overwrites: z.string().optional(),
    /** The `version` of the answer that was in view, where the file was shown. */
    version: z.string().optional(),
  }),
  z.object({
    ...conflicted,
    choice: z.literal('merged'),
    /** The `version` of the answer the parts were chosen in. */
    version: z.string(),
    /** One for each conflict, in the order of the file. */
    parts: z.array(conflictPart),
  }),
]);
/** At most what the host takes for a prompt. */
export const sessionRequest = z.object({ repo: folder, prompt: z.string().min(1).max(16_000) });
export const logRequest = z.object({
  repo: folder,
  /** What is checked out, every local and remote branch, one ref by its full name, or HEAD since it left `base`. */
  scope: z.union([z.enum(['head', 'all', 'since']), z.object({ ref: refName })]),
  /** The base of the since scope. Without it, the Compare default base. */
  base: refName.optional(),
  /** The `tips` of the first page. */
  tips: z.array(oid).optional(),
  /** The merge base of an earlier page of the since scope. */
  from: oid.optional(),
  /** The commits already loaded. */
  skip: z.number().int().min(0),
  /** Part of the message or author, or the start of a hash. */
  query: z.string().optional(),
  author: z.string().optional(),
  /** In seconds since 1970. */
  since: z.number().int().positive().optional(),
  /** Only the commits that changed this file, following renames. Its history starts at HEAD, so `scope` is not read. */
  file: z
    .object({
      /** The name at `from`. Once `tips` are sent, the `path` of the first answer. */
      path: repoPath,
      /** The name before a rename that is not committed. */
      origPath: repoPath.optional(),
      /** The commit the file was picked in, or HEAD as it was then. A later rename is followed from there. */
      from: oid.optional(),
    })
    .optional(),
});
/** Who last changed each line of a file, as it is on disk or in commit `oid`. */
export const blameRequest = z.object({
  repo: folder,
  path: repoPath,
  oid: oid.optional(),
});
export const authorsRequest = z.object({ repo: folder, tips: z.array(oid) });
export const commitReadRequest = z.object({
  repo: folder,
  oid,
  /** The parent to compare with. Without it, the first one. */
  parent: oid.optional(),
  /** Part of a file's path. */
  filter: z.string().optional(),
  skip: z.number().int().min(0),
});
export const commitDiffRequest = z.object({
  repo: folder,
  oid,
  parent: oid.optional(),
  path: repoPath,
  origPath: repoPath.optional(),
  force: z.boolean().optional(),
  ignoreWhitespace: z.boolean().optional(),
});
/** What the branch holds beyond the point where it left `base`, uncommitted work included. */
export const compareRequest = z.object({
  repo: folder,
  /** A ref by its full name. Without it, the default base. */
  base: refName.optional(),
  /** Part of a file's path. */
  filter: z.string().optional(),
  /** How many of the files to list. */
  limit: z.number().int().min(1),
  /** The file whose diff is open. It is looked up even where the list leaves it out. */
  open: repoPath.optional(),
});
export const compareDiffRequest = z.object({
  repo: folder,
  /** The `from` of the list the file was picked from. */
  from: oid,
  path: repoPath,
  origPath: repoPath.optional(),
  force: z.boolean().optional(),
  ignoreWhitespace: z.boolean().optional(),
});
export const resetPreviewRequest = z.object({ repo: folder, oid });
/** The branch and commit the user saw. */
const seen = { branch: refName.nullable(), expectedHead: oid };
export const resetRequest = z.discriminatedUnion('action', [
  z.object({
    repo: folder,
    ...seen,
    action: z.literal('reset'),
    mode: z.enum(['soft', 'mixed', 'hard']),
    oid,
    /** The `loss` of the preview the user agreed to. A hard reset needs it. */
    loss: z.string().optional(),
    stash: z.boolean().optional(),
  }),
  /** Takes back the last commit and leaves its changes staged. */
  z.object({ repo: folder, ...seen, action: z.literal('undo') }),
]);
const source = { name: refName, remote: refName.optional() };
export const integratePreviewRequest = z.object({ repo: folder, action: z.enum(['merge', 'rebase']), ...source });
/** Merges a branch into the current one, or rebases the current one onto it. `oid` is what the preview read. */
export const integrateRequest = z.discriminatedUnion('action', [
  z.object({ repo: folder, jobId, ...seen, ...source, oid, action: z.literal('merge'), noFf: z.boolean().optional() }),
  z.object({ repo: folder, jobId, ...seen, ...source, oid, action: z.literal('rebase'), autostash: z.boolean().optional() }),
]);
export const pickRequest = z.object({ repo: folder, jobId, ...seen, action: z.enum(['cherry-pick', 'revert']), oid });
export const cleanupPreviewRequest = z.union([
  z.object({ repo: folder, oid }),
  /** Without `oid`, every commit since the base. */
  z.object({ repo: folder, base: refName.optional() }),
]);
const message = z.string().trim().min(1).refine((text) => !text.includes('\0'), { message: 'must not contain a NUL byte' });
/** Rewrites the newest commits of the branch. */
export const cleanupRequest = z.object({
  repo: folder,
  jobId,
  branch: refName,
  expectedHead: oid,
  /** Every commit of the edit, in the order they are to have, the oldest first. A squash joins the one before it. */
  commits: z
    .array(
      z.discriminatedUnion('action', [
        z.object({ oid, action: z.enum(['keep', 'drop']) }),
        z.object({ oid, action: z.literal('reword'), message }),
        /** A message of a squash applies to its whole group. Missing keeps the group's message. */
        z.object({ oid, action: z.literal('squash'), message: message.optional() }),
      ]),
    )
    .min(1)
    .max(100),
});
/** Takes a finished edit back, or forgets that it can be. */
export const cleanupUndoRequest = z.object({ repo: folder, id: z.string(), isDismissed: z.boolean().optional() });
export const cancelRequest = z.object({ repo: folder, id: z.string().min(1) });

export type DiffRequest = z.infer<typeof diffRequest>;
export type PathsRequest = z.infer<typeof pathsRequest>;
export type BlockRequest = z.infer<typeof blockRequest>;
export type CommitRequest = z.infer<typeof commitRequest>;
export type SyncRequest = z.infer<typeof syncRequest>;
export type BranchRequest = z.infer<typeof branchRequest>;
export type RemoteRequest = z.infer<typeof remoteRequest>;
export type StashRequest = z.infer<typeof stashRequest>;
export type StashDiffRequest = z.infer<typeof stashDiffRequest>;
export type OperationRequest = z.infer<typeof operationRequest>;
export type LogRequest = z.infer<typeof logRequest>;
export type AuthorsRequest = z.infer<typeof authorsRequest>;
export type BlameRequest = z.infer<typeof blameRequest>;
export type CommitReadRequest = z.infer<typeof commitReadRequest>;
export type CommitDiffRequest = z.infer<typeof commitDiffRequest>;
export type CompareRequest = z.infer<typeof compareRequest>;
export type CompareDiffRequest = z.infer<typeof compareDiffRequest>;
export type ResetPreviewRequest = z.infer<typeof resetPreviewRequest>;
export type ResetRequest = z.infer<typeof resetRequest>;
export type CleanupPreviewRequest = { repo: string; oid: string } | { repo: string; base?: string };
export type CleanupRequest = z.infer<typeof cleanupRequest>;
export type CleanupUndoRequest = z.infer<typeof cleanupUndoRequest>;
export type PickRequest = z.infer<typeof pickRequest>;
export type ConflictRequest = z.infer<typeof conflictRequest>;
export type ResolveRequest = z.infer<typeof resolveRequest>;
export type ConflictPart = z.infer<typeof conflictPart>;
export type SessionRequest = z.infer<typeof sessionRequest>;
export type IntegratePreviewRequest = z.infer<typeof integratePreviewRequest>;
export type IntegrateRequest = z.infer<typeof integrateRequest>;
export type InitRequest = z.infer<typeof initRequest>;
export type WorktreeDeleteRequest = z.infer<typeof worktreeDeleteRequest>;
export type Group = DiffRequest['group'];

export type ErrorCode =
  | 'BAD_REQUEST'
  | 'NOT_A_REPO'
  | 'GIT_FAILED'
  | 'NEEDS_CONFIRM'
  | 'BUSY'
  | 'STALE'
  | 'CONFLICTED'
  /** A stash was applied without what was staged in it. */
  | 'UNSTAGED'
  | 'UNSUPPORTED'
  /** `output` is the text to copy: the removed lines, or the path of a file that holds them. */
  | 'UNDO_CONFLICT'
  /** `output` holds the file names, one a line. */
  | 'WOULD_OVERWRITE'
  /** `output` is the number of commits that no other branch holds. */
  | 'NOT_MERGED';
export type ErrorAnswer = { error: { code: ErrorCode; message: string; output?: string } };

export type FileEntry = {
  path: string;
  origPath?: string;
  status: 'M' | 'A' | 'D' | 'R' | 'T' | '?';
  kind: 'file' | 'submodule' | 'nested';
  additions: number | null;
  deletions: number | null;
  fingerprint: string;
};

export type NewBranchResult = {
  base: string;
  remote: string;
  /** The push finished successfully. */
  isPushed: boolean;
  /** The base branch is checked out again. */
  isReturned: boolean;
  /** Cancel stopped the push; it may or may not have reached the remote. */
  isPushInterrupted?: true;
  /** Git's answer when switching back to the base branch failed. */
  returnOutput?: string;
  /** A create-pull-request or create-merge-request link printed by the push. */
  pullRequestUrl?: string;
};

/** A command that can outlast the host's 20 second request limit. `/state` reports the latest one. */
export type Job = {
  id: string;
  kind: 'commit' | 'new-branch' | SyncRequest['action'] | OperationRequest['action'] | PickRequest['action'] | IntegrateRequest['action'] | 'cleanup';
  status: 'running' | 'done' | 'failed' | 'cancelled';
  /** The branch a `new-branch` or `update` job names, so the header can name it while it runs. */
  branch?: string;
  /** The new commit, once it exists. */
  committed?: string;
  /** Cancel was pressed, though the command may have finished first. What was to follow it must not run. */
  isCancelled?: true;
  /** A force push would put `oid` in place of `remoteOid`, and drop these commits. At most 100 are listed. */
  result?: { oid: string; remoteOid: string; commits: CommitLine[]; total: number };
  /** What an `update` job found, or did. */
  update?: UpdateResult;
  /** What a `new-branch` job found, did or left behind. */
  newBranch?: NewBranchResult;
  error?: { code: 'AUTH' | 'REJECTED' | 'GIT_FAILED'; message: string; output: string };
};

type UpdateResult = {
  outcome: 'updated' | 'up-to-date' | 'diverged' | 'blocked';
  /** Commits on the upstream that the local branch does not have. */
  behind: number;
  /** Commits on the local branch that the upstream does not have. */
  ahead: number;
  /** The other worktrees that hold the branch, or blocked fast-forwarding there. */
  worktrees?: string[];
  /** Why a worktree blocked the update. */
  blockedBy?: 'changes' | 'operation' | 'multiple';
};

/** `time` is in seconds since 1970. */
export type CommitLine = { oid: string; subject: string; author: string; time: number };

/** A remote-tracking branch and how far the local branch is from it, as of the last fetch. */
type Upstream = { remote: string; branch: string; ahead: number; behind: number };

export type Branch = {
  name: string;
  oid: string;
  time: number;
  /** Set for a branch of a remote, whose `name` leaves the remote out. */
  remote?: string;
  /** A local branch's upstream on a remote. Omitted for no upstream or a local upstream. */
  upstream?: Upstream;
  /** The folder of the worktree that has it checked out. */
  worktree?: string;
};
export type BranchesAnswer = { local: Branch[]; remote: Branch[] };
export type WebAnswer = { url: string };

export type Stash = { oid: string; message: string; time: number };
/** A file that differs between two commits. */
export type ChangedFile = Pick<FileEntry, 'path' | 'origPath' | 'status' | 'additions' | 'deletions'>;
export type StashFile = ChangedFile & { isUntracked: boolean };

/** `head` is the branch that is checked out, or HEAD itself when there is none. */
export type Ref = { kind: 'head' | 'branch' | 'remote' | 'tag'; name: string };
export type LogCommit = CommitLine & {
  parents: string[];
  refs: Ref[];
  /** It is on a remote branch, as of the last fetch. */
  isPushed: boolean;
  /** In the history of one file, what the commit did to it, under the name it had then. */
  file?: ChangedFile;
};
export type LogAnswer = {
  tips: string[];
  commits: LogCommit[];
  /** How many commits there are. Only the first page without a filter counts them. */
  total?: number;
  isDone: boolean;
  /** Older commits were left out when the repository was cloned. */
  isShallow: boolean;
  /** There are more branches than are read. */
  isCapped: boolean;
  /** In the history of one file, its name now. */
  path?: string;
  /** In the since scope, the full base ref, or null when the repository has no base. Absent without HEAD. */
  base?: string | null;
  /** In the since scope, the merge base, or null when the base shares no history. */
  from?: string | null;
  /** In the since scope, every commit on the branch since the base, before filters. On the first page only. */
  branchTotal?: number;
};
export type BlameCommit = {
  /** Null for lines that are not committed. */
  oid: string | null;
  author: string;
  /** In seconds since 1970. */
  time: number;
  subject: string;
  /** The name of the file in this commit. */
  path: string;
  /** The name it had in the commit before. Without one, this commit added the file. */
  previousPath?: string;
};
export type BlameAnswer =
  | {
      kind: 'text';
      commits: BlameCommit[];
      /** `commit` is an index into `commits`. */
      lines: { text: string; commit: number }[];
    }
  | { kind: 'binary'; bytes: number }
  | { kind: 'too-large' }
  /** Not a file, such as a submodule or a folder that took its place. */
  | { kind: 'not-a-file' };
export type CommitDetails = {
  message: string;
  author: string;
  email: string;
  time: number;
  parents: string[];
  /** At most 200 of the `matching` ones. */
  files: ChangedFile[];
  matching: number;
  total: number;
  additions: number;
  deletions: number;
};
export type CompareFile = ChangedFile & Pick<FileEntry, 'kind' | 'fingerprint'>;
export type CompareAnswer =
  | {
      kind: 'compared';
      /** The full name of the ref that was compared with. */
      base: string;
      /** The last commit the branch and the base share. */
      from: string;
      commits: number;
      /** The first of the `matching` ones, as many as were asked for. */
      files: CompareFile[];
      matching: number;
      total: number;
      additions: number;
      deletions: number;
      /** The file that was asked about. `file` is null when it no longer differs. */
      open?: { path: string; file: CompareFile | null };
    }
  | { kind: 'unrelated'; base: string }
  | { kind: 'no-base' }
  | { kind: 'no-commits' };
export type ResetPreview = {
  /** The commits that leave the branch. */
  commits: number;
  /** Some of them are on a remote branch. */
  isPushed: boolean;
  /** The first files whose uncommitted content a hard reset destroys, of `total`. */
  files: string[];
  total: number;
  /** Names exactly this list. */
  loss: string;
};

/** Something Git started and could not finish. A stash that did not apply cleanly cannot be aborted. */
export type Operation = {
  kind: 'merge' | 'rebase' | 'am' | 'cherry-pick' | 'revert' | 'stash';
  /** Changes when the operation moves on to another commit. */
  id: string;
  canAbort: boolean;
  canSkip: boolean;
  /** It can be finished here once nothing is in conflict. */
  canContinue: boolean;
  /** What the two sides of a conflict are called. In a rebase the current side is the branch replayed onto. */
  current: string;
  incoming: string;
  /** The branch that is being rebased. */
  branch?: string;
  /** The commit whose changes did not apply, or the one being merged. */
  stopped?: { oid: string; subject: string };
  /** The place in a rebase. */
  step?: { at: number; of: number };
  /** The message Git would use for the commit that comes next. Nothing where none is made, or Git writes it. */
  message: string | null;
  /** The files that were in conflict at first. */
  total: number;
  /** A rebase that edits commits, started by Git+. */
  isCleanup?: true;
  /** Git was stopped before the rebase had begun. */
  isUnstarted?: true;
  /** A step of an edit could not run and is still to do. `failure` is what Git said, where Git+ saw it. */
  isRescheduled?: true;
  failure?: string;
  /** The message is shown, but Git writes it when more commits are squashed in after this one. */
  isMessageFixed?: true;
};

/** What can be edited, from HEAD down to the commit that was picked, or every commit since the base. */
export type CleanupPreview = {
  branch: string;
  head: string;
  /** The newest first. */
  commits: { oid: string; author: string; time: number; message: string }[];
  /** Other branches and tags that hold some of these, and so keep them as they are. */
  keptBy: string[];
  /** Commit signing is on, or one of these is signed. Rewritten commits are not. */
  hasSigning: boolean;
  /** How many commits of the list a remote branch already holds. */
  pushed: number;
  /** There is a commit older than the oldest of the list. */
  hasOlder: boolean;
  /** A branch squash preview: the base compared with, and where the branch left it. */
  base?: string;
  from?: string;
};
export type IntegratePreview = {
  /** The commit of the other branch. */
  oid: string;
  /** Commits the other branch has and the current one does not. */
  missing: number;
  /** Commits that a merge brings in, or that a rebase replays. */
  commits: number;
  /** Commits a rebase rewrites that are on a remote. */
  pushed: number;
  /** Merge commits a rebase leaves out. */
  merges: number;
};

export type ConflictLine = { text: string; side: 'current' | 'base' | 'incoming' | null; isMarker?: true };
/** The marker lines of one conflict, as places in `lines`. `base` is where the original text starts, if Git wrote it. */
export type ConflictBlock = { start: number; base?: number; middle: number; end: number };
export type ConflictAnswer =
  | {
      kind: 'text';
      lines: ConflictLine[];
      /** Null when the markers in the file do not pair up, or cannot be told from its own text. */
      conflicts: ConflictBlock[] | null;
      /** A committed version already holds lines like these markers. */
      hasSamples?: true;
      /** Names the content these lines were read from. */
      version: string;
      isUtf8: boolean;
      isAddedTwice: boolean;
    }
  | { kind: 'large'; isAddedTwice: boolean }
  /** Cannot be merged by line, such as an image. The sides are sizes in bytes. */
  | { kind: 'whole'; current: number; incoming: number }
  /** Only `side` has the file. The other one deleted it, or never had it under this name. */
  | { kind: 'one-sided'; side: 'current' | 'incoming'; isDeleted: boolean }
  | { kind: 'renamed'; from: string; current: string; incoming: string }
  /** Neither side has it under this name. */
  | { kind: 'gone' }
  | { kind: 'submodule' };
export type SessionAnswer = { sessionId: string };

/** The answer of `/head`: the last commit, or null before the first one. */
export type HeadAnswer = { oid: string; message: string; isPushed: boolean } | null;
/** The answer of `/prompt`: the staged files. `size` is the length of the whole diff, of which `diff` can be the start. */
export type PromptAnswer = { files: { name: string; size: number; diff: string }[] };

export type ConflictedEntry = {
  path: string;
  /** Git's two letters, such as `UU` for a file both sides modified. */
  code: string;
  fingerprint: string;
  /** Conflicts still marked in the file. Nothing for a file that is gone, binary or too large to look through. */
  markers: number | null;
};

export type RepoState = {
  kind: 'repo';
  root: string;
  folder: string;
  head: { branch: string | null; oid: string | null };
  defaultBranch: string | null;
  upstream: Upstream | null;
  remotes: string[];
  worktrees: { path: string; branch: string | null; isMain: boolean }[];
  staged: FileEntry[];
  unstaged: FileEntry[];
  conflicted: ConflictedEntry[];
  hidden: number;
  stashCount: number;
  /** Changes whenever a branch or tag does. */
  refs: string;
  operation: Operation | null;
  job: Job | null;
  /** The block discard this frame can still put back. */
  undo: { id: string; path: string } | null;
  /**
   * The last edit of commits on this branch. `from` is set while Undo can take it back. `stash` is set while
   * uncommitted work from before it is still in the stash list: `kept` when it did not come back, `unstaged`
   * when its files did and what was staged did not. `unfinished` is the branch of an Undo that was cut off while
   * HEAD stood detached, which Undo then finishes.
   */
  cleanup: { id: string; from: string | null; stash: 'kept' | 'unstaged' | null; unfinished?: string } | null;
  /** Set while the background fetch of this repository is paused. */
  autoFetchPause?: AutoFetchPause;
  revision: string;
};

/** A folder that is not a repository itself but holds some. */
export type ReposState = {
  kind: 'repos';
  folder: string;
  repos: RepoState[];
  failed: { root: string; message: string }[];
  /** There are more repositories than are read. */
  isCapped: boolean;
  revision: string;
};

export type StateAnswer =
  | ReposState
  | { kind: 'no-git' }
  | { kind: 'old-git'; version: string }
  | { kind: 'no-repo' }
  | { kind: 'unsafe-repo'; message: string }
  | RepoState;

export type DiffRow =
  | { type: 'same'; oldNo: number; newNo: number; text: string; noNewline?: true }
  | { type: 'old'; oldNo: number; text: string; block: number; noNewline?: true }
  | { type: 'new'; newNo: number; text: string; block: number; noNewline?: true };

export type ImageSide = { url: string; bytes: number };
export type DiffAnswer =
  | {
      kind: 'text';
      renamedFrom?: string;
      lineEndings?: 'CRLF to LF' | 'LF to CRLF';
      version: { old: string | null; new: string };
      rows: DiffRow[];
      /** Whitespace was ignored, and nothing else differs. */
      isWhitespaceOnly?: true;
    }
  | { kind: 'large'; changedLines: number }
  | { kind: 'too-large' }
  /** `images` is there for a picture small enough to deliver. A side is null where the file does not exist. */
  | { kind: 'binary'; bytes: number; images?: { old: ImageSide | null; new: ImageSide | null } }
  | { kind: 'mode'; from: string; to: string }
  | { kind: 'submodule'; from: string; to: string };
