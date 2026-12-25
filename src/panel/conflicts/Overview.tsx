import { RiAiGenerate2Line, RiGitMergeLine } from '@remixicon/react';
import type { Repo } from '../changes/rows.ts';
import { PathLabel, StatusLetter } from '../changes/labels.tsx';
import { FileIcon } from '../icons/FileIcon.tsx';
import { Button, TextButton } from '../kit.tsx';
import { operationTitle, type Conflicts } from './commands.ts';
import { conflictNote, sideLabels } from './labels.ts';

/** Every file in conflict with its choices, beside the list while no file is open. */
export function ConflictOverview(props: { repos: Repo[]; isMulti: boolean; isBusy: boolean; conflicts: Conflicts; onOpen: (root: string, path: string) => void }) {
  const { isMulti, isBusy, conflicts, onOpen } = props;
  return (
    <div className="pane" data-testid="conflict-overview">
      <div className="conflict-sections">
        {props.repos.map((repo) => {
          const { root, operation, conflicted } = repo.state;
          if (!operation || conflicted.length === 0) return null;
          const count = conflicted.length;
          const suffix = isMulti ? `-${repo.name}` : '';
          const resolved = operation.total - count;
          return (
            <section key={root} aria-label={operationTitle(operation)}>
              <div className="conflict-section-head">
                <RiGitMergeLine />
                <span>
                  {operationTitle(operation)}
                  {isMulti ? ` in ${repo.name}` : ''}
                </span>
                <TextButton testId={`conflict-overview-ask-button${suffix}`} onClick={() => conflicts.askToResolve(repo)}>
                  <RiAiGenerate2Line /> Ask agent to resolve
                </TextButton>
              </div>
              <h3>{count === 1 ? '1 file needs your decision' : `${count.toLocaleString('en-US')} files need your decision`}</h3>
              <p className="muted">
                Current is {operation.current}. Incoming is {operation.incoming}. {operation.kind === 'stash' ? '' : 'Every other file merged cleanly and is already staged.'}
                {resolved > 0 ? ` ${resolved.toLocaleString('en-US')} of ${operation.total.toLocaleString('en-US')} resolved so far.` : ''}
              </p>
              <ul className="conflict-list">
                {conflicted.map((entry) => {
                  const { path, code } = entry;
                  const labels = sideLabels(code);
                  const record = `${isMulti ? `${repo.name}/` : ''}${path}`;
                  return (
                    <li key={path}>
                      <StatusLetter status="U" />
                      <FileIcon path={path} />
                      <span className="conflict-file" title={path}>
                        <PathLabel path={path} status="U" />
                        <span className="muted">{conflictNote(entry, operation)}</span>
                      </span>
                      <span className="conflict-choices">
                        {labels
                          ? (['current', 'incoming'] as const).map((side) => (
                              <Button
                                key={side}
                                testId={`conflict-overview-${side}-button-${record}`}
                                label={labels[side]}
                                variant={labels.deletes === side ? 'destructive' : 'outline'}
                                size="sm"
                                disabled={isBusy}
                                onClick={() => conflicts.resolve(repo, path, side)}
                              />
                            ))
                          : null}
                        <Button testId={`conflict-overview-view-button-${record}`} label="Open" variant="outline" size="sm" onClick={() => onOpen(root, path)} />
                      </span>
                    </li>
                  );
                })}
              </ul>
              <p className="muted">
                Accepting a side stages the file and keeps what merged cleanly. A file that both sides added, or a binary one, takes one whole version.
              </p>
            </section>
          );
        })}
      </div>
    </div>
  );
}
