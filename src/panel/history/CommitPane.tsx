import { RiArrowLeftLine, RiErrorWarningLine, RiGitCommitLine } from '@remixicon/react';
import { useEffect, useState, type ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import type { ChangedFile, CommitDetails, LogCommit } from '../../contract.ts';
import { fileCountLabel } from '../actions.ts';
import { DiffCount, PathLabel, StatusLetter } from '../changes/labels.tsx';
import type { Repo } from '../changes/rows.ts';
import { ContextMenu, historyMenu, menuProps, type MenuAt } from '../ContextMenu.tsx';
import { DiffPane } from '../diff/DiffPane.tsx';
import { FileIcon } from '../icons/FileIcon.tsx';
import { Button, Empty, IconButton, Menu, SearchField, Select, Spinner } from '../kit.tsx';
import { post, toFailure } from '../service.ts';
import type { CommitItems } from './commands.ts';
import { RefChips } from './labels.tsx';

const TYPING_MS = 250;
// With fewer files than this the whole list is in view.
const MANY_FILES = 10;

type Props = Omit<ComponentProps<typeof DiffPane>, 'shown' | 'onBack'> & {
  repo: Repo;
  repoName?: string;
  commit: LogCommit;
  items: CommitItems;
  /** The file whose diff opens with the commit. */
  openAt?: ChangedFile;
  onHistory: (file: ChangedFile) => void;
  /** Where the diff is drawn when the pane stands under the history. Without it the diff takes the pane's place. */
  diffSlot?: HTMLElement | null;
  /** Set where the pane covers the history. */
  onBack?: () => void;
};

/** One commit: its message, its files, and the diff of one of them. */
export function CommitPane({ repo, repoName, commit, items, openAt, onHistory, diffSlot, onBack, ...diff }: Props) {
  const { host, banners } = diff;
  const { root } = repo.state;
  const { oid } = commit;
  const [parent, setParent] = useState<string>();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [details, setDetails] = useState<CommitDetails>();
  const [failure, setFailure] = useState<string>();
  const [retries, setRetries] = useState(0);
  const [picked, setPicked] = useState(openAt);
  const [menu, setMenu] = useState<MenuAt>();
  const [closeMenu] = useState(() => () => setMenu(undefined));
  const isBeside = diffSlot !== undefined;

  useEffect(() => {
    const timer = window.setTimeout(() => setFilter(search.trim()), TYPING_MS);
    return () => window.clearTimeout(timer);
  }, [search]);

  const read = (skip: number) => post<CommitDetails>(host, '/commit/read', { repo: root, oid, parent, filter, skip });
  useEffect(() => {
    let isCurrent = true;
    read(0).then(
      (next) => {
        if (!isCurrent) return;
        setDetails(next);
        setFailure(undefined);
      },
      (error) => isCurrent && setFailure(toFailure(error).message),
    );
    return () => {
      isCurrent = false;
    };
  }, [host, root, oid, parent, filter, retries]);

  const readMore = async () => {
    if (!details) return;
    try {
      const { files } = await read(details.files.length);
      // An answer for another parent or filter does not belong to these files.
      setDetails((current) => (current === details ? { ...details, files: [...details.files, ...files] } : current));
    } catch (error) {
      await diff.actions.report('read more files', toFailure(error));
    }
  };

  // The list has the counts of the file, where it is among those listed.
  const file = picked ? (details?.files.find(({ path }) => path === picked.path) ?? picked) : isBeside ? details?.files[0] : undefined;
  const shown = file && {
    root,
    repoName,
    group: 'commit' as const,
    commit: { oid, parent },
    file: { ...file, kind: 'file' as const },
    isPartlyStaged: false,
  };
  if (!isBeside && shown) return <DiffPane {...diff} shown={shown} onBack={() => setPicked(undefined)} />;

  const actions = items(repo, commit);
  const [subject = '', ...rest] = (details?.message ?? commit.subject).split('\n');
  const body = rest.join('\n').trim();
  return (
    <div className="pane" data-testid="commit-pane" tabIndex={-1}>
      <div className="pane-header">
        {onBack ? (
          <IconButton testId="commit-back-button" label="Back to history" onClick={onBack}>
            <RiArrowLeftLine />
          </IconButton>
        ) : (
          <RiGitCommitLine />
        )}
        <span className="commit-hash">{oid.slice(0, 7)}</span>
        {repoName ? <span className="pane-repo">{repoName}</span> : null}
        <RefChips refs={commit.refs} max={2} />
        <span className="pane-tools">
          {details && details.parents.length > 1 ? (
            <Select
              testId="commit-parent-select"
              value={parent ?? details.parents[0] ?? null}
              options={details.parents.map((id) => ({ id, label: `Against ${id.slice(0, 7)}` }))}
              onChange={(next) => {
                setParent(next);
                setPicked(undefined);
              }}
            />
          ) : null}
          <Menu
            testId="commit-actions-menu"
            ariaLabel="Commit actions"
            label="⋯"
            variant="ghost"
            size="sm"
            items={actions.flatMap(({ id, label, hint, isDisabled, isDestructive, startsGroup }) => [
              ...(startsGroup ? [{ separator: true as const }] : []),
              { id, label, hint, disabled: isDisabled, destructive: isDestructive },
            ])}
            onSelect={(id) => actions.find((item) => item.id === id)?.onPick()}
          />
        </span>
      </div>
      {banners}
      <div className="commit-details">
        <div className="commit-about">
          <h3 data-testid="commit-subject">{subject || '(no message)'}</h3>
          {details ? (
            <p className="muted" title={details.email}>
              {details.author} · {new Date(details.time * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
            </p>
          ) : null}
          {body ? (
            <p className="commit-body" data-testid="commit-body">
              {body}
            </p>
          ) : null}
        </div>
        {failure ? (
          <Empty testId="commit-pane-error" icon={<RiErrorWarningLine />} title="Could not read this commit" body={failure}>
            <Button testId="commit-pane-retry-button" label="Retry" variant="outline" size="sm" onClick={() => setRetries((count) => count + 1)} />
          </Empty>
        ) : !details ? (
          <Spinner testId="commit-pane-spinner" label="Loading files…" />
        ) : (
          <>
            <div className="commit-files-head">
              <span data-testid="commit-file-count">
                {fileCountLabel(details.total)} changed <DiffCount additions={details.additions} deletions={details.deletions} />
              </span>
              {details.total > MANY_FILES || search ? (
                <SearchField testId="commit-file-filter" value={search} onChange={setSearch} placeholder={`Filter ${fileCountLabel(details.total)}`} />
              ) : null}
            </div>
            <ul className="commit-files" data-testid="commit-files">
              {details.files.map((entry) => (
                <li key={entry.path}>
                  <button
                    type="button"
                    className="tree-row"
                    data-testid={`commit-file-row-${entry.path}`}
                    aria-current={file?.path === entry.path}
                    title={entry.origPath ? `${entry.origPath} → ${entry.path}` : entry.path}
                    onClick={() => setPicked(entry)}
                    {...menuProps((x, y, origin) => setMenu(historyMenu(x, y, origin, () => onHistory(entry))))}
                  >
                    <StatusLetter status={entry.status} />
                    <FileIcon path={entry.path} />
                    <PathLabel path={entry.path} from={entry.origPath} status={entry.status} />
                    <DiffCount additions={entry.additions} deletions={entry.deletions} />
                  </button>
                </li>
              ))}
            </ul>
            {details.total === 0 ? <p className="list-note">This commit changes no files.</p> : null}
            {details.total > 0 && details.matching === 0 ? <p className="list-note">No files match “{filter}”.</p> : null}
            {details.matching > details.files.length ? (
              <div className="list-note" data-testid="commit-more-files">
                {details.files.length.toLocaleString('en-US')} of {details.matching.toLocaleString('en-US')} are listed.{' '}
                <button type="button" className="link-button" data-testid="commit-more-files-button" onClick={() => void readMore()}>
                  Show 200 more
                </button>
              </div>
            ) : null}
          </>
        )}
      </div>
      {menu ? <ContextMenu at={menu} onClose={closeMenu} /> : null}
      {diffSlot && (details || failure) ? createPortal(<DiffPane {...diff} shown={shown ?? null} />, diffSlot) : null}
    </div>
  );
}
