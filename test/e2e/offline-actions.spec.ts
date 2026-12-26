/** With no server, nothing looks done that is not: what needs it is unavailable or says so. */
import { expect, type Locator, type Page, test } from '@playwright/test';
import { eml, jodmai, mailbox, read, receive, rows, signIn } from './mail.ts';
import { ORIGIN } from './settings.ts';

test.describe.configure({ mode: 'serial' });

const PAL = 'Pal Offline <pal@offline.example>';
const PAL_SUBJECT = 'Meet at noon';
const NEWS_SUBJECT = 'Weekly offline seeds';
const STRANGER_SUBJECT = 'An offer for you';

const choose = async (page: Page, layout: 'desk' | 'talk') => {
  const made = await page.request.patch('/api/settings', {
    data: { layout },
    headers: { origin: ORIGIN },
  });
  expect(made.status()).toBe(204);
};

let brought = false;
/** Signs in, brings the mail this spec reads, and waits until the device holds all of it. */
async function ready(page: Page, layout: 'desk' | 'talk', at: string) {
  await signIn(page);
  if (!brought) {
    brought = true;
    // Refused if a spec before this one added it.
    try {
      jodmai('address', 'add', 'me@example.org');
    } catch {}
    const hello = eml('Hello Pal', 'Hi.', { from: 'me@example.org', to: PAL });
    jodmai('import', mailbox({ 'Sent/pal.eml': hello }));
    await receive(eml(PAL_SUBJECT, 'By the fountain.', { from: PAL }), 'pal@offline.example');
    await receive(
      eml(NEWS_SUBJECT, '<p>Plant now</p><img alt="far" src="https://far.example/a.png">', {
        from: 'Seeds <news@offline.example>',
        type: 'text/html',
        headers: [
          'List-Id: <news.offline.example>',
          'List-Unsubscribe: <mailto:leave@offline.example>',
        ],
      }),
      'news@offline.example',
    );
    await receive(
      eml(STRANGER_SUBJECT, 'Cheap watches.', { from: 'Sly <sly@offline.example>' }),
      'sly@offline.example',
    );
  }
  await choose(page, layout);
  await page.evaluate(() => localStorage.removeItem('jodmai.savedAt'));
  await page.goto(at);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await page.waitForFunction(() => localStorage.getItem('jodmai.savedAt') !== null, null, {
    timeout: 30_000,
  });
}

async function goOffline(page: Page) {
  await page.context().setOffline(true);
  await page.reload();
  await expect(page.getByRole('status').filter({ hasText: 'You are offline' })).toBeVisible();
}

const unavailable = async (...controls: Locator[]) => {
  for (const control of controls) await expect(control).toBeDisabled();
};

/** What the server holds of the two mails acted on: nothing may have moved. */
async function held(page: Page) {
  const inbox = (await (await page.request.get('/api/threads?folder=inbox')).json()) as {
    items: { subject: string; unread: boolean; starred: boolean }[];
  };
  return inbox.items
    .filter((item) => [PAL_SUBJECT, NEWS_SUBJECT].includes(item.subject))
    .map(({ subject, unread, starred }) => ({ subject, unread, starred }));
}

test.afterEach(async ({ page }) => {
  await page.context().setOffline(false);
  await choose(page, 'desk');
});

