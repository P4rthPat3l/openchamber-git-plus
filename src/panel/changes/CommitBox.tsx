import { RiAiGenerate2Line, RiArrowDownSLine, RiArrowUpSLine, RiCloseLine, RiGitCommitLine, RiLoader4Line } from '@remixicon/react';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { BranchesAnswer, HeadAnswer, Job, Operation, RepoState } from '../../contract.ts';
import { fileCountLabel, pathsOf, type Actions, type Target } from '../actions.ts';
import { blockedBy, finishKey } from '../commands.ts';
import type { Conflicts } from '../conflicts/commands.ts';
import { inConflict } from '../conflicts/labels.ts';
import { ContextMenu, type MenuAt, type MenuItem } from '../ContextMenu.tsx';
import { output, signInHelp } from '../details.tsx';
import { t } from '../i18n.ts';
import { Checkbox, CopyButton, IconButton, TextButton } from '../kit.tsx';
import { lostMessage } from '../jobs.ts';
import { Resizer } from '../Resizer.tsx';
import { post, postPaths, toFailure, type Host } from '../service.ts';
import { quote, type PushAction, type Sync } from '../sync.ts';
import type { BranchNotice } from '../Toasts.tsx';
import { branchNameFromMessage, generateMessage } from './message.ts';
import type { Repo } from './rows.ts';

type Failure = { repo: Repo; name: string; text: string; output: string };
type Amend = { oid: string; isPushed: boolean; message: string };

