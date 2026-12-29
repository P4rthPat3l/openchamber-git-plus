import { spawnSync } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { ZodError } from 'zod';
import {
  authorsRequest,
  autoFetchRequest,
  blameRequest,
  blockRequest,
  branchRequest,
  cancelRequest,
  cleanupPreviewRequest,
  cleanupRequest,
  cleanupUndoRequest,
  commitDiffRequest,
  commitReadRequest,
  commitRequest,
  compareDiffRequest,
  compareRequest,
  conflictRequest,
  diffRequest,
  ignoreRequest,
  initRequest,
  integratePreviewRequest,
  integrateRequest,
  logRequest,
  newBranchRequest,
  operationRequest,
  pathsRequest,
  pickRequest,
  remoteRequest,
  repoRequest,
  resetPreviewRequest,
  resetRequest,
  resolveRequest,
  sessionRequest,
  stashDiffRequest,
  stashFilesRequest,
  stashRequest,
  stateRequest,
  syncRequest,
  undoRequest,
  webRequest,
  worktreeDeleteRequest,
  type ErrorAnswer,
} from '../contract.ts';
import { startAutoFetch, stopAutoFetch } from './auto-fetch.ts';
import { readBlame } from './blame.ts';
import { applyBlock, discardPaths, ignorePath, stagePaths, unstagePaths } from './changes.ts';
import { changeBranch, readBranches } from './branches.ts';
import { previewCleanup, startCleanup, undoCleanup } from './cleanup.ts';
import { readHead, readPrompt, startCommit } from './commit.ts';
import { readCompare, readCompareDiff } from './compare.ts';
import { readConflict, resolveConflict } from './conflicts.ts';
import { readDiff } from './diff.ts';
import { ServiceError } from './git.ts';
import { readAuthors, readCommit, readCommitDiff, readLog } from './history.ts';
import { previewIntegrate, startIntegrate } from './integrate.ts';
import { cancelJob, stopJobs } from './jobs.ts';
import { withLock } from './lock.ts';
import { startNewBranch } from './new-branch.ts';
import { startOperation } from './operations.ts';
import { previewReset, resetTo, startPick } from './reset.ts';
import { startSession } from './session.ts';
import { changeStash, readStashDiff, readStashes, readStashFiles } from './stash.ts';
import { deleteWorktree, initRepository, readState, requireRoot } from './state.ts';
import { addRemote, readWebUrl, startSync } from './sync.ts';
import { undoDiscard } from './undo.ts';

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const token = process.env.OPENCHAMBER_SERVICE_TOKEN;
if (!port || !token) throw new Error('OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN must be set');

// Windows would otherwise run a `git.exe` found in the opened folder. It reads this from the parent process.
process.env.NoDefaultCurrentDirectoryInExePath = '1';

async function inRepo<Request extends { repo: string }, Answer>(request: Request, run: (root: string, request: Request) => Promise<Answer>) {
  return run(await requireRoot(request.repo), request);
}

/** Runs a change to the repository, one at a time. */
async function change<Request extends { repo: string }>(request: Request, run: (root: string, request: Request) => Promise<void>) {
  await inRepo(request, (root) => withLock(root, () => run(root, request)));
  return { ok: true };
}

// The host starts the service without the address of the user's SSH agent.
if (!process.env.SSH_AUTH_SOCK) {
  const [command, ...args] = process.platform === 'darwin' ? ['launchctl', 'getenv', 'SSH_AUTH_SOCK'] : ['systemctl', '--user', 'show-environment'];
  // Where neither command exists, there is no output and no agent.
  const output = process.platform === 'win32' ? '' : (spawnSync(command, args, { encoding: 'utf8', timeout: 2000 }).stdout ?? '');
  const socket = process.platform === 'darwin' ? output.trim() : /^SSH_AUTH_SOCK=(.+)$/m.exec(output)?.[1];
  if (socket) process.env.SSH_AUTH_SOCK = socket;
}

