// The longer parts of a dialog.
import type { CommitLine } from '../contract.ts';
import { ago } from './history/labels.tsx';
import { useI18n } from './i18n.ts';

export function output(text: string) {
  return <OutputDetails text={text} />;
}

function OutputDetails({ text }: { text: string }) {
  const { t } = useI18n();
  if (!text) return null;
  return (
    <details className="git-output">
      <summary data-testid="dialog-output-toggle">{t('details.gitSaid')}</summary>
      <pre className="detail dialog-list" data-testid="dialog-output">
        {text}
      </pre>
    </details>
  );
}

/** A sign-in that failed: the command stays in view, as it is what there is to do. */
export function signInHelp(command: string, gitSaid: string) {
  return (
    <>
      <pre className="detail" data-testid="dialog-command">
        {command}
      </pre>
      {output(gitSaid)}
    </>
  );
}

export function fileList(files: string[]) {
  return (
    <ul className="dialog-list" data-testid="dialog-files">
      {files.map((file) => (
        <li key={file}>{file}</li>
      ))}
    </ul>
  );
}

function CommitList({ commits, total }: { commits: CommitLine[]; total: number }) {
  const { t } = useI18n();
  if (commits.length === 0) return null;
  return (
    <ul className="dialog-list" data-testid="dialog-commits">
      {commits.map(({ oid, subject, author, time }) => (
        <li key={oid}>
          <code>{oid.slice(0, 7)}</code> {subject}
          <span className="muted dialog-meta">
            {author} · {ago(time)}
          </span>
        </li>
      ))}
      {total > commits.length ? <li className="muted">{t('details.more', { count: total - commits.length })}</li> : null}
    </ul>
  );
}

export function commitList(commits: CommitLine[], total: number) {
  return <CommitList commits={commits} total={total} />;
}
