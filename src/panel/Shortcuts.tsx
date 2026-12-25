import type { PanelKey } from './i18n.ts';
import { useI18n } from './i18n.ts';

type Shortcut = { label: PanelKey; keys: string[] };

const CTRL = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl';

const SECTIONS: { title: PanelKey; items: Shortcut[] }[] = [
  {
    title: 'shortcuts.files.title',
    items: [
      { label: 'shortcuts.files.move', keys: ['↑', '/', '↓'] },
      { label: 'shortcuts.files.ends', keys: ['Home', '/', 'End'] },
      { label: 'shortcuts.files.stage', keys: ['Space'] },
      { label: 'shortcuts.files.menu', keys: ['Shift', '+', 'F10'] },
    ],
  },
  {
    title: 'shortcuts.diff.title',
    items: [
      { label: 'shortcuts.diff.find', keys: [CTRL, '+', 'F'] },
      { label: 'shortcuts.diff.next', keys: ['Enter', '/', 'Shift', '+', 'Enter'] },
      { label: 'shortcuts.diff.lines', keys: ['↑', '/', '↓'] },
      { label: 'shortcuts.diff.select', keys: ['Enter', '/', 'Space'] },
      { label: 'shortcuts.diff.extend', keys: ['Shift', '+', '↑', '/', '↓', '/', 'Enter'] },
      { label: 'shortcuts.diff.actions', keys: ['Tab'] },
      { label: 'shortcuts.diff.clear', keys: ['Esc'] },
    ],
  },
  {
    title: 'shortcuts.commits.title',
    items: [
      { label: 'shortcuts.commits.commit', keys: [CTRL, '+', 'Enter'] },
      { label: 'shortcuts.commits.move', keys: ['Alt', '+', '↑', '/', '↓'] },
    ],
  },
  {
    title: 'shortcuts.menus.title',
    items: [
      { label: 'shortcuts.menus.move', keys: ['↑', '/', '↓'] },
      { label: 'shortcuts.menus.tabs', keys: ['←', '/', '→'] },
      { label: 'shortcuts.menus.choose', keys: ['Enter', '/', 'Space'] },
      { label: 'shortcuts.menus.confirm', keys: ['Enter'] },
      { label: 'shortcuts.menus.close', keys: ['Esc'] },
    ],
  },
];

/** The keys the extension answers, grouped by where they work. */
export function ShortcutList() {
  const { t } = useI18n();
  return (
    <div className="shortcuts-list" data-testid="shortcuts-list">
      {SECTIONS.map((section) => (
        <section key={section.title} className="shortcut-group">
          <h3>{t(section.title)}</h3>
          <dl>
            {section.items.map((item) => (
              <div key={item.label} className="shortcut-row">
                <dt>{t(item.label)}</dt>
                <dd className="shortcut-keys">
                  {item.keys.map((key, index) =>
                    key === '+' || key === '/' ? (
                      <span key={index} className="shortcut-join" aria-hidden="true">
                        {key}
                      </span>
                    ) : (
                      <kbd key={index} className="keycap">
                        {key}
                      </kbd>
                    ),
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
