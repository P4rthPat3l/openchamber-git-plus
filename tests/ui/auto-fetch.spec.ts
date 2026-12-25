import type { Page } from '@playwright/test';
import { join } from 'node:path';
import { git, repository, setAuthor, temporaryFolder, write } from '../service/harness.ts';
import { expect, head, headerMenu, open, press, test, withRemote } from './fixtures.ts';

const TICK = 'Fetch every 10 minutes';
const ON = '&autofetch';

/** The repositories asked for so far. */
function requests(page: Page) {
  const asked: { repo: string; isResumed: boolean }[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/service/auto-fetch')) asked.push(request.postDataJSON());
  });
  return asked;
}
const menuItem = (page: Page, name: string) => page.getByRole('menuitem', { name });
const isTicked = async (page: Page) => {
  await press(page, 'header-menu');
  const text = await menuItem(page, TICK).textContent();
  await page.keyboard.press('Escape');
  return text?.includes('✓');
};
const behindButton = (page: Page) => page.getByTestId('sync-pull-button');

/** A remote whose sign-in fails until the returned function puts the address back. */
function refuseSignIn(repo: string) {
  const address = git(repo, 'remote', 'get-url', 'origin').trim();
  git(repo, 'config', 'ssh.variant', 'ssh');
  git(repo, 'config', 'core.sshCommand', 'echo "git@host: Permission denied (publickey)." >&2; exit 255;');
  git(repo, 'remote', 'set-url', 'origin', 'git@example.invalid:me/project.git');
  return () => git(repo, 'remote', 'set-url', 'origin', address);
}

test('is off at first, and once ticked brings in the incoming count without a click', async ({ page }) => {
  const { repo, pushFromOther } = withRemote();
  pushFromOther('b.txt', 'b\n');
  const before = head(repo);
  const asked = requests(page);
  await page.clock.install();
  await open(page, repo);
  await expect(page.getByTestId('sync-fetch-button')).toBeVisible();
  await page.clock.fastForward('10:00');
  expect(await isTicked(page)).toBe(false);
  expect(asked).toEqual([]);

  await headerMenu(page, TICK);

  await expect(behindButton(page)).toHaveAccessibleName('Pull 1 commit');
  await expect(page.getByTestId('job-bar')).toHaveCount(0);
  await expect(behindButton(page)).toBeEnabled();
  expect(head(repo)).toBe(before);
  expect(asked[0]).toEqual({ repo, isResumed: true });
  expect(await isTicked(page)).toBe(true);
  expect(await page.evaluate(() => window.harness.stored.get('auto-fetch'))).toBe(true);

  await headerMenu(page, TICK);
  const count = asked.length;
  await page.clock.fastForward('10:00');
  await expect(behindButton(page)).toBeVisible();
  expect(asked).toHaveLength(count);
});

test('asks every minute while the frame is on screen, and not while the host hides it', async ({ page }) => {
  const { repo } = withRemote();
  const asked = requests(page);
  await page.clock.install();
  await page.goto(`/framed?dir=${encodeURIComponent(repo)}${ON}`);
  await expect.poll(() => asked.length).toBe(1);
  await page.clock.fastForward('01:00');
  await expect.poll(() => asked.length).toBe(2);

  const pane = page.getByTestId('host-pane');
  const visibility = page.frameLocator('iframe').getByTestId('app');
  await pane.evaluate((element) => (element.style.display = 'none'));
  // The frame learns that it is hidden with its next rendered frame.
  await visibility.evaluate(() => new Promise((resolve) => new IntersectionObserver((_, observer) => resolve(observer.disconnect())).observe(document.body)));
  await page.clock.runFor(100);
  const hidden = asked.length;
  await page.clock.fastForward('10:00');
  await page.clock.runFor(100);
  expect(asked).toHaveLength(hidden);

  await pane.evaluate((element) => (element.style.display = ''));
  await expect.poll(() => asked.length).toBe(hidden + 1);
});

test('asks for each repository that has a remote', async ({ page }) => {
  const folder = temporaryFolder();
  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  for (const name of ['alone', 'api', 'web']) {
    const repo = join(folder, name);
    write(repo, 'a.txt', 'a\n');
    git(repo, 'init', '-q');
    if (name !== 'alone') git(repo, 'remote', 'add', 'origin', remote);
  }
  const asked = requests(page);

  await open(page, folder, ON);

  await expect.poll(() => asked.map(({ repo }) => repo).sort()).toEqual([join(folder, 'api'), join(folder, 'web')]);
});

test('says when a failed sign-in paused it, and ticking it again resumes it', async ({ page }) => {
  const { repo, pushFromOther } = withRemote();
  setAuthor(repo);
  pushFromOther('b.txt', 'b\n');
  const restore = refuseSignIn(repo);
  await open(page, repo, ON);
  const paused = menuItem(page, 'Paused: sign-in failed');

  // The menu is drawn from the last read of the state.
  await expect(async () => {
    await page.keyboard.press('Escape');
    await press(page, 'header-menu');
    await expect(paused).toBeVisible({ timeout: 500 });
  }).toPass();
  await expect(paused).toBeDisabled();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Escape');

  restore();
  await headerMenu(page, TICK);
  await headerMenu(page, TICK);

  await expect(behindButton(page)).toHaveAccessibleName('Pull 1 commit');
  await press(page, 'header-menu');
  await expect(paused).toHaveCount(0);
});

test('says why it paused without naming repositories, and the menu stays in the frame', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 420 });
  const folder = temporaryFolder();
  for (const name of ['a-repository-with-a-long-name-for-the-api', 'a-repository-with-a-long-name-for-the-web']) {
    const repo = repository({ 'a.txt': 'a\n' });
    git(folder, 'clone', '-q', repo, name);
    refuseSignIn(join(folder, name));
  }
  await open(page, folder, ON);

  const paused = menuItem(page, 'Paused: sign-in failed');
  await expect(async () => {
    await page.keyboard.press('Escape');
    await press(page, 'header-menu');
    await expect(paused).toHaveText('Paused: sign-in failed', { timeout: 500 });
  }).toPass();
  await expect(paused).toBeInViewport({ ratio: 1 });
  await expect(menuItem(page, TICK)).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: test.info().outputPath('paused.png') });
});

test('follows a tick that another frame removed, and does not bring it back', async ({ page }) => {
  const { repo } = withRemote();
  const asked = requests(page);
  const stops: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/service/auto-fetch/stop')) stops.push(request.url());
  });
  await page.clock.install();
  await open(page, repo, ON);
  await expect.poll(() => asked.length).toBe(1);

  await page.evaluate(() => window.harness.stored.set('auto-fetch', false));
  await page.clock.fastForward('01:00');
  await expect.poll(() => isTicked(page)).toBe(false);
  await headerMenu(page, 'Sort by status');
  await page.clock.fastForward('01:00');

  expect(asked).toHaveLength(1);
  expect(await page.evaluate(() => window.harness.stored.get('auto-fetch'))).toBe(false);
  expect(stops).toEqual([]);

  await headerMenu(page, TICK);
  await headerMenu(page, TICK);
  await expect.poll(() => stops.length).toBe(1);
});
