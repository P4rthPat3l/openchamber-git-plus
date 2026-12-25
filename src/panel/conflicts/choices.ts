import type { ConflictAnswer } from '../../contract.ts';
import type { Repo } from '../changes/rows.ts';

export type TextConflict = Extract<ConflictAnswer, { kind: 'text' }>;
/** What one conflict becomes. Typed text remembers the choice it replaced, which Cancel brings back. */
export type Choice = 'current' | 'incoming' | 'both' | { text: string; before: Choice | undefined };
/** The choices made in one file, with the answer they were made in. */
/** `drafts` holds the typed text of a conflict whose choice was changed to a side afterwards. */
export type Saved = { answer: TextConflict; choices: (Choice | undefined)[]; drafts: (string | undefined)[] };
/** The choices of each file, kept while Git+ stays open. */
export type ChoiceStore = Map<string, Saved>;

export const choiceKey = (root: string, operation: string, path: string) => JSON.stringify([root, operation, path]);

/** Forgets the files whose conflict is over. Repositories that are not shown now keep theirs. */
export function dropFinished(store: ChoiceStore, repos: Repo[]): void {
  for (const { state } of repos) {
    const id = state.operation?.id;
    const open = new Set(id ? state.conflicted.map(({ path }) => choiceKey(state.root, id, path)) : []);
    const inRepo = JSON.stringify([state.root]).slice(0, -1);
    for (const key of store.keys()) if (key.startsWith(`${inRepo},`) && !open.has(key)) store.delete(key);
  }
}
