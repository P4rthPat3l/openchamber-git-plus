import { RiAiGenerate2Line, RiAlertLine, RiArrowLeftLine, RiFileLine, RiFolderLine, RiTextWrap } from '@remixicon/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ConflictAnswer, ConflictedEntry, ConflictPart, Operation } from '../../contract.ts';
import { PathLabel, StatusLetter } from '../changes/labels.tsx';
import type { Repo } from '../changes/rows.ts';
import type { ChangeNav } from '../diff/DiffView.tsx';
import { t } from '../i18n.ts';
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
  const textSides = (isAddedTwice: boolean) => (isAddedTwice ? sides(t('conflicts.useCurrent'), t('conflicts.useIncoming')) : sides(t('conflicts.acceptAllCurrent'), t('conflicts.acceptAllIncoming')));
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
  if (isStale) reason = t('conflicts.reason.stale');
  else if (left > 0) reason = t(left === 1 ? 'conflicts.reason.chooseOne' : 'conflicts.reason.chooseMany', { count: left });
  else if (parts.some((part) => typeof part !== 'string' && part.text.split('\n').some(isConflictEnd))) reason = t('conflicts.reason.marker');
  else if (isTooLong({ repo: root, id: operation.id, path, version: text?.version, parts })) {
    reason = t('conflicts.reason.tooLong');
  }

  let body: ReactNode;
  if (text && (saved || !failure)) {
    const nav = { slot: navSlot, change, onChange: setChange, top };
    body = (
      <>
        {isStale ? (
          <div className="diff-note diff-refused" data-testid="conflict-stale">
            <span>{t('conflicts.stale')}</span>
            <Button testId="conflict-reload-button" label={t('conflicts.reload')} variant="outline" size="sm" onClick={reload} />
          </div>
        ) : null}
        {text.conflicts ? null : (
          <div className="diff-note">
            <Banner
              testId="conflict-broken"
              tone="warning"
              title={
                text.hasSamples
                  ? t('conflicts.broken.samples')
                  : t('conflicts.broken.markers')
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
      <Empty testId="conflict-error" icon={<RiAlertLine />} title={t('conflicts.readError')} body={failure}>
        <Button testId="conflict-retry-button" label={t('common.retry')} variant="outline" size="sm" onClick={() => setRetries((count) => count + 1)} />
      </Empty>
    );
  } else if (!answer) {
    body = (
      <div className="loading" data-testid="conflict-loading">
        <Spinner testId="conflict-spinner" label={t('conflicts.loading')} />
      </div>
    );
  } else if (answer.kind === 'large') {
    body = (
      <Empty testId="conflict-large" icon={<RiFileLine />} title={t('conflicts.largeTitle')} body={t('conflicts.largeBody', { help: sideHelp(answer.isAddedTwice) })}>
        {textSides(answer.isAddedTwice)}
      </Empty>
    );
  } else if (answer.kind === 'whole') {
    const text = t('conflicts.wholeBody', { name, current: fileSize(answer.current), currentName: current, incoming: fileSize(answer.incoming), incomingName: incoming });
    body = (
      <Empty testId="conflict-whole" icon={<RiFileLine />} title={t('conflicts.takeOne')} body={text}>
        {sides(t('conflicts.useCurrent'), t('conflicts.useIncoming'))}
      </Empty>
    );
  } else if (answer.kind === 'one-sided') {
    const isCurrent = answer.side === 'current';
    const [has, other] = isCurrent ? [current, incoming] : [incoming, current];
    body = (
      <Empty
        testId="conflict-one-sided"
        icon={<RiFileLine />}
        title={answer.isDeleted ? t('conflicts.deletedInOther', { other }) : t('conflicts.onlyIn', { has })}
        body={answer.isDeleted ? t('conflicts.deletedBody', { other, name, has }) : t('conflicts.noFileBody', { other, name })}
      >
        {isCurrent ? sides(t('conflicts.keepFile'), t('conflicts.deleteFile'), 'incoming') : sides(answer.isDeleted ? t('conflicts.keepDeleted') : t('conflicts.leaveOut'), answer.isDeleted ? t('conflicts.restoreIncoming') : t('conflicts.keepFile'), 'current')}
      </Empty>
    );
  } else if (answer.kind === 'renamed') {
    body = (
      <Empty
        testId="conflict-renamed"
        icon={<RiFileLine />}
        title={t('conflicts.renamed.title')}
        body={t('conflicts.renamed.body', { from: answer.from, currentName: answer.current, current, incomingName: answer.incoming, incoming })}
      >
        {sides(t('conflicts.keepName', { name: answer.current }), t('conflicts.keepName', { name: answer.incoming }))}
      </Empty>
    );
  } else if (answer.kind === 'gone') {
    body = (
      <Empty testId="conflict-gone" icon={<RiFileLine />} title={t('conflicts.gone.title')} body={t('conflicts.gone.body', { current, incoming, name })}>
        <Button testId="conflict-current-button" label={t('conflicts.removeIt')} variant="outline" size="sm" disabled={isBusy} onClick={() => settle('current')} />
      </Empty>
    );
  } else {
    body = <Empty testId="conflict-submodule" icon={<RiFolderLine />} title={t('conflicts.submodule.title')} body={t('conflicts.submodule.body')} />;
  }

  const position = conflicted.findIndex((other) => other.path === path) + 1;
  // Each conflict gets its result here, and Save and stage takes the place of Mark resolved.
  const isEditor = total > 0;
  // Parts of both sides are possible in these. Everything else is settled by its own buttons.
  const canMark = !isEditor && (text !== undefined || answer?.kind === 'large' || answer?.kind === 'whole' || answer?.kind === 'submodule');
  let count = markers ? conflictCount(markers) : '';
  if (isEditor) {
    count = conflictCount(total);
    if (left === 0) count = total === 1 ? t('conflicts.count.chosen') : t('conflicts.count.allChosen', { count: total });
    else if (left < total) count = t('conflicts.count.left', { left, total });
  }
  const isAddedTwice = text?.isAddedTwice ?? false;
  let help = '';
  if (markers && !isEditor) help = text ? t('conflicts.help.fix') : t('conflicts.help.mixed');
  return (
    <div className="pane conflict-pane" data-testid="conflict-pane">
      <div className="pane-header">
        {onBack ? (
          <IconButton testId="conflict-back-button" label={t('conflicts.backChanges')} onClick={onBack}>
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
            <IconButton testId="conflict-wrap-button" label={t('diff.wrap')} isPressed={isWrapped} onClick={() => onWrap(!isWrapped)}>
              <RiTextWrap />
            </IconButton>
            {isLow && total !== 1 ? (
              <Menu
                testId="conflict-sides-menu"
                ariaLabel={t('conflicts.takeOne')}
                label="⋯"
                variant="ghost"
                size="sm"
                items={(['current', 'incoming'] as const).map((side) => ({ id: side, label: t(isAddedTwice ? 'conflicts.useSide' : 'conflicts.acceptAllSide', { side }), disabled: isBusy }))}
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
            {t('conflicts.currentIncoming', { current, incoming })}
          </span>
        </div>
      ) : null}
      <div className="pane-body">{body}</div>
      <div className="conflict-bar conflict-bar-end">
        {conflicted.length > 1 ? (
          <span className="conflict-position muted" data-testid="conflict-position">
            {t('conflicts.position', { position, total: conflicted.length })}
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
            {t('conflicts.askAgent')}<span className="ask-more"> {t('conflicts.askMore')}</span>
          </span>
        </TextButton>
        {isEditor ? (
          <TextButton testId="conflict-apply-button" isPrimary disabled={isBusy || reason !== undefined} title={reason} onClick={() => void apply()}>
            {t('conflicts.saveStage')}
          </TextButton>
        ) : null}
        {canMark ? (
          <TextButton
            testId="conflict-mark-button"
            isPrimary
            disabled={isBusy || Boolean(markers)}
            title={markers ? t('conflicts.stillMarked', { count: markers }) : undefined}
            onClick={() => settle('resolved')}
          >
            {t('conflicts.markResolved')}
          </TextButton>
        ) : null}
      </div>
    </div>
  );
}

const sideHelp = (isAddedTwice: boolean) =>
  isAddedTwice ? t('conflicts.sideHelp.both') : t('conflicts.sideHelp.default');
