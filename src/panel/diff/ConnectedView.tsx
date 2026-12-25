import { RiArrowLeftDoubleLine, RiArrowRightDoubleLine } from '@remixicon/react';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  BlockButton,
  LEAD,
  LineNumber,
  NoNewline,
  Overview,
  SplitHeader,
  tokensOf,
  useChangeNav,
  useTextWidth,
  Words,
  SplitDivider,
  splitStyle,
  type SelectLine,
  type SplitProps,
} from './DiffView.tsx';
import { rowKey } from './Find.tsx';
import type { Tokens } from './highlight.ts';
import { atLine, changeStarts, connect, sideLine, type Cell, type Span } from './layout.ts';

// The room between the line numbers for the bands, in pixels. The style sheet has the same as `--gap`.
const GAP = 28;

type Place = { top: number; height: number; line: number };

/** Where the view is scrolled to, its height, and the height of one line. */
function usePlace(scroller: RefObject<HTMLDivElement | null>) {
  const [place, setPlace] = useState<Place>({ top: 0, height: 0, line: 24 });
  const measure = () => {
    const element = scroller.current;
    if (!element) return;
    const next = { top: element.scrollTop, height: element.clientHeight, line: Number.parseFloat(getComputedStyle(element).lineHeight) };
    setPlace((last) => (last.top === next.top && last.height === next.height && last.line === next.line ? last : next));
  };
  useLayoutEffect(() => {
    if (!scroller.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(scroller.current);
    return () => observer.disconnect();
  }, []);
  return { place, measure };
}

/**
 * The two versions beside each other, each with its own lines only. Bands connect a change with its other
 * side. Every line has the same height here, so this is the view for lines that do not wrap.
 */
export function ConnectedView(props: SplitProps) {
  const { lines, tokens, left, right, blocks, nav, jump } = props;
  const view = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const { place, measure } = usePlace(scroller);
  const { cells, segments } = useMemo(() => connect(lines), [lines]);
  const texts = useMemo(() => [...cells.left, ...cells.right].map(({ row }) => row.text), [cells]);
  const width = useTextWidth(scroller, texts);
  const starts = useMemo(() => changeStarts(lines.map((line) => line.old !== line.new)), [lines]);

  const range = { startIndex: Math.floor(place.top / place.line), endIndex: Math.ceil((place.top + place.height) / place.line) - 1 };
  const changeNav = useChangeNav(
    {
      range,
      show: (index) => {
        const element = scroller.current;
        if (element) element.scrollTop = index * Number.parseFloat(getComputedStyle(element).lineHeight);
        measure();
      },
    },
    starts,
    nav,
    (index) => lines[index],
  );

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!jump || !element) return;
    const side = cells.left.some(({ row }) => row === jump.row) ? 'left' : 'right';
    const height = Number.parseFloat(getComputedStyle(element).lineHeight);
    // As far down as a change stands, or in the middle of a low view.
    const lead = Math.min(LEAD, Math.floor(element.clientHeight / height / 2));
    const found = cells[side].findIndex(({ row }) => row === jump.row);
    element.scrollTop = (atLine(segments, found - lead + LEAD, side) - LEAD) * height;
    measure();
  }, [jump?.id]);

  // The scroll height has the longer side of every change. The line a change is brought to is where both
  // versions stand level. Its height is fixed, so no side ever moves against the scrolling.
  const at = place.top / place.line + LEAD;
  // The first line in view, which is not always a whole one.
  const topOf = (side: 'left' | 'right') => {
    const last = cells[side].length * place.line - place.height;
    return Math.max(0, Math.min(Math.round((sideLine(segments, at, side) - LEAD) * place.line), last)) / place.line;
  };
  const tops = { left: topOf('left'), right: topOf('right') };
  const y = (side: 'left' | 'right', line: number) => (line - tops[side]) * place.line;

  const bands = segments.flatMap((segment) => {
    if (segment.tone === 'same') return [];
    const band = {
      segment,
      left: [y('left', segment.left.start), y('left', segment.left.start + segment.left.count)] as const,
      right: [y('right', segment.right.start), y('right', segment.right.start + segment.right.count)] as const,
    };
    const isInView = ([from, to]: readonly [number, number]) => to >= 0 && from <= place.height;
    return isInView(band.left) || isInView(band.right) ? [band] : [];
  });
  /** An arrow stands on the first line of its block, and stays in view while the block scrolls past. Where a side has no lines it stands on the hairline. */
  const arrowTop = ([from, to]: readonly [number, number], span: Span) => {
    if (span.count === 0) return span.start === 0 ? from : from - place.line / 2;
    return Math.max(from, Math.min(0, to - place.line));
  };

  return (
    <div className={`split connected${blocks ? ' split-with-actions' : ''}`} style={splitStyle(props.divider.share)} data-testid="diff-view-split" ref={view}>
      {changeNav}
      <SplitHeader left={left} right={right} />
      <div className="split-body">
        <div className="code" data-testid="diff-split-scroller" ref={scroller} onScroll={measure}>
          <div style={{ height: `${lines.length}lh` }}>
            <div className="stage" style={{ height: place.height }}>
              {(['left', 'right'] as const).map((side) => {
                const first = Math.floor(tops[side]);
                return (
                  <div key={side} className="stage-side" data-side={side}>
                    <div style={{ transform: `translateY(${y(side, first)}px)` }}>
                      {cells[side].slice(first, first + Math.ceil(place.height / place.line) + 1).map((cell, index) => (
                        <Line key={first + index} side={side} cell={cell} tokens={tokens} isSelected={blocks?.selected.has(rowKey(cell.row))} onSelect={blocks?.onSelect} />
                      ))}
                    </div>
                    {bands.map((band) =>
                      band.segment[side].count === 0 ? (
                        <div key={band.segment.at} className="nothing-here" data-type={band.segment.tone} style={{ top: band[side][0] }} />
                      ) : null,
                    )}
                    {blocks
                      ? bands.map(({ segment, ...band }) => {
                          const action = side === 'right' ? (blocks.group === 'staged' ? undefined : 'stage') : blocks.group === 'staged' ? 'unstage' : 'discard';
                          const top = arrowTop(band[side], segment[side]);
                          if (!action || segment.block === undefined || top < -place.line || top > place.height) return null;
                          return (
                            <span key={segment.at} className="split-action" style={{ top }}>
                              <BlockButton block={segment.block} action={action} controls={blocks}>
                                {side === 'left' ? <RiArrowRightDoubleLine /> : <RiArrowLeftDoubleLine />}
                              </BlockButton>
                            </span>
                          );
                        })
                      : null}
                  </div>
                );
              })}
              <svg className="bands" width={GAP} height={place.height} aria-hidden="true">
                {bands.map((band) => (
                  <path key={band.segment.at} data-type={band.segment.tone} d={bandPath(band.left, band.right)} />
                ))}
              </svg>
            </div>
          </div>
        </div>
        <Overview lines={lines} />
        <SplitDivider onChange={props.divider.onChange} />
      </div>
      <SideScroll view={view} width={width} />
    </div>
  );
}

