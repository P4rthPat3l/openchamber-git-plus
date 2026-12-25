import { RiAlertLine, RiGitRepositoryLine } from '@remixicon/react';
import type { ReactNode } from 'react';
import type { StateAnswer } from '../contract.ts';
import { useI18n } from './i18n.ts';
import { Button, CopyButton, Empty } from './kit.tsx';
import type { Host, ServiceFailure } from './service.ts';

/** The states that have a folder but no readable repository. */
export function NoRepository(props: {
  host: Host;
  answer: StateAnswer;
  onRefresh: () => void;
  onInitialize: () => void;
}): ReactNode {
  const { t } = useI18n();
  const { answer } = props;
  const icon = <RiAlertLine />;
  const refreshButton = <Button testId="repo-refresh-button" label={t('common.refresh')} variant="outline" size="sm" onClick={props.onRefresh} />;
  if (answer.kind === 'no-git') {
    return (
      <Empty testId="repo-no-git" icon={icon} title={t('states.gitMissing.title')} body={t('states.gitMissing.body')}>
        {refreshButton}
      </Empty>
    );
  }
  if (answer.kind === 'old-git') {
    return (
      <Empty testId="repo-old-git" icon={icon} title={t('states.gitOld.title')} body={t('states.gitOld.body', { version: answer.version })}>
        {refreshButton}
      </Empty>
    );
  }
  if (answer.kind === 'unsafe-repo') {
    const command = /git config --global --add safe\.directory .*/.exec(answer.message)?.[0];
    return (
      <Empty testId="repo-unsafe" icon={icon} title={t('states.unsafe.title')} body={<pre className="detail">{answer.message}</pre>}>
        {command ? <CopyButton host={props.host} testId="repo-copy-command-button" label={t('states.unsafe.copyCommand')} text={command} /> : null}
        {refreshButton}
      </Empty>
    );
  }
  return (
    <Empty
      testId="repo-none"
      icon={<RiGitRepositoryLine />}
      title={t('states.notRepo.title')}
      body={t('states.notRepo.body')}
    >
      <Button testId="repo-initialize-button" label={t('states.notRepo.initialize')} variant="outline" size="sm" onClick={props.onInitialize} />
    </Empty>
  );
}

export function Failure({ host, failure, onRetry }: { host: Host; failure: ServiceFailure; onRetry: () => void }) {
  const { t } = useI18n();
  const isUnreachable = failure.code === 'UNREACHABLE';
  const detail = failure.output?.trim() || failure.message;
  return (
    <Empty
      testId="repo-error"
      icon={<RiAlertLine />}
      title={isUnreachable ? t('states.unreachable.title') : t('states.readFailed.title')}
      body={
        <>
          {isUnreachable ? t('states.unreachable.body') : `${failure.message.charAt(0).toUpperCase()}${failure.message.slice(1).replace(/\.$/, '')}.`}
          {detail === failure.message ? null : <pre className="detail">{detail}</pre>}
        </>
      }
    >
      <Button testId="repo-retry-button" label={t('common.retry')} variant="outline" size="sm" onClick={onRetry} />
      {/* The host refuses more than 32,000 characters. */}
      <CopyButton host={host} testId="repo-copy-details-button" label={t('states.copyDetails')} text={`${failure.message}\n${detail}`.slice(0, 32_000)} />
    </Empty>
  );
}

/** The counts in the list are from the last time Git answered. */
export function StaleNote({ failure }: { failure: ServiceFailure }) {
  const { t } = useI18n();
  return (
    <div className="footer footer-warning" data-testid="changes-footer" role="status">
      <span>{t('states.notRefreshed', { reason: failure.code === 'UNREACHABLE' ? t('states.serviceNotAnswering') : failure.message })}</span>
    </div>
  );
}
