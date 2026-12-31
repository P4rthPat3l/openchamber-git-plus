import { RiAddLine, RiArrowDownLine, RiArrowGoBackLine, RiArrowLeftDoubleLine, RiArrowRightDoubleLine, RiArrowUpLine } from '@remixicon/react';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import { diffWordsWithSpace } from 'diff';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { BlockRequest, DiffRow } from '../../contract.ts';
import { t } from '../i18n.ts';
import { rowKey, type Jump } from './Find.tsx';
import { IconButton } from '../kit.tsx';
import { Resizer } from '../Resizer.tsx';
import { sliceTokens, type Token, type Tokens } from './highlight.ts';
import { changeStarts, toneOf, type SplitLine, type Tone, type UnifiedLine } from './layout.ts';

// Word highlighting slows down sharply on minified lines.
const MAX_HIGHLIGHTED_LENGTH = 2000;
// The part of the shorter line that has to be in the other one too.
const MIN_COMMON = 0.4;

/** `kept` rows stay drawn when out of view, so that what is typed in one keeps its focus and undo. */
export function useRows(count: number, kept: number[] = [], zoom = 1) {
  const scroller = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scroller.current,
    estimateSize: () => 24 * zoom,
    overscan: 20,
    rangeExtractor: (range) => [...new Set([...defaultRangeExtractor(range), ...kept])].sort((x, y) => x - y),
  });
  const view: Scrolled = { range: virtualizer.range, show: (index) => virtualizer.scrollToIndex(index, { align: 'start' }) };
  return { scroller, virtualizer, view };
}

// Lines kept above a change: the context, and the label over it.
export const LEAD = 4;

/** A changed line is chosen on its own, or with every line from the last one chosen. */
export type SelectLine = (row: DiffRow, isRange: boolean) => void;

/** The buttons on each changed block and line number, where the file allows them. */
export type BlockControls = {
  group: BlockRequest['group'];
  isBusy: boolean;
  onAction: (block: number, action: BlockRequest['action']) => void;
  /** The chosen lines, by `rowKey`. */
  selected: ReadonlySet<string>;
  /** Stays the same function, so that a line is not drawn again for it. */
  onSelect: SelectLine;
};

/** The number of a line, which chooses it where it is a changed one. An unchanged line on the old side has its old number. */
export function LineNumber({ row, side, tone, isSelected, onSelect }: { row: DiffRow; side?: 'old'; tone: string; isSelected?: boolean; onSelect?: SelectLine }) {
  const no = row.type === 'new' || (row.type === 'same' && !side) ? row.newNo : row.oldNo;
  if (!onSelect || row.type === 'same') {
    return (
      <span className="line-no" data-type={tone}>
        {no}
      </span>
    );
  }
  const name = t(row.type === 'old' ? 'diff.removedLine' : 'diff.addedLine', { no });
  return (
    <button
      type="button"
      className="line-no line-pick"
      data-type={tone}
      data-line={rowKey(row)}
      data-testid={`diff-line-${row.type}-${no}`}
      aria-label={name}
      aria-pressed={isSelected}
      title={t('diff.lineTitle', { name })}
      // Otherwise Shift and a click also select the text up to here.
      onMouseDown={(event) => event.shiftKey && event.preventDefault()}
      onClick={(event) => onSelect(row, event.shiftKey)}
    >
      {no}
    </button>
  );
}

type BlockAction = BlockRequest['action'];
const ACTION_NAMES: Record<BlockAction, 'diff.action.stage' | 'diff.action.unstage' | 'diff.action.discard'> = { stage: 'diff.action.stage', unstage: 'diff.action.unstage', discard: 'diff.action.discard' };

export function BlockButton({ block, action, controls, children }: { block: number; action: BlockAction; controls: BlockControls; children: ReactNode }) {
  return (
    <span data-tone={action}>
      <IconButton
        testId={`diff-block-${action}-button-${block}`}
        label={t(ACTION_NAMES[action]) + t('diff.blockSuffix')}
        disabled={controls.isBusy}
        onClick={() => controls.onAction(block, action)}
      >
        {children}
      </IconButton>
    </span>
  );
}

