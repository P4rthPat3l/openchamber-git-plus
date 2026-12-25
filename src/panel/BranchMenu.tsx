import { RiAddLine, RiCheckLine, RiMoreLine } from '@remixicon/react';
import { moveListSelection, navigationKey } from '@openchamber/sdk/ui';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Branch, BranchesAnswer } from '../contract.ts';
import type { Repo } from './changes/rows.ts';
import type { Conflicts } from './conflicts/commands.ts';
import { blockedBy, type Commands } from './commands.ts';
import { t } from './i18n.ts';
import { IconButton, SearchField, Spinner } from './kit.tsx';
import { post, toFailure, type Host } from './service.ts';

// Drawing more rows than this is slow, and nobody scrolls through them.
const MAX_SHOWN = 100;

type Props = {
  host: Host;
  repo: Repo;
  isBusy: boolean;
  commands: Commands;
  conflicts: Conflicts;
  /** The button that opened the menu. It gets the focus back. */
  origin: HTMLElement;
  onClose: () => void;
};

/** The branches of one repository, with a search box. */
export function BranchMenu({ host, repo, isBusy, commands, conflicts, origin, onClose }: Props) {
  const menu = useRef<HTMLDivElement>(null);
  const [branches, setBranches] = useState<BranchesAnswer>();
  const [failure, setFailure] = useState<string>();
  const [search, setSearch] = useState('');
  // The branch whose other actions show.
  const [expanded, setExpanded] = useState<string>();
  const { root, head } = repo.state;
  const current = head.branch;
  const blocked = blockedBy(repo);

  useEffect(() => {
    post<BranchesAnswer>(host, '/branches', { repo: root }).then(setBranches, (error) => setFailure(toFailure(error).message));
  }, [host, root]);

  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;
    const box = origin.getBoundingClientRect();
    element.style.left = `${Math.max(4, Math.min(box.left, window.innerWidth - element.offsetWidth - 4))}px`;
    // A low frame has no room below the button, so the menu moves up over it.
    element.style.top = `${Math.max(4, Math.min(box.bottom + 4, window.innerHeight - 240))}px`;
    element.style.maxHeight = `${window.innerHeight - element.offsetTop - 4}px`;
    element.querySelector('input')?.focus();
  }, [origin]);

  useEffect(() => {
    const closeOutside = (event: Event) => {
      if (event.target instanceof Node && menu.current?.contains(event.target)) return;
      onClose();
    };
    document.addEventListener('pointerdown', closeOutside, true);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  const leave = () => {
    onClose();
    origin.focus({ preventScroll: true });
  };
  const choose = (run: () => void) => {
    leave();
    run();
  };

  const wanted = search.toLowerCase();
  const matching = (list: Branch[]) => list.filter((branch) => `${branch.remote ?? ''}/${branch.name}`.toLowerCase().includes(wanted));
  const local = matching(branches?.local ?? []);
  const remote = matching(branches?.remote ?? []);
  const shownLocal = local.slice(0, MAX_SHOWN);
  const shownRemote = remote.slice(0, MAX_SHOWN - shownLocal.length);
  const more = local.length + remote.length - shownLocal.length - shownRemote.length;

  const row = (branch: Branch) => {
    const full = branch.remote ? `${branch.remote}/${branch.name}` : branch.name;
    const isCurrent = !branch.remote && branch.name === current;
    const elsewhere = !isCurrent && !branch.remote ? branch.worktree : undefined;
    // A remote branch with a local one of the same name is reached through that one.
    const isCopied = branch.remote !== undefined && branches?.local.some(({ name }) => name === branch.name);
    return (
      <li key={full}>
        <div className="branch-row">
          <button
            type="button"
            className="branch-pick"
            data-branch
            data-testid={`branch-menu-item-${full}`}
            aria-current={isCurrent}
            title={elsewhere ? t('branches.checkedOutIn', { worktree: elsewhere }) : (blocked ?? full)}
            disabled={isBusy || isCurrent || elsewhere !== undefined || blocked !== undefined || (isCopied && branch.name === current)}
            onClick={() => choose(() => commands.switchTo(repo, branch.name, isCopied ? undefined : branch.remote))}
          >
            <span className="branch-check">{isCurrent ? <RiCheckLine /> : null}</span>
            <span className="branch-label">
              <span className="path-name">{full}</span>
              {elsewhere ? <span className="branch-note muted">{t('branches.in', { worktree: elsewhere })}</span> : null}
            </span>
          </button>
          <IconButton
            testId={`branch-menu-more-button-${full}`}
            label={t('branches.actionsFor', { branch: full })}
            isPressed={expanded === full}
            onClick={() => setExpanded(expanded === full ? undefined : full)}
          >
            <RiMoreLine />
          </IconButton>
        </div>
        {expanded === full ? (
          <div className="branch-actions">
            <button
              type="button"
              className="branch-action"
              data-testid={`branch-menu-from-button-${full}`}
              disabled={isBusy || blocked !== undefined}
              onClick={() => choose(() => commands.create(repo, full))}
            >
              {t('branches.newFrom')}
            </button>
            {isCurrent || current === null ? null : (
              <>
                <button
                  type="button"
                  className="branch-action"
                  data-testid={`branch-menu-merge-button-${full}`}
                  disabled={isBusy || blocked !== undefined}
                  onClick={() => choose(() => void conflicts.integrate(repo, branch, 'merge'))}
                >
                  {t('branches.mergeInto', { branch: current })}
                </button>
                <button
                  type="button"
                  className="branch-action"
                  data-testid={`branch-menu-rebase-button-${full}`}
                  disabled={isBusy || blocked !== undefined}
                  onClick={() => choose(() => void conflicts.integrate(repo, branch, 'rebase'))}
                >
                  {t('branches.rebaseOnto', { branch: current })}
                </button>
              </>
            )}
            {branch.remote ? (
              <button
                type="button"
                className="branch-action branch-danger"
                data-testid={`branch-menu-delete-remote-button-${full}`}
                disabled={isBusy}
                onClick={() => choose(() => commands.removeRemote(repo, branch))}
              >
                {t('branches.deleteOn', { remote: branch.remote })}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="branch-action"
                  data-testid={`branch-menu-rename-button-${full}`}
                  disabled={isBusy}
                  onClick={() => choose(() => commands.rename(repo, branch.name))}
                >
                  {t('branches.rename')}
                </button>
                {isCurrent || elsewhere ? null : (
                  <button
                    type="button"
                    className="branch-action branch-danger"
                    data-testid={`branch-menu-delete-button-${full}`}
                    disabled={isBusy}
                    onClick={() => choose(() => commands.remove(repo, branch.name))}
                  >
                    {t('branches.delete')}
                  </button>
                )}
              </>
            )}
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <div
      className="oc-sdk oc-sdk-popup branch-menu"
      role="dialog"
      aria-label={t('branches.aria', { name: repo.name })}
      data-testid="branch-menu"
      ref={menu}
      onKeyDown={(event) => {
        // The menu can be drawn inside the list, whose own keys would move to another file.
        event.stopPropagation();
        if (event.key === 'Escape') {
          event.preventDefault();
          return leave();
        }
        const step = navigationKey(event);
        if (!step || (event.target instanceof HTMLInputElement && (step === 'first' || step === 'last'))) return;
        event.preventDefault();
        const buttons = [...(menu.current?.querySelectorAll<HTMLButtonElement>('[data-branch]:not(:disabled)') ?? [])];
        const items = buttons.map((_, index) => ({ id: String(index) }));
        const at = buttons.findIndex((button) => button === document.activeElement);
        const next = moveListSelection(items, at < 0 ? null : String(at), step);
        buttons[Number(next)]?.focus();
      }}
    >
      <SearchField
        testId="branch-menu-search"
        label={t('branches.search')}
        placeholder={t('branches.searchPlaceholder')}
        value={search}
        onChange={setSearch}
      />
      {blocked ? <p className="branch-note branch-blocked">{blocked}</p> : null}
      <button
        type="button"
        className="oc-sdk-option"
        data-testid="branch-menu-create-button"
        disabled={isBusy || blocked !== undefined}
        onClick={() => choose(() => commands.create(repo))}
      >
        <RiAddLine /> {t('branches.new')}
      </button>
      {failure ? (
        <p className="branch-note" data-testid="branch-menu-error">
          {failure}
        </p>
      ) : !branches ? (
        <Spinner testId="branch-menu-spinner" label={t('branches.loading')} />
      ) : (
        <div className="branch-list">
          {shownLocal.length > 0 ? <h4>{t('branches.local')}</h4> : null}
          <ul>{shownLocal.map(row)}</ul>
          {shownRemote.length > 0 ? <h4>{t('branches.remote')}</h4> : null}
          <ul>{shownRemote.map(row)}</ul>
          {local.length + remote.length === 0 ? <p className="branch-note muted">{t('branches.none')}</p> : null}
          {more > 0 ? (
            <p className="branch-note muted" data-testid="branch-menu-more">
              {t('branches.more', { count: more })}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
