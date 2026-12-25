import { useMemo, useSyncExternalStore } from 'react';
import { formatDateIn, formatMessage, formatNumberIn, type I18nParams, type Message } from '../i18n/format.ts';
import { DEFAULT_LOCALE, INTL_LOCALES, isRtl, type Locale } from '../i18n/locale.ts';
import de from '../i18n/messages/panel/de.ts';
import en, { type PanelKey } from '../i18n/messages/panel/en.ts';
import es from '../i18n/messages/panel/es.ts';
import fr from '../i18n/messages/panel/fr.ts';
import gl from '../i18n/messages/panel/gl.ts';
import he from '../i18n/messages/panel/he.ts';
import it from '../i18n/messages/panel/it.ts';
import ja from '../i18n/messages/panel/ja.ts';
import ko from '../i18n/messages/panel/ko.ts';
import nl from '../i18n/messages/panel/nl.ts';
import pl from '../i18n/messages/panel/pl.ts';
import ptBR from '../i18n/messages/panel/pt-BR.ts';
import ar from '../i18n/messages/panel/ar.ts';
import tr from '../i18n/messages/panel/tr.ts';
import uk from '../i18n/messages/panel/uk.ts';
import zhCN from '../i18n/messages/panel/zh-CN.ts';
import zhTW from '../i18n/messages/panel/zh-TW.ts';

export type { PanelKey };

const messages: Record<Locale, Record<PanelKey, Message>> = {
  en,
  de,
  fr,
  nl,
  'zh-CN': zhCN,
  'zh-TW': zhTW,
  uk,
  es,
  'pt-BR': ptBR,
  ko,
  pl,
  ja,
  tr,
  ar,
  he,
  it,
  gl,
};

let current: Locale = DEFAULT_LOCALE;
const listeners = new Set<() => void>();

export const getPanelLocale = (): Locale => current;

export function setPanelLocale(locale: Locale): void {
  const changed = locale !== current;
  current = locale;
  document.documentElement.lang = locale;
  document.documentElement.dir = isRtl(locale) ? 'rtl' : 'ltr';
  if (changed) for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

function translate(locale: Locale, key: PanelKey, params?: I18nParams): string {
  return formatMessage(messages[locale][key] ?? messages[DEFAULT_LOCALE][key], INTL_LOCALES[locale], params);
}

export function t(key: PanelKey, params?: I18nParams): string {
  return translate(current, key, params);
}

export const formatNumber = (value: number): string => formatNumberIn(INTL_LOCALES[current], value);

export function useI18n() {
  const locale = useSyncExternalStore(subscribe, getPanelLocale);
  return useMemo(() => {
    const intlLocale = INTL_LOCALES[locale];
    return {
      locale,
      intlLocale,
      direction: isRtl(locale) ? ('rtl' as const) : ('ltr' as const),
      t: (key: PanelKey, params?: I18nParams) => translate(locale, key, params),
      formatNumber: (value: number) => formatNumberIn(intlLocale, value),
      formatDate: (value: Date | number, options?: Intl.DateTimeFormatOptions) => formatDateIn(intlLocale, value, options),
    };
  }, [locale]);
}
