import { GUEST_GENERATE_LATE_KEEP_MS, GUEST_GENERATE_TIMEOUT_MS } from '@openchamber/sdk';
import type { GenerateRequest, LateGenerateResult } from '@openchamber/sdk';
import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n.ts';
import { toFailure, type Host } from '../service.ts';
import { folderStorageKey, hashText } from '../storage-key.ts';
import { draftStorageKey } from './draft.ts';
import { chooseRequest, isWholeMessage, messageRequest, readStagedFiles, type RepoPrompt } from './message.ts';
import type { Repo } from './rows.ts';

const PREFIX = 'generate.';
// A request can run for its timeout, and its answer is then kept for a reopened panel.
const LIFETIME_MS = GUEST_GENERATE_TIMEOUT_MS + GUEST_GENERATE_LATE_KEEP_MS;
const pendingKey = (folder: string) => folderStorageKey('generate', folder);
const requestKey = (request: GenerateRequest) =>
  hashText(`${request.system ?? ''}\0${request.maxOutputTokens ?? ''}\0${request.prompt}`);

type Stage = 'start' | 'choose' | 'continue' | 'write';
type Pending = {
  folder: string;
  directory: string;
  repos: RepoPrompt[];
  stage: Stage;
  requestKey?: string;
  choice?: string;
  updatedAt: number;
};
type Outcome = { ok: true; text: string } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parsePending(value: unknown): Pending | null {
  if (!isRecord(value)) return null;
  const { folder, directory, repos, stage, updatedAt } = value;
  if (typeof folder !== 'string' || typeof directory !== 'string' || typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) return null;
  if (stage !== 'start' && stage !== 'choose' && stage !== 'continue' && stage !== 'write') return null;
  if (!Array.isArray(repos) || repos.length === 0) return null;
  const list: RepoPrompt[] = [];
  for (const item of repos) {
    if (!isRecord(item)) return null;
    if (typeof item.name !== 'string' || typeof item.root !== 'string') return null;
    list.push({ name: item.name, root: item.root });
  }
  const key = value.requestKey;
  if ((stage === 'choose' || stage === 'write') && typeof key !== 'string') return null;
  const choice = value.choice;
  if (stage === 'continue' && typeof choice !== 'string') return null;
  return {
    folder,
    directory,
    repos: list,
    stage,
    ...(typeof key === 'string' ? { requestKey: key } : {}),
    ...(typeof choice === 'string' ? { choice } : {}),
    updatedAt,
  };
}

const lateOutcome = (result: LateGenerateResult): Outcome =>
  result.ok ? { ok: true, text: result.result.text } : { ok: false, error: result.error };

