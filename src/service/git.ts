import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ErrorCode } from '../contract.ts';

export class ServiceError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly output?: string,
  ) {
    super(message);
  }
}

// Under the host's 20 second request limit, so a slow command reports itself.
const TIMEOUT_MS = 15_000;

// The service token must not reach commit hooks, and Git must never wait for a person.
export function gitEnv(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !name.startsWith('OPENCHAMBER_') && name !== 'ELECTRON_RUN_AS_NODE' && name !== 'LC_ALL',
    ),
  );
  return {
    ...env,
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    SSH_ASKPASS_REQUIRE: 'never',
    GIT_EDITOR: 'true',
    GIT_OPTIONAL_LOCKS: '0',
    LC_MESSAGES: 'C',
  };
}

function start(cwd: string, args: string[], input: string | Buffer | undefined, timeout: number, env?: NodeJS.ProcessEnv) {
  // `git stash` uses pathspec patterns of its own, and with literal ones it leaves untracked files behind.
  const paths = args[0] === 'stash' ? [] : ['--literal-pathspecs'];
  // `git diff` rewrites the index even with GIT_OPTIONAL_LOCKS=0, unless automatic refresh is off.
  const child = spawn('git', [...paths, '-c', 'diff.autoRefreshIndex=false', ...args], { cwd, env: { ...gitEnv(), ...env }, timeout, windowsHide: true });
  // A command that fails before it has read its input closes the pipe. Its exit code says why.
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  return child;
}

/** The command among the options, such as `stash` in `-c a=b stash push`. */
const commandOf = (args: string[]) => args.find((arg) => !arg.startsWith('-') && !arg.includes('='));

function stopped(args: string[], timeout: number): ServiceError {
  return new ServiceError('GIT_FAILED', `git ${commandOf(args)} was stopped after ${timeout / 1000} seconds`);
}

export function runGit(
  cwd: string,
  args: string[],
  input?: string | Buffer,
  timeout = TIMEOUT_MS,
  env?: NodeJS.ProcessEnv,
): Promise<{ code: number; stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = start(cwd, args, input, timeout, env);
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === null) return reject(stopped(args, timeout));
      resolve({ code, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString('utf8') });
    });
  });
}

export async function git(cwd: string, args: string[], input?: string | Buffer, env?: NodeJS.ProcessEnv): Promise<Buffer> {
  const { code, stdout, stderr } = await runGit(cwd, args, input, TIMEOUT_MS, env);
  if (code !== 0) throw new ServiceError('GIT_FAILED', `git ${commandOf(args)} failed`, stderr);
  return stdout;
}

/**
 * For a command that rewrites files. Stopping it halfway would leave a mix of two versions, so it runs to
 * its end even when the host has stopped waiting. The next read of `/state` shows the result.
 */
export async function gitToEnd(cwd: string, args: string[], input?: string | Buffer): Promise<Buffer> {
  const { code, stdout, stderr } = await runGit(cwd, args, input, 0);
  if (code !== 0) throw new ServiceError('GIT_FAILED', `git ${commandOf(args)} failed`, stderr || stdout.toString('utf8'));
  return stdout;
}

/** The commit a ref or revision names. */
export async function commitOf(cwd: string, ref: string): Promise<string> {
  const { code, stdout } = await runGit(cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
  // Git 2.30 prints the option back before the answer.
  const oid = stdout.toString('utf8').trim().split('\n').at(-1);
  if (code !== 0 || !oid) throw new ServiceError('BAD_REQUEST', `${ref} is not a commit`);
  return oid;
}

/** The full name of the branch that `name` means, or null for anything else, such as a tag or a commit ID. */
export async function branchRef(cwd: string, name: string): Promise<string | null> {
  const { stdout } = await runGit(cwd, ['rev-parse', '--verify', '--quiet', '--symbolic-full-name', '--end-of-options', name]);
  // Git 2.30 prints the option back before the answer.
  const ref = stdout.toString('utf8').trim().split('\n').at(-1);
  return ref?.startsWith('refs/heads/') || ref?.startsWith('refs/remotes/') ? ref : null;
}

/** The items of `-z` output as they arrive. A caller that stops early stops Git too. */
export async function* gitRecords(cwd: string, args: string[], input: string): AsyncGenerator<string> {
  const child = start(cwd, args, input, TIMEOUT_MS);
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
  const ended = new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  // A spawn that fails, as in a folder deleted meanwhile, rejects before the output has been read through.
  ended.catch(() => {});
  child.stdout.setEncoding('utf8');
  let rest = '';
  let isRead = false;
  try {
    for await (const chunk of child.stdout) {
      const items = `${rest}${chunk}`.split('\0');
      rest = items.pop() ?? '';
      yield* items;
    }
    isRead = true;
  } finally {
    if (!isRead) child.kill();
  }
  const code = await ended;
  if (code === null) throw stopped(args, TIMEOUT_MS);
  if (code !== 0) throw new ServiceError('GIT_FAILED', `git ${commandOf(args)} failed`, stderr);
}

/** Splits `-z` output, which ends every item with a NUL. */
export function nulItems(output: Buffer): string[] {
  const items = output.toString('utf8').split('\0');
  items.pop();
  return items;
}

/** Where Git keeps what it knows of this worktree, which for a linked one is not `.git`. */
export const gitFolder = async (root: string) => (await git(root, ['rev-parse', '--absolute-git-dir'])).toString('utf8').trim();

/** The shared Git folder, which is the same for every worktree of a repository. */
export function gitCommonFolder(root: string): string {
  const canonical = (path: string) => {
    try {
      return realpathSync.native(path);
    } catch {
      return resolve(path);
    }
  };
  let gitDir = join(root, '.git');
  try {
    if (statSync(gitDir).isFile()) {
      const path = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitDir, 'utf8'))?.[1]?.trim();
      if (!path) return canonical(root);
      gitDir = resolve(root, path);
    }
  } catch {
    return canonical(root);
  }
  try {
    const common = readFileSync(join(gitDir, 'commondir'), 'utf8').trim();
    if (common) return canonical(resolve(gitDir, common));
  } catch {
    // The main worktree and repositories without linked worktrees have no commondir file.
  }
  return canonical(gitDir);
}

/**
 * Whether the folder of a file was replaced by a link that leads out of the repository. Writing the file would
 * then change one outside it.
 */
export async function isOutside(root: string, path: string): Promise<boolean> {
  const folder = await realpath(dirname(join(root, path))).catch(() => null);
  if (folder === null) return false;
  const way = relative(await realpath(root), folder);
  return way.split(sep)[0] === '..' || isAbsolute(way);
}

export async function mergeBase(root: string, base: string, head: string): Promise<string | null> {
  const { code, stdout, stderr } = await runGit(root, ['merge-base', await commitOf(root, base), await commitOf(root, head)]);
  if (code === 0) return stdout.toString('utf8').trim();
  if (code === 1) return null;
  throw new ServiceError('GIT_FAILED', `could not find the merge base of ${base} and ${head}`, stderr);
}

export function sha1(content: Buffer): string {
  return createHash('sha1').update(content).digest('hex');
}