/** The buttons over a block in the unified view. */
function BlockActions({ block, isShown, controls }: { block: number; isShown: boolean; controls: BlockControls }) {
  const actions = controls.group === 'staged' ? (['unstage'] as const) : (['discard', 'stage'] as const);
  return (
    <div className="block-anchor">
      <div className="block-actions" data-shown={isShown}>
        {actions.map((action) => (
          <BlockButton key={action} block={block} action={action} controls={controls}>
            {action === 'stage' ? <RiAddLine /> : <RiArrowGoBackLine />}
          </BlockButton>
        ))}
      </div>
    </div>
  );
}

/** The block under the pointer, whose buttons show. */
function useHoveredBlock() {
  const [hovered, setHovered] = useState<number>();
  return { hovered, hover: (row: DiffRow | undefined) => setHovered(row && row.type !== 'same' ? row.block : undefined) };
}

/** Where the header shows the change buttons, and which change the reader is on. */
export type ChangeNav = {
  slot: HTMLElement | null;
  change: number;
  onChange: (change: number) => void;
  /** The line at the top, by its number on one side, so that another view of the same diff opens there. */
  top: RefObject<{ side: 'old' | 'new'; no: number } | null>;
};

function lineNumber(line: SplitLine | undefined, side: 'old' | 'new'): number | undefined {
  const row = line?.[side];
  if (!row) return undefined;
  if (side === 'old') return row.type === 'new' ? undefined : row.oldNo;
  return row.type === 'old' ? undefined : row.newNo;
}

/** The lines on screen, and how to bring one to the top. */
type Scrolled = { range: { startIndex: number; endIndex: number } | null; show: (index: number) => void };

/** Opens a diff at its current change, and steps between changes. */
export function useChangeNav(view: Scrolled, starts: number[], nav: ChangeNav, lineAt: (index: number) => SplitLine | undefined, noun = 'change', lead = LEAD) {
  const current = Math.max(0, Math.min(nav.change, starts.length - 1));
  const show = (change: number) => view.show(Math.max(0, (starts[change] ?? 0) - lead));
  useLayoutEffect(() => {
    const { current: top } = nav.top;
    if (!top) return show(current);
    let index = 0;
    // A line that this view leaves out gives way to the next one.
    while (lineAt(index) && (lineNumber(lineAt(index), top.side) ?? 0) < top.no) index += 1;
    view.show(index);
  }, []);
  useEffect(() => {
    for (let index = view.range?.startIndex ?? 0; lineAt(index); index += 1) {
      const side = lineNumber(lineAt(index), 'new') === undefined ? 'old' : 'new';
      const no = lineNumber(lineAt(index), side);
      if (no === undefined) continue;
      nav.top.current = { side, no };
      return;
    }
  });

  // With one change there is nowhere to step to.
  if (!nav.slot || starts.length < 2) return null;
  const { startIndex = 0, endIndex = 0 } = view.range ?? {};
  const isInView = (line: number) => line >= startIndex && line <= endIndex;
  // After scrolling away, the count follows what is on screen.
  let shown = current;
  if (!isInView(starts[current] ?? 0)) {
    const visible = starts.findIndex(isInView);
    shown = visible >= 0 ? visible : Math.max(0, starts.findLastIndex((line) => line < startIndex));
  }
  const line = starts[shown] ?? 0;
  const previous = line < startIndex ? shown : shown - 1;
  const next = line > endIndex ? shown : shown + 1;
  const go = (change: number) => {
    nav.onChange(change);
    show(change);
  };

  return createPortal(
    <>
      <IconButton testId="diff-previous-change-button" label={t(noun === 'line' ? 'diff.previous.line' : 'diff.previous.change')} disabled={previous < 0} onClick={() => go(previous)}>
        <RiArrowUpLine />
      </IconButton>
      <span className="change-count" data-testid="diff-change-count">
        {shown + 1}/{starts.length}
      </span>
      <IconButton testId="diff-next-change-button" label={t(noun === 'line' ? 'diff.next.line' : 'diff.next.change')} disabled={next >= starts.length} onClick={() => go(next)}>
        <RiArrowDownLine />
      </IconButton>
    </>,
    nav.slot,
  );
}

export function NoNewline({ row }: { row: DiffRow }) {
  return row.noNewline && row.type !== 'same' ? <span className="no-newline"> {t('diff.noNewline')}</span> : null;
}

/** A file without a known language has no tokens, and reads as plain text. */
export function tokensOf(row: DiffRow, tokens: Tokens): Token[] {
  return tokens.get(row) ?? [{ text: row.text, scope: undefined }];
}

type ViewProps = { tokens: Tokens; nav: ChangeNav; blocks?: BlockControls; jump?: Jump; zoom: number };

