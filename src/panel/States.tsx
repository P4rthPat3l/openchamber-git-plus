import { RiAlertLine, RiGitRepositoryLine } from '@remixicon/react';
import type { ReactNode } from 'react';
import type { StateAnswer } from '../contract.ts';
import { Button, CopyButton, Empty } from './kit.tsx';
import type { Host, ServiceFailure } from './service.ts';

/** The states that have a folder but no readable repository. */
export function NoRepository(props: {
  host: Host;
  answer: StateAnswer;
  onRefresh: () => void;
  onInitialize: () => void;
}): ReactNode {
  const { answer } = props;
  const icon = <RiAlertLine />;
  const refreshButton = <Button testId="repo-refresh-button" label="Refresh" variant="outline" size="sm" onClick={props.onRefresh} />;
  if (answer.kind === 'no-git') {
    return (
      <Empty testId="repo-no-git" icon={icon} title="Git is not installed" body="Install Git on the OpenChamber host, then refresh.">
        {refreshButton}
      </Empty>
    );
  }
  if (answer.kind === 'old-git') {
    return (
      <Empty testId="repo-old-git" icon={icon} title="Git is too old" body={`Git+ needs Git 2.30 or later. This host has ${answer.version}.`}>
        {refreshButton}
      </Empty>
    );
  }
  if (answer.kind === 'unsafe-repo') {
    const command = /git config --global --add safe\.directory .*/.exec(answer.message)?.[0];
    return (
      <Empty testId="repo-unsafe" icon={icon} title="Git does not trust this folder." body={<pre className="detail">{answer.message}</pre>}>
        {command ? <CopyButton host={props.host} testId="repo-copy-command-button" label="Copy command" text={command} /> : null}
        {refreshButton}
      </Empty>
    );
  }
  return (
    <Empty
      testId="repo-none"
      icon={<RiGitRepositoryLine />}
      title="Not a Git repository"
      body="Open a folder that contains a Git repository, or initialize one here."
    >
      <Button testId="repo-initialize-button" label="Initialize repository" variant="outline" size="sm" onClick={props.onInitialize} />
    </Empty>
  );
}

export function Failure({ host, failure, onRetry }: { host: Host; failure: ServiceFailure; onRetry: () => void }) {
  const isUnreachable = failure.code === 'UNREACHABLE';
  const detail = failure.output?.trim() || failure.message;
  return (
    <Empty
      testId="repo-error"
      icon={<RiAlertLine />}
      title={isUnreachable ? "Can't reach the Git service" : 'Git could not read this repository'}
      body={
        <>
          {isUnreachable ? 'The local service stopped responding. Your changes are untouched.' : `${failure.message.charAt(0).toUpperCase()}${failure.message.slice(1).replace(/\.$/, '')}.`}
          {detail === failure.message ? null : <pre className="detail">{detail}</pre>}
        </>
      }
    >
      <Button testId="repo-retry-button" label="Retry" variant="outline" size="sm" onClick={onRetry} />
      {/* The host refuses more than 32,000 characters. */}
      <CopyButton host={host} testId="repo-copy-details-button" label="Copy details" text={`${failure.message}\n${detail}`.slice(0, 32_000)} />
    </Empty>
  );
}

/** The counts in the list are from the last time Git answered. */
export function StaleNote({ failure }: { failure: ServiceFailure }) {
  return (
    <div className="footer footer-warning" data-testid="changes-footer" role="status">
      <span>Not refreshed: {failure.code === 'UNREACHABLE' ? 'the Git service does not answer.' : failure.message}</span>
    </div>
  );
}
