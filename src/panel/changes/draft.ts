import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n.ts';
import { toFailure, type Host } from '../service.ts';
import { folderStorageKey } from '../storage-key.ts';

const WRITE_DELAY_MS = 300;

/** The draft of a folder, shared with a generation that finishes in another folder. */
export const draftStorageKey = (folder: string) => folderStorageKey('draft', folder);

/** The unfinished commit message of a folder, kept after Git+ closes. */
export function useDraft(host: Host, folder: string | null) {
  const [draft, setDraft] = useState<{ key: string; text: string }>();
  const typed = useRef<string>(null);
  const pending = useRef<{ key: string; timer: number; write: () => void }>(undefined);
  const key = folder === null ? null : draftStorageKey(folder);
  const openKey = useRef(key);
  openKey.current = key;

  useEffect(() => {
    if (key === null) return;
    host.storage.get(key).then(
      (stored) => {
        // Text typed while the draft was loading wins.
        if (typed.current !== key && typeof stored === 'string') setDraft({ key, text: stored });
      },
      (error) => host.toast({ kind: 'error', message: t('toast.couldNotReadDraft', { message: toFailure(error).message }) }),
    );
    return () => pending.current?.write();
  }, [host, key]);

  const change = (next: string) => {
    if (key === null) return;
    // A late change for another folder must not drop this one's write.
    if (pending.current && pending.current.key !== key) pending.current.write();
    window.clearTimeout(pending.current?.timer);
    // A commit can end after another folder was opened. Its draft is cleared in storage alone.
    if (openKey.current === key) {
      typed.current = key;
      setDraft({ key, text: next });
    }
    const write = () => {
      window.clearTimeout(pending.current?.timer);
      pending.current = undefined;
      host.storage.set(key, next).catch((error) =>
        host.toast({ kind: 'error', message: t('toast.couldNotSaveDraft', { message: toFailure(error).message }) }),
      );
    };
    pending.current = { key, write, timer: window.setTimeout(write, WRITE_DELAY_MS) };
  };

  return [draft?.key === key ? draft.text : '', change] as const;
}
