import { RiErrorWarningLine, RiGitBranchLine, RiGitCommitLine, RiSearchLine } from '@remixicon/react';
import { moveListSelection, navigationKey } from '@openchamber/sdk/ui';
import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { BranchesAnswer, CompareAnswer, CompareFile } from '../../contract.ts';
import { fileCountLabel } from '../actions.ts';
import { DiffCount, PathLabel, StatusLetter } from '../changes/labels.tsx';
import type { Repo } from '../changes/rows.ts';
import { ContextMenu, historyMenu, menuProps, type MenuAt } from '../ContextMenu.tsx';
import { formatNumber, t } from '../i18n.ts';
import { FileIcon } from '../icons/FileIcon.tsx';
import { Button, Empty, SearchField, Select, Spinner } from '../kit.tsx';
import { post, toFailure, type Host } from '../service.ts';

const TYPING_MS = 250;
const FILES_PAGE = 200;
// With fewer files than this the whole list is in view.
const MANY_FILES = 10;

export type ComparePick = { root: string; from: string; file: CompareFile };

const shortName = (ref: string) => ref.replace(/^refs\/(heads|remotes)\//, '');
// A path can be listed twice, where a folder that is its own repository took the place of a file.
const keyOf = ({ status, path }: CompareFile) => `${status}:${path}`;

/** Every file the branch changed since it left its base. It stands where the change list stands. */
export function CompareList(props: {
  host: Host;
  repo: Repo;
  /** The chosen base. Without one the service picks the default branch. */
  base: string | undefined;
  onBase: (base: string) => void;
  picked: ComparePick | null;
  /** Nothing closes the diff of a file that left the list. */
  onPick: (pick: ComparePick | null) => void;
  /** Beside the list, the diff follows the arrow keys. */
  opensOnMove: boolean;
  onHistory: (file: CompareFile) => void;
}) {
  const { host, repo, base, picked, onPick } = props;
  const { root, head, refs, revision } = repo.state;
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [limit, setLimit] = useState(FILES_PAGE);
  const [answer, setAnswer] = useState<CompareAnswer>();
  const [failure, setFailure] = useState<string>();
  const [retries, setRetries] = useState(0);
  const [branches, setBranches] = useState<BranchesAnswer>();
  const [menu, setMenu] = useState<MenuAt>();
  const [closeMenu] = useState(() => () => setMenu(undefined));

  useEffect(() => {
    const timer = window.setTimeout(() => setFilter(search.trim()), TYPING_MS);
    return () => window.clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    // Without them the menu is empty, and the list still works.
    post<BranchesAnswer>(host, '/branches', { repo: root }).then(setBranches, () => {});
  }, [host, root, refs, head.branch]);
  useEffect(() => {
    let isCurrent = true;
    post<CompareAnswer>(host, '/compare', { repo: root, base, filter, limit, open: picked?.file.path }).then(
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
  }, [host, root, base, filter, limit, revision, retries]);

  // The open diff follows its file, and closes when the file is no longer part of the branch.
  useEffect(() => {
    if (!answer || !picked) return;
    if (answer.kind !== 'compared') return onPick(null);
    // The answer about another file is older than the pick, and says nothing about it.
    const opened = answer.open?.path === picked.file.path ? answer.open : undefined;
    const file = answer.files.find((entry) => keyOf(entry) === keyOf(picked.file)) ?? answer.files.find(({ path }) => path === picked.file.path) ?? opened?.file;
    if (file) {
      if (answer.from !== picked.from || file.status !== picked.file.status || file.fingerprint !== picked.file.fingerprint) {
        onPick({ root, from: answer.from, file });
      }
    } else if (opened) onPick(null);
  }, [answer]);

  const compared = answer?.kind === 'compared' ? answer : undefined;
  const chosen = base ?? (answer?.kind === 'compared' || answer?.kind === 'unrelated' ? answer.base : null);
  const options = [
    ...(branches?.local.map(({ name }) => ({ id: `refs/heads/${name}`, label: name })) ?? []),
    ...(branches?.remote.map(({ name, remote }) => ({ id: `refs/remotes/${remote}/${name}`, label: `${remote}/${name}` })) ?? []),
  ];

  const move = (event: KeyboardEvent<HTMLElement>) => {
    const step = navigationKey(event);
    if (!step || !compared) return;
    const items = compared.files.map((file) => ({ id: keyOf(file), file }));
    const from = event.target instanceof HTMLElement ? (event.target.dataset.key ?? null) : null;
    const next = items.find(({ id }) => id === moveListSelection(items, from, step));
    if (!next) return;
    event.preventDefault();
    [...event.currentTarget.querySelectorAll('button')].find((button) => button.dataset.key === next.id)?.focus();
    if (props.opensOnMove) onPick({ root, from: compared.from, file: next.file });
  };

  let body: ReactNode;
  if (failure) {
    body = (
      <Empty testId="compare-error" icon={<RiErrorWarningLine />} title={t('compare.couldNot')} body={failure}>
        <Button testId="compare-retry-button" label={t('common.retry')} variant="outline" size="sm" onClick={() => setRetries((count) => count + 1)} />
      </Empty>
    );
  } else if (!answer) {
    body = (
      <div className="loading" data-testid="compare-loading">
        <Spinner testId="compare-spinner" label={t('compare.comparing')} />
      </div>
    );
  } else if (answer.kind === 'no-commits') {
    body = <Empty testId="compare-no-commits" icon={<RiGitCommitLine />} title={t('compare.noCommits.title')} body={t('compare.noCommits.body')} />;
  } else if (answer.kind === 'no-base') {
    body = <Empty testId="compare-no-base" icon={<RiGitBranchLine />} title={t('compare.noBase.title')} body={t('compare.noBase.body')} />;
  } else if (answer.kind === 'unrelated') {
    body = (
      <Empty
        testId="compare-unrelated"
        icon={<RiGitBranchLine />}
        title={t('compare.noCommon.title')}
        body={t('compare.noCommon.body', { branch: head.branch ?? 'HEAD', base: shortName(answer.base) })}
      />
    );
  } else if (answer.total === 0) {
    body = <Empty testId="compare-empty" icon={<RiGitCommitLine />} title={t('compare.empty.title')} body={t('compare.empty.body', { base: shortName(answer.base) })} />;
  } else if (answer.matching === 0) {
    body = <Empty testId="compare-no-match" icon={<RiSearchLine />} title={t('compare.noMatch', { filter })} />;
  } else {
    body = (
      <>
        <ul className="commit-files" data-testid="compare-files" onKeyDown={move}>
          {answer.files.map((file) => (
            <li key={keyOf(file)}>
              <button
                type="button"
                className="tree-row"
                data-key={keyOf(file)}
                data-testid={`compare-file-row-${file.path}`}
                aria-current={picked?.file.path === file.path && picked.file.status === file.status}
                title={file.origPath ? `${file.origPath} → ${file.path}` : file.path}
                onClick={() => onPick({ root, from: answer.from, file })}
                {...(file.kind === 'nested' ? {} : menuProps((x, y, origin) => setMenu(historyMenu(x, y, origin, () => props.onHistory(file)))))}
              >
                <StatusLetter status={file.status} />
                <FileIcon path={file.path} />
                <PathLabel path={file.path} from={file.origPath} status={file.status} />
                <DiffCount additions={file.additions} deletions={file.deletions} />
              </button>
            </li>
          ))}
        </ul>
        {answer.matching > answer.files.length ? (
          <div className="list-note" data-testid="compare-more-files">
            {t('compare.listed', { shown: formatNumber(answer.files.length), total: formatNumber(answer.matching) })}{' '}
            <button type="button" className="link-button" data-testid="compare-more-files-button" onClick={() => setLimit(answer.files.length + FILES_PAGE)}>
              {t('compare.showMore', { count: FILES_PAGE })}
            </button>
          </div>
        ) : null}
      </>
    );
  }

  return (
    <>
      <div className="compare-head" data-testid="compare-head">
        <div className="compare-base">
          <span className="muted">{t('compare.with')}</span>
          <Select testId="compare-base-select" value={chosen} searchable options={options} onChange={props.onBase} />
        </div>
        {compared ? (
          <p className="compare-summary muted" data-testid="compare-summary">
            {t('count.commit', { count: compared.commits })} · {fileCountLabel(compared.total)} <DiffCount additions={compared.additions} deletions={compared.deletions} />
          </p>
        ) : null}
        {compared && (compared.total > MANY_FILES || search) ? (
          <div className="compare-filter">
            <SearchField testId="compare-filter" value={search} onChange={setSearch} placeholder={t('compare.filter', { files: fileCountLabel(compared.total) })} />
          </div>
        ) : null}
      </div>
      <div className="list compare" data-testid="compare-list">
        {body}
        {menu ? <ContextMenu at={menu} onClose={closeMenu} /> : null}
      </div>
    </>
  );
}
