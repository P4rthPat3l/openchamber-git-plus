import { useRef, useState } from 'react';
import type { ErrorCode, Group, Job } from '../contract.ts';
import { isDiscardable, type ListFile } from './changes/rows.ts';
import type { Question } from './Dialog.tsx';
import { t } from './i18n.ts';
import { waitForJob } from './jobs.ts';
import { post, postPaths, randomId, toFailure, type Host, type ServiceFailure } from './service.ts';

/** The files an action works on, by repository. */
export type Target = { root: string; files: ListFile[] };

/** A job this panel started and is waiting for. */
export type RunningJob = { root: string; id: string; kind: Job['kind']; branch?: string };

export type Actions = ReturnType<typeof useActions>;


/** A renamed file takes both of its paths along. */
export const pathsOf = (files: ListFile[]) => files.flatMap(({ path, origPath }) => (origPath ? [origPath, path] : [path]));
const countOf = (targets: Target[]) => targets.reduce((sum, { files }) => sum + files.length, 0);
export const fileCountLabel = (count: number) => t('count.file', { count });
const AGENT_WARNING = () => t('actions.agentWarning');

/** Everything that changes a repository goes through here, one at a time. */
export function useActions(
  host: Host,
  viewId: string,
  folder: string | null,
  refresh: () => void,
  isAgentGuarded: boolean,
  repoName: (root: string) => string | undefined,
) {
  const [isBusy, setBusy] = useState(false);
  // A question belongs to the folder it was asked about, and must not act on it once another one is open.
  // Several can wait, such as one failed push for each repository.
  const [asked, setAsked] = useState<{ id: string; folder: string | null; question: Question }[]>([]);
  const openFolder = useRef(folder);
  openFolder.current = folder;
  if (asked.some((entry) => entry.folder !== folder)) setAsked(asked.filter((entry) => entry.folder === folder));
  // The next one waits for the answer to the last to be carried out, or its own would be refused as a second write.
  const next = isBusy ? undefined : asked[0];
  const question = next ? { ...next.question, id: next.id } : null;
  const dismiss = (id: string) => setAsked((list) => list.filter((entry) => entry.id !== id));
  const [started, setStarted] = useState<RunningJob & { folder: string | null }>();
  const job = started && started.folder === folder ? started : undefined;
  // State alone would let a second key press in before the next render.
  const isWriting = useRef(false);

  const report = (what: string, failure: ServiceFailure) =>
    host.toast({ kind: 'error', message: t('errors.couldNot', { what, message: failure.output?.trim() || failure.message }) });

  /** Runs a write and rereads the repository, whatever happened. A failure in `handled` is left to the caller. */
  const write = async (what: string, run: () => Promise<unknown>, handled: (ErrorCode | 'UNREACHABLE')[] = []) => {
    if (isWriting.current) return;
    isWriting.current = true;
    setBusy(true);
    try {
      await run();
    } catch (error) {
      const failure = toFailure(error);
      if (!handled.includes(failure.code)) void report(what, failure);
      return failure;
    } finally {
      isWriting.current = false;
      setBusy(false);
      refresh();
    }
  };

  const ask = (wanted: Question) => {
    // The outcome of work in a folder that is no longer open is told, but can no longer be acted on.
    if (openFolder.current !== folder) return void host.toast({ kind: 'info', message: wanted.title });
    const id = randomId();
    const { other } = wanted;
    setAsked((list) => [
      ...list,
      {
        id,
        folder,
        question: {
          ...wanted,
          onConfirm: (values) => {
            dismiss(id);
            wanted.onConfirm(values);
          },
          other: other && {
            ...other,
            onPick: () => {
              dismiss(id);
              other.onPick();
            },
          },
        },
      },
    ]);
  };

  /** What changes files under a running agent asks first. */
  const guard = (title: string, run: () => void) => {
    if (!isAgentGuarded) return run();
    ask({ testId: 'agent-dialog', title, body: AGENT_WARNING(), confirmLabel: t('common.continue'), onConfirm: run });
  };

  /** Starts a job and waits for it, showing it meanwhile. Call it inside `write`. */
  const runJob = async <Request extends { repo: string }>(path: '/commit' | '/new-branch' | '/sync' | '/operation' | '/pick' | '/integrate' | '/cleanup', kind: Job['kind'], request: Request) => {
    const id = randomId();
    const branch = 'branch' in request && typeof request.branch === 'string' ? request.branch : undefined;
    setStarted({ folder, root: request.repo, id, kind, ...(branch ? { branch } : {}) });
    try {
      return await waitForJob(host, viewId, path, { ...request, jobId: id });
    } finally {
      setStarted(undefined);
    }
  };

  /** Stages files of the Changes group, and unstages files of the Staged group. */
  const move = (group: Group, targets: Target[]) => {
    const route = group === 'staged' ? '/unstage' : '/stage';
    return write(group === 'staged' ? 'unstage' : 'stage', async () => {
      for (const { root, files } of targets) await postPaths(host, route, root, pathsOf(files));
    });
  };

  /** The group button. Under a filter it says how many files it is about to touch. */
  const moveAll = (group: Group, targets: Target[], isFiltered: boolean) => {
    if (!isFiltered) return void move(group, targets);
    const count = fileCountLabel(countOf(targets));
    ask({
      testId: 'filter-dialog',
      title: t(group === 'staged' ? 'actions.filter.unstageTitle' : 'actions.filter.stageTitle', { count }),
      body: t(group === 'staged' ? 'actions.filter.unstageBody' : 'actions.filter.stageBody', { count }),
      confirmLabel: group === 'staged' ? t('changes.action.unstage') : t('changes.action.stage'),
      onConfirm: () => void move(group, targets),
    });
  };

  const askDiscard = (title: string, body: string, onConfirm: () => void) =>
    ask({
      testId: 'discard-dialog',
      title,
      body: isAgentGuarded ? `${body} ${AGENT_WARNING()}` : body,
      confirmLabel: t('changes.action.discard'),
      isDestructive: true,
      onConfirm,
    });

  /** The path as the user sees it, with the repository it belongs to when there are several. */
  const named = (root: string, path: string) => {
    const name = repoName(root);
    return name ? `${name}/${path}` : path;
  };

  const discard = (chosen: Target[]) => {
    const targets = chosen.map(({ root, files }) => ({ root, files: files.filter(isDiscardable) })).filter(({ files }) => files.length > 0);
    const files = targets.flatMap((target) => target.files);
    const firstTarget = targets[0];
    const first = firstTarget?.files[0];
    if (!first) return;
    const deleted = files.filter(({ status }) => status === '?' || status === 'A').length;
    let body: string;
    if (files.length === 1) {
      const path = named(firstTarget.root, first.path);
      body = deleted ? t('actions.discard.deleteOne', { path }) : t('actions.discard.loseOne', { path });
    } else {
      const names = [...new Set(targets.map(({ root }) => repoName(root)).filter((name): name is string => Boolean(name)))];
      body = t(names.length > 0 ? 'actions.discard.loseManyRepos' : 'actions.discard.loseMany', { files: fileCountLabel(files.length), repos: names.join(', ') });
      if (deleted) body += ` ${t(deleted === 1 ? 'actions.discard.deletedOne' : 'actions.discard.deletedMany', { count: deleted })}`;
    }
    askDiscard(files.length === 1 ? t('actions.discard.titleOne') : t('actions.discard.titleMany', { files: fileCountLabel(files.length) }), body, () => {
      void write('discard', async () => {
        for (const target of targets) await postPaths(host, '/discard', target.root, pathsOf(target.files));
      });
    });
  };

  /** A block discard goes ahead at once, because it can be undone. An agent at work makes it ask. */
  /** `what` names the part of the file, such as `this block` or `2 lines`. */
  const discardPart = (root: string, path: string, what: string, onConfirm: () => void) => {
    if (!isAgentGuarded) return onConfirm();
    askDiscard(t('actions.discard.partTitle', { what }), t('actions.discard.partBody', { path: named(root, path) }), onConfirm);
  };

  const ignore = (root: string, path: string) => write(`ignore ${path}`, () => post(host, '/ignore', { repo: root, path }));
  const copy = (text: string) =>
    host.writeClipboard(text).catch((error) => host.toast({ kind: 'error', message: t('errors.couldNotCopy', { message: toFailure(error).message }) }));
  const attach = (text: string) =>
    host.compose({ text, mode: 'append' }).catch((error) =>
      host.toast({ kind: 'error', message: t('errors.couldNotAttach', { message: toFailure(error).message }) }),
    );

  return {
    isBusy,
    question,
    ask,
    dismiss,
    guard,
    job,
    runJob,
    /** The warning a question carries while an agent is at work. */
    warning: isAgentGuarded ? ` ${AGENT_WARNING()}` : '',
    write,
    report,
    move,
    moveAll,
    discard,
    discardPart,
    ignore,
    copy,
    attach,
  };
}