export function CommitBox(props: {
  host: Host;
  repos: Repo[];
  draft: string;
  setDraft: (next: string) => void;
  sync: Sync;
  conflicts: Conflicts;
  /** The changed files the filter lets through, which Stage all and commit stages. */
  shown: Target[];
  /** The open folder is one repository, the only case that can amend. */
  isSingle: boolean;
  isBusy: boolean;
  actions: Actions;
  /** The saved height. Without it the box grows with the message. */
  height: number | null;
  onHeight: (height: number | null) => void;
  /** Another view covers it, where it cannot be measured. */
  isHidden: boolean;
  /** The result toast of Commit on a new branch, owned by App. */
  onNotice: (notice: BranchNotice) => void;
}) {
  const { host, repos, shown, isBusy, actions, draft, setDraft, sync, height: storedHeight, onHeight, onNotice } = props;
  const [amending, setAmend] = useState<Amend>();
  const [isReadingHead, setReadingHead] = useState(false);
  const [isSkippingHooks, setSkippingHooks] = useState(false);
  // The message of a stopped merge or rebase, once it is edited. It belongs to that one stop.
  const [edited, setEdited] = useState<{ id: string; text: string }>();
  const [failures, setFailures] = useState<Failure[]>([]);
  const [isGenerating, setGenerating] = useState(false);
  const [isNewBranchFlow, setNewBranchFlow] = useState(false);
  const [isFormFocused, setFormFocused] = useState(false);
  const [collapse, setCollapse] = useState<'auto' | 'open' | 'collapsed'>('auto');
  const [draggedHeight, setDraggedHeight] = useState<number>();
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [closeMenu] = useState(() => () => setMenu(null));
  const isCancelled = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const prevStaged = useRef<number | null>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const focusAfterCollapse = useRef(false);
  const focusAfterExpand = useRef(false);
  const isOpen = useRef(true);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);
  // With one repository the box finishes what is stopped. With several, each banner does that.
  const [first] = repos;
  const stopped = props.isSingle ? first?.state.operation : null;
  // A rebase that never began has nothing to continue.
  const operation = stopped && stopped.kind !== 'stash' && stopped.kind !== 'am' && !stopped.isUnstarted ? stopped : null;
  const amend = operation ? undefined : amending;
  const message = operation ? (edited?.id === operation.id ? edited.text : (operation.message ?? '')) : (amend?.message ?? draft);
  const setMessage = (next: string) => {
    if (operation) setEdited({ id: operation.id, text: next });
    else if (amend) setAmend({ ...amend, message: next });
    else setDraft(next);
  };

  const isConflicted = (state: RepoState) => state.conflicted.length > 0;
  const conflicted = repos.filter(({ state }) => isConflicted(state));
  // A shared message does not fit what is stopped in one of several repositories.
  const open = props.isSingle ? [] : repos.filter((repo) => !isConflicted(repo.state) && blockedBy(repo));
  const withStaged = repos.filter((repo) => repo.state.staged.length > 0 && !open.includes(repo));
  const ready = withStaged.filter(({ state }) => !isConflicted(state));
  const stagedCount = withStaged.reduce((sum, { state }) => sum + state.staged.length, 0);
  // Amending only needs the message. Otherwise something has to be staged, or be there to stage.
  const stageable = withStaged.length === 0 ? shown.filter((target) => ![...conflicted, ...open].some(({ state }) => state.root === target.root)) : [];
  const isAble = !isBusy && !isGenerating && !isNewBranchFlow;
  const canFinish = isAble && conflicted.length === 0 && operation?.canContinue === true && (operation.message === null || message.trim() !== '');
  const canCommit = operation
    ? canFinish
    : isAble && message.trim() !== '' && (amend ? conflicted.length === 0 : ready.length > 0 || stageable.length > 0);
  const isCommitBoxJob = (kind: Job['kind']) => kind === 'commit' || kind === 'new-branch';
  const job =
    (actions.job && isCommitBoxJob(actions.job.kind) ? actions.job : undefined) ??
    repos.flatMap(({ state }) =>
      state.job?.status === 'running' && isCommitBoxJob(state.job.kind) ? [{ root: state.root, id: state.job.id }] : [],
    )[0];

  let hint = stagedCount === 0 ? t('commit.nothingStaged') : props.isSingle ? t('commit.staged', { count: stagedCount }) : t(withStaged.length === 1 ? 'commit.stagedInRepo' : 'commit.stagedInRepos', { files: fileCountLabel(stagedCount), repos: withStaged.length });
  const conflictedNames = conflicted.map(({ name }) => name).join(', ');
  if (operation) {
    hint = first?.state.conflicted.length ? inConflict(first.state.conflicted.length) : t('commit.nothingInConflict');
  } else if (conflicted.length > 0 && (amend || (ready.length === 0 && stageable.length === 0))) {
    hint = t('commit.resolveConflicts');
  } else if (conflicted.length > 0) {
    hint += `. ${t('commit.leftOutConflicts', { conflicts: conflictedNames })}`;
  }
  if (open.length > 0) hint += `. ${t('commit.leftOutStopped', { names: open.map(({ name }) => name).join(', ') })}`;

  const title = operation ? t(finishKey(operation.kind)) : t('commit.title');
  const isIdle =
    !repos.some(({ state }) => state.operation !== null) && !amend && conflicted.length === 0 && failures.length === 0 && job === undefined && !isGenerating && !isNewBranchFlow;
  if (prevStaged.current === null) prevStaged.current = stagedCount;
  else if (prevStaged.current !== stagedCount) {
    const previous = prevStaged.current;
    prevStaged.current = stagedCount;
    if (previous === 0 && stagedCount > 0) setCollapse('open');
    else if (previous > 0 && stagedCount === 0 && !message.trim()) setCollapse('auto');
  }
  const isCollapsed = collapse === 'collapsed' || (collapse === 'auto' && !isFormFocused && isIdle && stagedCount === 0 && !message.trim());
  const height = draggedHeight ?? storedHeight;

  useLayoutEffect(() => {
    const textarea = field.current;
    if (!textarea) return;
    textarea.style.height = '';
    if (height !== null) return;
    // The border is not part of `scrollHeight`. The style sheet caps the height.
    textarea.style.height = `${textarea.scrollHeight + textarea.offsetHeight - textarea.clientHeight}px`;
  }, [message, height === null, props.isHidden, isCollapsed]);

  useLayoutEffect(() => {
    if (isCollapsed && focusAfterCollapse.current) {
      focusAfterCollapse.current = false;
      expandButton.current?.focus({ preventScroll: true });
    } else if (!isCollapsed && focusAfterExpand.current) {
      focusAfterExpand.current = false;
      field.current?.focus({ preventScroll: true });
    }
  }, [isCollapsed]);

  const commitLabel = job ? t('jobs.commit') : operation ? t(finishKey(operation.kind)) : amend ? t('commit.amend.label') : t('commit.title');

  /** One commit in each repository, one after another. A failure does not stop the others. */
  const commitIn = async (targets: Repo[], pushes?: Map<string, PushAction>) => {
    const committed: Repo[] = [];
    const failed: Failure[] = [];
    const fail = (repo: Repo, reason: string, output = '') => {
      const { name } = repo;
      const lost = props.isSingle ? lostMessage() : `${name}: ${lostMessage()}`;
      failed.push({ repo, name, text: reason === lostMessage() ? lost : t('commit.failed', { where: props.isSingle ? '' : t('operation.inRepo', { name }), reason }), output });
    };
    isCancelled.current = false;
    for (const repo of targets) {
      const { state } = repo;
      if (isCancelled.current) break;
      try {
        const result = await actions.runJob('/commit', 'commit', {
          repo: state.root,
          message: message.trim(),
          amend: amend !== undefined,
          noVerify: isSkippingHooks,
          expectedHead: amend?.oid ?? state.head.oid,
        });
        if (result.isCancelled) isCancelled.current = true;
        if (result.committed) committed.push(repo);
        else if (result.status !== 'cancelled') fail(repo, result.error?.message ?? t('commit.gitDidNotSay'), result.error?.output);
      } catch (error) {
        const failure = toFailure(error);
        fail(repo, failure.message, failure.output);
      }
    }
    setFailures(failed);
    // The draft stays while any repository still needs it.
    if (failed.length === 0 && !isCancelled.current) {
      setSkippingHooks(false);
      if (amend) setAmend(undefined);
      else setDraft('');
    }
    for (const repo of committed) {
      const push = pushes?.get(repo.state.root);
      if (isCancelled.current) break;
      if (push && (await sync.attempt(repo, push)).isCancelled) break;
    }
  };

  /** Settles where each repository pushes before anything is committed. */
  const withDestinations = (targets: Repo[], then: (pushes: Map<string, PushAction>) => void, pushes = new Map<string, PushAction>()) => {
    const repo = targets[pushes.size];
    if (!repo) return then(pushes);
    sync.destination(repo, (push) => withDestinations(targets, then, new Map(pushes).set(repo.state.root, push)));
  };

  /** Commits what is stopped, and lets Git go on from there. It may stop again on the next commit. */
  const finish = (repo: Repo, { id, kind, message: own }: Operation) =>
    actions.write(t(finishKey(kind)), async () => {
      const request = { repo: repo.state.root, action: 'continue', id, message: own === null ? undefined : message.trim(), noVerify: isSkippingHooks };
      const { status, error } = await actions.runJob('/operation', 'continue', request);
      if (status === 'done') setSkippingHooks(false);
      if (error) setFailures([{ repo, name: repo.name, text: t('commit.continueFailed', { action: t(finishKey(kind)), message: error.message }), output: error.output }]);
    });

  const run = (isPushed = false) => {
    if (!canCommit) return;
    setFailures([]);
    if (operation && first) return void finish(first, operation);
    const only = repos[0];
    if (amend && only) {
      const send = () => void actions.write('commit', () => commitIn([only]));
      if (!amend.isPushed) return send();
      return actions.ask({
        testId: 'amend-pushed-dialog',
        title: t('commit.amendPushed.title'),
        body: t('commit.amendPushed.body'),
        confirmLabel: t('commit.amend.label'),
        onConfirm: send,
      });
    }
    const start = (pushes?: Map<string, PushAction>) => commitStaged(committing, pushes);
    if (isPushed) return withDestinations(committing, start);
    start();
  };

  const commitStaged = (targets: Repo[], pushes?: Map<string, PushAction>) => {
    if (ready.length > 0) return void actions.write('commit', () => commitIn(targets, pushes));
    const count = stageable.reduce((sum, { files }) => sum + files.length, 0);
    actions.ask({
      testId: 'stage-commit-dialog',
      title: t('commit.stageCommit.title'),
      body: t('commit.stageCommit.body', { count: fileCountLabel(count) }),
      confirmLabel: t('commit.stageCommit.confirm'),
      onConfirm: () =>
        void actions.write('commit', async () => {
          for (const { root, files } of stageable) await postPaths(host, '/stage', root, pathsOf(files));
          await commitIn(targets, pushes);
        }),
    });
  };

  const generate = async () => {
    setGenerating(true);
    try {
      const text = await generateMessage(host, withStaged);
      // An answer for a folder that is no longer open must not replace the draft kept for it.
      if (field.current) setMessage(text);
    } catch (error) {
      await host.toast({ kind: 'error', message: t('toast.couldNotGenerate', { message: toFailure(error).message }) });
    }
    setGenerating(false);
  };

  /** Text the user typed is only replaced after they agree. */
  const askToGenerate = () => {
    if (!message.trim()) return void generate();
    actions.ask({
      testId: 'replace-message-dialog',
      title: t('commit.replaceMessage.title'),
      body: t('commit.replaceMessage.body'),
      confirmLabel: t('commit.replaceMessage.confirm'),
      onConfirm: () => void generate(),
    });
  };

  /** The draft is kept meanwhile, and comes back when the amend is done or unticked. */
  const startAmend = async () => {
    const root = repos[0]?.state.root;
    if (!root) return;
    // Its message replaces what the box shows, so anything typed until then would vanish from view.
    setReadingHead(true);
    try {
      const head = await post<HeadAnswer>(host, '/head', { repo: root });
      if (head) setAmend(head);
    } catch (error) {
      await actions.report('read the last commit', toFailure(error));
    }
    setReadingHead(false);
  };

  const askReturnFailure = (job: Job, info: { repo: Repo; base: string; remote: string; branch: string }) => {
    const result = job.newBranch;
    const branch = job.branch ?? info.branch;
    const base = result?.base ?? info.base;
    const remote = result?.remote ?? info.remote;
    const url = result?.pullRequestUrl;
    actions.ask({
      testId: 'new-branch-return-error-dialog',
      title: t('commit.newBranch.returnFailedTitle', { base }),
      body: t('commit.newBranch.returnFailedBody', { branch, remote }),
      details: output(result?.returnOutput ?? job.error?.output ?? ''),
      confirmLabel: t('common.close'),
      hideCancel: true,
      onConfirm: () => {},
      ...(url
        ? {
            other: {
              label: t('commit.newBranch.openPr'),
              onPick: () =>
                void host.openUrl(url).catch((error) => actions.report('open the pull request', toFailure(error))),
            },
          }
        : {}),
    });
  };

  const askPushFailure = (job: Job, info: { repo: Repo; base: string; remote: string; branch: string }) => {
    const result = job.newBranch;
    const error: NonNullable<Job['error']> = job.error ?? { code: 'GIT_FAILED', message: t('commit.gitDidNotSay'), output: '' };
    const branch = job.branch ?? info.branch;
    const base = result?.base ?? info.base;
    const remote = result?.remote ?? info.remote;
    const isReturned = result?.isReturned ?? true;
    const command = `git -C ${quote(info.repo.state.root)} push -u ${remote} ${branch}`;
    actions.ask({
      testId: 'new-branch-push-error-dialog',
      title: t('commit.newBranch.pushFailedTitle', { branch }),
      body: t(isReturned ? 'commit.newBranch.pushFailedBack' : 'commit.newBranch.pushFailedStayed', { branch, remote, base }),
      details: (
        <>
          {error.code === 'AUTH' ? signInHelp(command, error.output) : output(error.output)}
          {result?.isReturned === false && result.returnOutput ? output(result.returnOutput) : null}
        </>
      ),
      confirmLabel: error.code === 'AUTH' ? t('sync.copyCommand') : t('commit.copyOutput'),
      // The host refuses more than 32,000 characters.
      onConfirm: () => void actions.copy(error.code === 'AUTH' ? command : `${error.message}\n${error.output}`.slice(-32_000)),
    });
  };

  const handleNewBranchJob = (job: Job, info: { repo: Repo; base: string; remote: string; branch: string }) => {
    const result = job.newBranch;
    const branch = job.branch ?? info.branch;
    const base = result?.base ?? info.base;
    const remote = result?.remote ?? info.remote;
    const committed = job.committed;
    if (committed) setDraft('');
    if (!isOpen.current) return;
    if (committed) setSkippingHooks(false);
    const cancelled = job.isCancelled === true;
    if (cancelled && !committed) {
      void host.toast({ kind: 'info', message: t('commit.newBranch.cancelledNoCommit') });
      return;
    }
    if (result?.isPushed && result.isReturned === false) {
      askReturnFailure(job, info);
      return;
    }
    if (result?.isPushed && result.isReturned) {
      onNotice({
        key: 'commit.newBranch.success',
        params: { branch, remote, base },
        ...(result.pullRequestUrl ? { url: result.pullRequestUrl } : {}),
      });
      return;
    }
    if (cancelled) {
      const stayed = result?.isReturned === false;
      const key = result?.isPushInterrupted
        ? stayed
          ? 'commit.newBranch.cancelledPushStayed'
          : 'commit.newBranch.cancelledPush'
        : stayed
          ? 'commit.newBranch.cancelledCommitStayed'
          : 'commit.newBranch.cancelledCommit';
      onNotice({ key, params: { branch, remote, base } });
      return;
    }
    if (!committed) {
      setFailures([
        {
          repo: info.repo,
          name: info.repo.name,
          text: t('commit.failed', { where: '', reason: job.error?.message ?? t('commit.gitDidNotSay') }),
          output: job.error?.output ?? '',
        },
      ]);
      return;
    }
    if (result?.isPushed === false || result === undefined) {
      askPushFailure(job, info);
      return;
    }
    askReturnFailure(job, info);
  };

  const startNewBranch = async (repo: Repo, remote: string) => {
    const root = repo.state.root;
    const base = repo.state.head.branch;
    const head = repo.state.head.oid;
    if (!base || !head) return;
    setNewBranchFlow(true);
    setFailures([]);
    try {
      let text = message.trim();
      if (!text) {
        setGenerating(true);
        try {
          const generated = (await generateMessage(host, [repo])).trim();
          if (!isOpen.current) return;
          if (!generated) {
            await host.toast({ kind: 'error', message: t('commit.newBranch.emptyMessage') });
            return;
          }
          text = generated;
          setMessage(generated);
        } catch (error) {
          if (!isOpen.current) return;
          await host.toast({ kind: 'error', message: t('toast.couldNotGenerate', { message: toFailure(error).message }) });
          return;
        } finally {
          if (isOpen.current) setGenerating(false);
        }
      }
      if (!isOpen.current) return;
      const branch = branchNameFromMessage(text);
      let branches: BranchesAnswer;
      try {
        branches = await post<BranchesAnswer>(host, '/branches', { repo: root });
      } catch (error) {
        if (!isOpen.current) return;
        await actions.report('read the branches', toFailure(error));
        return;
      }
      if (!isOpen.current) return;
      if (branches.local.some((entry) => entry.name === branch)) {
        await host.toast({ kind: 'error', message: t('commit.newBranch.exists', { branch }) });
        return;
      }
      const noVerify = isSkippingHooks;
      await actions.write(t('commit.newBranch.action'), async () => {
        const job = await actions.runJob('/new-branch', 'new-branch', {
          repo: root,
          base,
          expectedHead: head,
          branch,
          remote,
          message: text.trim(),
          noVerify,
        });
        handleNewBranchJob(job, { repo, base, remote, branch });
      });
    } finally {
      if (isOpen.current) setNewBranchFlow(false);
    }
  };

  const chooseNewBranchRemote = (repo: Repo, then: (remote: string) => void) => {
    const { upstream, remotes } = repo.state;
    if (upstream) return then(upstream.remote);
    const [first, second] = remotes;
    if (first === undefined) return sync.addRemote(repo, then);
    if (second === undefined) return then(first);
    const preferred = remotes.includes('origin') ? 'origin' : first;
    actions.ask({
      testId: 'new-branch-remote-dialog',
      title: t('commit.newBranch.remoteTitle'),
      body: t('commit.newBranch.remoteBody'),
      fields: [{ id: 'remote', label: t('common.remote'), value: preferred, options: remotes }],
      confirmLabel: t('commit.newBranch.remoteConfirm'),
      onConfirm: ({ remote = preferred }) => then(remote),
    });
  };

  const openNewBranch = () => {
    if (!props.isSingle) return;
    const repo = repos[0];
    if (!repo || !isAble || operation || amend || conflicted.length > 0 || withStaged.length === 0) return;
    if (!repo.state.head.branch || !repo.state.head.oid) return;
    chooseNewBranchRemote(repo, (remote) => void startNewBranch(repo, remote));
  };

  const canAmend = props.isSingle && repos[0]?.state.head.oid != null;
  const committing = ready.length > 0 ? ready : repos.filter(({ state }) => stageable.some(({ root }) => root === state.root));
  // Pushing needs a branch, and waits while an operation is open.
  const canPush = canCommit && !amend && committing.every(({ state }) => state.head.branch !== null && state.operation === null);
  // A step without a message goes on through Git itself, which cannot skip hooks. A conflict cannot be committed yet.
  const canSkipHooks = !operation || (operation.message !== null && conflicted.length === 0);
  let newBranchHint: string | undefined;
  if (props.isSingle) {
    if (!isAble || job !== undefined) newBranchHint = t('commit.newBranch.hintBusy');
    else if (first?.state.head.branch === null) newBranchHint = t('commit.newBranch.hintBranch');
    else if (first?.state.head.oid === null || first === undefined) newBranchHint = t('commit.newBranch.hintFirstCommit');
    else if (conflicted.length > 0) newBranchHint = t('commit.resolveConflicts');
    else if (withStaged.length === 0) newBranchHint = t('commit.nothingStaged');
    else if (amend) newBranchHint = t('commit.newBranch.hintAmend');
  }
  const options: MenuItem[] = operation
    ? []
    : [
        { id: 'push', testId: 'commit-menu-push-button', label: t('commit.commitAndPush'), isDisabled: !canPush, onPick: () => run(true) },
        ...(props.isSingle
          ? [
              {
                id: 'new-branch',
                testId: 'commit-menu-new-branch-button',
                label: t('commit.newBranch'),
                hint: newBranchHint,
                isDisabled: newBranchHint !== undefined,
                onPick: () => openNewBranch(),
              },
            ]
          : []),
      ];
  const sized: CSSProperties & { '--commit-height'?: string } = height === null ? {} : { '--commit-height': `${height}px` };

  if (isCollapsed) {
    return (
      <button
        ref={expandButton}
        type="button"
        className="commit-collapsed"
        data-testid="commit-expand-button"
        aria-expanded={false}
        title={hint}
        onClick={() => {
          focusAfterExpand.current = true;
          setCollapse('open');
        }}
      >
        <span className="commit-collapsed-title">{title}</span>
        <span className="commit-collapsed-hint muted">{hint}</span>
        <RiArrowUpSLine className="commit-collapsed-icon" aria-hidden="true" />
      </button>
    );
  }

  return (
    <>
      <Resizer
        testId="commit-resizer"
        label={t('resizer.commit')}
        axis="y"
        onDrag={setDraggedHeight}
        onResize={(next) => {
          setDraggedHeight(undefined);
          onHeight(next);
        }}
      />
      <section
        className={height === null ? 'commit' : 'commit commit-sized'}
        style={sized}
        data-testid="commit-box"
        aria-label={t('commit.formAria')}
        onFocus={() => setFormFocused(true)}
        onBlur={(event) => {
          const next = event.relatedTarget;
          if (!(next instanceof Node && event.currentTarget.contains(next))) setFormFocused(false);
        }}
      >
        <div className="commit-head">
          <h3>{title}</h3>
          <span className="commit-hint muted" data-testid="commit-hint" title={hint}>
            {hint}
          </span>
          <button
            type="button"
            className="commit-collapse-button"
            data-testid="commit-collapse-button"
            aria-label={t('commit.collapse')}
            aria-expanded={true}
            title={t('commit.collapse')}
            onClick={() => {
              setFormFocused(false);
              focusAfterCollapse.current = true;
              setCollapse('collapsed');
            }}
          >
            <RiArrowDownSLine aria-hidden="true" />
          </button>
        </div>
        {failures.length > 0 ? (
          <div className="commit-failure" data-testid="commit-error" role="alert">
            <IconButton testId="commit-error-dismiss-button" label={t('common.dismiss')} onClick={() => setFailures([])}>
              <RiCloseLine />
            </IconButton>
            {failures.map(({ name, text, output }) => (
              <div key={name}>
                <p>{text}</p>
                {output ? <pre className="detail">{output}</pre> : null}
              </div>
            ))}
            <div className="commit-failure-actions">
              {failures[0]?.output ? (
                <TextButton testId="commit-error-ask-button" onClick={() => failures[0] && props.conflicts.askToFix(failures[0].repo, failures[0].output)}>
                  <RiAiGenerate2Line className="generate-icon" /> {t('commit.askAgentFix')}
                </TextButton>
              ) : null}
              <CopyButton
                host={host}
                testId="commit-error-copy-button"
                label={t('commit.copyOutput')}
                // The host refuses more than 32,000 characters.
                text={failures.map(({ text, output }) => `${text}\n${output}`).join('\n').slice(-32_000)}
              />
            </div>
          </div>
        ) : null}
        <div className="commit-form">
          <div className="commit-options">
            {canAmend && !operation ? (
              <Checkbox
                testId="commit-amend-checkbox"
                label={t('commit.amend')}
                checked={amend !== undefined}
                disabled={isBusy || isGenerating || isNewBranchFlow}
                onChange={(isChecked) => (isChecked ? void startAmend() : setAmend(undefined))}
              />
            ) : null}
            {canSkipHooks ? (
              <Checkbox testId="commit-skip-hooks-checkbox" label={t('commit.skipHooks')} checked={isSkippingHooks} disabled={isBusy || isNewBranchFlow} onChange={setSkippingHooks} />
            ) : null}
          </div>
          <textarea
            ref={field}
            className="oc-sdk oc-sdk-input commit-message"
            data-testid="commit-message"
            aria-label={t('commit.message')}
            placeholder={operation?.message === null ? t('commit.message.fixedPlaceholder') : t('commit.message.placeholder')}
            rows={1}
            value={message}
            readOnly={isReadingHead || isGenerating || isNewBranchFlow || job !== undefined || operation?.message === null || operation?.isMessageFixed}
            title={operation?.isMessageFixed ? t('commit.message.fixedTitle') : undefined}
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
              event.preventDefault();
              run();
            }}
          />
          <div className="commit-actions">
            <TextButton
              testId="commit-generate-button"
              label={t('commit.generateLabel')}
              disabled={isBusy || isGenerating || isNewBranchFlow || withStaged.length === 0 || operation?.message === null || operation?.isMessageFixed}
              onClick={askToGenerate}
            >
              {isGenerating ? <RiLoader4Line className="spin" /> : <RiAiGenerate2Line className="generate-icon" />}
              {/* The longer names of the other button need the room. */}
              {operation || amend ? null : <span className="commit-label">{t('commit.generate')}</span>}
            </TextButton>
            <span className="commit-space" />
            {job ? (
              <TextButton
                testId="commit-cancel-button"
                onClick={() => {
                  isCancelled.current = true;
                  post(host, '/job/cancel', { repo: job.root, id: job.id }).catch((error) => actions.report('cancel', toFailure(error)));
                }}
              >
                {t('commit.cancel')}
              </TextButton>
            ) : null}
            <span className="commit-split">
              <TextButton testId="commit-button" isPrimary label={commitLabel} disabled={!canCommit} onClick={() => run()}>
                {job ? <RiLoader4Line className="spin" /> : <RiGitCommitLine />}
                <span className="commit-label">{commitLabel}</span>
              </TextButton>
              {options.length > 0 ? (
                <button
                  type="button"
                  className="oc-sdk oc-sdk-btn commit-more"
                  data-variant="default"
                  data-size="sm"
                  data-testid="commit-menu"
                  aria-label={t('commit.options')}
                  aria-haspopup="menu"
                  aria-expanded={menu !== null}
                  title={t('commit.options')}
                  onClick={({ currentTarget }) => {
                    const box = currentTarget.getBoundingClientRect();
                    setMenu({ x: box.right - 180, y: box.top - 4, isAbove: true, origin: currentTarget, items: options });
                  }}
                >
                  <RiArrowDownSLine aria-hidden="true" />
                </button>
              ) : null}
            </span>
          </div>
        </div>
      </section>
      {menu ? <ContextMenu at={menu} onClose={closeMenu} /> : null}
    </>
  );
}
