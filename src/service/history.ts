import type { AuthorsRequest, ChangedFile, CommitDetails, CommitDiffRequest, CommitReadRequest, DiffAnswer, LogAnswer, LogCommit, LogRequest, Ref } from '../contract.ts';
import { diffCommits, emptyTree, readChangedFiles } from './diff.ts';
import { commitOf, git, gitRecords, mergeBase, runGit, ServiceError } from './git.ts';
import { defaultBase, readStatus } from './state.ts';

const PAGE = 100;
const FILES_PAGE = 200;
const MAX_AUTHORS = 200;
// The panel sends the tips back for each page, and the host caps a request at 64,000 characters.
const MAX_TIPS = 1000;

// `git log` as a reader of its own output wants it, whatever the user's settings say.
const LOG = ['log', '-z', '--decorate=full', '--no-show-signature', '--encoding=UTF-8'];

const lines = (output: Buffer) => output.toString('utf8').split('\n').filter(Boolean);

async function readTips(root: string, scope: LogRequest['scope']): Promise<{ tips: string[]; isCapped: boolean }> {
  if (scope !== 'all') {
    // The since scope resolves its own tips and merge base.
    if (scope === 'since') return { tips: [], isCapped: false };
    const ref = scope === 'head' ? 'HEAD' : scope.ref;
    // Before the first commit there is no history to read.
    const { code } = await runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    return { tips: scope === 'head' && code !== 0 ? [] : [await commitOf(root, ref)], isCapped: false };
  }
  const branches = await git(root, ['for-each-ref', '--sort=-committerdate', '--format=%(objectname)', 'refs/heads', 'refs/remotes']);
  const { code, stdout } = await runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  const tips = [...new Set([...(code === 0 ? lines(stdout) : []), ...lines(branches)])];
  return { tips: tips.slice(0, MAX_TIPS), isCapped: tips.length > MAX_TIPS };
}

type FileRef = NonNullable<LogRequest['file']>;

/** Whether `rev` has a file, a link or a submodule under this name. */
async function hasFile(root: string, rev: string, path: string): Promise<boolean> {
  const entry = (await git(root, ['ls-tree', '-z', rev, '--', path])).toString('utf8');
  return entry !== '' && entry.split(' ')[1] !== 'tree';
}

/** The name `path` has at `to`, going through the renames made since `from`. A deleted name is followed no further. */
async function renamedSince(root: string, from: string, to: string, path: string): Promise<string> {
  const args = ['log', '-z', '--reverse', '--topo-order', '--no-show-signature', '-M', '--diff-filter=RD', '--name-status', '--format=', `${from}..${to}`];
  let name = path;
  // A record is a status and the name, and for a rename the old name and the new one.
  let code = '';
  let old: string | undefined;
  let isDeleted = false;
  for await (const item of gitRecords(root, args, '')) {
    if (!code) code = item.trimStart().charAt(0);
    else if (code === 'R' && old === undefined) old = item;
    else {
      // A later file of this name is another one.
      if (code === 'D') isDeleted ||= item === name;
      else if (!isDeleted && old === name) name = item;
      code = '';
      old = undefined;
    }
  }
  return name;
}

/** The name `path` had before the rename that is staged, if there is one. */
async function stagedFrom(root: string, path: string): Promise<string | undefined> {
  const output = await git(root, ['diff', '--cached', '-M', '--diff-filter=R', '--name-status', '-z', 'HEAD']);
  // Three names for each rename: the status, the old name and the new one.
  const items = output.toString('utf8').split('\0');
  for (let index = 0; index + 2 < items.length; index += 3) if (items[index + 2] === path) return items[index + 1];
}

/** Where the history of a file starts, and its name there: HEAD, or `from` where HEAD never had the file. */
async function readFileStart(root: string, { path, origPath, from }: FileRef): Promise<{ tip: string | null; path: string }> {
  const { code, stdout } = await runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  if (code !== 0) return { tip: null, path };
  const head = stdout.toString('utf8').trim();
  const start = from ?? head;
  // A staged rename says what the file was called in HEAD, not in an older commit.
  const renamedFrom = async () => (start === head ? await stagedFrom(root, path) : undefined);
  const name = (await hasFile(root, start, path)) ? path : ((await renamedFrom()) ?? origPath ?? path);
  if (start !== head) {
    const isBehind = (await runGit(root, ['merge-base', '--is-ancestor', start, head])).code === 0;
    if (isBehind) return { tip: head, path: await renamedSince(root, start, head, name) };
    if (!(await hasFile(root, head, name))) return { tip: start, path: name };
  }
  return { tip: head, path: name };
}

/**
 * One page of history. The first request finds the tips and later ones send them back, so commits made in
 * the meantime cannot shift the pages.
 */
