import type { Ref } from '../../contract.ts';
import { INTL_LOCALES } from '../../i18n/locale.ts';
import { getPanelLocale, t } from '../i18n.ts';
import type { GraphRow } from './graph.ts';

const LANE = 12;
const ROW = 40;
// More lines than this leave no room for the message in a narrow list.
const MAX_LANES = 8;
const COLORS = ['primary', 'info', 'success', 'warning', 'error'].map((name) => `var(--oc-${name})`);

const x = (lane: number) => LANE / 2 + 2 + lane * LANE;
const color = (lane: number) => COLORS[lane % COLORS.length];

/** From the middle of a row to its lower edge. */
const curve = (from: number, to: number) => `C${x(from)} ${ROW - 6} ${x(to)} ${ROW / 2 + 6} ${x(to)} ${ROW}`;

/** The part of the branch lines that belongs to one row. */
export function GraphCell({ row, lanes }: { row: GraphRow; lanes: number }) {
  const width = Math.min(lanes, MAX_LANES) * LANE + 4;
  const middle = ROW / 2;
  return (
    <svg className="graph" viewBox={`0 0 ${width} ${ROW}`} style={{ width: `calc(${width}rem / 14)` }} aria-hidden="true">
      {row.passing.map(({ from, to }) => (
        <path key={`passing-${from}`} d={`M${x(from)} 0V${middle}${curve(from, to)}`} stroke={color(from)} />
      ))}
      {row.hasChild ? <path d={`M${x(row.lane)} 0V${middle}`} stroke={color(row.lane)} /> : null}
      {row.parents.map((lane) => (
        <path
          key={`parent-${lane}`}
          d={`M${x(row.lane)} ${middle}${curve(row.lane, lane)}`}
          stroke={color(Math.max(lane, row.lane))}
        />
      ))}
      <circle cx={x(row.lane)} cy={middle} r={4} fill={row.parents.length > 1 ? 'var(--oc-bg)' : color(row.lane)} stroke={color(row.lane)} />
    </svg>
  );
}

/** The lines that go on through a heading between two commits. */
export function GraphGap({ through, lanes }: { through: number[]; lanes: number }) {
  const width = Math.min(lanes, MAX_LANES) * LANE + 4;
  return (
    <svg className="graph" viewBox={`0 0 ${width} ${ROW}`} preserveAspectRatio="none" style={{ width: `calc(${width}rem / 14)` }} aria-hidden="true">
      {through.map((lane) => (
        <path key={lane} d={`M${x(lane)} 0V${ROW}`} stroke={color(lane)} />
      ))}
    </svg>
  );
}

export function RefChips({ refs, max }: { refs: Ref[]; max: number }) {
  if (refs.length === 0) return null;
  return (
    <span className="refs" title={refs.map(({ name }) => name).join('\n')}>
      {refs.slice(0, max).map(({ kind, name }) => (
        <span key={`${kind}:${name}`} className="ref" data-kind={kind}>
          {name}
        </span>
      ))}
      {refs.length > max ? <span className="ref ref-more">+{refs.length - max}</span> : null}
    </span>
  );
}

/** Such as now, 5m, 3h, 2d, and the date after a month. */
export function ago(time: number): string {
  const minutes = Math.max(0, Math.floor((Date.now() / 1000 - time) / 60));
  if (minutes === 0) return t('history.now');
  if (minutes < 60) return t('history.minutes', { count: minutes });
  if (minutes < 24 * 60) return t('history.hours', { count: Math.floor(minutes / 60) });
  if (minutes < 30 * 24 * 60) return t('history.days', { count: Math.floor(minutes / 60 / 24) });
  return new Date(time * 1000).toLocaleDateString(INTL_LOCALES[getPanelLocale()]);
}

/** The heading a commit stands under. Older ones share a month, as a heading for each day would double the list. */
export function dayLabel(time: number): string {
  const date = new Date(time * 1000);
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  if (date >= start) return t('history.today');
  start.setDate(start.getDate() - 1);
  if (date >= start) return t('history.yesterday');
  start.setDate(start.getDate() - 5);
  if (date >= start) return t('history.last7Days');
  return date.toLocaleDateString(INTL_LOCALES[getPanelLocale()], { month: 'long', year: 'numeric' });
}
