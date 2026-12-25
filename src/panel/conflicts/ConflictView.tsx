import { RiCheckLine } from '@remixicon/react';
import { useMemo, useRef, type ReactNode, type RefObject } from 'react';
import type { ConflictBlock, DiffRow } from '../../contract.ts';
import { t } from '../i18n.ts';
import { Code, tokensOf, useChangeNav, useRows, useTextWidth, type ChangeNav } from '../diff/DiffView.tsx';
import { highlightRows } from '../diff/highlight.ts';
import { changeStarts } from '../diff/layout.ts';
import { TextButton } from '../kit.tsx';
import type { Choice, TextConflict } from './choices.ts';

/** The colours of a diff: green for the current side, blue for the incoming one. */
const TONES = { current: 'new', base: 'old', incoming: 'changed' };

type Side = 'current' | 'incoming';
type Item = { line: number } | { block: ConflictBlock; index: number };

/** The places in the file between two marker lines. */
const between = (from: number, to: number) => Array.from({ length: to - from - 1 }, (_, index) => from + 1 + index);
const sideLines = ({ start, base, middle, end }: ConflictBlock, side: Side) => (side === 'current' ? between(start, base ?? middle) : between(middle, end));
/** The lines a choice puts into the file, by their places in it. */
const chosenLines = (block: ConflictBlock, choice: 'current' | 'incoming' | 'both') =>
  choice === 'both' ? [...sideLines(block, 'current'), ...sideLines(block, 'incoming')] : sideLines(block, choice);

