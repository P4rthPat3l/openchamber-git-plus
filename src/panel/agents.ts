import type { GuestProject, GuestSessionActivity } from '@openchamber/sdk';
import { useEffect, useState } from 'react';
import type { Host } from './service.ts';

const RETRY_MS = 3000;
const ACTIVE: ReadonlySet<GuestSessionActivity> = new Set(['running', 'retrying', 'waiting-permission', 'waiting-question']);

/** Forward slashes, and no case on a Windows path, so the host's spelling and Git's compare. */
function normalize(path: string): string {
  const slashed = path.replaceAll('\\', '/').replace(/\/+$/, '');
  return /^([a-z]:|\/\/)/i.test(slashed) ? slashed.toLowerCase() : slashed;
}

const isInside = (path: string, folder: string) => `${normalize(path)}/`.startsWith(`${normalize(folder)}/`);
const isRelated = (a: string, b: string) => isInside(a, b) || isInside(b, a);

/** The projects holding the folder, by their own directory or else by one of their worktrees. */
async function findProjects(host: Host, folder: string): Promise<GuestProject[]> {
  const { state, projects } = await host.listProjects();
  if (state !== 'ready') throw new Error('the project list is not ready');
  const direct = projects.filter(({ directory }) => isRelated(directory, folder));
  if (direct.length > 0) return direct;
  const found: GuestProject[] = [];
  for (const project of projects) {
    const list = await host.listWorktrees(project.id);
    if (list.state !== 'ready') throw new Error('a worktree list is not ready');
    if (list.worktrees.some(({ directory }) => isRelated(directory, folder))) found.push(project);
  }
  return found;
}

/**
 * Whether an agent is at work in the folder. `isRunning` draws the banner. `isGuarded` also holds while
 * the answer is still unknown, so that a discard asks first.
 */
export function useAgentGuard(host: Host, folder: string | null) {
  // Only used when no project holds the folder.
  const [isChatBusy, setChatBusy] = useState(false);
  const [found, setFound] = useState<{ folder: string; isRunning: boolean | 'no-project' }>();

  useEffect(() => host.onSession((session) => setChatBusy(session?.busy ?? false)), [host]);

  useEffect(() => {
    if (!folder) return;
    let isCurrent = true;
    let retry: number | undefined;
    const subscriptions: Promise<() => void>[] = [];
    // A list that cannot be read counts as running, and is asked for again.
    const fail = () => {
      if (!isCurrent) return;
      setFound({ folder, isRunning: true });
      retry = window.setTimeout(() => void subscribe(), RETRY_MS);
    };
    const subscribe = async () => {
      try {
        const projects = await findProjects(host, folder);
        if (!isCurrent) return;
        if (projects.length === 0) return setFound({ folder, isRunning: 'no-project' });
        const running = new Map<string, boolean>();
        for (const { id } of projects) {
          const subscription = host.onSessions(id, ({ state, sessions }) => {
            running.set(id, state !== 'ready' || sessions.some((session) => ACTIVE.has(session.activity) && isInside(session.directory, folder)));
            const isRunning = [...running.values()].includes(true);
            if (isCurrent && (isRunning || running.size === projects.length)) setFound({ folder, isRunning });
          });
          subscriptions.push(subscription);
          await subscription;
        }
      } catch {
        fail();
      }
    };
    void subscribe();
    return () => {
      isCurrent = false;
      window.clearTimeout(retry);
      for (const subscription of subscriptions) subscription.then((stop) => stop(), () => {});
    };
  }, [host, folder]);

  const current = found?.folder === folder ? found : undefined;
  const isRunning = current?.isRunning === 'no-project' ? isChatBusy : (current?.isRunning ?? false);
  return { isRunning, isGuarded: current === undefined || isRunning };
}