export async function readLog(root: string, request: LogRequest): Promise<LogAnswer> {
  const start = request.file && !request.tips ? await readFileStart(root, request.file) : undefined;
  const path = start?.path ?? request.file?.path;
  const isSince = request.scope === 'since' && path === undefined;
  let tips: string[];
  let isCapped = false;
  let base: string | null | undefined;
  let from: string | null | undefined;
  let branchTotal: number | undefined;
  if (request.tips) {
    tips = request.tips;
    if (isSince && tips.length > 0) {
      if (!request.from) throw new ServiceError('BAD_REQUEST', 'the since scope needs the merge base of the earlier page');
      from = request.from;
    }
  } else if (start) {
    tips = start.tip ? [start.tip] : [];
  } else if (isSince) {
    const { code } = await runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    // Before the first commit there is no history, and no base to resolve yet.
    if (code !== 0) return { tips: [], commits: [], total: 0, isDone: true, isShallow: false, isCapped: false };
    const status = await readStatus(root);
    const head = status.oid ?? (await commitOf(root, 'HEAD'));
    const baseRef = request.base ?? (await defaultBase(root, status.branch));
    if (!baseRef) {
      return { tips: [], commits: [], total: 0, isDone: true, isShallow: false, isCapped: false, base: null, from: null };
    }
    const common = await mergeBase(root, baseRef, head);
    if (common === null) {
      return { tips: [], commits: [], total: 0, isDone: true, isShallow: false, isCapped: false, base: baseRef, from: null };
    }
    base = baseRef;
    from = common;
    tips = [head];
    branchTotal = Number((await git(root, ['rev-list', '--count', `${common}..${head}`])).toString('utf8'));
  } else {
    const read = await readTips(root, request.scope);
    tips = read.tips;
    isCapped = read.isCapped;
  }
  const named = path === undefined ? {} : { path };
  if (tips.length === 0) return { tips, commits: [], total: 0, isDone: true, isShallow: false, isCapped, ...named };
  const isFiltered = Boolean(path !== undefined || request.query?.trim() || request.author || request.since);
  const excluded = from ?? undefined;
  const [{ commits, isDone }, unpushed, total, shallow] = await Promise.all([
    readPage(root, tips, request, path, excluded),
    readUnpushed(root, tips),
    request.tips || isFiltered ? undefined : git(root, ['rev-list', '--count', ...(excluded ? ['--not', excluded] : []), '--stdin'], tips.join('\n')),
    git(root, ['rev-parse', '--is-shallow-repository']),
  ]);
  return {
    tips,
    commits: commits.map((commit) => ({ ...commit, isPushed: unpushed !== 'all' && !unpushed.has(commit.oid) })),
    total: total && Number(total.toString('utf8')),
    isDone,
    isShallow: shallow.toString('utf8').trim() === 'true',
    isCapped,
    ...named,
    ...(base !== undefined ? { base } : {}),
    ...(from !== undefined ? { from } : {}),
    ...(branchTotal !== undefined ? { branchTotal } : {}),
  };
}

/** The commits `log` prints, each as the lines its format asks for, and what it did to the file at `path`. */
async function* logRecords(root: string, args: string[], tips: string[], path: string | undefined): AsyncGenerator<{ record: string; file?: ChangedFile }> {
  if (path === undefined) {
    for await (const record of gitRecords(root, args, tips.join('\n'))) yield { record };
    return;
  }
  // Merges are not listed: showing their changes costs `--follow` seconds. `--root` keeps the first
  // commit where the user's `log.showRoot` is off.
  const followed = [...args, '--follow', '--name-status', '-M', '--root', '--', path];
  // A commit comes as its header, which starts with %x01, then a status and one or two names. Names are
  // taken by their place, so neither a name nor a message can be mistaken for the start of a commit.
  let commit: { record: string; file?: ChangedFile } | undefined;
  let code = '';
  let names: string[] = [];
  for await (const item of gitRecords(root, followed, tips.join('\n'))) {
    if (!code) {
      if (item.startsWith('\x01')) {
        // Merges are printed without the file.
        if (commit?.file) yield commit;
        commit = { record: item.slice(1) };
      } else code = item.trimStart().charAt(0);
      continue;
    }
    names.push(item);
    if (names.length < (code === 'R' || code === 'C' ? 2 : 1)) continue;
    const [first = '', second] = names;
    const name = second ?? first;
    // Where a folder took the file's place, the files inside it are listed too.
    if (commit && !name.startsWith(`${path}/`)) {
      commit.file = {
        path: name,
        ...(code === 'R' ? { origPath: first } : {}),
        status: code === 'M' || code === 'D' || code === 'R' || code === 'T' ? code : 'A',
        additions: null,
        deletions: null,
      };
    }
    code = '';
    names = [];
  }
  if (commit?.file) yield commit;
}

