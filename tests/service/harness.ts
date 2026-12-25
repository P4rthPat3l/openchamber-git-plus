import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { DiffAnswer, DiffRequest, ErrorAnswer, Job, RepoState, StateAnswer } from '../../src/contract.ts';

const TOKEN = 'test-token';
export const VIEW_ID = 'view';
const folders: string[] = [];

export function temporaryFolder(): string {
  // The native form also expands Windows short names, as the service's answers do.
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'git-plus-')));
  folders.push(folder);
  return folder;
}

export function removeTemporaryFolders(): void {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
}

export function git(repo: string, ...args: string[]): string {
  const result = spawnSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      // A test that polls the status must not hold the index while the service writes it.
      GIT_OPTIONAL_LOCKS: '0',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  });
  // A conflicting merge exits 1 on purpose.
  if (result.status !== 0 && args[0] !== 'merge') throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}

export function write(repo: string, path: string, content: string | Buffer, mode?: number): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
  if (mode !== undefined) chmodSync(join(repo, path), mode);
}

export function repository(files: Record<string, string | Buffer> = {}): string {
  const repo = temporaryFolder();
  git(repo, 'init', '-q');
  git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  git(repo, 'config', 'core.autocrlf', 'false');
  for (const [path, content] of Object.entries(files)) write(repo, path, content);
  if (Object.keys(files).length > 0) {
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'base');
  }
  return repo;
}

/** The service uses the user's own Git settings, so a commit it makes needs an author. */
export function setAuthor(repo: string): void {
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'commit.gpgsign', 'false');
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

/** Starts the built service under Node, as OpenChamber does. */
export async function startService(env: Record<string, string> = {}) {
  const port = await freePort();
  const dataFolder = mkdtempSync(join(tmpdir(), 'git-plus-data-'));
  const child = spawn('node', [join(import.meta.dirname, '../../service/main.js')], {
    env: {
      ...process.env,
      OPENCHAMBER_SERVICE_PORT: String(port),
      OPENCHAMBER_SERVICE_TOKEN: TOKEN,
      OPENCHAMBER_SERVICE_DATA_DIR: dataFolder,
      ...env,
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const url = `http://127.0.0.1:${port}`;
  const headers = { authorization: `Bearer ${TOKEN}` };
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(`${url}/health`, { headers }).catch(() => null);
    if (response?.ok) break;
    if (attempt > 200) throw new Error('the service did not start');
    await Bun.sleep(25);
  }

  async function post<T>(path: string, body: unknown, authorization = headers.authorization) {
    const response = await fetch(`${url}${path}`, { method: 'POST', headers: { authorization }, body: JSON.stringify(body) });
    return { status: response.status, body: (await response.json()) as T & Partial<ErrorAnswer> };
  }

  return {
    post,
    state: async (repo: string): Promise<StateAnswer> => (await post<StateAnswer>('/state', { repo, viewId: VIEW_ID })).body,
    async repoState(repo: string): Promise<RepoState> {
      const { body } = await post<StateAnswer>('/state', { repo, viewId: VIEW_ID });
      if (body.kind !== 'repo') throw new Error(`expected a repository, got ${JSON.stringify(body)}`);
      return body;
    },
    async finishedJob(repo: string): Promise<Job> {
      for (;;) {
        const { body } = await post<StateAnswer>('/state', { repo, viewId: VIEW_ID });
        if (body.kind === 'repo' && body.job && body.job.status !== 'running') return body.job;
        await Bun.sleep(20);
      }
    },
    diff: async (request: DiffRequest): Promise<DiffAnswer> => (await post<DiffAnswer>('/diff', request)).body,
    pid: child.pid,
    stop: () => {
      child.kill();
      rmSync(dataFolder, { recursive: true, force: true });
    },
  };
}

export type Service = Awaited<ReturnType<typeof startService>>;
