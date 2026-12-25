export type I18nParams = Record<string, string | number | boolean | null | undefined>;

/** A message is one template or the plural categories of one locale, with `other` always present. */
export type Message = string | ({ other: string } & Record<string, string>);

/** Replaces `{name}` with a value. A missing value stays visible, as it is a bug in the message. */
function fill(template: string, params?: I18nParams): string {
  if (!params) return template;
  return template.replace(/\{([^{}]+)\}/g, (match, raw: string) => {
    const value = params[raw.trim()];
    return value === null || value === undefined ? match : String(value);
  });
}

function withFormattedCount(intlLocale: string, params?: I18nParams): I18nParams | undefined {
  if (!params || typeof params.count !== 'number') return params;
  return { ...params, count: new Intl.NumberFormat(intlLocale).format(params.count) };
}

/** Picks the plural category a locale uses for `count`, then fills the template. */
export function formatMessage(message: Message, intlLocale: string, params?: I18nParams): string {
  const category = typeof params?.count === 'number' ? new Intl.PluralRules(intlLocale).select(params.count) : 'other';
  const template = typeof message === 'string' ? message : (message[category] ?? message.other);
  return fill(template, withFormattedCount(intlLocale, params));
}


export function formatNumberIn(intlLocale: string, value: number | bigint): string {
  return new Intl.NumberFormat(intlLocale).format(value);
}

export function formatDateIn(intlLocale: string, value: Date | number, options?: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(intlLocale, options).format(value);
}
