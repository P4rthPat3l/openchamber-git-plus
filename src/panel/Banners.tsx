import { RiCloseLine, RiLoader4Line } from '@remixicon/react';
import type { RunningJob } from './actions.ts';
import type { Repo } from './changes/rows.ts';
import { FINISH_LABELS, operationName, type Commands } from './commands.ts';
import { inConflict } from './conflicts/labels.ts';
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
    const where = isMulti ? ` in ${repo.name}` : '';
    const suffix = isMulti ? `-${repo.name}` : '';
    if (operation) {
      const { kind, step, stopped, incoming, current, branch, canContinue } = operation;
      const at = stopped?.oid.slice(0, 7);
      let title = `${operationName(kind)} in progress${where}`;
      if (operation.isUnstarted) title = `Rebase in progress${where}`;
      else if (operation.isCleanup) title = `Editing commits of ${branch}${where}${step?.of ? ` · ${step.at} of ${step.of}` : ''}`;
      else if (kind === 'stash') title = `Stash applied with conflicts${where}`;
      else if (kind === 'merge') title = `Merging ${incoming}${where}`;
      else if (kind === 'rebase') title = `Rebasing ${branch ? `${branch} ` : ''}onto ${current}${where}${step?.of ? ` · ${step.at} of ${step.of}` : ''}`;
      else if (at) title = `${kind === 'revert' ? 'Reverting' : 'Cherry-picking'} ${at}${where}`;

      const isReady = conflicted.length === 0 && canContinue;
      let hint: string | undefined;
      if (conflicted.length > 0) {
        hint = `${kind === 'rebase' && stopped ? `Stopped at ${at} ${stopped.subject}. ` : ''}${inConflict(conflicted.length)}.`;
        if (kind === 'stash') hint += ' The stash stays in the list until you delete it.';
        else if (props.isAboveList && !(kind === 'rebase' && stopped)) hint = undefined;
      } else if (operation.isUnstarted) {
        hint = 'Git was stopped before the rebase began. Abort clears it.';
      } else if (operation.isRescheduled) {
        hint = 'A step could not run. Fix what stopped it, then continue, or abort.';
      } else if (operation.isCleanup && !canContinue) {
        hint = 'Git was stopped in the middle of the edit. Abort puts everything back.';
      } else if (kind === 'am') {
        hint = 'A patch series is being applied. Finish it in a terminal.';
      } else if (!canContinue) {
        hint = 'Nothing is left of this commit. Skip it to go on.';
      } else if (kind === 'merge') {
        hint = 'Nothing is in conflict. Commit to finish the merge.';
      } else {
        hint = 'Nothing is in conflict. Continue when you are ready.';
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
                {FINISH_LABELS[kind]}
              </TextButton>
            ) : null}
            {operation.canAbort ? (
              <TextButton testId={`operation-abort-button${suffix}`} disabled={isBusy} onClick={() => commands.operate(repo, 'abort')}>
                Abort
              </TextButton>
            ) : null}
            {operation.canSkip ? (
              <TextButton testId={`operation-skip-button${suffix}`} disabled={isBusy} onClick={() => commands.operate(repo, 'skip')}>
                Skip
              </TextButton>
            ) : null}
            {kind === 'stash' ? (
              <TextButton testId={`operation-stashes-button${suffix}`} onClick={() => props.onStashes(root)}>
                Open Stashes
              </TextButton>
            ) : null}
          </div>
        </div>
      );
    }
    const { cleanup } = repo.state;
    if (cleanup) {
      const { from, stash, unfinished } = cleanup;
      return (
        <div key={root} className={from ? 'banner banner-ready' : 'banner'} data-testid={`edited-banner${suffix}`} role="status">
          <p className="banner-title">
            {unfinished ? 'Undo did not finish' : from ? 'Commits edited' : 'Changes are in Stashes'}
            {where}
          </p>
          {from ? (
            <p>
              {unfinished ? `HEAD is detached. Undo checks out ${unfinished} again, at ${from.slice(0, 7)}.` : `Undo puts the branch back at ${from.slice(0, 7)}.`}
            </p>
          ) : null}
          {stash === 'unstaged' ? <p>Your changes are back, but not what was staged. The staged version is kept in Stashes.</p> : null}
          {stash === 'kept' ? <p>Your uncommitted changes are in Stashes, named Before editing commits.</p> : null}
          <div className="banner-actions">
            {from ? (
              <TextButton testId={`edited-undo-button${suffix}`} disabled={isBusy} onClick={() => commands.undoEdit(repo)}>
                Undo
              </TextButton>
            ) : null}
            {stash ? (
              <TextButton testId={`edited-stashes-button${suffix}`} onClick={() => props.onStashes(root)}>
                Open Stashes
              </TextButton>
            ) : null}
            <TextButton testId={`edited-close-button${suffix}`} disabled={isBusy} onClick={() => commands.closeEdit(repo)}>
              Close
            </TextButton>
          </div>
        </div>
      );
    }
    if (head.branch !== null) return null;
    return (
      <div key={root} className="banner" data-testid={`detached-banner${suffix}`} role="status">
        <p className="banner-title">Not on a branch{where}</p>
        <p>
          You are at commit {head.oid?.slice(0, 7)}. Create a branch to keep what you commit here.
        </p>
        <div className="banner-actions">
          <TextButton testId={`detached-create-button${suffix}`} disabled={isBusy} onClick={() => commands.create(repo)}>
            Create branch
          </TextButton>
          {defaultBranch ? (
            <TextButton testId={`detached-checkout-button${suffix}`} disabled={isBusy} onClick={() => commands.switchTo(repo, defaultBranch)}>
              Check out {defaultBranch}
            </TextButton>
          ) : null}
        </div>
      </div>
    );
  });
}

/** The job the header shows. A commit shows in the commit box instead, where that is in view. */
export function runningJob(jobs: RunningJob[], hasCommitBox: boolean) {
  return jobs.find(({ kind }) => !hasCommitBox || kind !== 'commit');
}

/** The running job, with a way to stop it. It takes the place of the counts in the header, so that nothing below moves. */
export function JobBar({ job, onCancel }: { job: RunningJob; onCancel: (root: string, id: string) => void }) {
  return (
    <span className="job-bar" data-testid="job-bar" role="status">
      <RiLoader4Line className="spin" aria-hidden="true" />
      <span className="job-label" data-testid="job-spinner">
        {JOB_LABELS[job.kind]}
      </span>
      <IconButton testId="job-cancel-button" label="Cancel" onClick={() => onCancel(job.root, job.id)}>
        <RiCloseLine />
      </IconButton>
    </span>
  );
}