const routes = new Map<string, (body: unknown) => Promise<unknown>>([
  ['/state', (body) => {
    const { repo, viewId } = stateRequest.parse(body);
    return readState(repo, viewId);
  }],
  ['/diff', (body) => readDiff(diffRequest.parse(body))],
  ['/init', (body) => initRepository(initRequest.parse(body))],
  ['/stage', (body) => change(pathsRequest.parse(body), stagePaths)],
  ['/unstage', (body) => change(pathsRequest.parse(body), unstagePaths)],
  ['/discard', (body) => change(pathsRequest.parse(body), discardPaths)],
  ['/block', (body) => change(blockRequest.parse(body), applyBlock)],
  ['/undo', (body) => change(undoRequest.parse(body), undoDiscard)],
  ['/cleanup/preview', (body) => inRepo(cleanupPreviewRequest.parse(body), previewCleanup)],
  ['/cleanup/undo', (body) => change(cleanupUndoRequest.parse(body), undoCleanup)],
  ['/ignore', (body) => change(ignoreRequest.parse(body), ignorePath)],
  ['/worktree/delete', (body) => change(worktreeDeleteRequest.parse(body), deleteWorktree)],
  ['/branch', (body) => change(branchRequest.parse(body), changeBranch)],
  ['/branch/preview', (body) => inRepo(integratePreviewRequest.parse(body), previewIntegrate)],
  ['/conflict', (body) => inRepo(conflictRequest.parse(body), readConflict)],
  ['/resolve', (body) => change(resolveRequest.parse(body), resolveConflict)],
  ['/session', (body) => inRepo(sessionRequest.parse(body), startSession)],
  ['/remote', (body) => change(remoteRequest.parse(body), addRemote)],
  ['/stash', (body) => change(stashRequest.parse(body), changeStash)],
  ['/reset', (body) => change(resetRequest.parse(body), resetTo)],
  ['/reset/preview', (body) => inRepo(resetPreviewRequest.parse(body), previewReset)],
  ['/log', (body) => inRepo(logRequest.parse(body), readLog)],
  ['/authors', (body) => inRepo(authorsRequest.parse(body), readAuthors)],
  ['/blame', (body) => inRepo(blameRequest.parse(body), readBlame)],
  ['/commit/read', (body) => inRepo(commitReadRequest.parse(body), readCommit)],
  ['/commit/diff', (body) => inRepo(commitDiffRequest.parse(body), readCommitDiff)],
  ['/compare', (body) => inRepo(compareRequest.parse(body), readCompare)],
  ['/compare/diff', (body) => inRepo(compareDiffRequest.parse(body), readCompareDiff)],
  ['/head', (body) => inRepo(repoRequest.parse(body), readHead)],
  ['/prompt', (body) => inRepo(repoRequest.parse(body), readPrompt)],
  ['/branches', (body) => inRepo(repoRequest.parse(body), readBranches)],
  ['/web', (body) => inRepo(webRequest.parse(body), (root, { remote }) => readWebUrl(root, remote))],
  ['/stashes', (body) => inRepo(repoRequest.parse(body), readStashes)],
  ['/stash/files', (body) => inRepo(stashFilesRequest.parse(body), (root, { oid }) => readStashFiles(root, oid))],
  ['/stash/diff', (body) => inRepo(stashDiffRequest.parse(body), readStashDiff)],
  // Jobs take the lock themselves, and hold it until they end.
  ['/commit', (body) => inRepo(commitRequest.parse(body), startCommit)],
  ['/new-branch', (body) => inRepo(newBranchRequest.parse(body), startNewBranch)],
  ['/sync', (body) => inRepo(syncRequest.parse(body), startSync)],
  ['/pick', (body) => inRepo(pickRequest.parse(body), startPick)],
  ['/integrate', (body) => inRepo(integrateRequest.parse(body), startIntegrate)],
  ['/cleanup', (body) => inRepo(cleanupRequest.parse(body), startCleanup)],
  ['/operation', (body) => inRepo(operationRequest.parse(body), startOperation)],
  ['/auto-fetch', async (body) => {
    const { repo, isResumed } = autoFetchRequest.parse(body);
    startAutoFetch(await requireRoot(repo), { isResumed });
    return { ok: true };
  }],
  ['/auto-fetch/stop', async () => {
    await stopAutoFetch();
    return { ok: true };
  }],
  ['/job/cancel', async (body) => {
    const { repo, id } = cancelRequest.parse(body);
    cancelJob(await requireRoot(repo), id);
    return { ok: true };
  }],
]);

// The host ends the service this way ten minutes after its last request.
process.on('SIGTERM', () => {
  stopJobs();
  void stopAutoFetch();
  process.exit();
});

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function failure(route: string, error: unknown): { status: number; body: ErrorAnswer } {
  if (error instanceof ServiceError) {
    return { status: 400, body: { error: { code: error.code, message: error.message, output: error.output } } };
  }
  if (error instanceof ZodError || error instanceof SyntaxError) {
    return { status: 400, body: { error: { code: 'BAD_REQUEST', message: `${route}: ${error.message}` } } };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { status: 500, body: { error: { code: 'GIT_FAILED', message: `${route} failed: ${message}` } } };
}

createServer(async (request, response) => {
  if (request.headers.authorization !== `Bearer ${token}`) return send(response, 401, {});
  const url = request.url ?? '';
  if (request.method === 'GET' && url === '/health') return send(response, 200, { ok: true });
  const route = routes.get(url);
  if (request.method !== 'POST' || !route) return send(response, 404, {});
  try {
    send(response, 200, await route(await readBody(request)));
  } catch (error) {
    const { status, body } = failure(url, error);
    send(response, status, body);
  }
}).listen(port, '127.0.0.1');
