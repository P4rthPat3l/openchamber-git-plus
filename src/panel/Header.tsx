import { RiArrowDownLine, RiArrowDownSLine, RiArrowUpLine, RiFolderLine, RiGitBranchLine, RiRefreshLine, RiUploadCloud2Line } from '@remixicon/react';
import type { MouseEvent, ReactNode } from 'react';
import type { Repo } from './changes/rows.ts';
import { blockedBy } from './commands.ts';
import type { MenuAt, MenuItem } from './ContextMenu.tsx';
import { t } from './i18n.ts';
import { IconButton } from './kit.tsx';
import { baseName } from './paths.ts';
import type { Sync } from './sync.ts';

function SyncButton(props: { testId: string; label: string; title: string; disabled?: boolean; onClick: (event: MouseEvent<HTMLButtonElement>) => void; children: ReactNode }) {
  return (
    <button type="button" className="sync-button" data-testid={props.testId} aria-label={props.label} title={props.title} disabled={props.disabled} onClick={props.onClick}>
      {props.children}
    </button>
  );
}

/** The branch, which opens its menu, and what is left to pull, push or publish. A branch that is level can only be fetched. */
export function BranchRow(props: { repo: Repo; isBusy: boolean; sync: Sync; /** What is running, in the place of the counts. */ job: ReactNode; onBranches: (origin: HTMLElement) => void }) {
  const { repo, isBusy, sync } = props;
  const { head, upstream } = repo.state;
  const blocked = blockedBy(repo);
  const isDisabled = isBusy || blocked !== undefined;
  const commits = (amount: number) => t('count.commit', { count: amount });

  return (
    <span className="header-title">
      <button
        type="button"
        className="oc-sdk oc-sdk-btn branch-button"
        data-variant="ghost"
        data-size="sm"
        data-testid="branch-menu-button"
        aria-haspopup="dialog"
        title={head.branch ?? t('header.detached')}
        onClick={(event) => props.onBranches(event.currentTarget)}
      >
        <RiGitBranchLine className="branch-icon" />
        <span className="path-name" data-testid="branch-name">
          {head.branch ?? t('header.detachedAt', { oid: head.oid?.slice(0, 7) ?? '' })}
        </span>
        <RiArrowDownSLine />
      </button>
      {props.job ?? (head.branch === null ? null : !upstream ? (
        <SyncButton testId="sync-publish-button" label={t('header.publish')} title={blocked ?? t('header.publishThisBranch')} disabled={isDisabled} onClick={() => sync.push(repo)}>
          <RiUploadCloud2Line />
          <span className="sync-label">{t('header.publish')}</span>
        </SyncButton>
      ) : upstream.behind || upstream.ahead ? (
        <span className="sync">
          {upstream.behind ? (
            <SyncButton
              testId="sync-pull-button"
              label={t('header.pull', { commits: commits(upstream.behind) })}
              title={blocked ?? t('header.pullFrom', { commits: commits(upstream.behind), remote: `${upstream.remote}/${upstream.branch}` })}
              disabled={isDisabled}
              onClick={() => sync.pull(repo, 'pull')}
            >
              <RiArrowDownLine />
              {upstream.behind}
            </SyncButton>
          ) : null}
          {upstream.ahead ? (
            <SyncButton
              testId="sync-push-button"
              label={t('header.push', { commits: commits(upstream.ahead) })}
              title={blocked ?? t('header.pushTo', { commits: commits(upstream.ahead), remote: `${upstream.remote}/${upstream.branch}` })}
              disabled={isDisabled}
              onClick={() => sync.push(repo)}
            >
              <RiArrowUpLine />
              {upstream.ahead}
            </SyncButton>
          ) : null}
        </span>
      ) : (
        <IconButton testId="sync-fetch-button" label={t('header.fetch')} disabled={isBusy} onClick={() => void sync.run(repo, { action: 'fetch' })}>
          <RiRefreshLine />
        </IconButton>
      ))}
    </span>
  );
}

/** The same counts for every repository of a folder. They open a menu that says which one each action is for. */
export function FolderSync({ repos, isBusy, sync, onMenu }: { repos: Repo[]; isBusy: boolean; sync: Sync; onMenu: (at: MenuAt) => void }) {
  const total = (side: 'ahead' | 'behind') => repos.reduce((sum, { state }) => sum + (state.upstream?.[side] ?? 0), 0);
  const [behind, ahead] = [total('behind'), total('ahead')];
  const publishes: MenuItem[] = [];
  const commits = (amount: number) => t('count.commit', { count: amount });
  const syncs = repos.flatMap((repo): MenuItem[] => {
    const { name, state } = repo;
    const isDisabled = isBusy || blockedBy(repo) !== undefined;
    const item = (action: 'Publish' | 'Pull' | 'Push', hint: string | undefined, onPick: () => void) => ({
      id: `${action}:${state.root}`,
      testId: `folder-sync-${action.toLowerCase()}-button-${name}`,
      label: action === 'Publish' ? t('header.publishName', { name }) : action === 'Pull' ? t('header.pullName', { name }) : t('header.pushName', { name }),
      hint,
      isDisabled,
      onPick,
    });
    if (state.head.branch === null) return [];
    if (!state.upstream) {
      publishes.push(item('Publish', undefined, () => sync.push(repo)));
      return [];
    }
    return [
      ...(state.upstream.behind ? [item('Pull', `↓${state.upstream.behind}`, () => sync.pull(repo, 'pull'))] : []),
      ...(state.upstream.ahead ? [item('Push', `↑${state.upstream.ahead}`, () => sync.push(repo))] : []),
    ];
  });
  const items = [...syncs, ...publishes];
  if (items.length === 0) return null;
  const label = [behind ? t('header.behindFolder', { commits: commits(behind) }) : null, ahead ? t('header.aheadFolder', { commits: commits(ahead) }) : null].filter(Boolean).join(', ') || t('header.syncFolder');
  return (
    <span className="sync">
      <SyncButton
        testId="folder-sync-button"
        label={label}
        title={label}
        onClick={({ currentTarget }) => {
          const box = currentTarget.getBoundingClientRect();
          onMenu({ x: box.left, y: box.bottom + 4, origin: currentTarget, items });
        }}
      >
        {behind ? (
          <>
            <RiArrowDownLine />
            {behind}
          </>
        ) : null}
        {ahead ? (
          <>
            <RiArrowUpLine />
            {ahead}
          </>
        ) : null}
        {behind || ahead ? null : <RiUploadCloud2Line />}
      </SyncButton>
    </span>
  );
}

export function FolderName({ folder }: { folder: string }) {
  return (
    <span className="header-title" title={folder}>
      <RiFolderLine />
      <span className="path-name">{baseName(folder)}</span>
    </span>
  );
}
