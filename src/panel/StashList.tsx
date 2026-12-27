import { RiArchiveLine, RiArrowRightSLine, RiMoreLine } from '@remixicon/react';
import { useEffect, useState } from 'react';
import type { Stash, StashFile } from '../contract.ts';
import { DiffCount, PathLabel, StatusLetter } from './changes/labels.tsx';
import type { Repo } from './changes/rows.ts';
import { blockedBy, type Commands } from './commands.ts';
import { ContextMenu, longPressMenu, type MenuAt } from './ContextMenu.tsx';
import { FileIcon } from './icons/FileIcon.tsx';
import { ago } from './history/labels.tsx';
import { t } from './i18n.ts';
import { Button, Empty, IconButton, Spinner } from './kit.tsx';
import { post, toFailure, type Host } from './service.ts';

export type StashPick = { root: string; oid: string; file: StashFile };

/** Git names a stash `On main: message`, or `WIP on main: 1a2b3c4 subject` where no message was given. */
function splitMessage(message: string): { branch: string; text: string } {
  const [, wip, branch = '', text = message] = /^(WIP on|On) ([^:]+): (.*)$/.exec(message) ?? [];
  return { branch, text: wip === 'WIP on' ? t('stash.workAfter', { text: text.replace(/^\w+ /, '') }) : text };
}

/** The stashes of one repository, newest first. It stands where the change list stands. */
export function StashList(props: {
  host: Host;
  repo: Repo;
  isBusy: boolean;
  commands: Commands;
  picked: StashPick | null;
  /** Nothing closes the diff of a stash that is gone. */
  onPick: (pick: StashPick | null) => void;
}) {
  const { host, repo, isBusy, commands, picked } = props;
  const { root, revision } = repo.state;
  const [stashes, setStashes] = useState<Stash[]>();
  const [failure, setFailure] = useState<string>();
  const [open, setOpen] = useState<{ oid: string; files?: StashFile[] }>();
  const [menu, setMenu] = useState<MenuAt>();
  const [closeMenu] = useState(() => () => setMenu(undefined));
  const blocked = blockedBy(repo);

  useEffect(() => {
    post<Stash[]>(host, '/stashes', { repo: root }).then(
      (next) => {
        setStashes(next);
        setFailure(undefined);
        if (picked && !next.some(({ oid }) => oid === picked.oid)) props.onPick(null);
      },
      (error) => setFailure(toFailure(error).message),
    );
  }, [host, root, revision]);

  const toggle = async (oid: string) => {
    if (open?.oid === oid) return setOpen(undefined);
    setOpen({ oid });
    try {
      const files = await post<StashFile[]>(host, '/stash/files', { repo: root, oid });
      setOpen((current) => (current?.oid === oid ? { oid, files } : current));
    } catch (error) {
      await host.toast({ kind: 'error', message: t('toast.cannotReadStash', { message: toFailure(error).message }) });
    }
  };

  const openMenu = (stash: Stash, index: number, x: number, y: number, origin: HTMLElement) => {
    const isBlocked = isBusy || blocked !== undefined;
    setMenu({
      x,
      y,
      origin,
      items: [
        {
          id: 'apply',
          testId: `stash-apply-button-${index}`,
          label: t('stash.menu.applyKeep'),
          isDisabled: isBlocked,
          onPick: () => commands.restore(repo, stash, 'apply'),
        },
        {
          id: 'pop',
          testId: `stash-pop-button-${index}`,
          label: t('stash.menu.applyDelete'),
          isDisabled: isBlocked,
          onPick: () => commands.restore(repo, stash, 'pop'),
        },
        {
          id: 'drop',
          testId: `stash-drop-button-${index}`,
          label: t('stash.menu.delete'),
          startsGroup: true,
          isDisabled: isBusy,
          isDestructive: true,
          onPick: () => commands.drop(repo, stash),
        },
      ],
    });
  };

  return (
    <div className="stashes" data-testid="stash-list">
      {failure ? (
        <p className="list-note list-note-error" data-testid="stash-error">
          {failure}
        </p>
      ) : !stashes ? (
        <Spinner testId="stash-spinner" label={t('stash.loading')} />
      ) : stashes.length === 0 ? (
        <Empty testId="stash-empty" icon={<RiArchiveLine />} title={t('stash.emptyTitle')} body={t('stash.emptyBody')}>
          {repo.state.staged.length + repo.state.unstaged.length > 0 ? (
            <Button testId="stash-empty-stash-button" label={t('stash.emptyStash')} variant="outline" size="sm" disabled={isBusy || blocked !== undefined} onClick={() => commands.stash(repo)} />
          ) : null}
        </Empty>
      ) : (
        <ul>
          {stashes.map((stash, index) => (
            <li key={stash.oid}>
              <div className="row stash-head">
                <button
                  type="button"
                  className="stash-row"
                  aria-expanded={open?.oid === stash.oid}
                  data-testid={`stash-toggle-${index}`}
                  title={stash.message}
                  onClick={() => void toggle(stash.oid)}
                  {...longPressMenu((x, y, origin) => openMenu(stash, index, x, y, origin))}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    openMenu(stash, index, event.clientX, event.clientY, event.currentTarget);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
                    event.preventDefault();
                    const box = event.currentTarget.getBoundingClientRect();
                    openMenu(stash, index, box.left + 24, box.bottom, event.currentTarget);
                  }}
                >
                  <RiArrowRightSLine className="chevron" />
                  <span className="stash-text">
                    <span className="stash-message">{splitMessage(stash.message).text}</span>
                    <span className="stash-from">
                      {[splitMessage(stash.message).branch, ago(stash.time)].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </button>
                <span className="row-actions">
                  <IconButton
                    testId={`stash-menu-button-${index}`}
                    label={t('stash.actions')}
                    onClick={(event) => {
                      const box = event.currentTarget.getBoundingClientRect();
                      openMenu(stash, index, box.left, box.bottom + 4, event.currentTarget);
                    }}
                  >
                    <RiMoreLine />
                  </IconButton>
                </span>
              </div>
              {open?.oid === stash.oid ? (
                <ul>
                  {open.files?.map((file) => (
                    <li key={`${file.isUntracked}:${file.path}`}>
                      <button
                        type="button"
                        className="tree-row stash-file"
                        data-testid={`stash-file-row-${file.path}`}
                        aria-current={picked?.oid === stash.oid && picked.file.path === file.path}
                        title={file.path}
                        onClick={() => props.onPick({ root, oid: stash.oid, file })}
                      >
                        <StatusLetter status={file.isUntracked ? '?' : file.status} />
                        <FileIcon path={file.path} />
                        <PathLabel path={file.path} from={file.origPath} status={file.isUntracked ? '?' : file.status} />
                        <DiffCount additions={file.additions} deletions={file.deletions} />
                      </button>
                    </li>
                  )) ?? <Spinner testId="stash-files-spinner" label={t('stash.loadingFiles')} />}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {menu ? <ContextMenu at={menu} onClose={closeMenu} /> : null}
    </div>
  );
}
