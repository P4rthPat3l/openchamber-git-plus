import { useMemo } from 'react';
import { useI18n } from './i18n.ts';
import { Tabs } from './kit.tsx';

export type ViewName = 'changes' | 'history' | 'stashes' | 'branch';
const TABS: { id: ViewName; key: 'tabs.changes' | 'tabs.history' | 'tabs.stashes' | 'tabs.compare' }[] = [
  { id: 'changes', key: 'tabs.changes' },
  { id: 'history', key: 'tabs.history' },
  { id: 'stashes', key: 'tabs.stashes' },
  { id: 'branch', key: 'tabs.compare' },
];

/** The views of one repository. They use the SDK's pill tabs with a recessed track. */
export function ViewTabs({ active, stashCount, onChange }: { active: ViewName; stashCount: number; onChange: (view: ViewName) => void }) {
  const { t } = useI18n();
  const items = useMemo(
    () => TABS.map((tab) => ({ id: tab.id, label: tab.id === 'stashes' && stashCount > 0 ? t('tabs.stashesCount', { count: stashCount }) : t(tab.key) })),
    [stashCount, t],
  );
  return (
    <Tabs
      testId="view-tab"
      className="view-tabs"
      ariaLabel={t('tabs.aria')}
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