// Only the lines with the most characters are measured. Wide characters rarely make another one the longest.
const MEASURED = 100;

/** The width of the longest line in pixels, as the browser draws it. Rows out of view are not there to be measured. */
export function useTextWidth(view: RefObject<HTMLElement | null>, texts: string[]): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const context = document.createElement('canvas').getContext('2d');
    if (!view.current || !context) return;
    const { fontSize, fontFamily } = getComputedStyle(view.current);
    context.font = `${fontSize} ${fontFamily}`;
    const tab = 2 * context.measureText('0').width;
    const measure = (text: string) => {
      const [first = '', ...rest] = text.split('\t');
      // Each tab goes on to the next multiple of its width.
      return rest.reduce((x, part) => (Math.floor(x / tab) + 1) * tab + context.measureText(part).width, context.measureText(first).width);
    };
    // A wide character counts double here, so it is not passed over.
    const size = (text: string) => text.length + (text.match(/[^\x20-\x7e]/g)?.length ?? 0);
    const candidates = texts.map((text) => ({ text, size: size(text) })).sort((x, y) => y.size - x.size);
    setWidth(Math.ceil(Math.max(0, ...candidates.slice(0, MEASURED).map(({ text }) => measure(text)))));
  }, [texts]);
  return width;
}

export function UnifiedView({ lines, tokens, nav, blocks, jump, isWrapped, zoom }: ViewProps & { lines: UnifiedLine[]; isWrapped: boolean }) {
  const { hovered, hover } = useHoveredBlock();
  const blockAt = (index: number) => {
    const line = lines[index];
    return line?.kind === 'row' && line.row.type !== 'same' ? line.row.block : undefined;
  };
  const { scroller, virtualizer, view } = useRows(lines.length, [], zoom);
  const items = virtualizer.getVirtualItems();
  const changeNav = useChangeNav(view, changeStarts(lines.map((line) => line.kind === 'row' && line.row.type !== 'same')), nav, (index) => {
    const line = lines[index];
    if (!line) return undefined;
    if (line.kind === 'hidden') return {};
    return { old: line.row.type === 'new' ? undefined : line.row, new: line.row.type === 'old' ? undefined : line.row };
  });
  useLayoutEffect(() => {
    if (jump) virtualizer.scrollToIndex(lines.findIndex((line) => line.kind === 'row' && line.row === jump.row), { align: 'center' });
  }, [jump?.id]);
  // Absolutely placed rows do not widen their parent, so the longest line sets the width.
  const texts = useMemo(() => lines.flatMap((line) => (line.kind === 'row' ? [line.row.text] : [])), [lines]);
  const width = useTextWidth(scroller, texts);

  return (
    <div className={isWrapped ? 'code unified wrapped' : 'code unified'} data-testid="diff-view-unified" ref={scroller}>
      {changeNav}
      <div className="code-space" style={{ height: virtualizer.getTotalSize(), minWidth: isWrapped ? undefined : `calc(${width}px + ${6 * zoom}rem)` }}>
        {items.map((item) => {
          const line = lines[item.index];
          if (!line) return null;
          const block = blockAt(item.index);
          const isFirst = block !== undefined && blockAt(item.index - 1) !== block;
          return (
            <div
              key={item.key}
              data-index={item.index}
              ref={virtualizer.measureElement}
              className={`code-line${isFirst ? ' code-line-block' : ''}`}
              style={{ transform: `translateY(${item.start}px)` }}
              onPointerEnter={() => hover(line.kind === 'row' ? line.row : undefined)}
            >
              {blocks && isFirst ? <BlockActions block={block} isShown={hovered === block} controls={blocks} /> : null}
              {line.kind === 'hidden' ? (
                <div className="hidden-lines">{line.text}</div>
              ) : (
                <div className="unified-row">
                  <LineNumber row={line.row} tone={line.row.type} isSelected={blocks?.selected.has(rowKey(line.row))} onSelect={blocks?.onSelect} />
                  <span className="text" data-type={line.row.type} data-row={rowKey(line.row)} data-picked={blocks?.selected.has(rowKey(line.row)) || undefined}>
                    <Code tokens={tokensOf(line.row, tokens)} />
                    <NoNewline row={line.row} />
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function Code({ tokens }: { tokens: Token[] }) {
  return tokens.map(({ text, scope }, index) => (scope ? <span key={index} className={scope}>{text}</span> : text));
}

/** The text of one side, with the words that differ from the other side marked. */
export function Words({ row, other, tokens }: { row: DiffRow; other: DiffRow | undefined; tokens: Token[] }) {
  const isPaired = row.type !== 'same' && other && other.type !== 'same';
  if (!isPaired || Math.max(row.text.length, other.text.length) > MAX_HIGHLIGHTED_LENGTH) return <Code tokens={tokens} />;
  const isOld = row.type === 'old';
  const parts = isOld ? diffWordsWithSpace(row.text, other.text) : diffWordsWithSpace(other.text, row.text);
  // Two lines that only happen to stand beside each other would be marked all over.
  const common = parts.reduce((sum, part) => (part.added || part.removed ? sum : sum + part.value.trim().length), 0);
  if (common < MIN_COMMON * Math.min(row.text.trim().length, other.text.trim().length)) return <Code tokens={tokens} />;
  let start = 0;
  return parts.map((part, index) => {
    if (part.added ? isOld : part.removed && !isOld) return null;
    const code = <Code key={index} tokens={sliceTokens(tokens, start, start + part.value.length)} />;
    start += part.value.length;
    return part.added || part.removed ? <mark key={index}>{code}</mark> : code;
  });
}

function Side({ side, row, other, tone, tokens, blocks }: { side: 'left' | 'right'; row?: DiffRow; other?: DiffRow; tone: Tone; tokens: Tokens; blocks?: BlockControls }) {
  if (!row) return <div className="side side-empty" data-side={side} />;
  return (
    <div className="side" data-side={side} data-type={tone} data-row={rowKey(row)} data-picked={blocks?.selected.has(rowKey(row)) || undefined}>
      <span className="side-text">
        <Words row={row} other={other} tokens={tokensOf(row, tokens)} />
        <NoNewline row={row} />
      </span>
    </div>
  );
}

/** What stands on this side in plain words, and Git's own word for it. */
export type ColumnTitle = { name: string; note?: string };

/** The two versions row by row, with a gap where one has nothing. Its rows can differ in height, so long lines can wrap. */
export function WrappedSplitView(props: SplitProps) {
  const { lines, tokens, left, right, blocks, zoom } = props;
  const blockAt = (index: number) => {
    const row = lines[index]?.old ?? lines[index]?.new;
    return row && row.type !== 'same' ? row.block : undefined;
  };
  const { scroller, virtualizer, view } = useRows(lines.length, [], zoom);
  const items = virtualizer.getVirtualItems();
  const changeNav = useChangeNav(view, changeStarts(lines.map((line) => line.old !== line.new)), props.nav, (index) => lines[index]);
  const { jump } = props;
  useLayoutEffect(() => {
    if (jump) virtualizer.scrollToIndex(lines.findIndex((line) => line.old === jump.row || line.new === jump.row), { align: 'center' });
  }, [jump?.id]);
  return (
    <div className={`split wrapped${blocks ? ' split-with-actions' : ''}`} style={splitStyle(props.divider.share)} data-testid="diff-view-split">
      {changeNav}
      <SplitHeader left={left} right={right} />
      <div className="split-body">
        <div className="code" ref={scroller}>
          <div className="code-space" style={{ height: virtualizer.getTotalSize() }}>
            {items.map((item) => {
              const line = lines[item.index];
              if (!line) return null;
              const block = blockAt(item.index);
              const isFirst = block !== undefined && blockAt(item.index - 1) !== block;
              const tone = toneOf(line);
              return (
                <div
                  key={item.key}
                  data-index={item.index}
                  ref={virtualizer.measureElement}
                  className="code-line split-row"
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  {/* Every row fills all its columns, so nothing in one of them can move the others. */}
                  <Side side="left" row={line.old} other={line.new} tone={tone} tokens={tokens} blocks={blocks} />
                  <span className="split-action" data-type={tone}>
                    {blocks && isFirst ? (
                      <BlockButton block={block} action={blocks.group === 'staged' ? 'unstage' : 'discard'} controls={blocks}>
                        <RiArrowRightDoubleLine />
                      </BlockButton>
                    ) : null}
                  </span>
                  {line.old ? (
                    <LineNumber row={line.old} side="old" tone={tone} isSelected={blocks?.selected.has(rowKey(line.old))} onSelect={blocks?.onSelect} />
                  ) : (
                    <span className="line-no" data-type={tone} />
                  )}
                  <span />
                  {line.new ? (
                    <LineNumber row={line.new} tone={tone} isSelected={blocks?.selected.has(rowKey(line.new))} onSelect={blocks?.onSelect} />
                  ) : (
                    <span className="line-no" data-type={tone} />
                  )}
                  <span className="split-action" data-type={tone}>
                    {blocks?.group === 'unstaged' && isFirst ? (
                      <BlockButton block={block} action="stage" controls={blocks}>
                        <RiArrowLeftDoubleLine />
                      </BlockButton>
                    ) : null}
                  </span>
                  <Side side="right" row={line.new} other={line.old} tone={tone} tokens={tokens} blocks={blocks} />
                </div>
              );
            })}
          </div>
        </div>
        <Overview lines={lines} />
        <SplitDivider onChange={props.divider.onChange} />
      </div>
    </div>
  );
}

/** The part of the room for code that the old side has. */
export type Divider = { share: number; onChange: (share: number) => void };
export type SplitProps = ViewProps & { lines: SplitLine[]; left: ColumnTitle; right: ColumnTitle; divider: Divider };

// Enough of either side to see what is there.
const MIN_SHARE = 0.12;

const columnsFor = (share: number): Record<`--${string}`, string> => {
  const old = Math.max(MIN_SHARE, Math.min(share, 1 - MIN_SHARE)) * 100;
  return { '--old': `${old}fr`, '--new': `${100 - old}fr` };
};
export const splitStyle = (share: number): CSSProperties & Record<`--${string}`, string> => columnsFor(share);

/** The edge between the two sides, laid over the room between their line numbers. */
export function SplitDivider({ onChange }: Pick<Divider, 'onChange'>) {
  const row = useRef<HTMLDivElement>(null);
  /** The room for code on both sides, and all that stands between. */
  const measure = () => {
    const all = row.current?.getBoundingClientRect().width ?? 0;
    const code = (row.current?.firstElementChild?.getBoundingClientRect().width ?? 0) + (row.current?.lastElementChild?.getBoundingClientRect().width ?? 0);
    return { code: Math.max(1, code), between: all - code };
  };
  return (
    <div
      className="split-row split-divider"
      ref={row}
      onWheel={(event) => row.current?.parentElement?.querySelector('.code')?.scrollBy({ top: event.deltaY })}
    >
      <span />
      <Resizer
        testId="diff-split-resizer"
        label={t('diff.resizeSides')}
        axis="x"
        // The pointer is in the middle of what stands between. Only the columns move until it is let go.
        onDrag={(x) => {
          const { code, between } = measure();
          const view = row.current?.closest<HTMLElement>('.split');
          for (const [name, value] of Object.entries(columnsFor((x - between / 2) / code))) view?.style.setProperty(name, value);
        }}
        onResize={(size) => onChange(size === null ? 0.5 : Math.max(MIN_SHARE, Math.min(size / measure().code, 1 - MIN_SHARE)))}
      />
      <span />
    </div>
  );
}

export function SplitHeader({ left, right }: { left: ColumnTitle; right: ColumnTitle }) {
  return (
    <div className="split-row split-header">
      <Title side="left" title={left} />
      <span className="split-middle" />
      <Title side="right" title={right} />
    </div>
  );
}

/** Marks beside the scrollbar for where in the file the changes are. A long file is not measured again on each scroll. */
export const Overview = memo(({ lines }: { lines: SplitLine[] }) => {
  const tones = lines.map(toneOf);
  const starts = tones.flatMap((tone, line) => (tone !== 'same' && tone !== tones[line - 1] ? [line] : []));
  return (
    // A file shorter than the view has its marks beside its own lines.
    <div className="overview" style={{ height: `min(100%, ${lines.length}lh)` }} aria-hidden="true">
      {starts.map((start) => {
        const end = tones.findIndex((tone, line) => line > start && tone !== tones[start]);
        const length = (end < 0 ? tones.length : end) - start;
        return (
          <span
            key={start}
            data-type={tones[start]}
            style={{ top: `${(start / tones.length) * 100}%`, height: `max(4px, ${(length / tones.length) * 100}%)` }}
          />
        );
      })}
    </div>
  );
});

function Title({ side, title }: { side: 'left' | 'right'; title: ColumnTitle }) {
  return (
    <div className="split-title">
      <strong data-testid={`diff-split-${side}-title`}>{title.name}</strong>
      {title.note ? <span className="muted">{title.note}</span> : null}
    </div>
  );
}
