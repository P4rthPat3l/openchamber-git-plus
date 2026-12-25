// The longer parts of a dialog.
import type { CommitLine } from '../contract.ts';
import { ago } from './history/labels.tsx';

export function output(text: string) {
  if (!text) return null;
  return (
    <details className="git-output">
      <summary data-testid="dialog-output-toggle">What Git said</summary>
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

export function commitList(commits: CommitLine[], total: number) {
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
      {total > commits.length ? <li className="muted">{(total - commits.length).toLocaleString('en-US')} more</li> : null}
    </ul>
  );
}
