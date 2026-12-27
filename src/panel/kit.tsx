import {
  filterSelectOptions,
  mountBanner,
  mountButton,
  mountCheckbox,
  mountMenu,
  mountSearchField,
  mountSelect,
  mountSpinner,
  mountTabs,
  type BannerProps,
  type ButtonProps,
  type CheckboxProps,
  type Handle,
  type MenuProps,
  type SearchFieldProps,
  type SelectProps,
  type SpinnerProps,
  type TabsHandle,
  type TabsProps,
} from '@openchamber/sdk/ui';
import { RiArrowDownSLine, RiCheckLine, RiCloseLine } from '@remixicon/react';
import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from 'react';
import { t } from './i18n.ts';
import { toFailure, type Host } from './service.ts';

/** Mounts an SDK control once, then passes new props to it. */
function useKit<Props>(mount: (root: Element, props: Props) => Handle<Props>, props: Props) {
  const ref = useRef<HTMLSpanElement>(null);
  const handle = useRef<Handle<Props>>(null);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const mounted = mount(ref.current, props);
    handle.current = mounted;
    return () => mounted.dispose();
    // Later props go through `update`, so mounting happens once.
  }, [mount]);
  useLayoutEffect(() => handle.current?.update(props));
  return ref;
}

/** Whether the frame matches a media query. */
export function useMatches(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    () => window.matchMedia(query).matches,
  );
}

type TestId = { testId: string };

export function Button({ testId, ...props }: ButtonProps & TestId) {
  return <span className="kit" data-testid={testId} ref={useKit(mountButton, props)} />;
}

export function Banner({ testId, ...props }: BannerProps & TestId) {
  return <span className="kit kit-wide" data-testid={testId} ref={useKit(mountBanner, props)} />;
}

export function CopyButton({ host, testId, label, text }: { host: Host; testId: string; label: string; text: string }) {
  const copy = () =>
    host.writeClipboard(text).catch((error) => host.toast({ kind: 'error', message: t('errors.couldNotCopy', { message: toFailure(error).message }) }));
  return <Button testId={testId} label={label} variant="outline" size="sm" onClick={() => void copy()} />;
}

