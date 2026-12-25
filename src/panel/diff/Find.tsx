import { RiArrowDownLine, RiArrowUpLine, RiCloseLine } from '@remixicon/react';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { DiffRow } from '../../contract.ts';
import { t } from '../i18n.ts';
import { IconButton, SearchField } from '../kit.tsx';

/** A line to bring into view. A new `id` asks again, even for the same line. */
export type Jump = { row: DiffRow; id: number };

/** Names a row on the element that draws its text. */
export const rowKey = (row: DiffRow) => (row.type === 'new' ? `+${row.newNo}` : `${row.oldNo}`);

type Match = { row: DiffRow; start: number; length: number };

/**
 * Find in the lines a diff shows. Only the lines in view are drawn, so the matches are counted in the rows,
 * and marked on whatever is drawn at the moment with the browser's custom highlights.
 */
export function useFind(rows: DiffRow[], pane: RefObject<HTMLElement | null>) {
  const [isOpen, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [step, setStep] = useState(0);
  const revealed = useRef(0);
  const origin = useRef<HTMLElement>(null);

  const matches = useMemo(() => {
    if (!isOpen || !query) return [];
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
    return rows.flatMap((row): Match[] => Array.from(row.text.matchAll(pattern), (found) => ({ row, start: found.index, length: found[0].length })));
  }, [rows, query, isOpen]);
  const current = Math.min(index, matches.length - 1);
  const shown = matches[current];
  // A line that was asked for by name, until the next match is.
  const [asked, setAsked] = useState<Jump>();
  const jump: Jump | undefined = asked?.id === step ? asked : shown && { row: shown.row, id: step };

  const go = (next: number) => {
    setIndex((next + matches.length) % (matches.length || 1));
    setStep((last) => last + 1);
  };
  /** Brings a line into view the way a match is, without scrolling to the match again afterwards. */
  const show = (row: DiffRow) => {
    revealed.current = step + 1;
    setStep(step + 1);
    setAsked({ row, id: step + 1 });
  };
  const close = () => {
    setOpen(false);
    setQuery('');
    origin.current?.focus({ preventScroll: true });
  };

  // Ctrl or Cmd plus F, unless the user is typing somewhere else.
  useEffect(() => {
    const listen = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
      if (target?.closest('input, textarea, [contenteditable="true"]') && !target.closest('.find-bar')) return;
      if (event.key === 'Escape' && isOpen) {
        event.preventDefault();
        close();
      }
      if (event.key.toLowerCase() !== 'f' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || rows.length === 0) return;
      event.preventDefault();
      const input = pane.current?.querySelector<HTMLInputElement>('.find-bar input');
      input?.focus();
      input?.select();
      if (isOpen) return;
      origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setIndex(0);
      setOpen(true);
    };
    window.addEventListener('keydown', listen);
    return () => window.removeEventListener('keydown', listen);
  }, [isOpen, rows.length, pane]);

  useEffect(() => {
    const body = pane.current;
    if (!body || matches.length === 0) return;
    const byRow = new Map<string, Match[]>();
    for (const match of matches) {
      const list = byRow.get(rowKey(match.row));
      if (list) list.push(match);
      else byRow.set(rowKey(match.row), [match]);
    }
    const paint = () => {
      const all = new Highlight();
      const chosen = new Highlight();
      chosen.priority = 1;
      let target: Range | undefined;
      for (const element of body.querySelectorAll<HTMLElement>('[data-row]')) {
        for (const match of byRow.get(element.dataset.row ?? '') ?? []) {
          const range = rangeAt(element, match.start, match.length);
          if (!range) continue;
          if (match === shown) {
            chosen.add(range);
            target ??= range;
          } else all.add(range);
        }
      }
      CSS.highlights.set('diff-find', all);
      CSS.highlights.set('diff-find-current', chosen);
      // Once for each step, so that later scrolling is left alone.
      if (target && revealed.current !== step) {
        revealed.current = step;
        reveal(target);
      }
    };
    paint();
    // The views draw their lines as they scroll into reach.
    const observer = new MutationObserver(paint);
    observer.observe(body, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      CSS.highlights.delete('diff-find');
      CSS.highlights.delete('diff-find-current');
    };
  }, [matches, shown, step, pane]);

  const bar = isOpen ? (
    <div
      className="find-bar"
      data-testid="diff-find"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          close();
        } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
          event.preventDefault();
          go(current + (event.shiftKey ? -1 : 1));
        }
      }}
    >
      <SearchField
        testId="diff-find-input"
        value={query}
        onChange={(next) => {
          setQuery(next);
          setIndex(0);
          setStep((last) => last + 1);
        }}
        placeholder={t('find.placeholder')}
        autofocus
      />
      <span className="find-count" role="status" data-testid="diff-find-count">
        {!query ? '' : matches.length ? t('find.count', { current: current + 1, total: matches.length }) : t('find.none')}
      </span>
      <IconButton testId="diff-find-previous-button" label={t('find.previous')} disabled={!matches.length} onClick={() => go(current - 1)}>
        <RiArrowUpLine />
      </IconButton>
      <IconButton testId="diff-find-next-button" label={t('find.next')} disabled={!matches.length} onClick={() => go(current + 1)}>
        <RiArrowDownLine />
      </IconButton>
      <IconButton testId="diff-find-close-button" label={t('find.close')} onClick={close}>
        <RiCloseLine />
      </IconButton>
    </div>
  ) : null;

  return { bar, jump, show };
}

/** A range over the characters of a line, which syntax colours and word marks split into many text nodes. */
function rangeAt(element: HTMLElement, start: number, length: number): Range | null {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let offset = 0;
  let isStarted = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const end = offset + (node.textContent?.length ?? 0);
    if (!isStarted && start < end) {
      range.setStart(node, start - offset);
      isStarted = true;
    }
    if (isStarted && start + length <= end) {
      range.setEnd(node, start + length - offset);
      return range;
    }
    offset = end;
  }
  return null;
}

/** Scrolls a match into view. The view has already brought its line near, so this is about long lines. */
function reveal(range: Range) {
  const element = range.startContainer.parentElement;
  const code = element?.closest<HTMLElement>('.code');
  if (!element || !code) return;
  const match = range.getBoundingClientRect();
  const box = code.getBoundingClientRect();
  const side = element.closest<HTMLElement>('.connected .side');
  if (side) {
    // The two sides scroll sideways by bars of their own, and up and down by their view.
    const room = side.getBoundingClientRect();
    if (match.left >= room.left && match.right <= room.right) return;
    const bar = side.closest('.split')?.querySelector(`[data-testid="diff-split-${side.dataset.side}-scroll"]`);
    if (bar) bar.scrollLeft += match.left - room.left - room.width / 3;
    return;
  }
  if (match.top < box.top || match.bottom > box.top + code.clientHeight) code.scrollTop += match.top - box.top - code.clientHeight / 2;
  // The line number stays at the left while the code scrolls under it.
  const number = element.closest('.unified-row')?.firstElementChild?.getBoundingClientRect().width ?? 0;
  if (match.left < box.left + number || match.right > box.left + code.clientWidth) {
    code.scrollLeft += match.left - box.left - number - (code.clientWidth - number) / 3;
  }
}
