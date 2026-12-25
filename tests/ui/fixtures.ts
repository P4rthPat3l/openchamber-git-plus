import { expect, test as base, type Page } from '@playwright/test';
import { join } from 'node:path';
import { git, removeTemporaryFolders, repository, setAuthor, temporaryFolder, write } from '../service/harness.ts';

export { expect };

// Every test also fails on a console error or an uncaught exception, and removes its repositories, also when it
// fails. A hook here would run for the first spec file of a worker only.
export const test = base.extend<{ consoleErrors: void }>({
  consoleErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
      page.on('pageerror', (error) => errors.push(error.message));
      await use();
      try {
        expect(errors).toEqual([]);
      } finally {
        removeTemporaryFolders();
      }
    },
    { auto: true },
  ],
});

export const open = (page: Page, folder: string, query = '') => page.goto(`/?dir=${encodeURIComponent(folder)}${query}`);

export const commitFile = (repo: string, path: string, content: string, message = `change ${path}`) => {
  write(repo, path, content);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', message);
};
export const head = (repo: string, ref = 'HEAD') => git(repo, 'rev-parse', ref).trim();
export const press = (page: Page, testId: string) => page.getByTestId(testId).getByRole('button').click();

/** Opens the commit form when it starts collapsed, then writes its message. */
export async function writeCommitMessage(page: Page, text: string) {
  await page.locator('[data-testid="commit-message"], [data-testid="commit-expand-button"]').first().waitFor();
  const expand = page.getByTestId('commit-expand-button');
  if (await expand.isVisible()) await expand.click();
  await page.getByTestId('commit-message').fill(text);
}

/** A repository on `main` that follows a bare remote, and a second clone that pushes to it. */
export function withRemote() {
  const remote = temporaryFolder();
  git(remote, 'init', '-q', '--bare');
  git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  const repo = repository({ 'a.txt': 'a\n' });
  setAuthor(repo);
  // The service reads the user's own Git settings, so the ones that matter are set here.
  git(repo, 'config', 'pull.rebase', 'false');
  git(repo, 'config', 'core.hooksPath', join(repo, '.git', 'hooks'));
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  const other = temporaryFolder();
  git(other, 'clone', '-q', remote, '.');
  setAuthor(other);
  const pushFromOther = (path: string, content: string) => {
    commitFile(other, path, content);
    git(other, 'push', '-q', 'origin', 'main');
    return head(other);
  };
  return { repo, remote, pushFromOther };
}

/** Opens the menu beside Commit and picks an entry. */
export async function commitMenu(page: Page, testId: string) {
  await page.getByTestId('commit-menu').click();
  await page.getByTestId(testId).click();
}

/** The header offers Pull only once a fetch has found commits, so the menu is the way to pull before that. */
export async function pull(page: Page) {
  await press(page, 'header-menu');
  await page.getByRole('menuitem', { name: 'Pull', exact: true }).click();
}

/** Opens an entry of the header's menu. */
export async function headerMenu(page: Page, item: string) {
  await press(page, 'header-menu');
  await page.getByRole('menuitem', { name: item }).click();
}
