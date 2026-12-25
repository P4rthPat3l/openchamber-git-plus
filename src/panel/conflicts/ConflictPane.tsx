import { RiAiGenerate2Line, RiAlertLine, RiArrowLeftLine, RiFileLine, RiFolderLine, RiTextWrap } from '@remixicon/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ConflictAnswer, ConflictedEntry, ConflictPart, Operation } from '../../contract.ts';
import { PathLabel, StatusLetter } from '../changes/labels.tsx';
import type { Repo } from '../changes/rows.ts';
import type { ChangeNav } from '../diff/DiffView.tsx';
import { FileIcon } from '../icons/FileIcon.tsx';
import { Banner, Button, Empty, IconButton, Menu, Spinner, TextButton, useMatches } from '../kit.tsx';
import { fileSize } from '../paths.ts';
import { isConflictEnd } from '../../markers.ts';
import { isTooLong, post, toFailure, type Host } from '../service.ts';
import { choiceKey, type Choice, type ChoiceStore, type Saved } from './choices.ts';
import type { Conflicts, SideChoice } from './commands.ts';
import { ConflictView } from './ConflictView.tsx';
import { conflictCount } from './labels.ts';

type Props = {
  host: Host;
  repo: Repo;
  repoName?: string;
  operation: Operation;
  entry: ConflictedEntry;
  isBusy: boolean;
  conflicts: Conflicts;
  choiceStore: ChoiceStore;
  isWrapped: boolean;
  onWrap: (isWrapped: boolean) => void;
  /** Set where the pane covers the list. */
  onBack?: () => void;
};

// A low dock has no height for a row of its own above the text.
const LOW = '(max-height: 300px)';