/** A file in conflict. Each conflict shows both sides and the result that is chosen between them. */
export function ConflictView(props: {
  path: string;
  answer: TextConflict;
  current: string;
  incoming: string;
  choices: (Choice | undefined)[];
  drafts: (string | undefined)[];
  onChoose: (conflict: number, choice: Choice | undefined, draft?: string) => void;
  /** Set where the first conflict takes the focus once it is drawn. */
  focusFirst: RefObject<boolean>;
  nav: ChangeNav;
  isWrapped: boolean;
}) {
  const { path, answer, choices, drafts, onChoose, focusFirst, nav, isWrapped } = props;
  const { lines, isUtf8 } = answer;
  const rows = useMemo(
    () =>
      lines.map(({ text, side, isMarker }, index): DiffRow => {
        const no = index + 1;
        // Each side is coloured as the file it comes from. A marker is no code, and would throw off the colours.
        if (side === 'current' && !isMarker) return { type: 'old', oldNo: no, text, block: 0 };
        if (side === 'incoming' && !isMarker) return { type: 'new', newNo: no, text, block: 0 };
        return { type: 'same', oldNo: no, newNo: no, text: isMarker || side === 'base' ? '' : text };
      }),
    [lines],
  );
  const tokens = useMemo(() => highlightRows(path, rows), [path, rows]);
  // Where the markers do not pair up, the file is shown as it is, markers and all.
  const items = useMemo<Item[]>(() => {
    const list: Item[] = [];
    let next = 0;
    const addLines = (to: number) => {
      for (; next < to; next += 1) list.push({ line: next });
    };
    (answer.conflicts ?? []).forEach((block, index) => {
      addLines(block.start);
      list.push({ block, index });
      next = block.end + 1;
    });
    addLines(lines.length);
    return list;
  }, [answer]);
  const texts = useMemo(() => items.flatMap((item) => ('line' in item ? [lines[item.line]?.text ?? ''] : [])), [items]);
  const typedRows = items.flatMap((item, row) => ('block' in item && typeof choices[item.index] === 'object' ? [row] : []));
  const { scroller, virtualizer, view } = useRows(items.length, typedRows);
  const width = useTextWidth(scroller, texts);
  const starts = answer.conflicts
    ? items.flatMap((item, index) => ('block' in item ? [index] : []))
    : changeStarts(lines.map(({ side }) => side !== null));
  const changeNav = useChangeNav(
    view,
    starts,
    nav,
    (index) => {
      const item = items[index];
      if (!item) return undefined;
      const no = ('line' in item ? item.line : item.block.start) + 1;
      const row: DiffRow = { type: 'same', oldNo: no, newNo: no, text: '' };
      return { old: row, new: row };
    },
    'conflict',
    // A conflict is tall, so fewer lines stay above it than above a change.
    2,
  );
  // The text box that was just asked for takes the focus once it is drawn.
  const editing = useRef<number>(null);
  // The lines of a side do not change while it is typed, and drawing thousands of them again would slow each key.
  const drawn = useMemo(() => new Map<string, ReactNode>(), [answer, tokens]);

  return (
    <div className={isWrapped ? 'code unified wrapped' : 'code unified'} data-testid="conflict-view" ref={scroller}>
      {changeNav}
      <div className="code-space" style={{ height: virtualizer.getTotalSize(), minWidth: isWrapped ? undefined : `calc(${width}px + 6rem)` }}>
        {virtualizer.getVirtualItems().map((virtual) => {
          const item = items[virtual.index];
          if (!item) return null;
          return (
            <div
              key={virtual.key}
              data-index={virtual.index}
              ref={virtualizer.measureElement}
              className="code-line"
              style={{ transform: `translateY(${virtual.start}px)` }}
            >
              {'line' in item ? renderLine(item.line) : renderConflict(item.block, item.index)}
            </div>
          );
        })}
      </div>
    </div>
  );

  // Plain functions rather than components, so that a choice does not mount the lines and the text box anew.
  function renderLine(index: number) {
    const line = lines[index];
    const row = rows[index];
    if (!line || !row) return null;
    const { text, side, isMarker } = line;
    const type = side ? TONES[side] : 'same';
    return (
      <div className="unified-row" key={index}>
        <span className="line-no" data-type={type}>
          {index + 1}
        </span>
        <span className="text" data-type={type}>
          {/* The original text is on neither side, so it has no colours of its own. */}
          {isMarker ? <span className="muted">{text}</span> : side === 'base' ? text : <Code tokens={tokensOf(row, tokens)} />}
        </span>
      </div>
    );
  }

  function codeLines(places: number[]): ReactNode {
    const key = `${places[0]}:${places.at(-1)}:${places.length}`;
    let code = drawn.get(key);
    if (!code) {
      code = (
        <div className="conflict-code">
          <div className="conflict-rows">{places.map(renderLine)}</div>
        </div>
      );
      drawn.set(key, code);
    }
    return code;
  }

  function renderConflict(block: ConflictBlock, index: number) {
    const number = index + 1;
    const choice = choices[index];
    const typed = typeof choice === 'object' ? choice : undefined;
    const name = t('conflicts.blockName', { number, total: answer.conflicts?.length ?? 0 });
    const edit = () => {
      if (typed) return;
      const places = chosenLines(block, typeof choice === 'string' ? choice : 'both');
      editing.current = index;
      onChoose(index, { text: drafts[index] ?? places.map((place) => lines[place]?.text ?? '').join('\n'), before: choice });
    };
    const pick = (value: 'current' | 'incoming' | 'both', label: string, title: string) => (
      <TextButton
        testId={`conflict-pick-${value}-button-${number}`}
        title={title}
        isPressed={choice === value}
        onClick={() => onChoose(index, value, typed ? typed.text : drafts[index])}
      >
        {choice === value ? <RiCheckLine /> : null}
        {label}
      </TextButton>
    );
    const column = (side: Side) => (
      <div className="conflict-column" data-chosen={choice === side || choice === 'both'} data-testid={`conflict-${side}-side-${number}`}>
        <p className="conflict-column-head">
          <span title={side === 'current' ? props.current : props.incoming}>
            {side === 'current' ? t('conflicts.currentSide', { branch: props.current }) : t('conflicts.incomingSide', { branch: props.incoming })}
          </span>
        </p>
        {sideLines(block, side).length ? codeLines(sideLines(block, side)) : <p className="conflict-nothing">{t('conflicts.noLines')}</p>}
      </div>
    );
    let result: ReactNode;
    if (typed) {
      result = (
        <>
          <textarea
            className="conflict-text"
            data-testid={`conflict-textarea-${number}`}
            aria-label={t('conflicts.resultOf', { name })}
            value={typed.text}
            rows={typed.text.split('\n').length}
            wrap={isWrapped ? 'soft' : 'off'}
            spellCheck={false}
            ref={(element) => {
              if (!element || editing.current !== index) return;
              editing.current = null;
              element.focus();
            }}
            onChange={(event) => onChoose(index, { ...typed, text: event.target.value })}
          />
          {typed.text ? null : <p className="conflict-nothing">{t('conflicts.emptyResult')}</p>}
        </>
      );
    } else if (typeof choice === 'string') {
      const places = chosenLines(block, choice);
      result = places.length ? codeLines(places) : <p className="conflict-nothing">{t('conflicts.noResultLines')}</p>;
    } else {
      result = <p className="conflict-unsettled">{t('conflicts.notChosen')}</p>;
    }
    return (
      <section className="conflict-block" aria-label={name} data-testid={`conflict-block-${number}`}>
        <div className="conflict-tools">
          <span className="conflict-name">{name}</span>
          <span
            className="conflict-picks"
            role="group"
            aria-label={t('conflicts.resultOf', { name })}
            ref={(element) => {
              if (!element || index !== 0 || !focusFirst.current) return;
              focusFirst.current = false;
              element.querySelector('button')?.focus();
            }}
          >
            {pick('current', t('conflicts.current'), t('conflicts.useLines', { branch: props.current }))}
            {pick('incoming', t('conflicts.incoming'), t('conflicts.useLines', { branch: props.incoming }))}
            {pick('both', t('conflicts.both'), t('conflicts.useBoth', { branch: props.current }))}
            <TextButton
              testId={`conflict-edit-button-${number}`}
              title={isUtf8 ? t('conflicts.typeResult') : t('conflicts.notUtf8')}
              disabled={!isUtf8}
              isPressed={Boolean(typed)}
              onClick={edit}
            >
              {typed ? <RiCheckLine /> : null}
              {t('conflicts.edit')}
            </TextButton>
          </span>
        </div>
        {block.base === undefined ? null : (
          <div className="conflict-original" data-testid={`conflict-original-${number}`}>
            <p className="conflict-column-head">{t('conflicts.original')}</p>
            {codeLines(between(block.base, block.middle))}
          </div>
        )}
        <div className="conflict-columns">
          {column('current')}
          <div className="conflict-column" data-settled={choice !== undefined} data-testid={`conflict-result-${number}`}>
            <p className="conflict-column-head">
              <span>{t('conflicts.result')}</span>
              {typed ? (
                <button
                  type="button"
                  className="link-button"
                  data-testid={`conflict-cancel-edit-button-${number}`}
                  onClick={(event) => {
                    // This button goes with the edit, so the one that started it takes the focus.
                    event.currentTarget.closest('section')?.querySelector<HTMLElement>(`[data-testid="conflict-edit-button-${number}"]`)?.focus();
                    onChoose(index, typed.before);
                  }}
                >
                  {t('conflicts.cancelEdit')}
                </button>
              ) : null}
            </p>
            {result}
          </div>
          {column('incoming')}
        </div>
      </section>
    );
  }
}
