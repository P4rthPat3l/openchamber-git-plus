import { useMemo } from 'react';
import { Tabs } from './kit.tsx';

export type ViewName = 'changes' | 'history' | 'stashes' | 'branch';
const TABS: { id: ViewName; label: string }[] = [
  { id: 'changes', label: 'Changes' },
  { id: 'history', label: 'History' },
  { id: 'stashes', label: 'Stashes' },
  { id: 'branch', label: 'Compare' },
];

/** The views of one repository. They use the SDK's pill tabs with a recessed track. */
export function ViewTabs({ active, stashCount, onChange }: { active: ViewName; stashCount: number; onChange: (view: ViewName) => void }) {
  const items = useMemo(() => TABS.map((tab) => (tab.id === 'stashes' && stashCount > 0 ? { ...tab, label: `Stashes ${stashCount}` } : tab)), [stashCount]);
  return (
    <Tabs
      testId="view-tab"
      className="view-tabs"
      ariaLabel="Views"
      items={items}
      activeId={active}
      trackBackground
      onChange={(id) => {
        const next = TABS.find((tab) => tab.id === id);
        if (next) onChange(next.id);
      }}
    />
  );
}
