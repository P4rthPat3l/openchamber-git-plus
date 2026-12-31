import { RiAddLine, RiCheckLine, RiMoreLine } from '@remixicon/react';
import { moveListSelection, navigationKey } from '@openchamber/sdk/ui';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Branch, BranchesAnswer } from '../contract.ts';
import { SyncCounts } from './changes/labels.tsx';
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

type BranchAction = {
  id: string;
  label: string;
  testId: string;
  isDisabled?: boolean;
  isDestructive?: boolean;
  onPick: () => void;
};

/** Puts the popup beside the button, inside the frame. */
function placePopup(popup: HTMLElement, origin: HTMLElement) {
  const box = origin.getBoundingClientRect();
  const width = popup.offsetWidth;
  const height = popup.offsetHeight;
  let left = box.right + 4;
  let top = box.top;
  if (left + width > window.innerWidth - 4) {
    const beside = box.left - width - 4;
    if (beside >= 4) {
      left = beside;
    } else {
      left = Math.max(4, Math.min(box.left, window.innerWidth - width - 4));
      top = box.bottom + 4;
    }
  }
  popup.style.left = `${left}px`;
  popup.style.top = `${Math.max(4, Math.min(top, window.innerHeight - height - 4))}px`;
}

/** The other actions of one branch, in a popup beside the branch menu. */
function BranchActions({ origin, items, onClose }: { origin: HTMLElement; items: BranchAction[]; onClose: () => void }) {
  const popup = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = popup.current;
    if (!element) return;
    placePopup(element, origin);
    element.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  }, [origin]);

  useEffect(() => {
    const closeOutside = (event: Event) => {
      if (!(event.target instanceof Node)) return;
      if (popup.current?.contains(event.target) || origin.contains(event.target)) return;
      onClose();
    };
    const follow = () => {
      const element = popup.current;
      if (!element) return;
      const box = origin.getBoundingClientRect();
      const list = origin.closest('.branch-list')?.getBoundingClientRect();
      if (list && (box.bottom <= list.top || box.top >= list.bottom)) {
        onClose();
        return;
      }
      placePopup(element, origin);
    };
    document.addEventListener('pointerdown', closeOutside, true);
    window.addEventListener('scroll', follow, true);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      window.removeEventListener('scroll', follow, true);
    };
  }, [origin, onClose]);

  return createPortal(
    <div
      className="oc-sdk oc-sdk-popup branch-actions"
      role="menu"
      data-testid="branch-actions"
      ref={popup}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        // The branch menu around this popup would otherwise move its own selection.
        event.stopPropagation();
        if (event.key === 'Escape' || event.key === 'Tab') {
          event.preventDefault();
          onClose();
          origin.focus({ preventScroll: true });
          return;
        }
        const step = navigationKey(event);
        if (!step) return;
        event.preventDefault();
        const listed = items.map(({ id, isDisabled }) => ({ id, disabled: isDisabled }));
        const currentId = document.activeElement instanceof HTMLElement ? (document.activeElement.dataset.id ?? null) : null;
        const next = moveListSelection(listed, currentId, step);
        popup.current?.querySelector<HTMLElement>(`[data-id="${next}"]`)?.focus();
      }}
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          className="oc-sdk-option"
          data-id={item.id}
          data-destructive={item.isDestructive}
          data-testid={item.testId}
          title={item.label}
          disabled={item.isDisabled}
          onClick={() => {
            onClose();
            item.onPick();
          }}
        >
          <span className="oc-sdk-option-label">{item.label}</span>
        </button>
      ))}
    </div>,
    document.body,
  );
}

