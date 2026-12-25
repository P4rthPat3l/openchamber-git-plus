import type { LogCommit } from '../../contract.ts';

export type GraphRow = {
  /** The column of the commit's dot. */
  lane: number;
  /** A line reaches the dot from the row above. */
  hasChild: boolean;
  /** Columns whose line passes by, and the column each one leaves in. */
  passing: { from: number; to: number }[];
  /** Columns the lines to the parents leave in. */
  parents: number[];
};

/** The columns a line leaves a row in, which go on through a heading below it. */
export const lanesBelow = ({ passing, parents }: GraphRow) => [...new Set([...passing.map(({ to }) => to), ...parents])];

/** Gives each commit a column. Each open column waits for one commit, the parent of the ones above it. */
export function layoutGraph(commits: Pick<LogCommit, 'oid' | 'parents'>[]): GraphRow[] {
  const waiting: (string | null)[] = [];
  const free = () => {
    const index = waiting.indexOf(null);
    return index < 0 ? waiting.length : index;
  };
  return commits.map(({ oid, parents }) => {
    const known = waiting.indexOf(oid);
    const lane = known < 0 ? free() : known;
    waiting[lane] = null;
    const passing = waiting.flatMap((commit, index) => (commit === null ? [] : [{ from: index, to: index }]));
    const lanes = parents.map((parent, index) => {
      const open = waiting.indexOf(parent);
      if (index === 0 && open > lane) {
        // The line further left goes on, and the other one joins it. That keeps the main line at the edge.
        waiting[open] = null;
        waiting[lane] = parent;
        for (const line of passing) if (line.from === open) line.to = lane;
        return lane;
      }
      if (open >= 0) return open;
      const next = index === 0 ? lane : free();
      waiting[next] = parent;
      return next;
    });
    return { lane, hasChild: known >= 0, passing, parents: lanes };
  });
}
