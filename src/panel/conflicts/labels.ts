import type { ConflictedEntry, Operation } from '../../contract.ts';
import { t } from '../i18n.ts';

export const conflictCount = (amount: number) => t('count.conflict', { count: amount });
export const inConflict = (files: number) => t('count.filesInConflict', { count: files });

/** What happened to a file in conflict, such as “both modified · 2 conflicts”. */
export function conflictNote({ code, markers }: ConflictedEntry, { current, incoming }: Pick<Operation, 'current' | 'incoming'>): string {
  const what =
    code === 'UU'
      ? t('conflicts.bothModified')
      : code === 'AA'
        ? t('conflicts.bothAdded')
        : code === 'UD'
          ? t('conflicts.deletedIn', { side: incoming })
          : code === 'DU'
            ? t('conflicts.deletedIn', { side: current })
            : code === 'AU'
              ? t('conflicts.addedOrRenamed', { side: current })
              : code === 'UA'
                ? t('conflicts.addedOrRenamed', { side: incoming })
                : code === 'DD'
                  ? t('conflicts.renamedBoth')
                  : t('conflicts.inConflict');
  return markers ? t('conflicts.note', { what, conflicts: conflictCount(markers) }) : what;
}

/** What taking each side means for the file. A file with several names needs a closer look first. */
export function sideLabels(code: string): { current: string; incoming: string; deletes?: 'current' | 'incoming' } | null {
  if (code === 'UU' || code === 'AA') return { current: t('conflicts.acceptCurrent'), incoming: t('conflicts.acceptIncoming') };
  if (code === 'UD') return { current: t('conflicts.keepFile'), incoming: t('conflicts.deleteFile'), deletes: 'incoming' };
  if (code === 'DU') return { current: t('conflicts.keepDeleted'), incoming: t('conflicts.restoreIncoming'), deletes: 'current' };
  return null;
}
