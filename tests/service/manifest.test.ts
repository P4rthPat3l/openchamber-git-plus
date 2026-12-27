import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolvePageMobile } from '@openchamber/sdk';
import { parseManifestJson } from '@openchamber/sdk/schemas';

test('the manifest opts the panel and its page into the OpenChamber phone app', () => {
  const parsed = parseManifestJson(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) return;
  expect(parsed.manifest.contributes.panel?.mobile).toBe(true);
  expect(parsed.manifest.contributes.page).toBe(true);
  expect(resolvePageMobile(parsed.manifest.contributes)).toBe(true);
});
