/**
 * What stays of the mail on a device: nothing where he said no, nothing after two weeks alone,
 * and, signed out from elsewhere, nothing once it reaches the server again, which is then said.
 */
import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test';
import { answerKeeping, eml, jodmai, receive, rows, signIn } from './mail.ts';
import { ORIGIN } from './settings.ts';

const WORDS = 'The key is under the second pot.';

/** How many of the answers kept on the device hold the words. */
const holding = (page: Page) =>
  page.evaluate(async (wanted) => {
    if (!(await caches.has('jodmai-mail'))) return 0;
    const store = await caches.open('jodmai-mail');
    let found = 0;
    for (const request of await store.keys()) {
      if ((await (await store.match(request))?.text())?.includes(wanted)) found++;
    }
    return found;
  }, WORDS);
const keptSome = (page: Page) =>
  expect.poll(() => holding(page), { timeout: 30_000 }).toBeGreaterThan(0);
/** Whether anything of the mail is kept at all. */
const kept = (page: Page) =>
  page.evaluate(
    async () =>
      (await caches.has('jodmai-mail')) &&
      (await (await caches.open('jodmai-mail')).keys()).length > 0,
  );
const keeper = (page: Page) =>
  page.getByRole('switch', { name: 'Keep mail on this device for offline reading' });

const AUTHENTICATOR = {
  protocol: 'ctap2',
  transport: 'internal',
  hasResidentKey: true,
  hasUserVerification: true,
  isUserVerified: true,
  automaticPresenceSimulation: true,
} as const;

/**
 * A second browser, signed in by a passkey the first made, so that the first stays signed in:
 * signing in by a link would sign it out. A browser has one built-in authenticator at a time.
 */
async function second(
  browser: Browser,
  first: Page,
): Promise<{ context: BrowserContext; page: Page }> {
  const made = await first.context().newCDPSession(first);
  await made.send('WebAuthn.enable');
  const { authenticatorId: from } = await made.send('WebAuthn.addVirtualAuthenticator', {
    options: AUTHENTICATOR,
  });
  const link = /http\S+/.exec(jodmai('recover'))?.[0] as string;
  await first.goto(link);
  await first.getByRole('button', { name: 'Sign in with this link' }).click();
  await first.getByRole('button', { name: 'Create passkey' }).click();
  await answerKeeping(first);
  await expect(first.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
  const { credentials } = await made.send('WebAuthn.getCredentials', { authenticatorId: from });
  await made.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: from });

  const context = await browser.newContext({ baseURL: ORIGIN });
  const page = await context.newPage();
  const taking = await context.newCDPSession(page);
  await taking.send('WebAuthn.enable');
  const { authenticatorId: to } = await taking.send('WebAuthn.addVirtualAuthenticator', {
    options: AUTHENTICATOR,
  });
  for (const credential of credentials) {
    await taking.send('WebAuthn.addCredential', { authenticatorId: to, credential });
  }
  await page.goto('/');
  await page.getByRole('button', { name: 'Use a passkey' }).click();
  return { context, page };
}

/** What is left in the browser of what was written there. */
const writtenHere = (page: Page) =>
  page.evaluate(async () => {
    const opened = await new Promise<IDBDatabase>((resolve, reject) => {
      const asked = indexedDB.open('jodmai-drafts', 1);
      asked.onupgradeneeded = () => asked.result.createObjectStore('drafts', { keyPath: 'key' });
      asked.onsuccess = () => resolve(asked.result);
      asked.onerror = () => reject(asked.error);
    });
    const drafts = await new Promise<number>((resolve) => {
      const counted = opened.transaction('drafts').objectStore('drafts').count();
      counted.onsuccess = () => resolve(counted.result);
    });
    const words = Object.keys(localStorage).filter((key) => key.startsWith('jodmai.line.'));
    return { drafts, words: words.length };
  });

test('nothing is kept until he says so, and saying no empties the device at once', async ({
  page,
  context,
}) => {
  await signIn(page, 'Do not keep it');
  try {
    jodmai('address', 'add', 'me@example.org');
  } catch {}
  await receive(eml('Where the key is', WORDS));
  await page.goto('/inbox');
  await expect(rows(page).filter({ hasText: 'Where the key is' })).toBeVisible();
  // Longer than the keeper waits for things to be quiet.
  await page.waitForTimeout(5_000);
  expect(await kept(page)).toBe(false);

  await page.goto('/settings/devices');
  await expect(keeper(page)).not.toBeChecked();
  await keeper(page).click();
  await keptSome(page);
  // Said no with no network, the copy is gone there and then.
  await context.setOffline(true);
  await keeper(page).click();
  await expect.poll(() => kept(page)).toBe(false);
  await expect(keeper(page)).not.toBeChecked();
  await context.setOffline(false);
});

test('kept mail goes when the app is opened after two weeks without the server', async ({
  page,
  context,
}) => {
  await signIn(page);
  await page.goto('/inbox');
  await keptSome(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  const alone = (days: number) =>
    page.evaluate((ago) => {
      localStorage.setItem('jodmai.contact', String(Date.now() - ago * 24 * 60 * 60_000));
    }, days);
  await context.setOffline(true);

  await alone(13);
  await page.reload();
  await expect(rows(page).filter({ hasText: 'Where the key is' })).toBeVisible();

  await alone(15);
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('cannot be reached');
  expect(await kept(page)).toBe(false);
  await context.setOffline(false);
});

test('a device signed out from elsewhere is shown as such until it has removed the mail', async ({
  page,
  browser,
}) => {
  const other = await second(browser, page);
  await answerKeeping(other.page);
  await other.page.goto('/inbox');
  await keptSome(other.page);
  await other.page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  // Writing when it loses the network, and writing on.
  await other.page.getByRole('button', { name: 'Write' }).click();
  const composer = other.page.getByRole('dialog');
  await composer.getByRole('textbox', { name: 'Message' }).fill('Half a secret.');
  await other.context.setOffline(true);
  await composer.getByRole('textbox', { name: 'Message' }).fill('Half a secret, and more.');

  await page.goto('/settings/devices');
  const row = page.getByRole('listitem').filter({ hasText: 'keeps mail for offline reading' });
  await expect(row).toBeVisible();
  const asked: string[] = [];
  page.once('dialog', (question) => {
    asked.push(question.message());
    void question.accept();
  });
  await row.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByText(/Signed out, not seen since/).first()).toBeVisible();
  expect(asked[0]).toContain('keeps its copy of your mail until it next reaches this server');
  // Offline, it still has the mail: that is what the sentence says.
  expect(await holding(other.page)).toBeGreaterThan(0);

  await other.context.setOffline(false);
  await expect(other.page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByText(/Signed out, mail removed/).first()).toBeVisible({ timeout: 15_000 });
  expect(await kept(other.page)).toBe(false);
  // What was open wrote nothing back, and a reload finds nothing.
  await other.page.waitForTimeout(3_000);
  await other.page.reload();
  await expect(other.page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  expect(await writtenHere(other.page)).toEqual({ drafts: 0, words: 0 });
  await other.context.close();
});
