import type { Job, StateAnswer } from '../contract.ts';
import { t } from './i18n.ts';
import { post, toFailure, type Host } from './service.ts';

const POLL_MS = 500;
// The host answers within 20 seconds, or at once when the service is gone.
const MAX_UNREACHABLE = 20;
export const lostMessage = () => t('states.lostTrack');

/** The repository's job with this ID, or nothing while the service cannot be reached. */
async function readJob(host: Host, root: string, viewId: string, id: string): Promise<Job | undefined> {
  let state: StateAnswer;
  try {
    state = await post<StateAnswer>(host, '/state', { repo: root, viewId });
  } catch (error) {
    if (toFailure(error).code === 'UNREACHABLE') return undefined;
    throw error;
  }
  if (state.kind !== 'repo' || state.job?.id !== id) throw new Error(lostMessage());
  return state.job;
}

/** Starts a job and waits for it to end. It is sent once, and a lost answer is found again in `/state`. */
export async function waitForJob(
  host: Host,
  viewId: string,
  path: '/commit' | '/new-branch' | '/sync' | '/operation' | '/pick' | '/integrate' | '/cleanup',
  request: { repo: string; jobId: string },
): Promise<Job> {
  let job: Job | undefined;
  try {
    job = await post<Job>(host, path, request);
  } catch (error) {
    if (toFailure(error).code !== 'UNREACHABLE') throw error;
  }
  let unreachable = 0;
  while (!job || job.status === 'running') {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    const next = await readJob(host, request.repo, viewId, request.jobId);
    unreachable = next ? 0 : unreachable + 1;
    if (unreachable === MAX_UNREACHABLE) throw new Error(lostMessage());
    job = next ?? job;
  }
  return job;
}
