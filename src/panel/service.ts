import type { HostClient } from '@openchamber/sdk';
import type { ErrorAnswer, ErrorCode } from '../contract.ts';

/** The host calls the panel uses, so the tests can stand in for OpenChamber. */
export type Host = Pick<
  HostClient,
  | 'onReady'
  | 'onLocale'
  | 'onDirectory'
  | 'onSession'
  | 'onSessions'
  | 'listProjects'
  | 'listWorktrees'
  | 'compose'
  | 'generate'
  | 'onLateGenerateResult'
  | 'writeClipboard'
  | 'openUrl'
  | 'toast'
  | 'prompt'
  | 'openSession'
  | 'setBadge'
> & {
  storage: Pick<HostClient['storage'], 'get' | 'set' | 'delete' | 'keys'>;
  serviceRequest: (request: { method: 'POST'; path: string; body: string }) => Promise<{ status: number; body: string }>;
};

export class ServiceFailure extends Error {
  constructor(
    readonly code: ErrorCode | 'UNREACHABLE',
    message: string,
    readonly output?: string,
  ) {
    super(message);
  }
}

export function toFailure(error: unknown): ServiceFailure {
  if (error instanceof ServiceFailure) return error;
  return new ServiceFailure('UNREACHABLE', error instanceof Error ? error.message : String(error));
}

export async function post<Answer>(host: Host, path: string, body: unknown): Promise<Answer> {
  const response = await host.serviceRequest({ method: 'POST', path, body: JSON.stringify(body) }).catch((error) => {
    throw toFailure(error);
  });
  // The service ships with this panel, so its answers are not validated again.
  const answer: Answer & Partial<ErrorAnswer> = JSON.parse(response.body);
  if (response.status === 200) return answer;
  const { code = 'UNREACHABLE', message = `the service answered ${response.status}`, output } = answer.error ?? {};
  throw new ServiceFailure(code, message, output);
}

// The host refuses a body over 64,000 characters.
const MAX_BODY = 60_000;
export const isTooLong = (request: object) => JSON.stringify(request).length > MAX_BODY;

/** Sends a long path list as several requests, and stops at the first failure. */
export async function postPaths(host: Host, path: '/stage' | '/unstage' | '/discard', repo: string, paths: string[]) {
  const empty = JSON.stringify({ repo, paths: [] }).length;
  let batch: string[] = [];
  let size = empty;
  for (const file of paths) {
    const length = JSON.stringify(file).length + 1;
    if (batch.length > 0 && size + length > MAX_BODY) {
      await post(host, path, { repo, paths: batch });
      batch = [];
      size = empty;
    }
    batch.push(file);
    size += length;
  }
  if (batch.length > 0) await post(host, path, { repo, paths: batch });
}

/** `crypto.randomUUID` is missing on an http origin, where OpenChamber can run. */
export function randomId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}
