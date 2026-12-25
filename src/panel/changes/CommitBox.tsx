import { RiAiGenerate2Line, RiArrowDownSLine, RiArrowUpSLine, RiCloseLine, RiGitCommitLine, RiLoader4Line } from '@remixicon/react';
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { HeadAnswer, Operation, RepoState } from '../../contract.ts';
import { fileCountLabel, pathsOf, type Actions, type Target } from '../actions.ts';
import { blockedBy, FINISH_LABELS } from '../commands.ts';
import type { Conflicts } from '../conflicts/commands.ts';
import { inConflict } from '../conflicts/labels.ts';
import { ContextMenu, type MenuAt, type MenuItem } from '../ContextMenu.tsx';
import { Checkbox, CopyButton, IconButton, TextButton } from '../kit.tsx';
import { LOST } from '../jobs.ts';
import { Resizer } from '../Resizer.tsx';
import { post, postPaths, toFailure, type Host } from '../service.ts';
import type { PushAction, Sync } from '../sync.ts';
import { generateMessage } from './message.ts';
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
  /** The staged files stand right above it, so their heading serves for both. */
  isBelowStaged: boolean;
}) {
  const { host, repos, shown, isBusy, actions, draft, setDraft, sync, height: storedHeight, onHeight } = props;
  const [amending, setAmend] = useState<Amend>();
  const [isReadingHead, setReadingHead] = useState(false);
  const [isSkippingHooks, setSkippingHooks] = useState(false);
  // The message of a stopped merge or rebase, once it is edited. It belongs to that one stop.
  const [edited, setEdited] = useState<{ id: string; text: string }>();
  const [failures, setFailures] = useState<Failure[]>([]);
  const [isGenerating, setGenerating] = useState(false);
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
  const isAble = !isBusy && !isGenerating;
  const canFinish = isAble && conflicted.length === 0 && operation?.canContinue === true && (operation.message === null || message.trim() !== '');
  const canCommit = operation
    ? canFinish
    : isAble && message.trim() !== '' && (amend ? conflicted.length === 0 : ready.length > 0 || stageable.length > 0);
  const job =
    (actions.job?.kind === 'commit' ? actions.job : undefined) ??
    repos.flatMap(({ state }) => (state.job?.status === 'running' && state.job.kind === 'commit' ? [{ root: state.root, id: state.job.id }] : []))[0];

  let hint = stagedCount === 0 ? 'Nothing staged' : props.isSingle ? `${stagedCount.toLocaleString('en-US')} staged` : `${fileCountLabel(stagedCount)} in ${withStaged.length} ${withStaged.length === 1 ? 'repository' : 'repositories'}`;
  const conflictedNames = conflicted.map(({ name }) => name).join(', ');
  if (operation) {
    hint = first?.state.conflicted.length ? inConflict(first.state.conflicted.length) : 'Nothing in conflict';
  } else if (conflicted.length > 0 && (amend || (ready.length === 0 && stageable.length === 0))) {
    hint = 'Resolve the conflicts before committing.';
  } else if (conflicted.length > 0) {
    hint += `. ${conflictedNames} has conflicts and is left out.`;
  }
  if (open.length > 0) hint += `. ${open.map(({ name }) => name).join(', ')} is stopped part way and is left out.`;

  const title = operation ? FINISH_LABELS[operation.kind] : 'Commit';
  const isIdle =
    !repos.some(({ state }) => state.operation !== null) && !amend && conflicted.length === 0 && failures.length === 0 && job === undefined && !isGenerating;
  if (prevStaged.current === null) prevStaged.current = stagedCount;
  else if (prevStaged.current !== stagedCount) {
    const previous = prevStaged.current;
    prevStaged.current = stagedCount;
    if (previous === 0 && stagedCount > 0) setCollapse('open');
    else if (previous > 0 && stagedCount === 0 && !message.trim()) setCollapse('auto');
  }
  const needsHead = !props.isBelowStaged || operation !== null || conflicted.length > 0 || open.length > 0;
  const isCollapsed = needsHead && (collapse === 'collapsed' || (collapse === 'auto' && !isFormFocused && isIdle && stagedCount === 0 && !message.trim()));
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

  const commitLabel = job ? 'Committing…' : operation ? FINISH_LABELS[operation.kind] : amend ? 'Amend commit' : 'Commit';

  /** One commit in each repository, one after another. A failure does not stop the others. */
  const commitIn = async (targets: Repo[], pushes?: Map<string, PushAction>) => {
    const committed: Repo[] = [];
    const failed: Failure[] = [];
    const fail = (repo: Repo, reason: string, output = '') => {
      const { name } = repo;
      const where = props.isSingle ? '' : ` in ${name}`;
      const lost = props.isSingle ? LOST : `${name}: ${LOST}`;
      failed.push({ repo, name, text: reason === LOST ? lost : `Commit failed${where}: ${reason}`, output });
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
        else if (result.status !== 'cancelled') fail(repo, result.error?.message ?? 'Git did not say why', result.error?.output);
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
    actions.write(FINISH_LABELS[kind].toLowerCase(), async () => {
      const request = { repo: repo.state.root, action: 'continue', id, message: own === null ? undefined : message.trim(), noVerify: isSkippingHooks };
      const { status, error } = await actions.runJob('/operation', 'continue', request);
      if (status === 'done') setSkippingHooks(false);
      if (error) setFailures([{ repo, name: repo.name, text: `Could not ${FINISH_LABELS[kind].toLowerCase()}: ${error.message}`, output: error.output }]);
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
        title: 'Amend a pushed commit?',
        body: 'This commit is already on a remote. After amending it you will need to force push.',
        confirmLabel: 'Amend commit',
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
      title: 'Stage all and commit?',
      body: `Nothing is staged. This stages ${fileCountLabel(count)} and commits.`,
      confirmLabel: 'Stage all and commit',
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
      await host.toast({ kind: 'error', message: `Could not generate a message: ${toFailure(error).message}` });
    }
    setGenerating(false);
  };

  /** Text the user typed is only replaced after they agree. */
  const askToGenerate = () => {
    if (!message.trim()) return void generate();
    actions.ask({
      testId: 'replace-message-dialog',
      title: 'Generate a new message?',
      body: 'The message you typed will be replaced.',
      confirmLabel: 'Replace',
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

  const canAmend = props.isSingle && repos[0]?.state.head.oid != null;
  const committing = ready.length > 0 ? ready : repos.filter(({ state }) => stageable.some(({ root }) => root === state.root));
  // Pushing needs a branch, and waits while an operation is open.
  const canPush = canCommit && !amend && committing.every(({ state }) => state.head.branch !== null && state.operation === null);
  // A step without a message goes on through Git itself, which cannot skip hooks. A conflict cannot be committed yet.
  const canSkipHooks = !operation || (operation.message !== null && conflicted.length === 0);
  const options: MenuItem[] = [
    ...(operation ? [] : [{ id: 'push', testId: 'commit-menu-push-button', label: 'Commit and push', isDisabled: !canPush, onPick: () => run(true) }]),
    ...(canSkipHooks
      ? [{ id: 'skip-hooks', startsGroup: !operation, testId: 'commit-menu-skip-hooks-button', label: 'Skip hooks', isChecked: isSkippingHooks, hint: isSkippingHooks ? '✓' : undefined, isDisabled: isBusy, onPick: () => setSkippingHooks(!isSkippingHooks) }]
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
        label="Resize commit box"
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
        aria-label="Commit"
        onFocus={() => setFormFocused(true)}
        onBlur={(event) => {
          const next = event.relatedTarget;
          if (!(next instanceof Node && event.currentTarget.contains(next))) setFormFocused(false);
        }}
      >
        {needsHead ? (
          <div className="commit-head">
            <h3>{title}</h3>
            <span className="commit-hint muted" data-testid="commit-hint" title={hint}>
              {hint}
            </span>
            <button
              type="button"
              className="commit-collapse-button"
              data-testid="commit-collapse-button"
              aria-label="Collapse commit form"
              aria-expanded={true}
              title="Collapse commit form"
              onClick={() => {
                setFormFocused(false);
                focusAfterCollapse.current = true;
                setCollapse('collapsed');
              }}
            >
              <RiArrowDownSLine aria-hidden="true" />
            </button>
          </div>
        ) : null}
        {failures.length > 0 ? (
          <div className="commit-failure" data-testid="commit-error" role="alert">
            <IconButton testId="commit-error-dismiss-button" label="Dismiss" onClick={() => setFailures([])}>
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
                  <RiAiGenerate2Line className="generate-icon" /> Ask agent to fix
                </TextButton>
              ) : null}
              <CopyButton
                host={host}
                testId="commit-error-copy-button"
                label="Copy output"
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
                label="Amend last commit"
                checked={amend !== undefined}
                disabled={isBusy || isGenerating}
                onChange={(isChecked) => (isChecked ? void startAmend() : setAmend(undefined))}
              />
            ) : null}
            {isSkippingHooks && canSkipHooks ? (
              <button type="button" className="commit-mode" data-testid="commit-skip-hooks-clear-button" aria-label="Hooks skipped. Run hooks again" title="Run hooks again" disabled={isBusy} onClick={() => setSkippingHooks(false)}>
                Hooks skipped
                <RiCloseLine aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <textarea
            ref={field}
            className="oc-sdk oc-sdk-input commit-message"
            data-testid="commit-message"
            aria-label="Commit message"
            placeholder={operation?.message === null ? 'This step needs no message' : 'Commit message'}
            rows={1}
            value={message}
            readOnly={isReadingHead || isGenerating || job !== undefined || operation?.message === null || operation?.isMessageFixed}
            title={operation?.isMessageFixed ? 'Git writes this message when the rest is squashed in' : undefined}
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
              label="Generate commit message"
              disabled={isBusy || isGenerating || withStaged.length === 0 || operation?.message === null || operation?.isMessageFixed}
              onClick={askToGenerate}
            >
              {isGenerating ? <RiLoader4Line className="spin" /> : <RiAiGenerate2Line className="generate-icon" />}
              {/* The longer names of the other button need the room. */}
              {operation || amend ? null : <span className="commit-label">Generate</span>}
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
                Cancel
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
                  aria-label="Commit options"
                  aria-haspopup="menu"
                  aria-expanded={menu !== null}
                  title="Commit options"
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