/** A band from one side to the other. It keeps a hairline where a side has no lines. */
function bandPath([leftFrom, leftTo]: readonly [number, number], [rightFrom, rightTo]: readonly [number, number]): string {
  const bend = GAP / 2;
  const [leftEnd, rightEnd] = [Math.max(leftTo, leftFrom + 1), Math.max(rightTo, rightFrom + 1)];
  return `M0 ${leftFrom}C${bend} ${leftFrom} ${bend} ${rightFrom} ${GAP} ${rightFrom}V${rightEnd}C${bend} ${rightEnd} ${bend} ${leftEnd} 0 ${leftEnd}Z`;
}

/** Scrolling moves the lines without drawing them again. */
const Line = memo(({ side, cell, tokens, isSelected, onSelect }: { side: 'left' | 'right'; cell: Cell; tokens: Tokens; isSelected?: boolean; onSelect?: SelectLine }) => {
  const { row, other, tone, blockTone } = cell;
  const text = (
    <div className="side" data-side={side} data-type={tone} data-row={rowKey(row)} data-picked={isSelected || undefined}>
      <span className="side-text">
        <Words row={row} other={other} tokens={tokensOf(row, tokens)} />
        <NoNewline row={row} />
      </span>
    </div>
  );
  const number = <LineNumber row={row} side={side === 'left' ? 'old' : undefined} tone={blockTone} isSelected={isSelected} onSelect={onSelect} />;
  return (
    <div className="stage-line">
      {side === 'left' ? text : number}
      {side === 'left' ? number : text}
    </div>
  );
});

/**
 * The sideways scrollbars under the two sides, which move together. The lines are shifted by a CSS variable,
 * so the line numbers and arrows between the sides stay in place.
 */
function SideScroll({ view, width }: { view: RefObject<HTMLDivElement | null>; width: number }) {
  const row = useRef<HTMLDivElement>(null);
  const at = useRef(0);
  const bars = () => [...(row.current?.querySelectorAll('.side-scroll') ?? [])];
  const room = (bar: Element) => bar.scrollWidth - bar.clientWidth;
  const scroll = (left: number) => {
    at.current = left;
    view.current?.style.setProperty('--scroll', `${-left}px`);
    for (const bar of bars()) bar.scrollLeft = left;
  };
  // The bar of the wider side ends earlier. Reaching its end must not pull the other one back.
  const follow = (bar: Element) => {
    if (Math.abs(bar.scrollLeft - Math.min(at.current, room(bar))) > 1) scroll(bar.scrollLeft);
  };
  // Not a layout effect: those of a child run before its parent's element is known.
  useEffect(() => {
    const element = view.current;
    const wheel = (event: WheelEvent) => {
      const isShifted = event.shiftKey && !event.deltaX;
      const sideways = isShifted ? event.deltaY : event.deltaX;
      const end = Math.max(0, ...bars().map(room));
      // A finger moving down a trackpad always drifts a little to the side.
      if (end === 0 || (!isShifted && Math.abs(sideways) <= Math.abs(event.deltaY))) return;
      event.preventDefault();
      scroll(Math.max(0, Math.min(at.current + sideways, end)));
    };
    element?.addEventListener('wheel', wheel, { passive: false });
    return () => element?.removeEventListener('wheel', wheel);
  }, []);
  const bar = (side: 'left' | 'right') => (
    <div className="side-scroll" data-testid={`diff-split-${side}-scroll`} onScroll={(event) => follow(event.currentTarget)}>
      <div style={{ width: `calc(${width}px + 3ch)` }} />
    </div>
  );
  return (
    <div className="split-row split-scroll" ref={row}>
      {bar('left')}
      <span className="split-middle" />
      {bar('right')}
    </div>
  );
}