/** Keeps AI commit generation alive across folder changes and a closed extension frame. */
export function useCommitGeneration(host: Host, directory: string | null | undefined, folder: string | null, setDraft: (next: string) => void) {
  const [pendingFolders, setPendingFolders] = useState<ReadonlySet<string>>(() => new Set());
  const pending = useRef(new Map<string, Pending>());
  const timers = useRef(new Map<string, number>());
  const late = useRef(new Map<string, LateGenerateResult>());
  const working = useRef(new Set<string>());
  const active = useRef({ folder, setDraft });
  active.current = { folder, setDraft };

  const refresh = () => setPendingFolders(new Set(pending.current.keys()));

  const clearTimer = (name: string) => {
    const timer = timers.current.get(name);
    if (timer !== undefined) window.clearTimeout(timer);
    timers.current.delete(name);
  };

  const expire = (record: Pending) => {
    if (pending.current.get(record.folder) !== record) return;
    pending.current.delete(record.folder);
    clearTimer(record.folder);
    refresh();
    // A failed delete leaves a marker that expires on a later open.
    void host.storage.delete(pendingKey(record.folder)).catch(() => {});
  };

  const armExpiry = (record: Pending) => {
    clearTimer(record.folder);
    const remaining = record.updatedAt + LIFETIME_MS - Date.now();
    if (remaining <= 0) {
      expire(record);
      return;
    }
    timers.current.set(record.folder, window.setTimeout(() => expire(record), remaining));
  };

  const put = (record: Pending) => {
    pending.current.set(record.folder, record);
    refresh();
    armExpiry(record);
  };

  async function clearPending(record: Pending) {
    if (pending.current.get(record.folder) !== record) return;
    pending.current.delete(record.folder);
    clearTimer(record.folder);
    refresh();
    await host.storage.delete(pendingKey(record.folder)).catch(() => {});
  }

  async function fail(record: Pending, reason: string) {
    await clearPending(record);
    await host.toast({ kind: 'error', message: t('toast.couldNotGenerate', { message: reason }) });
  }

  async function applyGenerated(record: Pending, text: string) {
    await host.storage.set(draftStorageKey(record.folder), text);
    if (active.current.folder === record.folder) active.current.setDraft(text);
  }

  function withStage(record: Pending, stage: Stage, extra: { requestKey?: string; choice?: string } = {}): Pending {
    return {
      folder: record.folder,
      directory: record.directory,
      repos: record.repos,
      stage,
      ...extra,
      updatedAt: Date.now(),
    };
  }

  async function saveRecord(record: Pending) {
    put(record);
    try {
      await host.storage.set(pendingKey(record.folder), record);
    } catch (error) {
      if (pending.current.get(record.folder) === record) await fail(record, toFailure(error).message);
      return false;
    }
    return pending.current.get(record.folder) === record;
  }

  async function continueAfterChoice(record: Pending) {
    if (working.current.has(record.folder)) return;
    working.current.add(record.folder);
    try {
      const files = await readStagedFiles(host, record.repos);
      if (pending.current.get(record.folder) !== record) return;
      const request = messageRequest(files, record.choice);
      await advance(record, 'write', request);
    } catch (error) {
      if (pending.current.get(record.folder) === record) await fail(record, toFailure(error).message);
    } finally {
      working.current.delete(record.folder);
    }
  }

  async function runStart(record: Pending) {
    if (working.current.has(record.folder)) return;
    working.current.add(record.folder);
    try {
      const files = await readStagedFiles(host, record.repos);
      if (pending.current.get(record.folder) !== record) return;
      if (isWholeMessage(files)) {
        await advance(record, 'write', messageRequest(files));
      } else {
        await advance(record, 'choose', chooseRequest(files));
      }
    } catch (error) {
      if (pending.current.get(record.folder) === record) await fail(record, toFailure(error).message);
    } finally {
      working.current.delete(record.folder);
    }
  }

  async function advance(record: Pending, stage: 'choose' | 'write', request: GenerateRequest) {
    const next = withStage(record, stage, { requestKey: requestKey(request) });
    if (!(await saveRecord(next))) return;
    void host.generate(request).then(
      ({ text }) => complete(next, { ok: true, text }),
      (error) => complete(next, { ok: false, error: toFailure(error).message }),
    );
  }

  async function complete(record: Pending, outcome: Outcome) {
    if (pending.current.get(record.folder) !== record) return;
    if (record.stage === 'choose') {
      if (!outcome.ok) {
        await fail(record, outcome.error);
        return;
      }
      const next = withStage(record, 'continue', { choice: outcome.text });
      if (!(await saveRecord(next))) return;
      await continueAfterChoice(next);
      return;
    }
    if (record.stage === 'write') {
      if (outcome.ok) {
        try {
          await applyGenerated(record, outcome.text.trim());
        } catch (error) {
          await fail(record, toFailure(error).message);
          return;
        }
        await clearPending(record);
        return;
      }
      await fail(record, outcome.error);
    }
  }

  const resume = (record: Pending) => {
    if (record.stage === 'start') return void runStart(record);
    if (record.stage === 'continue') return void continueAfterChoice(record);
    if (record.requestKey === undefined) return;
    const result = late.current.get(record.requestKey);
    if (!result) return;
    late.current.delete(record.requestKey);
    void complete(record, lateOutcome(result));
  };

  // A reopened document must listen again for answers kept while its frame was gone.
  useEffect(() => {
    if (!directory) return;
    return host.onLateGenerateResult((result) => {
      const key = requestKey(result.request);
      const record = [...pending.current.values()].find(
        (entry) => (entry.stage === 'choose' || entry.stage === 'write') && entry.requestKey === key,
      );
      if (!record) {
        late.current.set(key, result);
        return;
      }
      void complete(record, lateOutcome(result));
    });
  }, [host, directory]);

  useEffect(() => {
    if (!directory) return;
    let isCancelled = false;
    const load = async () => {
      let keys: string[];
      try {
        keys = await host.storage.keys();
      } catch {
        return;
      }
      for (const key of keys) {
        if (isCancelled) return;
        if (!key.startsWith(PREFIX)) continue;
        const stored = await host.storage.get(key).catch(() => undefined);
        if (isCancelled) return;
        const record = parsePending(stored);
        if (!record || record.directory !== directory || pendingKey(record.folder) !== key) continue;
        if (Date.now() - record.updatedAt > LIFETIME_MS) {
          void host.storage.delete(key).catch(() => {});
          continue;
        }
        if (pending.current.has(record.folder)) continue;
        put(record);
        resume(record);
      }
    };
    void load();
    return () => {
      isCancelled = true;
    };
  }, [host, directory]);

  const start = (repos: Repo[]) => {
    if (!directory || !folder || repos.length === 0 || pending.current.has(folder)) return;
    const record: Pending = {
      folder,
      directory,
      repos: repos.map(({ name, state }) => ({ name, root: state.root })),
      stage: 'start',
      updatedAt: Date.now(),
    };
    put(record);
    void (async () => {
      try {
        await host.storage.set(pendingKey(record.folder), record);
      } catch (error) {
        if (pending.current.get(record.folder) === record) await fail(record, toFailure(error).message);
        return;
      }
      if (pending.current.get(folder) !== record) return;
      await runStart(record);
    })();
  };

  return { isGenerating: folder !== null && pendingFolders.has(folder), start };
}
