import { useEffect, useState } from 'react';
import { t } from './i18n.ts';
import { post, toFailure, type Host } from './service.ts';

// The service decides when a repository is due, so asking often only bounds how late it can be.
const ASK_MS = 60_000;
// Apart from the other view settings, which another frame saves as a whole.
const KEY = 'auto-fetch';

/** It is an extra, so a failure to ask stays silent: the next turn asks again, and `/state` reports a service that cannot be reached. */
function requestAutoFetch(host: Host, roots: string[], isResumed = false): void {
  for (const root of roots) post(host, '/auto-fetch', { repo: root, isResumed }).catch(() => {});
}

/** The tick that all frames share. While it is on and the frame is visible, asks for a fetch of each repository. */
export function useAutoFetch(host: Host, roots: string[], isVisible: boolean): { isOn: boolean; toggle: () => void } {
  const [isOn, setIsOn] = useState(false);
  // The list is new on every read of the state, and only its content matters here.
  const key = roots.join('\n');
  useEffect(() => {
    if (!isVisible) return;
    let isStale = false;
    // Another frame may have changed the tick, so it is read before each ask.
    const ask = () =>
      host.storage.get(KEY).then(
        (stored) => {
          if (isStale) return;
          setIsOn(stored === true);
          if (stored === true && key) requestAutoFetch(host, key.split('\n'));
        },
        // Read again with the next turn.
        () => {},
      );
    void ask();
    const timer = window.setInterval(ask, ASK_MS);
    return () => {
      isStale = true;
      window.clearInterval(timer);
    };
  }, [host, key, isVisible]);

  const toggle = () => {
    const next = !isOn;
    setIsOn(next);
    host.storage.set(KEY, next).catch((error) =>
      host.toast({ kind: 'error', message: t('toast.couldNotSaveAutoFetch', { message: toFailure(error).message }) }),
    );
    // Ticking it again also ends a pause, and fetches now.
    if (next) requestAutoFetch(host, roots, true);
    // A service that cannot be reached is fetching nothing.
    else post(host, '/auto-fetch/stop', {}).catch(() => {});
  };
  return { isOn, toggle };
}
