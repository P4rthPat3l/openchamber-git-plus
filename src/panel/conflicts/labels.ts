import type { ConflictedEntry, Operation } from '../../contract.ts';

const count = (amount: number, noun: string) => `${amount.toLocaleString('en-US')} ${noun}${amount === 1 ? '' : 's'}`;
export const conflictCount = (amount: number) => count(amount, 'conflict');
export const inConflict = (files: number) => `${count(files, 'file')} in conflict`;

/** What happened to a file in conflict, such as “both modified · 2 conflicts”. */
export function conflictNote({ code, markers }: ConflictedEntry, { current, incoming }: Pick<Operation, 'current' | 'incoming'>): string {
  const what =
    {
      UU: 'both modified',
      AA: 'both added',
      UD: `deleted in ${incoming}`,
      DU: `deleted in ${current}`,
      AU: `added or renamed in ${current}`,
      UA: `added or renamed in ${incoming}`,
      DD: 'renamed or deleted in both',
    }[code] ?? 'in conflict';
  return markers ? `${what} · ${conflictCount(markers)}` : what;
}

/** What taking each side means for the file. A file with several names needs a closer look first. */
export function sideLabels(code: string): { current: string; incoming: string; deletes?: 'current' | 'incoming' } | null {
  if (code === 'UU' || code === 'AA') return { current: 'Accept current', incoming: 'Accept incoming' };
  if (code === 'UD') return { current: 'Keep file', incoming: 'Delete file', deletes: 'incoming' };
  if (code === 'DU') return { current: 'Keep deleted', incoming: 'Restore incoming', deletes: 'current' };
  return null;
}
