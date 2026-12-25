type Shortcut = { label: string; keys: string[] };

const CTRL = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl';

const SECTIONS: { title: string; items: Shortcut[] }[] = [
  {
    title: 'Files and history',
    items: [
      { label: 'Move through files, commits or branch names', keys: ['↑', '/', '↓'] },
      { label: 'First or last item', keys: ['Home', '/', 'End'] },
      { label: 'Stage or unstage the focused file', keys: ['Space'] },
      { label: 'Open the context menu', keys: ['Shift', '+', 'F10'] },
    ],
  },
  {
    title: 'Diff',
    items: [
      { label: 'Find in the open diff', keys: [CTRL, '+', 'F'] },
      { label: 'Next or previous match in Find', keys: ['Enter', '/', 'Shift', '+', 'Enter'] },
      { label: 'Move between changed lines', keys: ['↑', '/', '↓'] },
      { label: 'Select or deselect a changed line', keys: ['Enter', '/', 'Space'] },
      { label: 'Extend the selected lines', keys: ['Shift', '+', '↑', '/', '↓', '/', 'Enter'] },
      { label: 'Go to the selected lines’ actions', keys: ['Tab'] },
      { label: 'Clear the selected lines', keys: ['Esc'] },
    ],
  },
  {
    title: 'Commits',
    items: [
      { label: 'Commit or continue from the message box', keys: [CTRL, '+', 'Enter'] },
      { label: 'Move a commit up or down in Edit commits', keys: ['Alt', '+', '↑', '/', '↓'] },
    ],
  },
  {
    title: 'Menus, tabs and dialogs',
    items: [
      { label: 'Move through items', keys: ['↑', '/', '↓'] },
      { label: 'Switch repository tabs', keys: ['←', '/', '→'] },
      { label: 'Choose the focused menu item', keys: ['Enter', '/', 'Space'] },
      { label: 'Confirm a dialog field', keys: ['Enter'] },
      { label: 'Close a menu, dialog or Find', keys: ['Esc'] },
    ],
  },
];

/** The keys the extension answers, grouped by where they work. */
export function ShortcutList() {
  return (
    <div className="shortcuts-list" data-testid="shortcuts-list">
      {SECTIONS.map((section) => (
        <section key={section.title} className="shortcut-group">
          <h3>{section.title}</h3>
          <dl>
            {section.items.map((item) => (
              <div key={item.label} className="shortcut-row">
                <dt>{item.label}</dt>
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
