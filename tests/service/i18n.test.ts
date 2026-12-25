import { describe, expect, test } from 'bun:test';
import { normalizeLocale } from '../../src/i18n/locale.ts';
import en from '../../src/i18n/messages/panel/en.ts';
import de from '../../src/i18n/messages/panel/de.ts';
import fr from '../../src/i18n/messages/panel/fr.ts';
import nl from '../../src/i18n/messages/panel/nl.ts';
import zhCN from '../../src/i18n/messages/panel/zh-CN.ts';
import zhTW from '../../src/i18n/messages/panel/zh-TW.ts';
import uk from '../../src/i18n/messages/panel/uk.ts';
import es from '../../src/i18n/messages/panel/es.ts';
import ptBR from '../../src/i18n/messages/panel/pt-BR.ts';
import ko from '../../src/i18n/messages/panel/ko.ts';
import pl from '../../src/i18n/messages/panel/pl.ts';
import ja from '../../src/i18n/messages/panel/ja.ts';
import tr from '../../src/i18n/messages/panel/tr.ts';
import ar from '../../src/i18n/messages/panel/ar.ts';
import he from '../../src/i18n/messages/panel/he.ts';
import it from '../../src/i18n/messages/panel/it.ts';
import gl from '../../src/i18n/messages/panel/gl.ts';

const dictionaries = { en, de, fr, nl, 'zh-CN': zhCN, 'zh-TW': zhTW, uk, es, 'pt-BR': ptBR, ko, pl, ja, tr, ar, he, it, gl } as const;
const placeholders = (value: string) => [...value.matchAll(/\{[^{}]+\}/g)].map((match) => match[0]).sort();

describe('panel languages', () => {
  test('every supported language has every message with the same placeholders', () => {
    for (const locale of Object.keys(dictionaries) as (keyof typeof dictionaries)[]) {
      const dictionary = dictionaries[locale] as Record<string, string | Record<string, string>>;
      for (const [key, source] of Object.entries(en)) {
        const value = dictionary[key];
        expect(value, `${locale}: ${key}`).toBeDefined();
        if (typeof source === 'string') {
          expect(typeof value, `${locale}: ${key}`).toBe('string');
          expect(placeholders(String(value)), `${locale}: ${key}`).toEqual(placeholders(source));
        } else {
          expect(typeof value, `${locale}: ${key}`).toBe('object');
          for (const [form, template] of Object.entries(source)) {
            const translated = (value as Record<string, string>)[form] ?? (value as Record<string, string>).other;
            expect(translated, `${locale}: ${key}.${form}`).toBeDefined();
            expect(placeholders(String(translated ?? '')), `${locale}: ${key}.${form}`).toEqual(placeholders(template));
          }
          expect((value as Record<string, string>).other, `${locale}: ${key}.other`).toBeDefined();
        }
      }
    }
  });

  test('host language tags normalize to the 17 locales', () => {
    expect(Object.keys(dictionaries)).toHaveLength(17);
    expect(normalizeLocale('pt')).toBe('pt-BR');
    expect(normalizeLocale('pt_br')).toBe('pt-BR');
    expect(normalizeLocale('ua')).toBe('uk');
    expect(normalizeLocale('iw')).toBe('he');
    expect(normalizeLocale('zh-hans')).toBe('zh-CN');
    expect(normalizeLocale('zh-HK')).toBe('zh-TW');
    expect(normalizeLocale('fr-CA')).toBe('fr');
    expect(normalizeLocale('it-IT')).toBe('it');
    expect(normalizeLocale('gl')).toBe('gl');
    expect(normalizeLocale('xx')).toBe('en');
    expect(normalizeLocale(undefined)).toBe('en');
  });
});
