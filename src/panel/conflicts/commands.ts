import { HostRequestError } from '@openchamber/sdk';
import type { Branch, ConflictPart, IntegratePreview, IntegrateRequest, Operation, ResolveRequest, SessionAnswer } from '../../contract.ts';
import type { Actions } from '../actions.ts';
import type { Repo } from '../changes/rows.ts';
import { output } from '../details.tsx';
import { post, toFailure, type Host } from '../service.ts';

export type Conflicts = ReturnType<typeof conflictCommands>;
/** What settles a whole file. */
export type SideChoice = Exclude<ResolveRequest['choice'], 'merged'>;

// The service and the host both take this much.
const MAX_PROMPT = 16_000;
const HERE = 'Current chat';
const NEW = 'New session';

const commits = (count: number) => `${count.toLocaleString('en-US')} ${count === 1 ? 'commit' : 'commits'}`;

const VERBS: Record<Operation['kind'], (operation: Operation) => string> = {
  merge: ({ current, incoming }) => `Merging ${incoming} into ${current}`,
  rebase: ({ branch, current, isCleanup }) => (isCleanup ? `Editing commits of ${branch}` : `Rebasing ${branch ?? 'a detached HEAD'} onto ${current}`),
  am: () => 'Applying a patch series',
  'cherry-pick': ({ current, incoming }) => `Cherry-picking ${incoming} onto ${current}`,
  revert: ({ current, stopped }) => `Reverting ${stopped?.oid.slice(0, 7) ?? 'commits'} on ${current}`,
  stash: ({ current }) => `Applying a stash on ${current}`,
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
    if (missing === 0) return void host.toast({ kind: 'info', message: `${head.branch} already has every commit of ${full}.` });

    const start = (options: { noFf?: boolean; autostash?: boolean }) =>
      void actions.write(action, async () => {
        const request = { repo: root, branch: head.branch, expectedHead: head.oid, name, remote, oid, action, ...options };
        const job = await actions.runJob('/integrate', action, request);
        if (job.status !== 'failed' || !job.error) return;
        actions.ask({
          testId: 'integrate-error-dialog',
          title: `Could not ${action} ${full}`,
          body: job.error.message,
          details: output(job.error.output),
          confirmLabel: 'Close',
          onConfirm: () => {},
        });
      });

    if (action === 'merge') {
      return actions.ask({
        testId: 'merge-dialog',
        title: `Merge ${full} into ${head.branch}`,
        body: `${commits(moved)} will be merged. Git fast-forwards when it can.${actions.warning}`,
        fields: [{ id: 'no-ff', label: 'Always create a merge commit', value: '', isToggle: true }],
        confirmLabel: 'Merge',
        onConfirm: (values) => start({ noFf: values['no-ff'] === 'true' }),
      });
    }
    let body = `${commits(moved)} ${moved === 1 ? 'is' : 'are'} replayed.`;
    if (pushed > 0) body += ` ${pushed.toLocaleString('en-US')} ${pushed === 1 ? 'commit is' : 'commits are'} already pushed, so you will need to force push afterwards.`;
    if (merges > 0) body += ' Merge commits are left out.';
    const isDirty = staged.length > 0 || unstaged.some(({ status }) => status !== '?');
    actions.ask({
      testId: 'rebase-dialog',
      title: `Rebase ${head.branch} onto ${full}`,
      body: `${body}${actions.warning}`,
      fields: isDirty ? [{ id: 'autostash', label: 'Stash uncommitted changes and restore after', value: 'true', isToggle: true }] : [],
      confirmLabel: 'Rebase',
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
        title: `Overwrite your edits to ${name}?`,
        body: `The file was edited after the conflict. Taking a side rebuilds or deletes it, and those edits are lost.${actions.warning}`,
        confirmLabel: 'Overwrite',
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
  const askAgent = (repo: Repo, title: string, body: string, text: string) =>
    actions.ask({
      testId: 'ask-agent-dialog',
      title,
      body,
      fields: [{ id: 'session', label: 'Send to', value: HERE, options: [HERE, NEW] }],
      confirmLabel: 'Send',
      onConfirm: ({ session }) => {
        void (async () => {
          try {
            if (session === NEW) {
              const { sessionId } = await post<SessionAnswer>(host, '/session', { repo: repo.state.root, prompt: text });
              await host.openSession(sessionId);
            } else {
              await host.prompt({ text, send: true });
            }
          } catch (error) {
            const code = error instanceof HostRequestError ? error.code : undefined;
            let reason = toFailure(error).message;
            if (code === 'NO_SESSION') reason = 'no chat is open. Choose New session instead.';
            if (code === 'SESSION_BUSY') reason = 'the chat is busy. Wait for it, or choose New session.';
            await host.toast({ kind: 'error', message: `Could not ask the agent: ${reason}` });
          }
        })();
      },
    });

  const askToResolve = (repo: Repo) => {
    const { operation } = repo.state;
    if (!operation) return;
    const body = 'Sends the names of the conflicted files and of both sides. What the agent changes stays unresolved until you mark it.';
    askAgent(repo, 'Ask agent to resolve', body, conflictPrompt(repo, operation));
  };

  /** A hook says at the end of its output what is wrong. */
  const askToFix = (repo: Repo, failure: string) => {
    const start = `Git could not commit in the repository ${repo.state.root}. Fix what this output reports. Do not commit, I will do that.\n\n`;
    askAgent(repo, 'Ask agent to fix', 'Sends the end of the output of the failed commit.', `${start}${failure.slice(start.length - MAX_PROMPT)}`);
  };

  return { integrate, resolve, apply, askToResolve, askToFix };
}
