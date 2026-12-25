import { createServiceHost } from '@openchamber/sdk';
import type { SessionAnswer, SessionRequest } from '../contract.ts';

/** Opens a new chat session in the repository with this prompt. The host offers that to a service only. */
export async function startSession(root: string, { prompt }: SessionRequest): Promise<SessionAnswer> {
  const { sessionId } = await createServiceHost({ env: process.env }).sessions.start({ directory: root, prompt });
  return { sessionId };
}
