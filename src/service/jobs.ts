import { spawn, type ChildProcess } from 'node:child_process';
import type { Job } from '../contract.ts';
import { gitCommonFolder, gitEnv, ServiceError } from './git.ts';
import { withLock } from './lock.ts';

/** What Git and `ssh` say when signing in failed. */
export const AUTH_FAILED = /authentication failed|could not read (username|password)|permission denied \(|host key verification failed/i;
const MAX_OUTPUT = 64_000;
/** Git stops although rerere has settled every conflict, and what stopped then waits to be continued. */
export const isSettledByRerere = (output: string) => /^Staged '.*' using previous resolution\.$/m.test(output);
// Time for the last output to arrive after Git has ended.
const DRAIN_MS = 500;

/** `isCut` is set when Git was killed, so that nothing is known of how far it got. */
type Result = { isDone: boolean; isCut?: boolean; stdout: string; output: string };
/** Runs Git without a time limit, in a way that cancelling the job stops. */
export type Run = (args: string[], input?: string, env?: NodeJS.ProcessEnv) => Promise<Result>;
export type Outcome = Pick<Job, 'committed' | 'result' | 'update' | 'newBranch' | 'error'>;
type Running = { job: Job; child?: ChildProcess; isAtWork: boolean };

// The latest job of each repository, shared by all of its worktrees.
const jobs = new Map<string, Running>();

export function latestJob(root: string): Job | null {
  return jobs.get(gitCommonFolder(root))?.job ?? null;
}

/** A cancelled job still ends what it began, such as putting stashed work back. */
export const isJobAtWork = (root: string) => jobs.get(gitCommonFolder(root))?.isAtWork === true;

export const isAnyJobRunning = () => [...jobs.values()].some(({ job }) => job.status === 'running');

/**
 * Starts work that can outlast the host's request limit, and answers at once. `prepare` runs first and can
 * still refuse the request. A failure of the work itself is reported in the job.
 */
export function startJob(
  root: string,
  { jobId, kind, branch }: { jobId: string; kind: Job['kind']; branch?: string },
  prepare: () => Promise<(run: Run) => Promise<Outcome>>,
): Promise<Job> {
  const key = gitCommonFolder(root);
  const known = jobs.get(key)?.job;
  if (known?.id === jobId) return Promise.resolve(known);
  return new Promise((resolve, reject) => {
    withLock(root, async () => {
      const work = await prepare();
      const running: Running = { job: { id: jobId, kind, status: 'running', ...(branch ? { branch } : {}) }, isAtWork: true };
      const { job } = running;
      jobs.set(key, running);
      resolve(job);
      try {
        const outcome = await work((args, input, env) => run(root, running, args, input, env));
        // A command that finished just before it was cancelled still did its work.
        if (outcome.error && isCancelled(job)) {
          // What remains is worth reporting even though the job stays cancelled and its error is dropped.
          if (outcome.committed) job.committed = outcome.committed;
          if (outcome.newBranch) job.newBranch = outcome.newBranch;
          return;
        }
        Object.assign(job, outcome, { status: outcome.error ? 'failed' : 'done' });
      } catch (error) {
        job.status = 'failed';
        const message = error instanceof Error ? error.message : String(error);
        job.error = { code: 'GIT_FAILED', message, output: (error instanceof ServiceError && error.output) || '' };
      } finally {
        running.isAtWork = false;
      }
    }).catch(reject);
  });
}

const isCancelled = (job: Job) => job.status === 'cancelled';

function run(root: string, running: Running, args: string[], input?: string, env?: NodeJS.ProcessEnv): Promise<Result> {
  // Between two commands of one job there is nothing to stop, so the next one does not start.
  if (isCancelled(running.job)) return Promise.resolve({ isDone: false, isCut: true, stdout: '', output: '' });
  const { child, result } = spawnGit(root, args, input, env);
  running.child = child;
  return result;
}

/** Git without a time limit, which `kill` stops along with everything it started. */
export function spawnGit(root: string, args: string[], input?: string, env?: NodeJS.ProcessEnv): { child: ChildProcess; result: Promise<Result> } {
  // Without the options of `runGit`, which Git would pass on to the hooks.
  const child = spawn('git', args, {
    cwd: root,
    env: { ...gitEnv(), ...env },
    windowsHide: true,
    // Its own process group, so cancelling also stops the hooks. It also leaves `ssh` no terminal to ask on.
    detached: process.platform !== 'win32',
  });
  const result = new Promise<Result>((resolve, reject) => {
    const stdout: Buffer[] = [];
    const all: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => {
      stdout.push(chunk);
      all.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => all.push(chunk));
    child.on('error', reject);
    // A process that a hook left in the background holds these pipes open for as long as it lives.
    child.on('exit', () => setTimeout(() => [child.stdout, child.stderr].forEach((pipe) => pipe.destroy()), DRAIN_MS));
    child.on('close', (code) =>
      resolve({
        isDone: code === 0,
        isCut: code === null,
        stdout: Buffer.concat(stdout).toString('utf8'),
        output: Buffer.concat(all).toString('utf8').slice(-MAX_OUTPUT).trim(),
      }),
    );
    // Git can stop before it has read its input. Its exit code says why.
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
  return { child, result };
}

export function kill(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true });
  else process.kill(-child.pid, 'SIGTERM');
}

export function cancelJob(root: string, id: string): void {
  const running = jobs.get(gitCommonFolder(root));
  if (running?.job.id !== id || running.job.status !== 'running') return;
  running.job.status = 'cancelled';
  running.job.isCancelled = true;
  if (running.child) kill(running.child);
}

export function stopJobs(): void {
  for (const { child } of jobs.values()) if (child) kill(child);
}
