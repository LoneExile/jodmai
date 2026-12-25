/** Choosing what rings, the settings screen, and what the service worker shows. */
import { expect, type Page, test } from '@playwright/test';
import { eml, jodmai, read, receive, signIn } from './mail.ts';
import { ORIGIN } from './settings.ts';

// Chromium itself: its headless shell, which Playwright takes otherwise, may refuse the
// permission to notify however it is granted.
test.use({ channel: 'chromium' });
test.describe.configure({ mode: 'serial' });

async function open(page: Page) {
  await signIn(page);
  // Refused if a spec before this one added it.
  try {
    jodmai('address', 'add', 'me@example.org');
  } catch {}
  await page.goto('/inbox');
}
const settings = async (page: Page) => {
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
};

test('a choice made on a conversation shows in settings and can be taken back', async ({
  page,
}) => {
  await open(page);
  await receive(eml('Bus times', 'They changed.', { from: 'Northline <tickets@example.net>' }));
  await read(page, 'Bus times');
  await page.getByRole('main').getByRole('button', { name: 'More actions' }).click();
  const choice = page.getByRole('group', { name: 'Notify me about mail from tickets@example.net' });
  await choice.getByRole('button', { name: 'Never' }).click();
  await expect(choice.getByRole('button', { name: 'Never' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.keyboard.press('Escape');

  await settings(page);
  const chosen = page.getByRole('region', { name: 'Senders you set' });
  await expect(chosen.getByText('tickets@example.net').first()).toBeVisible();
  await chosen.getByRole('button', { name: 'Default' }).click();
  await expect(chosen.getByText('None yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Back to mail' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
});

test('a browser that refuses notifications is told so', async ({ page, context }) => {
  await context.grantPermissions(['notifications'], { origin: ORIGIN });
  await open(page);
  await settings(page);
  // Every test window is a private one to the browser, which takes no push subscription there.
  await page.getByRole('switch', { name: 'Notifications on this device' }).click();
  await expect(page.getByRole('alert')).toContainText('would not turn notifications on');
});

test('the app can be installed, and its worker shows what is pushed', async ({ page, context }) => {
  await context.grantPermissions(['notifications'], { origin: ORIGIN });
  await open(page);
  const manifest = await page.request.get('/manifest.webmanifest');
  expect((await manifest.json()).display).toBe('standalone');

  const devtools = await context.newCDPSession(page);
  const registered = new Promise<string>((found) => {
    devtools.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
      const mine = registrations.find((one) => one.scopeURL === `${ORIGIN}/` && !one.isDeleted);
      if (mine) found(mine.registrationId);
    });
  });
  await devtools.send('ServiceWorker.enable');
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
  });
  const registrationId = await registered;
  const push = (data: string) =>
    devtools.send('ServiceWorker.deliverPushMessage', {
      origin: ORIGIN,
      registrationId,
      data,
    });
  const shown = () =>
    page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      return (await registration.getNotifications()).map(({ title, body }) => [title, body]).sort();
    });
  // Chrome loses a notification whose list is read before it is on the screen, so the list is
  // left alone for a moment, and for longer when that was not enough.
  let pause = 1_000;
  await expect(async () => {
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      for (const one of await registration.getNotifications()) one.close();
    });
    await push(JSON.stringify({ title: 'Bo', body: 'Lunch', tag: 'a', url: '/inbox/a' }));
    // A push always shows something, whatever it carried.
    await push('not json');
    await page.waitForTimeout(pause);
    pause *= 2;
    expect(await shown()).toEqual([
      ['Bo', 'Lunch'],
      ['New mail', ''],
    ]);
  }).toPass({ timeout: 20_000 });

  // Signing out takes what was shown off the screen.
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect.poll(shown).toEqual([]);
});
