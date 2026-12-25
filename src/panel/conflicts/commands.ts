import { HostRequestError } from '@openchamber/sdk';
import type { Branch, ConflictPart, IntegratePreview, IntegrateRequest, Operation, ResolveRequest, SessionAnswer } from '../../contract.ts';
import type { Actions } from '../actions.ts';
import type { Repo } from '../changes/rows.ts';
import { output } from '../details.tsx';
import { t } from '../i18n.ts';
import { post, toFailure, type Host } from '../service.ts';

export type Conflicts = ReturnType<typeof conflictCommands>;
/** What settles a whole file. */
export type SideChoice = Exclude<ResolveRequest['choice'], 'merged'>;

// The service and the host both take this much.
const MAX_PROMPT = 16_000;
const commits = (count: number) => t('count.commit', { count });

const VERBS: Record<Operation['kind'], (operation: Operation) => string> = {
  merge: ({ current, incoming }) => t('conflicts.title.merge', { incoming, current }),
  rebase: ({ branch, current, isCleanup }) => (isCleanup ? t('conflicts.title.cleanup', { branch }) : branch ? t('conflicts.title.rebase', { branch, current }) : t('conflicts.title.rebaseDetached', { current })),
  am: () => t('conflicts.title.am'),
  'cherry-pick': ({ current, incoming }) => t('conflicts.title.cherryPick', { incoming, current }),
  revert: ({ current, stopped }) => t('conflicts.title.revert', { oid: stopped?.oid.slice(0, 7) ?? t('count.commit', { count: 2 }), current }),
  stash: ({ current }) => t('conflicts.title.stash', { current }),
};

/** What the operation does, in a form that names both sides. */
export const operationTitle = (operation: Operation) => VERBS[operation.kind](operation);

function conflictPrompt({ state }: Repo, operation: Operation): string {
  const { root, conflicted } = state;
  const { current, incoming, stopped } = operation;
  const start = [
    `${operationTitle(operation)} stopped on conflicts in the repository ${root}.`,
    `In each conflict the current side is ${current} and the incoming side is ${incoming}${stopped ? ` (${stopped.subject.slice(0, 200)})` : ''}.`,
    '',
    'Resolve these files so that the intent of both sides is kept, and remove every conflict marker:',
  ];
  const end = ['', 'Do not stage, commit, continue or abort anything. I will review the files first.'];
  let left = MAX_PROMPT - [...start, ...end].join('\n').length - 100;
  const files = conflicted.map(({ path }) => `- ${path}`).filter((line) => (left -= line.length + 1) > 0);
  const missing = conflicted.length - files.length;
  return [...start, ...files, ...(missing > 0 ? [`and ${missing} more, which git status lists`] : []), ...end].join('\n');
}