test('in Desk, what needs the server is unavailable or refused, and nothing is changed', async ({
  page,
}) => {
  await ready(page, 'desk', '/inbox');
  const before = await held(page);
  expect(before).toHaveLength(2);
  expect(before.every((item) => item.unread)).toBe(true);
  await goOffline(page);
  const main = page.getByRole('main');

  // Opening it does not mark it read.
  await read(page, PAL_SUBJECT);
  await expect(main.getByText('By the fountain.')).toBeVisible();
  await expect(rows(page).filter({ hasText: PAL_SUBJECT }).getByRole('img')).toHaveCount(0);
  await unavailable(
    main.getByRole('button', { name: 'Reply', exact: true }).first(),
    main.getByRole('button', { name: 'Reply', exact: true }).last(),
    main.getByRole('button', { name: 'Forward' }).first(),
    main.getByRole('button', { name: 'Forward' }).last(),
    main.getByRole('button', { name: 'Archive' }),
    main.getByRole('button', { name: 'Move to bin' }),
    // Star, unread, spam, labels, block and the notification choice are all in it.
    main.getByRole('button', { name: 'More actions' }),
  );
  const original = main.locator('a[title="Download the original"]');
  await expect(original).toHaveAttribute('aria-disabled', 'true');
  await expect(original).not.toHaveAttribute('href');

  // The keys say so.
  for (const key of ['e', '#', 's', 'u', 'r', 'f']) {
    await page.keyboard.press(key);
    await expect(page.getByRole('alert').filter({ hasText: 'cannot be reached' })).toBeVisible();
    await page.reload();
    await read(page, PAL_SUBJECT);
  }
  await page.keyboard.press('g');
  await page.keyboard.press('l');
  await expect(page.getByRole('alert').filter({ hasText: 'layout stays' })).toBeVisible();
  await unavailable(page.getByRole('button', { name: /^Layout/ }).first());

  await read(page, NEWS_SUBJECT);
  await unavailable(
    main.getByRole('button', { name: 'Unsubscribe' }),
    main.getByRole('button', { name: 'Show images' }),
  );

  await unavailable(page.getByRole('button', { name: 'Sign out all other devices' }));
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Still signed in.' })).toBeVisible();
  await page.context().setOffline(false);
  expect(await held(page)).toEqual(before);
});

test('in Talk too, and what only reads stays', async ({ page }) => {
  await ready(page, 'talk', '/talk/people');
  await goOffline(page);
  const main = page.getByRole('main');

  await page.getByRole('list', { name: 'Conversations' }).getByText('Pal Offline').click();
  await expect(main.getByText('By the fountain.')).toBeVisible();
  await unavailable(main.getByRole('button', { name: 'Archive' }));
  await main.getByRole('button', { name: 'More', exact: true }).click();
  const menu = page.getByRole('menu');
  await unavailable(
    menu.getByRole('menuitem', { name: 'Archive' }),
    menu.getByRole('menuitem', { name: 'Mark as unread' }),
    menu.getByRole('menuitem', { name: 'Report spam' }),
    menu.getByRole('menuitem', { name: 'Move to bin' }),
  );
  await menu.getByRole('menuitem', { name: 'About this conversation' }).click();
  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name: /Pal Offline/ }).click();
  await unavailable(panel.getByRole('button', { name: 'Block sender' }));

  const bubble = main.getByRole('article', { name: /^Message from Pal/ });
  await bubble.hover();
  await bubble.getByRole('button', { name: 'Message actions' }).click();
  await unavailable(
    menu.getByRole('menuitem', { name: 'Reply' }),
    menu.getByRole('menuitem', { name: 'Forward' }),
  );
  await expect(menu.getByRole('menuitem', { name: 'Open as letter' })).toBeEnabled();
  await page.keyboard.press('Escape');
  await main.getByRole('textbox', { name: 'Message' }).fill('On my way');
  await unavailable(main.getByRole('button', { name: 'Send', exact: true }));

  const tabs = page.getByRole('navigation', { name: 'Tabs' });
  await tabs.getByRole('button', { name: /^Updates/ }).click();
  await unavailable(
    main.getByRole('button', { name: 'Mark all read' }),
    main.getByRole('button', { name: 'Archive all' }),
  );
  await tabs.getByRole('button', { name: /^New/ }).click();
  const card = main.getByRole('listitem').filter({ hasText: STRANGER_SUBJECT });
  await unavailable(
    card.getByRole('button', { name: 'Add to People' }),
    card.getByRole('button', { name: 'Send to Updates' }),
    card.getByRole('button', { name: 'Block' }),
  );

  await page.goto('/settings/notifications');
  await page.getByRole('button', { name: 'Blocked senders' }).click();
  await page.getByRole('button', { name: 'Remote images' }).click();
  await unavailable(page.getByRole('switch', { name: 'Block remote images' }));
});
