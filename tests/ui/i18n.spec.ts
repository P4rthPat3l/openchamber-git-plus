import { git, repository, write } from '../service/harness.ts';
import { expect, open, test } from './fixtures.ts';

function changedRepository(): string {
  const repo = repository({ 'a.txt': 'a\n' });
  write(repo, 'a.txt', 'changed\n');
  return repo;
}

test('the panel follows the host language and falls back to English', async ({ page }) => {
  await open(page, changedRepository(), '&locale=uk');
  await expect(page.getByTestId('view-tab-changes')).not.toHaveText('Changes');
  await expect(page.getByTestId('view-tab-changes')).toContainText('Зміни');
  await expect(page.locator('html')).toHaveAttribute('lang', 'uk');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');

  await page.goto(`${page.url().replace('&locale=uk', '')}&locale=unknown-tag`);
  await expect(page.getByTestId('view-tab-changes')).toContainText('Changes');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});

test('changing the language updates the panel in place and keeps its state', async ({ page }) => {
  const repo = changedRepository();
  await open(page, repo);
  await page.getByTestId('commit-expand-button').click();
  await page.getByTestId('commit-message').fill('draft stays');
  await page.getByTestId('changes-file-row-unstaged-a.txt').click();

  await page.evaluate(() => window.harness.setLocale('fr'));
  await expect(page.getByTestId('view-tab-changes')).toContainText('Changements');
  await expect(page.getByTestId('view-tab-history')).toContainText('Historique');
  await expect(page.getByTestId('commit-message')).toHaveValue('draft stays');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
});

test('Arabic sets right to left direction', async ({ page }) => {
  await page.setViewportSize({ width: 626, height: 800 });
  await open(page, changedRepository(), '&locale=ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(page.getByTestId('view-tab-history')).toContainText('السجل');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('the since controls and squash dialog stay in an Arabic frame', async ({ page }) => {
  await page.setViewportSize({ width: 626, height: 800 });
  const repo = repository({ 'a.txt': 'a\n' });
  git(repo, 'switch', '-qc', 'feature');
  write(repo, 'b.txt', 'b\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'one');
  write(repo, 'c.txt', 'c\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'two');
  await open(page, repo, '&locale=ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.getByTestId('view-tab-history').click();
  await page.getByTestId('history-scope-select').getByRole('button').first().click();
  await page.getByRole('option', { name: 'هذا الفرع منذ الأساس' }).click();
  await expect(page.getByTestId('history-base-select')).toBeVisible();
  const button = page.getByTestId('history-squash-button');
  await expect(button).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  const rows = page.locator('.commit-row');
  await rows.nth(0).click({ modifiers: ['Control'] });
  await rows.nth(1).click({ modifiers: ['Control'] });
  await expect(page.getByTestId('history-squash-selected-button')).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId('history-selection-clear-button')).toBeInViewport({ ratio: 1 });
  await page.getByTestId('history-selection-clear-button').getByRole('button').click();
  await button.click();
  const dialog = page.getByTestId('squash-dialog');
  await expect(dialog).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  const box = await dialog.boundingBox();
  expect(box && box.x).toBeGreaterThanOrEqual(-1);
  expect(box && box.x + box.width).toBeLessThanOrEqual(627);
});