/** Starting a merge or rebase, taking a side of a conflict, and asking the agent. */
export function conflictCommands({ host, actions }: { host: Host; actions: Actions }) {
  /** Merges the branch into the current one, or rebases the current one onto it. It says what that does first. */
  const integrate = async (repo: Repo, { name, remote }: Branch, action: IntegrateRequest['action']) => {
    const { root, head, staged, unstaged } = repo.state;
    const full = remote ? `${remote}/${name}` : name;
    let preview: IntegratePreview;
    try {
      preview = await post<IntegratePreview>(host, '/branch/preview', { repo: root, action, name, remote });
    } catch (error) {
      return void actions.report(`compare with ${full}`, toFailure(error));
    }
    const { oid, missing, commits: moved, pushed, merges } = preview;
    if (missing === 0) return void host.toast({ kind: 'info', message: t('conflicts.alreadyHas', { branch: head.branch, full }) });

    const start = (options: { noFf?: boolean; autostash?: boolean }) =>
      void actions.write(action, async () => {
        const request = { repo: root, branch: head.branch, expectedHead: head.oid, name, remote, oid, action, ...options };
        const job = await actions.runJob('/integrate', action, request);
        if (job.status !== 'failed' || !job.error) return;
        actions.ask({
          testId: 'integrate-error-dialog',
          title: t('conflicts.integrateError', { action: t(action === 'merge' ? 'operation.merge' : 'operation.rebase'), full }),
          body: job.error.message,
          details: output(job.error.output),
          confirmLabel: t('common.close'),
          onConfirm: () => {},
        });
      });

    if (action === 'merge') {
      return actions.ask({
        testId: 'merge-dialog',
        title: t('conflicts.merge.title', { full, branch: head.branch }),
        body: t('conflicts.merge.body', { commits: commits(moved), warning: actions.warning }),
        fields: [{ id: 'no-ff', label: t('conflicts.merge.noFf'), value: '', isToggle: true }],
        confirmLabel: t('operation.merge'),
        onConfirm: (values) => start({ noFf: values['no-ff'] === 'true' }),
      });
    }
    let body = t(moved === 1 ? 'conflicts.rebase.replayedOne' : 'conflicts.rebase.replayedMany', { commits: commits(moved) });
    if (pushed > 0) body += ` ${t(pushed === 1 ? 'conflicts.rebase.pushedOne' : 'conflicts.rebase.pushedMany', { count: pushed })}`;
    if (merges > 0) body += ` ${t('conflicts.rebase.mergeLeftOut')}`;
    const isDirty = staged.length > 0 || unstaged.some(({ status }) => status !== '?');
    actions.ask({
      testId: 'rebase-dialog',
      title: t('conflicts.rebase.title', { branch: head.branch, full }),
      body: `${body}${actions.warning}`,
      fields: isDirty ? [{ id: 'autostash', label: t('conflicts.rebase.autostash'), value: 'true', isToggle: true }] : [],
      confirmLabel: t('operation.rebase'),
      onConfirm: ({ autostash }) => start({ autostash: autostash === 'true' }),
    });
  };

  /** `version` names the file as it was shown, where it was. */
  const resolve = (repo: Repo, path: string, choice: SideChoice, version?: string) => {
    const name = path.slice(path.lastIndexOf('/') + 1);
    const entry = repo.state.conflicted.find((conflicted) => conflicted.path === path);
    const send = async (overwrites?: string) => {
      const failed = await actions.write(`resolve ${path}`, () => post(host, '/resolve', { repo: repo.state.root, id: repo.state.operation?.id, path, choice, overwrites, version }), ['NEEDS_CONFIRM']);
      if (failed?.code !== 'NEEDS_CONFIRM') return;
      actions.ask({
        testId: 'overwrite-edits-dialog',
        title: t('conflicts.overwrite.title', { name }),
        body: t('conflicts.overwrite.body', { warning: actions.warning }),
        confirmLabel: t('conflicts.overwrite.confirm'),
        isDestructive: true,
        onConfirm: () => void send(entry?.fingerprint),
      });
    };
    void send();
  };

  /** Writes a result for each conflict. It says whether that was done, as a changed file refuses. */
  const apply = async (repo: Repo, path: string, version: string, parts: ConflictPart[]) => {
    const request: ResolveRequest = { repo: repo.state.root, id: repo.state.operation?.id ?? '', path, choice: 'merged', version, parts };
    let isDone = false;
    await actions.write(`resolve ${path}`, async () => {
      await post(host, '/resolve', request);
      isDone = true;
    });
    return isDone;
  };

  /** Sends the text to the open chat or to a new one. */
  const askAgent = (repo: Repo, title: string, body: string, text: string) => {
    const here = t('conflicts.here');
    const next = t('conflicts.newSession');
    return actions.ask({
      testId: 'ask-agent-dialog',
      title,
      body,
      fields: [{ id: 'session', label: t('common.to'), value: here, options: [here, next] }],
      confirmLabel: t('conflicts.send'),
      onConfirm: ({ session }) => {
        void (async () => {
          try {
            if (session === next) {
              const { sessionId } = await post<SessionAnswer>(host, '/session', { repo: repo.state.root, prompt: text });
              await host.openSession(sessionId);
            } else {
              await host.prompt({ text, send: true });
            }
          } catch (error) {
            const code = error instanceof HostRequestError ? error.code : undefined;
            let reason = toFailure(error).message;
            if (code === 'NO_SESSION') reason = t('toast.noChat');
            if (code === 'SESSION_BUSY') reason = t('toast.chatBusy');
            await host.toast({ kind: 'error', message: t('toast.couldNotAskAgent', { reason }) });
          }
        })();
      },
    });
  };

  const askToResolve = (repo: Repo) => {
    const { operation } = repo.state;
    if (!operation) return;
    const body = t('conflicts.askResolve.body');
    askAgent(repo, t('conflicts.askResolve.title'), body, conflictPrompt(repo, operation));
  };

  /** A hook says at the end of its output what is wrong. */
  const askToFix = (repo: Repo, failure: string) => {
    const start = `Git could not commit in the repository ${repo.state.root}. Fix what this output reports. Do not commit, I will do that.\n\n`;
    askAgent(repo, t('conflicts.askFix.title'), t('conflicts.askFix.body'), `${start}${failure.slice(start.length - MAX_PROMPT)}`);
  };

  return { integrate, resolve, apply, askToResolve, askToFix };
}
