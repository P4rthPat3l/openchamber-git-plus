import type { CleanupPreview } from '../../contract.ts';
import type { Repo } from '../changes/rows.ts';
import { t } from '../i18n.ts';

/** The notes that apply to any edit of the commits, as a squash dialog and the editor both show them. */
export function commitEditNotes(repo: Repo, preview: CleanupPreview): string[] {
  const { staged, unstaged } = repo.state;
  const isDirty = staged.length > 0 || unstaged.some(({ status }) => status !== '?');
  const { keptBy, hasSigning, pushed } = preview;
  return [
    isDirty ? t('edit.notes.dirty') : '',
    pushed > 0 ? t('edit.notes.pushed', { count: pushed }) : '',
    hasSigning ? t('edit.notes.signing') : '',
    keptBy.length ? t(keptBy.length === 1 ? 'edit.notes.keptOne' : 'edit.notes.keptMany', { names: keptBy.join(', ') }) : '',
  ].filter(Boolean);
}
