import type { BlockRequest, DiffRow } from '../../contract.ts';

const CONTEXT = 3;

export type UnifiedLine = { kind: 'hidden'; text: string } | { kind: 'row'; row: DiffRow };
export type SplitLine = { old?: DiffRow; new?: DiffRow };

/** Changed rows with three lines around them. A label counts the lines left out before each run. */
export function unifiedLines(rows: DiffRow[]): UnifiedLine[] {
  const shown = Array.from(rows, () => false);
  rows.forEach((row, index) => {
    if (row.type !== 'same') shown.fill(true, Math.max(0, index - CONTEXT), Math.min(rows.length, index + CONTEXT + 1));
  });

  const lines: UnifiedLine[] = [];
  let start = shown.indexOf(true);
  let hiddenFrom = 0;
  while (start >= 0) {
    let end = start;
    while (shown[end]) end += 1;
    const hidden = start - hiddenFrom;
    if (hidden > 0) lines.push({ kind: 'hidden', text: `${hidden.toLocaleString('en-US')} unmodified ${hidden === 1 ? 'line' : 'lines'}` });
    for (const row of rows.slice(start, end)) lines.push({ kind: 'row', row });
    hiddenFrom = end;
    start = shown.indexOf(true, end);
  }
  return lines;
}

/** The line each run of changed lines starts on. */
export function changeStarts(isChanged: boolean[]): number[] {
  return isChanged.flatMap((changed, line) => (changed && !isChanged[line - 1] ? [line] : []));
}

/** Every line, with the removed and added lines of one block side by side. */
export function splitLines(rows: DiffRow[]): SplitLine[] {
  const lines: SplitLine[] = [];
  let index = 0;
  while (index < rows.length) {
    const row = rows[index];
    if (!row) break;
    if (row.type === 'same') {
      lines.push({ old: row, new: row });
      index += 1;
      continue;
    }
    const removed: DiffRow[] = [];
    const added: DiffRow[] = [];
    for (let next = rows[index]; next && next.type !== 'same' && next.block === row.block; next = rows[(index += 1)]) {
      (next.type === 'old' ? removed : added).push(next);
    }
    for (let line = 0; line < Math.max(removed.length, added.length); line += 1) {
      lines.push({ old: removed[line], new: added[line] });
    }
  }
  return lines;
}

/** One block as a `-U0` hunk header counts it: an empty side starts at the line before the block. */
export function blockRange(rows: DiffRow[], block: number): BlockRequest['block'] {
  const range = { oldStart: 0, oldCount: 0, newStart: 0, newCount: 0 };
  for (const row of rows) {
    if (row.type === 'same') {
      if (range.oldCount || range.newCount) break;
      range.oldStart = row.oldNo;
      range.newStart = row.newNo;
    } else if (row.type === 'old') {
      if (row.block !== block) range.oldStart = row.oldNo;
      else {
        if (!range.oldCount) range.oldStart = row.oldNo;
        range.oldCount += 1;
      }
    } else if (row.block !== block) range.newStart = row.newNo;
    else {
      if (!range.newCount) range.newStart = row.newNo;
      range.newCount += 1;
    }
  }
  return range;
}

export type Tone = 'same' | 'old' | 'new' | 'changed';

/** How a line of the split view is coloured. A line that stands beside its new version is changed, not removed and added. */
export function toneOf({ old, new: added }: SplitLine): Tone {
  if (old?.type === 'old') return added ? 'changed' : 'old';
  return added?.type === 'new' ? 'new' : 'same';
}

export type Span = { start: number; count: number };
/** A run of unchanged lines, or one block. `at` and `count` are in lines of the split view, the others in lines of each side. */
export type Segment = { block?: number; tone: Tone; at: number; count: number; left: Span; right: Span };
/** One line of one side. `blockTone` colours what belongs to the whole block. */
export type Cell = { row: DiffRow; other?: DiffRow; tone: Tone; blockTone: Tone };

/** Takes the two sides of the split view apart, so that each has its own lines only. */
export function connect(lines: SplitLine[]): { cells: { left: Cell[]; right: Cell[] }; segments: Segment[] } {
  const cells: { left: Cell[]; right: Cell[] } = { left: [], right: [] };
  const segments: Segment[] = [];
  for (let at = 0; at < lines.length; ) {
    const blockAt = (index: number) => {
      const row = lines[index]?.old ?? lines[index]?.new;
      return row && row.type !== 'same' ? row.block : undefined;
    };
    const block = blockAt(at);
    let end = at + 1;
    while (end < lines.length && blockAt(end) === block) end += 1;
    const run = lines.slice(at, end);
    const hasOld = run.some((line) => line.old);
    const hasNew = run.some((line) => line.new);
    const blockTone: Tone = block === undefined ? 'same' : hasOld && hasNew ? 'changed' : hasOld ? 'old' : 'new';
    const [left, right] = [cells.left.length, cells.right.length];
    for (const line of run) {
      const tone = toneOf(line);
      if (line.old) cells.left.push({ row: line.old, other: line.new, tone, blockTone });
      if (line.new) cells.right.push({ row: line.new, other: line.old, tone, blockTone });
    }
    segments.push({
      block,
      tone: blockTone,
      at,
      count: run.length,
      left: { start: left, count: cells.left.length - left },
      right: { start: right, count: cells.right.length - right },
    });
    at = end;
  }
  return { cells, segments };
}

/** The place on one side that belongs to a place in the split view. The shorter side of a block moves slower. */
export function sideLine(segments: Segment[], at: number, side: 'left' | 'right'): number {
  const segment = segments.findLast((candidate) => candidate.at <= at);
  if (!segment) return 0;
  const span = segment[side];
  return span.start + Math.min(1, (at - segment.at) / segment.count) * span.count;
}

/** The other way round: the place in the split view where a side stands at its line `line`. */
export function atLine(segments: Segment[], line: number, side: 'left' | 'right'): number {
  const segment = segments.find((candidate) => line < candidate[side].start + candidate[side].count) ?? segments.at(-1);
  if (!segment) return 0;
  const span = segment[side];
  return segment.at + (span.count && Math.max(0, line - span.start) / span.count) * segment.count;
}
