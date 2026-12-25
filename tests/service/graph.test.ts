import { expect, test } from 'bun:test';
import { layoutGraph } from '../../src/panel/history/graph.ts';

const commits = (...lines: string[]) =>
  lines.map((line) => {
    const [oid = '', ...parents] = line.split(' ');
    return { oid, parents };
  });
const straight = (...lanes: number[]) => lanes.map((lane) => ({ from: lane, to: lane }));

test('a merge opens a second line that joins the first one again', () => {
  expect(layoutGraph(commits('m a b', 'b base', 'a base', 'base'))).toEqual([
    { lane: 0, hasChild: false, passing: [], parents: [0, 1] },
    { lane: 1, hasChild: true, passing: straight(0), parents: [1] },
    // The line on the left goes on, and the other one bends into it.
    { lane: 0, hasChild: true, passing: [{ from: 1, to: 0 }], parents: [0] },
    { lane: 0, hasChild: true, passing: [], parents: [] },
  ]);
});

test('every line that leaves a row arrives in the next one, and a freed column is used again', () => {
  const rows = layoutGraph(commits('m1 a b', 'x c', 'b c', 'a m2', 'm2 d e', 'c d', 'e d', 'd', 'root'));
  rows.forEach((row, index) => {
    const next = rows[index + 1];
    if (!next) return;
    const leaving = new Set([...row.passing.map(({ to }) => to), ...row.parents]);
    const arriving = new Set([...next.passing.map(({ from }) => from), ...(next.hasChild ? [next.lane] : [])]);
    expect([...arriving].sort()).toEqual([...leaving].sort());
  });
  expect(Math.max(...rows.map(({ lane }) => lane))).toBe(2);
  expect(rows.at(-1)).toEqual({ lane: 0, hasChild: false, passing: [], parents: [] });
});
