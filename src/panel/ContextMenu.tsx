import { moveListSelection, navigationKey } from '@openchamber/sdk/ui';
import { Fragment, useEffect, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent } from 'react';
import { t } from './i18n.ts';

export type MenuItem = { id: string; /** A line sets it and what follows apart. */ startsGroup?: boolean; label: string; /** Such as why the item is off. */ hint?: string; /** Set for a setting that the item turns on and off. */ isChecked?: boolean; /** The key that does the same, shown beside the label. */ shortcut?: string; testId: string; isDestructive?: boolean; isDisabled?: boolean; onPick: () => void };
/** `origin` gets the focus back. */
export type MenuAt = { x: number; y: number; /** `y` is where it ends, for a button at the bottom of the frame. */ isAbove?: boolean; origin: HTMLElement; items: MenuItem[] };

/** Opens a menu from a row by right click, or by the keys for one. */
export function menuProps(open: (x: number, y: number, origin: HTMLElement) => void) {
  return {
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      event.preventDefault();
      open(event.clientX, event.clientY, event.currentTarget);
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
      event.preventDefault();
      const box = event.currentTarget.getBoundingClientRect();
      open(box.left + 24, box.bottom, event.currentTarget);
    },
  };
}

/** The menu of one file that can only be read about, such as in a commit. */
export const historyMenu = (x: number, y: number, origin: HTMLElement, onPick: () => void): MenuAt => ({
  x,
  y,
  origin,
  items: [{ id: 'history', testId: 'context-menu-history-button', label: t('changes.showHistory'), onPick }],
});

/** The right-click menu of a row. It borrows the kit's popup classes, which only come with a menu button. */
export function ContextMenu({ at, onClose }: { at: MenuAt; onClose: () => void }) {
  const menu = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;
    element.style.left = `${Math.max(4, Math.min(at.x, window.innerWidth - element.offsetWidth - 4))}px`;
    element.style.top = `${Math.max(4, Math.min(at.isAbove ? at.y - element.offsetHeight : at.y, window.innerHeight - element.offsetHeight - 4))}px`;
    element.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  }, [at]);

  useEffect(() => {
    const closeOutside = (event: Event) => {
      if (event.target instanceof Node && menu.current?.contains(event.target)) return;
      onClose();
    };
    document.addEventListener('pointerdown', closeOutside, true);
    window.addEventListener('scroll', closeOutside, true);
    window.addEventListener('resize', onClose);
    window.addEventListener('blur', onClose);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      window.removeEventListener('scroll', closeOutside, true);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);

  const leave = () => {
    onClose();
    at.origin.focus({ preventScroll: true });
  };

  return (
    <div
      className="oc-sdk oc-sdk-popup context-menu"
      role="menu"
      data-testid="context-menu"
      ref={menu}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        // The menu is drawn inside the list, whose own keys would move to another file.
        event.stopPropagation();
        if (event.key === 'Escape' || event.key === 'Tab') {
          event.preventDefault();
          return leave();
        }
        const step = navigationKey(event);
        if (!step) return;
        event.preventDefault();
        const items = at.items.map(({ id, isDisabled }) => ({ id, disabled: isDisabled }));
        const current = document.activeElement instanceof HTMLElement ? (document.activeElement.dataset.id ?? null) : null;
        const next = moveListSelection(items, current, step);
        menu.current?.querySelector<HTMLElement>(`[data-id="${next}"]`)?.focus();
      }}
    >
      {at.items.map((item) => (
        <Fragment key={item.id}>
          {item.startsGroup ? <div className="oc-sdk-separator" role="separator" /> : null}
          <button
            type="button"
            role={item.isChecked === undefined ? 'menuitem' : 'menuitemcheckbox'}
            aria-checked={item.isChecked}
            className="oc-sdk-option"
            data-id={item.id}
            data-destructive={item.isDestructive}
            data-testid={item.testId}
            disabled={item.isDisabled}
            onClick={() => {
              leave();
              item.onPick();
            }}
          >
            <span className="oc-sdk-option-label">{item.label}</span>
            {item.hint ? <span className="oc-sdk-option-hint">{item.hint}</span> : null}
            {item.shortcut ? <kbd className="keycap">{item.shortcut}</kbd> : null}
          </button>
        </Fragment>
      ))}
    </div>
  );
}
