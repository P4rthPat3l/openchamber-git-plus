import { RiArrowDownLine, RiArrowDownSLine, RiArrowUpLine, RiFolderLine, RiGitBranchLine, RiRefreshLine, RiUploadCloud2Line } from '@remixicon/react';
import type { MouseEvent, ReactNode } from 'react';
import type { Repo } from './changes/rows.ts';
import { blockedBy } from './commands.ts';
import type { MenuAt, MenuItem } from './ContextMenu.tsx';
import { IconButton } from './kit.tsx';
import { baseName } from './paths.ts';
import type { Sync } from './sync.ts';

const commits = (amount: number) => `${amount} ${amount === 1 ? 'commit' : 'commits'}`;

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

  return (
    <span className="header-title">
      <button
        type="button"
        className="oc-sdk oc-sdk-btn branch-button"
        data-variant="ghost"
        data-size="sm"
        data-testid="branch-menu-button"
        aria-haspopup="dialog"
        title={head.branch ?? 'Detached HEAD'}
        onClick={(event) => props.onBranches(event.currentTarget)}
      >
        <RiGitBranchLine className="branch-icon" />
        <span className="path-name" data-testid="branch-name">
          {head.branch ?? `detached at ${head.oid?.slice(0, 7)}`}
        </span>
        <RiArrowDownSLine />
      </button>
      {props.job ?? (head.branch === null ? null : !upstream ? (
        <SyncButton testId="sync-publish-button" label="Publish" title={blocked ?? 'Publish this branch'} disabled={isDisabled} onClick={() => sync.push(repo)}>
          <RiUploadCloud2Line />
          <span className="sync-label">Publish</span>
        </SyncButton>
      ) : upstream.behind || upstream.ahead ? (
        <span className="sync">
          {upstream.behind ? (
            <SyncButton
              testId="sync-pull-button"
              label={`Pull ${commits(upstream.behind)}`}
              title={blocked ?? `Pull ${commits(upstream.behind)} from ${upstream.remote}/${upstream.branch}`}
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
              label={`Push ${commits(upstream.ahead)}`}
              title={blocked ?? `Push ${commits(upstream.ahead)} to ${upstream.remote}/${upstream.branch}`}
              disabled={isDisabled}
              onClick={() => sync.push(repo)}
            >
              <RiArrowUpLine />
              {upstream.ahead}
            </SyncButton>
          ) : null}
        </span>
      ) : (
        <IconButton testId="sync-fetch-button" label="Fetch" disabled={isBusy} onClick={() => void sync.run(repo, { action: 'fetch' })}>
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
  const syncs = repos.flatMap((repo): MenuItem[] => {
    const { name, state } = repo;
    const isDisabled = isBusy || blockedBy(repo) !== undefined;
    const item = (action: string, hint: string | undefined, onPick: () => void) => ({ id: `${action}:${state.root}`, testId: `folder-sync-${action.toLowerCase()}-button-${name}`, label: `${action} ${name}`, hint, isDisabled, onPick });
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
  const label = [behind ? `${commits(behind)} to pull` : null, ahead ? `${commits(ahead)} to push` : null].filter(Boolean).join(', ') || 'Branches to publish';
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