async function readPage(root: string, tips: string[], { query, author, since, skip }: LogRequest, path: string | undefined, from: string | undefined) {
  const wanted = query?.trim().toLowerCase() ?? '';
  const commits: Omit<LogCommit, 'isPushed'>[] = [];
  let skipped = 0;
  // Git can only ask for a message and an author together, so either of them is matched here.
  const format = `--format=${path === undefined ? '' : '%x01'}%H%n%P%n%aN%n%ct%n%D%n%s%n%B`;
  const args = [...LOG, ...(from ? ['--not', from] : []), '--stdin', '--date-order', ...(since ? [`--since=${since}`] : []), format];
  for await (const { record, file } of logRecords(root, args, tips, path)) {
    const [oid = '', parents = '', name = '', time = '', refs = '', subject = '', ...message] = record.split('\n');
    if (author && name !== author) continue;
    if (wanted && !oid.startsWith(wanted) && !name.toLowerCase().includes(wanted) && !message.join('\n').toLowerCase().includes(wanted)) continue;
    if (skipped < skip) {
      skipped += 1;
      continue;
    }
    if (commits.length === PAGE) return { commits, isDone: false };
    commits.push({ oid, parents: parents.split(' ').filter(Boolean), author: name, time: Number(time), refs: parseRefs(refs), subject, ...(file ? { file } : {}) });
  }
  return { commits, isDone: true };
}

/** The commits on no remote branch, or `all` when there are no remote branches. */
export async function readUnpushed(root: string, tips: string[]): Promise<Set<string> | 'all'> {
  if ((await git(root, ['for-each-ref', '--count=1', 'refs/remotes'])).length === 0) return 'all';
  return new Set(lines(await git(root, ['rev-list', '--stdin', '--not', '--remotes'], tips.join('\n'))));
}

/** Reads `%D` with full names, such as `HEAD -> refs/heads/main, tag: refs/tags/v1`. */
function parseRefs(text: string): Ref[] {
  return text.split(', ').flatMap((entry): Ref[] => {
    if (entry === 'HEAD') return [{ kind: 'head', name: 'HEAD' }];
    const [, prefix, kind, name = ''] = /^(HEAD -> |tag: )?refs\/(heads|remotes|tags)\/(.+)$/.exec(entry) ?? [];
    if (kind === 'heads') return [{ kind: prefix ? 'head' : 'branch', name }];
    if (kind === 'tags') return [{ kind: 'tag', name }];
    // `origin/HEAD` only points at another branch.
    return kind === 'remotes' && !name.endsWith('/HEAD') ? [{ kind: 'remote', name }] : [];
  });
}

/** Who wrote the commits, the most frequent first. */
export async function readAuthors(root: string, { tips }: AuthorsRequest): Promise<string[]> {
  const counts = new Map<string, number>();
  for await (const name of gitRecords(root, [...LOG, '--stdin', '--format=%aN'], tips.join('\n'))) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].sort(([, a], [, b]) => b - a).slice(0, MAX_AUTHORS).map(([name]) => name);
}

export async function readParents(root: string, oid: string): Promise<string[]> {
  const output = await git(root, ['log', '-1', '--no-show-signature', '--format=%P', oid]);
  return output.toString('utf8').trim().split(' ').filter(Boolean);
}

/** The parent to compare with: the wanted one, else the first. A commit without one is compared with nothing. */
async function sidesOf(root: string, oid: string, parents: string[], wanted: string | undefined): Promise<[string, string]> {
  if (wanted && !parents.includes(wanted)) throw new ServiceError('BAD_REQUEST', `${wanted} is not a parent of ${oid}`);
  return [wanted ?? parents[0] ?? (await emptyTree(root)), oid];
}

export async function readCommit(root: string, { oid, parent, filter, skip }: CommitReadRequest): Promise<CommitDetails> {
  const output = await git(root, [...LOG, '-1', '--format=%P%n%aN%n%aE%n%at%n%B', oid]);
  const [parentOids = '', author = '', email = '', time = '', ...message] = output.toString('utf8').replace(/\0$/, '').split('\n');
  const parents = parentOids.split(' ').filter(Boolean);
  const files = await readChangedFiles(root, await sidesOf(root, oid, parents, parent));
  const wanted = filter?.trim().toLowerCase() ?? '';
  const matches = files.filter(({ path, origPath }) => `${path}\n${origPath ?? ''}`.toLowerCase().includes(wanted));
  const sum = (count: (file: ChangedFile) => number | null) => files.reduce((total, file) => total + (count(file) ?? 0), 0);
  return {
    message: message.join('\n').trim(),
    author,
    email,
    time: Number(time),
    parents,
    files: matches.slice(skip, skip + FILES_PAGE),
    matching: matches.length,
    total: files.length,
    additions: sum(({ additions }) => additions),
    deletions: sum(({ deletions }) => deletions),
  };
}

export async function readCommitDiff(root: string, request: CommitDiffRequest): Promise<DiffAnswer> {
  return diffCommits(root, await sidesOf(root, request.oid, await readParents(root, request.oid), request.parent), request);
}