/** The branches of one repository, with a search box. */
export function BranchMenu({ host, repo, isBusy, commands, conflicts, origin, onClose }: Props) {
  const menu = useRef<HTMLDivElement>(null);
  const [branches, setBranches] = useState<BranchesAnswer>();
  const [failure, setFailure] = useState<string>();
  const [search, setSearch] = useState('');
  // The branch whose other actions show, and the button they sit beside.
  const [expanded, setExpanded] = useState<{ branch: Branch; full: string; origin: HTMLElement }>();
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
    // On a phone the search keyboard would cover the branch list before it is seen.
    if (window.matchMedia('(pointer: fine)').matches) element.querySelector('input')?.focus();
    else element.focus({ preventScroll: true });
  }, [origin]);

  useEffect(() => {
    const closeOutside = (event: Event) => {
      if (event.target instanceof Node && menu.current?.contains(event.target)) return;
      if (event.target instanceof Element && event.target.closest('.branch-actions')) return;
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

  const actionsFor = (branch: Branch, full: string): BranchAction[] => {
    const isCurrent = !branch.remote && branch.name === current;
    const elsewhere = !isCurrent && !branch.remote ? branch.worktree : undefined;
    const items: BranchAction[] = [
      {
        id: 'from',
        label: t('branches.newFrom'),
        testId: `branch-menu-from-button-${full}`,
        isDisabled: isBusy || blocked !== undefined,
        onPick: () => choose(() => commands.create(repo, full)),
      },
    ];
    if (!branch.remote && branch.name !== current && branch.upstream) {
      const upstream = branch.upstream;
      items.push({
        id: 'update',
        label: t('branches.updateFrom', { upstream: `${upstream.remote}/${upstream.branch}` }),
        testId: `branch-menu-update-button-${full}`,
        isDisabled: isBusy || blocked !== undefined,
        onPick: () => choose(() => commands.updateBranch(repo, branch)),
      });
    }
    if (!isCurrent && current !== null) {
      items.push(
        {
          id: 'merge',
          label: t('branches.mergeInto', { branch: current }),
          testId: `branch-menu-merge-button-${full}`,
          isDisabled: isBusy || blocked !== undefined,
          onPick: () => choose(() => void conflicts.integrate(repo, branch, 'merge')),
        },
        {
          id: 'rebase',
          label: t('branches.rebaseOnto', { branch: current }),
          testId: `branch-menu-rebase-button-${full}`,
          isDisabled: isBusy || blocked !== undefined,
          onPick: () => choose(() => void conflicts.integrate(repo, branch, 'rebase')),
        },
      );
    }
    if (branch.remote) {
      items.push({
        id: 'delete-remote',
        label: t('branches.deleteOn', { remote: branch.remote }),
        testId: `branch-menu-delete-remote-button-${full}`,
        isDisabled: isBusy,
        isDestructive: true,
        onPick: () => choose(() => commands.removeRemote(repo, branch)),
      });
    } else {
      items.push({
        id: 'rename',
        label: t('branches.rename'),
        testId: `branch-menu-rename-button-${full}`,
        isDisabled: isBusy,
        onPick: () => choose(() => commands.rename(repo, branch.name)),
      });
      if (!isCurrent && !elsewhere) {
        items.push({
          id: 'delete',
          label: t('branches.delete'),
          testId: `branch-menu-delete-button-${full}`,
          isDisabled: isBusy,
          isDestructive: true,
          onPick: () => choose(() => commands.remove(repo, branch.name)),
        });
      }
    }
    return items;
  };

  const row = (branch: Branch) => {
    const full = branch.remote ? `${branch.remote}/${branch.name}` : branch.name;
    const isCurrent = !branch.remote && branch.name === current;
    // A remote branch with a local one of the same name is reached through that one, including its worktree.
    const localCopy = branch.remote ? branches?.local.find(({ name }) => name === branch.name) : undefined;
    const isCopied = localCopy !== undefined;
    const elsewhere = branch.remote
      ? localCopy && localCopy.name !== current ? localCopy.worktree : undefined
      : !isCurrent ? branch.worktree : undefined;
    const isExpanded = expanded?.full === full;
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
              <span className="branch-title">
                <span className="path-name">{full}</span>
                {branch.remote ? null : <SyncCounts upstream={branch.upstream} testId={`branch-menu-sync-${full}`} />}
              </span>
              {elsewhere ? <span className="branch-note muted">{t('branches.in', { worktree: elsewhere })}</span> : null}
            </span>
          </button>
          <IconButton
            testId={`branch-menu-more-button-${full}`}
            label={t('branches.actionsFor', { branch: full })}
            isPressed={isExpanded}
            onClick={(event) => setExpanded(isExpanded ? undefined : { branch, full, origin: event.currentTarget })}
          >
            <RiMoreLine />
          </IconButton>
        </div>
      </li>
    );
  };

  return (
    <div
      className="oc-sdk oc-sdk-popup branch-menu"
      role="dialog"
      aria-label={t('branches.aria', { name: repo.name })}
      data-testid="branch-menu"
      tabIndex={-1}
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
      {expanded ? (
        <BranchActions
          key={expanded.full}
          origin={expanded.origin}
          items={actionsFor(expanded.branch, expanded.full)}
          onClose={() => setExpanded(undefined)}
        />
      ) : null}
    </div>
  );
}