/** One file in conflict: its text with a result for each conflict, or the choice the whole file needs. */
export function ConflictPane({ host, repo, repoName, operation, entry, isBusy, conflicts, choiceStore, isWrapped, onWrap, onBack }: Props) {
  const { root, conflicted } = repo.state;
  const { path, markers, fingerprint } = entry;
  const { current, incoming } = operation;
  const [answer, setAnswer] = useState<ConflictAnswer>();
  const [failure, setFailure] = useState<string>();
  const [retries, setRetries] = useState(0);
  const [change, setChange] = useState(0);
  const [navSlot, setNavSlot] = useState<HTMLElement | null>(null);
  const top = useRef<ChangeNav['top']['current']>(null);
  const focusFirst = useRef(false);
  const isLow = useMatches(LOW);
  const key = choiceKey(root, operation.id, path);
  const [saved, setSaved] = useState(() => choiceStore.get(key));
  const keep = (next: Saved | undefined) => {
    if (next) choiceStore.set(key, next);
    else choiceStore.delete(key);
    setSaved(next);
  };

  // The file is read again whenever it changes on disk, such as when the agent edits it.
  useEffect(() => {
    let isCurrent = true;
    post<ConflictAnswer>(host, '/conflict', { repo: root, path }).then(
      (next) => {
        if (!isCurrent) return;
        setAnswer(next);
        setFailure(undefined);
      },
      (error) => isCurrent && setFailure(toFailure(error).message),
    );
    return () => {
      isCurrent = false;
    };
  }, [host, root, path, fingerprint, retries]);

  const name = path.slice(path.lastIndexOf('/') + 1);
  const settle = (choice: SideChoice) => conflicts.resolve(repo, path, choice, (saved?.answer ?? (answer?.kind === 'text' ? answer : undefined))?.version);
  /** The buttons for a file that cannot be shown. `deletes` is the side that has no file. */
  const sides = (currentLabel: string, incomingLabel: string, deletes?: 'current' | 'incoming') =>
    ([['current', currentLabel], ['incoming', incomingLabel]] as const).map(([side, label]) => (
      <Button
        key={side}
        testId={`conflict-${side}-button`}
        label={label}
        variant={deletes === side ? 'destructive' : 'outline'}
        size="sm"
        disabled={isBusy}
        onClick={() => settle(side)}
      />
    ));
  const textSides = (isAddedTwice: boolean) => (isAddedTwice ? sides('Use current', 'Use incoming') : sides('Accept all current', 'Accept all incoming'));
  // Once something is chosen, the file the choice was made in stays in view, whatever happens to the one on disk.
  const text = saved?.answer ?? (answer?.kind === 'text' ? answer : undefined);
  const isStale = saved !== undefined && answer !== undefined && (answer.kind !== 'text' || answer.version !== saved.answer.version);
  const total = text?.conflicts?.length ?? 0;
  const choices = Array.from({ length: total }, (_, index) => saved?.choices[index]);
  // What Cancel would bring back stays here.
  const parts = choices.flatMap((choice): ConflictPart[] => (choice ? [typeof choice === 'string' ? choice : { text: choice.text }] : []));
  const left = total - parts.length;
  const drafts = Array.from({ length: total }, (_, index) => saved?.drafts[index]);
  const choose = (index: number, choice: Choice | undefined, draft?: string) => {
    const next = choices.with(index, choice);
    keep(text && next.some(Boolean) ? { answer: text, choices: next, drafts: drafts.with(index, draft) } : undefined);
  };
  /** Starts over from the file on disk, at its first conflict. */
  const reload = () => {
    focusFirst.current = true;
    top.current = null;
    setChange(0);
    keep(undefined);
    // A file without conflicts to choose from has its buttons already in place.
    if (answer?.kind === 'text' && !answer.conflicts?.length) document.querySelector<HTMLElement>('[data-testid="conflict-current-button"] button')?.focus();
  };
  const apply = async () => {
    if (text && (await conflicts.apply(repo, path, text.version, parts))) keep(undefined);
  };

  /** Why Save and stage cannot be used yet. */
  let reason: string | undefined;
  if (isStale) reason = 'Reload the file to continue.';
  else if (left > 0) reason = `Choose ${left.toLocaleString('en-US')} more ${left === 1 ? 'result' : 'results'}.`;
  else if (parts.some((part) => typeof part !== 'string' && part.text.split('\n').some(isConflictEnd))) reason = 'Remove the conflict marker line from the typed text.';
  else if (isTooLong({ repo: root, id: operation.id, path, version: text?.version, parts })) {
    reason = 'The typed text is too long to send. Edit the file instead.';
  }

  let body: ReactNode;
  if (text && (saved || !failure)) {
    const nav = { slot: navSlot, change, onChange: setChange, top };
    body = (
      <>
        {isStale ? (
          <div className="diff-note diff-refused" data-testid="conflict-stale">
            <span>This file changed on disk. Your choices are for what it held before.</span>
            <Button testId="conflict-reload-button" label="Reload" variant="outline" size="sm" onClick={reload} />
          </div>
        ) : null}
        {text.conflicts ? null : (
          <div className="diff-note">
            <Banner
              testId="conflict-broken"
              tone="warning"
              title={
                text.hasSamples
                  ? 'The file holds marker lines of its own. Fix its conflicts in the file, or take one side.'
                  : 'The conflict markers do not pair up. Fix them in the file, or take one side.'
              }
            />
          </div>
        )}
        <ConflictView
          key={`${isWrapped}:${text.version}`}
          path={path}
          answer={text}
          current={current}
          incoming={incoming}
          choices={choices}
          drafts={drafts}
          onChoose={choose}
          focusFirst={focusFirst}
          nav={nav}
          isWrapped={isWrapped}
        />
      </>
    );
  } else if (failure) {
    body = (
      <Empty testId="conflict-error" icon={<RiAlertLine />} title="Could not read this conflict" body={failure}>
        <Button testId="conflict-retry-button" label="Retry" variant="outline" size="sm" onClick={() => setRetries((count) => count + 1)} />
      </Empty>
    );
  } else if (!answer) {
    body = (
      <div className="loading" data-testid="conflict-loading">
        <Spinner testId="conflict-spinner" label="Loading conflict…" />
      </div>
    );
  } else if (answer.kind === 'large') {
    body = (
      <Empty testId="conflict-large" icon={<RiFileLine />} title="File too large to show" body={`It has over 5,000 lines. ${sideHelp(answer.isAddedTwice)}`}>
        {textSides(answer.isAddedTwice)}
      </Empty>
    );
  } else if (answer.kind === 'whole') {
    const text = `${name} cannot be merged line by line. It has ${fileSize(answer.current)} in ${current} and ${fileSize(answer.incoming)} in ${incoming}.`;
    body = (
      <Empty testId="conflict-whole" icon={<RiFileLine />} title="Take one version" body={text}>
        {sides('Use current', 'Use incoming')}
      </Empty>
    );
  } else if (answer.kind === 'one-sided') {
    const isCurrent = answer.side === 'current';
    const [has, other] = isCurrent ? [current, incoming] : [incoming, current];
    body = (
      <Empty
        testId="conflict-one-sided"
        icon={<RiFileLine />}
        title={answer.isDeleted ? `Deleted in ${other}` : `Only in ${has}`}
        body={answer.isDeleted ? `${other} deleted ${name}, and ${has} changed it.` : `${other} has no ${name}.`}
      >
        {isCurrent ? sides('Keep file', 'Delete file', 'incoming') : sides(answer.isDeleted ? 'Keep deleted' : 'Leave it out', answer.isDeleted ? 'Restore incoming' : 'Keep file', 'current')}
      </Empty>
    );
  } else if (answer.kind === 'renamed') {
    body = (
      <Empty
        testId="conflict-renamed"
        icon={<RiFileLine />}
        title="Renamed two ways"
        body={`${answer.from} became ${answer.current} in ${current} and ${answer.incoming} in ${incoming}.`}
      >
        {sides(`Keep ${answer.current}`, `Keep ${answer.incoming}`)}
      </Empty>
    );
  } else if (answer.kind === 'gone') {
    body = (
      <Empty testId="conflict-gone" icon={<RiFileLine />} title="Neither side has this file" body={`${current} and ${incoming} both renamed or deleted ${name}.`}>
        <Button testId="conflict-current-button" label="Remove it" variant="outline" size="sm" disabled={isBusy} onClick={() => settle('current')} />
      </Empty>
    );
  } else {
    body = <Empty testId="conflict-submodule" icon={<RiFolderLine />} title="This is a submodule" body="Check out the commit you want inside it, then mark it as resolved." />;
  }

  const position = conflicted.findIndex((other) => other.path === path) + 1;
  // Each conflict gets its result here, and Save and stage takes the place of Mark resolved.
  const isEditor = total > 0;
  // Parts of both sides are possible in these. Everything else is settled by its own buttons.
  const canMark = !isEditor && (text !== undefined || answer?.kind === 'large' || answer?.kind === 'whole' || answer?.kind === 'submodule');
  let count = markers ? conflictCount(markers) : '';
  if (isEditor) {
    count = conflictCount(total);
    if (left === 0) count = total === 1 ? 'Chosen' : `All ${total.toLocaleString('en-US')} chosen`;
    else if (left < total) count = `${left.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} left`;
  }
  const isAddedTwice = text?.isAddedTwice ?? false;
  let help = '';
  if (markers && !isEditor) help = text ? 'Fix the markers in the file, then mark it as resolved.' : 'Need parts of both? Edit the file or ask the agent, then mark it as resolved.';
  return (
    <div className="pane conflict-pane" data-testid="conflict-pane">
      <div className="pane-header">
        {onBack ? (
          <IconButton testId="conflict-back-button" label="Back to changes" onClick={onBack}>
            <RiArrowLeftLine />
          </IconButton>
        ) : null}
        <StatusLetter status="U" />
        <FileIcon path={path} />
        {repoName ? <span className="pane-repo">{repoName}</span> : null}
        <span className="pane-title" data-testid="conflict-title" title={path}>
          <PathLabel path={path} status="U" />
        </span>
        {count ? (
          <span className="conflict-count" data-testid="conflict-count" role="status" data-done={isEditor && left === 0}>
            {count}
          </span>
        ) : null}
        {text ? (
          <span className="pane-tools">
            <span className="change-nav" ref={setNavSlot} />
            <IconButton testId="conflict-wrap-button" label="Wrap lines" isPressed={isWrapped} onClick={() => onWrap(!isWrapped)}>
              <RiTextWrap />
            </IconButton>
            {isLow && total !== 1 ? (
              <Menu
                testId="conflict-sides-menu"
                ariaLabel="Take one side"
                label="⋯"
                variant="ghost"
                size="sm"
                items={(['current', 'incoming'] as const).map((side) => ({ id: side, label: `${isAddedTwice ? 'Use' : 'Accept all'} ${side}`, disabled: isBusy }))}
                onSelect={(id) => settle(id === 'current' ? 'current' : 'incoming')}
              />
            ) : null}
          </span>
        ) : null}
      </div>
      {/* One conflict has these choices itself. */}
      {text && !isLow && total !== 1 ? (
        <div className="conflict-bar">
          {textSides(isAddedTwice)}
          <span className="conflict-help muted" data-testid="conflict-sides" title={sideHelp(isAddedTwice)}>
            Current is {current}. Incoming is {incoming}.
          </span>
        </div>
      ) : null}
      <div className="pane-body">{body}</div>
      <div className="conflict-bar conflict-bar-end">
        {conflicted.length > 1 ? (
          <span className="conflict-position muted" data-testid="conflict-position">
            File {position} of {conflicted.length}
          </span>
        ) : null}
        {isEditor ? (
          <span className="conflict-reason muted" data-testid="conflict-reason" title={reason} aria-live="polite">
            {reason}
          </span>
        ) : (
          <span className="conflict-help muted">{help}</span>
        )}
        <TextButton testId="conflict-ask-button" onClick={() => conflicts.askToResolve(repo)}>
          <RiAiGenerate2Line />
          <span>
            Ask agent<span className="ask-more"> to resolve</span>
          </span>
        </TextButton>
        {isEditor ? (
          <TextButton testId="conflict-apply-button" isPrimary disabled={isBusy || reason !== undefined} title={reason} onClick={() => void apply()}>
            Save and stage
          </TextButton>
        ) : null}
        {canMark ? (
          <TextButton
            testId="conflict-mark-button"
            isPrimary
            disabled={isBusy || Boolean(markers)}
            title={markers ? `${conflictCount(markers)} still marked in the file` : undefined}
            onClick={() => settle('resolved')}
          >
            Mark resolved
          </TextButton>
        ) : null}
      </div>
    </div>
  );
}

const sideHelp = (isAddedTwice: boolean) =>
  isAddedTwice ? 'Both sides added this file, so this takes one whole version.' : 'Taking a side applies to what is in conflict. What merged cleanly stays.';
