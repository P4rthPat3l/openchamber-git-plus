import { RiCloseLine, RiLoader4Line } from '@remixicon/react';
import type { RunningJob } from './actions.ts';
import type { Repo } from './changes/rows.ts';
import { operationKey, type Commands } from './commands.ts';
import { inConflict } from './conflicts/labels.ts';
import { t } from './i18n.ts';
import { IconButton, TextButton } from './kit.tsx';
import { JOB_LABELS } from './sync.ts';

/** What the user has to know on every view: a stopped operation, or a branch that is not checked out. */
export function Banners(props: {
  repos: Repo[];
  isMulti: boolean;
  isBusy: boolean;
  /** The files in conflict stand right below, under a heading that counts them. */
  isAboveList: boolean;
  commands: Commands;
  onStashes: (root: string) => void;
}) {
  const { isMulti, isBusy, commands } = props;
  return props.repos.map((repo) => {
    const { root, operation, conflicted, head, defaultBranch } = repo.state;
    const where = isMulti ? t('operation.inRepo', { name: repo.name }) : '';
    const suffix = isMulti ? `-${repo.name}` : '';
    if (operation) {
      const { kind, step, stopped, incoming, current, branch, canContinue } = operation;
      const at = stopped?.oid.slice(0, 7);
      const stepText = step?.of ? t('banner.cleanupStep', { at: step.at, of: step.of }) : '';
      let title = t('banner.operationInProgress', { operation: t(operationKey(kind)), where });
      if (operation.isUnstarted) title = t('banner.rebaseUnstarted', { where });
      else if (operation.isCleanup) title = t('banner.cleanupTitle', { branch, where }) + stepText;
      else if (kind === 'stash') title = t('banner.stashConflicts', { where });
      else if (kind === 'merge') title = t('banner.merging', { incoming, where });
      else if (kind === 'rebase') title = (branch ? t('banner.rebasing', { branch, current, where }) : t('banner.rebasingDetached', { current, where })) + stepText;
      else if (at) title = t(kind === 'revert' ? 'banner.reverting' : 'banner.cherryPicking', { oid: at, where });

      const isReady = conflicted.length === 0 && canContinue;
      let hint: string | undefined;
      if (conflicted.length > 0) {
        if (kind === 'rebase' && stopped) hint = t('banner.stoppedAt', { oid: at, subject: stopped.subject });
        if (kind === 'stash') hint = `${hint ?? ''}${t('banner.hint.conflictsStash', { conflicts: inConflict(conflicted.length) })}`;
        else hint = `${hint ?? ''}${t('banner.hint.conflicts', { conflicts: inConflict(conflicted.length) })}`;
        if (props.isAboveList && !(kind === 'rebase' && stopped)) hint = undefined;
      } else if (operation.isUnstarted) {
        hint = t('banner.hint.unstarted');
      } else if (operation.isRescheduled) {
        hint = t('banner.hint.rescheduled');
      } else if (operation.isCleanup && !canContinue) {
        hint = t('banner.hint.cleanupStopped');
      } else if (kind === 'am') {
        hint = t('banner.hint.am');
      } else if (!canContinue) {
        hint = t('banner.hint.nothingLeft');
      } else if (kind === 'merge') {
        hint = t('banner.hint.mergeReady');
      } else {
        hint = t('banner.hint.ready');
      }
      return (
        <div key={root} className={isReady && !operation.isRescheduled ? 'banner banner-ready' : 'banner'} data-testid={`operation-banner${suffix}`} role="status">
          <p className="banner-title">{title}</p>
          {hint ? <p>{hint}</p> : null}
          {operation.failure ? (
            <pre className="detail" data-testid={`operation-failure${suffix}`} tabIndex={0}>
              {operation.failure}
            </pre>
          ) : null}
          <div className="banner-actions">
            {/* With one repository the commit box does this, where the message can be changed. */}
            {isMulti && isReady ? (
              <TextButton testId={`operation-continue-button${suffix}`} isPrimary disabled={isBusy} onClick={() => commands.operate(repo, 'continue')}>
                {t(`banner.continue.${kind}`)}
              </TextButton>
            ) : null}
            {operation.canAbort ? (
              <TextButton testId={`operation-abort-button${suffix}`} disabled={isBusy} onClick={() => commands.operate(repo, 'abort')}>
                {t('banner.abort')}
              </TextButton>
            ) : null}
            {operation.canSkip ? (
              <TextButton testId={`operation-skip-button${suffix}`} disabled={isBusy} onClick={() => commands.operate(repo, 'skip')}>
                {t('banner.skip')}
              </TextButton>
            ) : null}
            {kind === 'stash' ? (
              <TextButton testId={`operation-stashes-button${suffix}`} onClick={() => props.onStashes(root)}>
                {t('banner.openStashes')}
              </TextButton>
            ) : null}
          </div>
        </div>
      );
    }
    const { cleanup, upstream } = repo.state;
    if (cleanup) {
      const { from, stash, unfinished } = cleanup;
      return (
        <div key={root} className={from ? 'banner banner-ready' : 'banner'} data-testid={`edited-banner${suffix}`} role="status">
          <p className="banner-title">
            {unfinished ? t('banner.cleanup.undoUnfinished') : from ? t('banner.cleanup.edited') : t('banner.cleanup.inStashes')}
            {where}
          </p>
          {from ? (
            <p>
              {unfinished
                ? t('banner.cleanup.headDetached', { oid: unfinished, from: from.slice(0, 7) })
                : t('banner.cleanup.undoBack', { oid: from.slice(0, 7) })}
            </p>
          ) : null}
          {stash === 'unstaged' ? <p>{t('banner.cleanup.unstaged')}</p> : null}
          {stash === 'kept' ? <p>{t('banner.cleanup.kept')}</p> : null}
          <div className="banner-actions">
            {from ? (
              <TextButton testId={`edited-undo-button${suffix}`} disabled={isBusy} onClick={() => commands.undoEdit(repo)}>
                {t('common.undo')}
              </TextButton>
            ) : null}
            {upstream && upstream.behind > 0 ? (
              <TextButton testId={`edited-force-push-button${suffix}`} disabled={isBusy} onClick={() => commands.forcePush(repo)}>
                {t('sync.forcePush')}
              </TextButton>
            ) : null}
            {stash ? (
              <TextButton testId={`edited-stashes-button${suffix}`} onClick={() => props.onStashes(root)}>
                {t('banner.openStashes')}
              </TextButton>
            ) : null}
            <TextButton testId={`edited-close-button${suffix}`} disabled={isBusy} onClick={() => commands.closeEdit(repo)}>
              {t('common.close')}
            </TextButton>
          </div>
        </div>
      );
    }
    if (head.branch !== null) return null;
    return (
      <div key={root} className="banner" data-testid={`detached-banner${suffix}`} role="status">
        <p className="banner-title">{t('banner.detached.title', { where })}</p>
        <p>{t('banner.detached.body', { oid: head.oid?.slice(0, 7) ?? '' })}</p>
        <div className="banner-actions">
          <TextButton testId={`detached-create-button${suffix}`} disabled={isBusy} onClick={() => commands.create(repo)}>
            {t('banner.detached.create')}
          </TextButton>
          {defaultBranch ? (
            <TextButton testId={`detached-checkout-button${suffix}`} disabled={isBusy} onClick={() => commands.switchTo(repo, defaultBranch)}>
              {t('banner.detached.checkout', { branch: defaultBranch })}
            </TextButton>
          ) : null}
        </div>
      </div>
    );
  });
}

/** The job the header shows. A commit shows in the commit box instead, where that is in view. */
export function runningJob(jobs: RunningJob[], hasCommitBox: boolean) {
  return jobs.find(({ kind }) => !hasCommitBox || (kind !== 'commit' && kind !== 'new-branch'));
}

/** The running job, with a way to stop it. It takes the place of the counts in the header, so that nothing below moves. */
export function JobBar({ job, onCancel }: { job: RunningJob; onCancel: (root: string, id: string) => void }) {
  return (
    <span className="job-bar" data-testid="job-bar" role="status">
      <RiLoader4Line className="spin" aria-hidden="true" />
      <span className="job-label" data-testid="job-spinner">
        {t(JOB_LABELS[job.kind], { branch: job.branch ?? '' })}
      </span>
      <IconButton testId="job-cancel-button" label={t('common.cancel')} onClick={() => onCancel(job.root, job.id)}>
        <RiCloseLine />
      </IconButton>
    </span>
  );
}
