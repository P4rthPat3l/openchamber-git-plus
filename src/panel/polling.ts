import { useEffect, useRef, useState } from 'react';
import type { StateAnswer } from '../contract.ts';
import { post, toFailure, type Host, type ServiceFailure } from './service.ts';

const POLL_MS = 3000;
const SLOW_MS = 1000;

/**
 * Whether the frame is on screen. Attach the ref to its outermost element.
 *
 * OpenChamber keeps a background rail panel at `opacity: 0`, which counts as on screen here. Chromium's
 * `trackVisibility` would see that, but it calls anything under another layer hidden, and OpenChamber
 * draws a see-through one over each panel.
 */
export function useIsVisible() {
  const ref = useRef<HTMLDivElement>(null);
  const [isTabVisible, setTabVisible] = useState(() => document.visibilityState === 'visible');
  const [isOnScreen, setOnScreen] = useState(true);

  useEffect(() => {
    const update = () => setTabVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);

  useEffect(() => {
    if (!ref.current) return;
    const observer = new IntersectionObserver((entries) => setOnScreen(entries.at(-1)?.isIntersecting ?? true));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);

  return { ref, isVisible: isTabVisible && isOnScreen };
}

type Loaded = { folder: string; answer?: StateAnswer; failure?: ServiceFailure };

/**
 * Reads the repository every few seconds while visible, one request at a time. A new folder and Refresh
 * read even when the frame counts as hidden, so a wrong visibility signal cannot leave the panel empty.
 */
export function useRepoState(host: Host, folder: string | null, viewId: string, isVisible: boolean) {
  const [loaded, setLoaded] = useState<Loaded>();
  const [isSlow, setSlow] = useState(false);
  const isWatched = useRef(isVisible);
  const readNow = useRef(() => {});

  useEffect(() => {
    if (!folder) return;
    let isCurrent = true;
    let isReading = false;
    let isAsked = false;
    let timer: number | undefined;
    let slowTimer: number | undefined;
    const read = async () => {
      window.clearTimeout(timer);
      // A read asked for during another one runs after it.
      if (isReading) {
        isAsked = true;
        return;
      }
      isReading = true;
      slowTimer = window.setTimeout(() => setSlow(true), SLOW_MS);
      try {
        const answer = await post<StateAnswer>(host, '/state', { repo: folder, viewId });
        if (isCurrent) setLoaded((previous) => (isSame(previous, folder, answer) ? previous : { folder, answer }));
      } catch (error) {
        if (isCurrent) {
          setLoaded((previous) => ({
            folder,
            answer: previous?.folder === folder ? previous.answer : undefined,
            failure: toFailure(error),
          }));
        }
      }
      if (!isCurrent) return;
      window.clearTimeout(slowTimer);
      setSlow(false);
      isReading = false;
      if (isAsked) {
        isAsked = false;
        void read();
      } else {
        timer = window.setTimeout(() => isWatched.current && void read(), POLL_MS);
      }
    };
    readNow.current = () => void read();
    void read();
    return () => {
      isCurrent = false;
      readNow.current = () => {};
      window.clearTimeout(timer);
      window.clearTimeout(slowTimer);
      setSlow(false);
    };
  }, [host, folder, viewId]);

  useEffect(() => {
    const isBack = isVisible && !isWatched.current;
    isWatched.current = isVisible;
    if (isBack) readNow.current();
  }, [isVisible]);

  // An answer for the previous folder is never shown.
  const current = loaded?.folder === folder ? loaded : undefined;
  return { answer: current?.answer, failure: current?.failure, isSlow, refresh: () => readNow.current() };
}

// Keeping the same object stops an unchanged repository from repainting.
function isSame(previous: Loaded | undefined, folder: string, answer: StateAnswer): boolean {
  return (
    previous?.folder === folder &&
    !previous.failure &&
    previous.answer !== undefined &&
    'revision' in previous.answer &&
    'revision' in answer &&
    previous.answer.revision === answer.revision
  );
}