/** The kit's button takes only a text label, so an icon button borrows its classes to get the same look. */
export function IconButton(
  props: TestId & {
    label: string;
    disabled?: boolean;
    isPressed?: boolean;
    onClick: (event: MouseEvent<HTMLButtonElement>) => void;
    children: ReactNode;
  },
) {
  return (
    <button
      type="button"
      className="oc-sdk oc-sdk-btn icon-button"
      data-variant="ghost"
      data-size="sm"
      data-testid={props.testId}
      aria-label={props.label}
      aria-pressed={props.isPressed}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

/** A button with the kit's look that can hold an icon beside its label. */
export function TextButton(
  props: TestId & { disabled?: boolean; isPrimary?: boolean; isPressed?: boolean; label?: string; title?: string; onClick: () => void; children: ReactNode },
) {
  return (
    <button
      type="button"
      className="oc-sdk oc-sdk-btn text-button"
      data-variant={props.isPrimary ? 'default' : 'outline'}
      data-size="sm"
      data-testid={props.testId}
      aria-label={props.label}
      aria-pressed={props.isPressed}
      title={props.title}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

export function Menu({ testId, ariaLabel, ...props }: MenuProps & TestId & { ariaLabel: string }) {
  const ref = useKit(mountMenu, props);
  // The visible label is a symbol, so name the button for screen readers.
  useLayoutEffect(() => ref.current?.querySelector('button')?.setAttribute('aria-label', ariaLabel));
  return <span className="kit" data-testid={testId} ref={ref} />;
}

export function Checkbox({ testId, ...props }: CheckboxProps & TestId) {
  const ref = useKit(mountCheckbox, props);
  useLayoutEffect(() => {
    ref.current?.querySelector('button')?.setAttribute('data-testid', testId);
  }, [testId]);
  return <span className="kit" ref={ref} />;
}

const decorateTabs = (root: HTMLElement, testId: string, ariaLabel: string) => {
  const track = root.querySelector<HTMLElement>('.oc-sdk-tabs');
  track?.setAttribute('aria-label', ariaLabel);
  for (const tab of root.querySelectorAll<HTMLElement>('.oc-sdk-tab')) {
    if (tab.dataset.id) tab.dataset.testid = `${testId}-${tab.dataset.id}`;
  }
};

/** SDK pill tabs, with test IDs on each tab and focus kept across updates. */
export function Tabs({ testId, className, ariaLabel, ...props }: TabsProps & TestId & { ariaLabel: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const handle = useRef<TabsHandle>(null);
  const latestChange = useRef(props.onChange);
  latestChange.current = props.onChange;
  const change = useRef((id: string) => latestChange.current(id)).current;
  const initial = useRef(props);
  const isFirst = useRef(true);

  useLayoutEffect(() => {
    if (!ref.current) return;
    const mounted = mountTabs(ref.current, {
      items: initial.current.items,
      activeId: initial.current.activeId,
      trackBackground: initial.current.trackBackground,
      onChange: change,
    });
    handle.current = mounted;
    decorateTabs(ref.current, testId, ariaLabel);
    return () => {
      handle.current = null;
      mounted.dispose();
    };
  }, [change]);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || isFirst.current) {
      isFirst.current = false;
      return;
    }
    const active = document.activeElement;
    const focused = active instanceof HTMLElement && root.contains(active) ? (active.dataset.id ?? null) : null;
    handle.current?.update({
      items: props.items,
      activeId: props.activeId,
      trackBackground: props.trackBackground,
      onChange: change,
    });
    decorateTabs(root, testId, ariaLabel);
    if (focused) root.querySelector<HTMLElement>(`.oc-sdk-tab[data-id="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }, [props.items, props.activeId, props.trackBackground, testId, ariaLabel, change]);

  return <span className={className ? `kit ${className}` : 'kit'} ref={ref} />;
}

export function SearchField({ testId, ...props }: SearchFieldProps & TestId) {
  return <span className="kit kit-wide" data-testid={testId} ref={useKit(mountSearchField, props)} />;
}

function KitSelect({ testId, ...props }: SelectProps & TestId) {
  return <span className="kit" data-testid={testId} ref={useKit(mountSelect, props)} />;
}

/** On a touch screen the SDK select's search box takes focus and opens the keyboard, whose resize closes the popup. */
export function Select(props: SelectProps & TestId) {
  return useMatches('(pointer: coarse)') ? <TouchSelect {...props} /> : <KitSelect {...props} />;
}

function TouchSelect({ testId, label, value, options, onChange, placeholder, searchable, searchPlaceholder, disabled }: SelectProps & TestId) {
  const [open, setOpen] = useState(false);
  const captionId = useId();
  const current = options.find((option) => option.id === value);
  return (
    <span className="kit" data-testid={testId}>
      <span className="oc-sdk oc-sdk-select">
        <span className="oc-sdk-field-label" id={captionId} hidden={!label}>{label}</span>
        <button
          type="button"
          className="oc-sdk-trigger"
          data-testid={`${testId}-button`}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-labelledby={label ? captionId : undefined}
          disabled={disabled}
          onClick={() => setOpen(true)}
        >
          <span className="oc-sdk-trigger-value" data-empty={!current}>{current?.label ?? placeholder ?? 'Select'}</span>
          <RiArrowDownSLine className="oc-sdk-trigger-chevron" aria-hidden />
        </button>
        {open ? (
          <TouchSelectDialog
            testId={testId}
            label={label}
            value={value}
            options={options}
            onChange={onChange}
            placeholder={placeholder}
            searchable={searchable}
            searchPlaceholder={searchPlaceholder}
            onClose={() => setOpen(false)}
          />
        ) : null}
      </span>
    </span>
  );
}

function TouchSelectDialog(props: {
  testId: string;
  label?: string;
  value: string | null;
  options: SelectProps['options'];
  onChange: (id: string) => void;
  placeholder?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  onClose: () => void;
}) {
  const { testId, label, value, options, onChange, placeholder, searchable, searchPlaceholder, onClose } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const title = label ?? placeholder ?? '';
  const name = label ?? options.find((option) => option.id === value)?.label ?? placeholder ?? 'Options';
  const visible = searchable ? filterSelectOptions(options, query) : options;
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (!element.open) element.showModal();
    return () => {
      if (element.open) element.close();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="dialog touch-select-dialog"
      data-testid={`${testId}-dialog`}
      aria-label={name}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="touch-select-head">
        {title ? <span className="touch-select-title">{title}</span> : <span className="touch-select-title" />}
        <button type="button" className="touch-select-close" data-testid={`${testId}-close`} aria-label={t('common.close')} onClick={onClose}>
          <RiCloseLine aria-hidden />
        </button>
      </div>
      {searchable ? (
        <div className="touch-select-search">
          <input
            type="text"
            role="searchbox"
            className="oc-sdk oc-sdk-input"
            data-testid={`${testId}-search`}
            placeholder={searchPlaceholder ?? t('common.search')}
            aria-label={searchPlaceholder ?? t('common.search')}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      ) : null}
      <div className="touch-select-list" role="listbox" aria-label={name}>
        {visible.map((option) => (
          <button
            key={option.id}
            type="button"
            role="option"
            className="oc-sdk touch-select-option"
            data-testid={`${testId}-option-${option.id}`}
            aria-selected={option.id === value}
            onClick={() => {
              if (option.id !== value) onChange(option.id);
              onClose();
            }}
          >
            <span className="touch-select-option-label">{option.label}</span>
            {option.hint ? <span className="touch-select-option-hint">{option.hint}</span> : null}
            <span className="touch-select-check" aria-hidden>{option.id === value ? <RiCheckLine /> : null}</span>
          </button>
        ))}
        {visible.length === 0 ? <p className="touch-select-empty">No matches</p> : null}
      </div>
    </dialog>
  );
}

export function Spinner({ testId, ...props }: SpinnerProps & TestId) {
  return <span className="kit" data-testid={testId} ref={useKit(mountSpinner, props)} />;
}

/** A centred message with an icon and the next actions. The kit's empty state has no icon. */
export function Empty(props: {
  testId: string;
  icon: ReactNode;
  title: string;
  body?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="empty" data-testid={props.testId}>
      {props.icon}
      <p className="empty-title">{props.title}</p>
      {props.body ? <div className="empty-body">{props.body}</div> : null}
      {props.children ? <div className="empty-actions">{props.children}</div> : null}
    </div>
  );
}
