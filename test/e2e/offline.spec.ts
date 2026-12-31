/** Mail read with no network: the app opens, shows what it kept, and forgets it on sign-out. */
import { expect, type Page, test } from '@playwright/test';
import { eml, jodmai, read, receive, rows, signIn } from './mail.ts';

/** How many of the answers kept on the device hold these words. */
const holding = (page: Page, words: string) =>
  page.evaluate(async (wanted) => {
    const store = await caches.open('jodmai-mail');
    let found = 0;
    for (const request of await store.keys()) {
      if ((await (await store.match(request))?.text())?.includes(wanted)) found++;
    }
    return found;
  }, words);

test('recent mail is read with no network, and signing out forgets it', async ({
  page,
  context,
}) => {
  await signIn(page);
  // Before mail arrives, so that it is the primary address for the specs that follow; refused
  // if a spec before this one added it.
  try {
    jodmai('address', 'add', 'me@example.org');
  } catch {}
  await receive(eml('Kept for the train', 'Platform four at nine.'));
  await page.goto('/inbox');
  // The app fetches and indexes it after the poke: a busy machine takes more than a few seconds.
  await expect(rows(page).filter({ hasText: 'Kept for the train' })).toBeVisible({
    timeout: 20_000,
  });
  // The copy is made once things are quiet; the worker keeps the app itself.
  await expect
    .poll(() => holding(page, 'Platform four at nine.'), { timeout: 30_000 })
    .toBeGreaterThan(0);
  // The whole copy is made when the time of it is noted.
  await page.waitForFunction(() => localStorage.getItem('jodmai.savedAt') !== null);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');

  await context.setOffline(true);
  await page.reload();
  const notice = page.getByRole('status').filter({ hasText: 'You are offline' });
  await expect(notice).toBeVisible();
  await expect(page.getByText(/^Saved \d/)).toBeVisible();
  await read(page, 'Kept for the train');
  await expect(page.getByRole('main').getByText('Platform four at nine.')).toBeVisible();

  await context.setOffline(false);
  await notice.getByRole('button', { name: 'Try again' }).click();
  await expect(notice).toHaveCount(0);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect.poll(() => page.evaluate(() => caches.has('jodmai-mail'))).toBe(false);
});
