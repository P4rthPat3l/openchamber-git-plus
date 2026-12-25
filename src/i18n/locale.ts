/** The languages OpenChamber 2.11.1 offers, and the tags it accepts for them. */
const LOCALES = ['en', 'de', 'fr', 'nl', 'zh-CN', 'zh-TW', 'uk', 'es', 'pt-BR', 'ko', 'pl', 'ja', 'tr', 'ar', 'he', 'it', 'gl'] as const;

export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = 'en';

const RTL_LOCALES: ReadonlySet<Locale> = new Set<Locale>(['ar', 'he']);

export const INTL_LOCALES: Record<Locale, string> = {
  en: 'en-US',
  de: 'de-DE',
  fr: 'fr-FR',
  nl: 'nl-NL',
  'zh-CN': 'zh-CN',
  'zh-TW': 'zh-TW',
  uk: 'uk-UA',
  es: 'es-ES',
  'pt-BR': 'pt-BR',
  ko: 'ko-KR',
  pl: 'pl-PL',
  ja: 'ja-JP',
  tr: 'tr-TR',
  // Western digits sit better next to code, token counts and IDs than Arabic-Indic ones.
  ar: 'ar-u-nu-latn',
  he: 'he-IL',
  it: 'it-IT',
  gl: 'gl-ES',
};

/** English names, for model instructions. */
export const LOCALE_NAMES: Record<Locale, string> = {
  en: 'English',
  de: 'German',
  fr: 'French',
  nl: 'Dutch',
  'zh-CN': 'Simplified Chinese',
  'zh-TW': 'Traditional Chinese',
  uk: 'Ukrainian',
  es: 'Spanish',
  'pt-BR': 'Brazilian Portuguese',
  ko: 'Korean',
  pl: 'Polish',
  ja: 'Japanese',
  tr: 'Turkish',
  ar: 'Arabic',
  he: 'Hebrew',
  it: 'Italian',
  gl: 'Galician',
};

/** The host's tag normalization, so an older host or a raw header gives the same locale. */
export function normalizeLocale(value: string | null | undefined): Locale {
  if (!value) return DEFAULT_LOCALE;
  const normalized = value.toLowerCase().replace(/_/g, '-');
  if (normalized === 'zh-cn' || normalized === 'zh-hans' || normalized.startsWith('zh-hans-')) return 'zh-CN';
  if (normalized === 'zh-tw' || normalized === 'zh-hk' || normalized === 'zh-mo' || normalized === 'zh-hant' || normalized.startsWith('zh-hant-')) return 'zh-TW';
  if (normalized.startsWith('zh')) return 'zh-CN';
  if (normalized.startsWith('en')) return 'en';
  if (normalized === 'de' || normalized.startsWith('de-')) return 'de';
  if (normalized === 'fr' || normalized.startsWith('fr-')) return 'fr';
  if (normalized === 'nl' || normalized.startsWith('nl-')) return 'nl';
  if (normalized === 'uk' || normalized.startsWith('uk-') || normalized === 'ua' || normalized.startsWith('ua-')) return 'uk';
  if (normalized === 'es' || normalized.startsWith('es-')) return 'es';
  if (normalized === 'pt' || normalized === 'pt-br' || normalized.startsWith('pt-br-')) return 'pt-BR';
  if (normalized === 'ko' || normalized.startsWith('ko-')) return 'ko';
  if (normalized === 'pl' || normalized.startsWith('pl-')) return 'pl';
  if (normalized === 'ja' || normalized.startsWith('ja-')) return 'ja';
  if (normalized === 'tr' || normalized.startsWith('tr-')) return 'tr';
  if (normalized === 'ar' || normalized.startsWith('ar-')) return 'ar';
  // Java and Android still report Hebrew under its retired code `iw`.
  if (normalized === 'he' || normalized.startsWith('he-') || normalized === 'iw' || normalized.startsWith('iw-')) return 'he';
  if (normalized === 'it' || normalized.startsWith('it-')) return 'it';
  if (normalized === 'gl' || normalized.startsWith('gl-')) return 'gl';
  return DEFAULT_LOCALE;
}

export const isRtl = (locale: Locale): boolean => RTL_LOCALES.has(locale);
