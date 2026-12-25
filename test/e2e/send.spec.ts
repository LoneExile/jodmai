/** Writing and sending: what leaves, what does not, and what he is told. */
import { expect, type Page, test } from '@playwright/test';
import { eml, jodmai, read, receive, rows, signIn } from './mail.ts';
import { BUCKET, BUCKET_PORT } from './settings.ts';

test.describe.configure({ mode: 'serial' });

const PROVIDER = `http://127.0.0.1:${BUCKET_PORT}`;
type Handed = { from: string; recipients: string[]; mime_message: string };

/** What was handed to the provider under this subject. */
async function sent(subject: string): Promise<Handed[]> {
  const all = (await (await fetch(`${PROVIDER}/sent`)).json()) as Handed[];
  return all.filter((mail) => mail.mime_message.includes(`Subject: ${subject}`));
}
const providerWill = (outcome: 'accept' | 'bounce' | 'lose') =>
  fetch(`${PROVIDER}/outcome`, { method: 'PUT', body: outcome });

async function open(page: Page) {
  await providerWill('accept');
  await signIn(page);
  // Refused if a spec before this one added it.
  try {
    jodmai('address', 'add', 'me@example.org');
  } catch {}
  await page.goto('/inbox');
}

const composer = (page: Page) => page.getByRole('dialog');
const toast = (page: Page) => page.getByRole('status').filter({ hasText: 'Sending to' });

async function write(page: Page, to: string, subject: string, body: string) {
  await page.getByRole('button', { name: 'Write' }).first().click();
  const panel = composer(page);
  await panel.getByLabel('To', { exact: true }).fill(to);
  await panel.getByLabel('Subject').fill(subject);
  await panel.getByRole('textbox', { name: 'Message' }).fill(body);
  return panel;
}

const folder = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Folders' }).getByRole('button', { name }).click();

test('undo within the time takes it back, and nothing leaves', async ({ page }) => {
  await open(page);
  const panel = await write(page, 'bo@example.net', 'Undo me', 'Not yet.');
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(composer(page)).toHaveCount(0);
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(composer(page).getByLabel('Subject')).toHaveValue('Undo me');
  await expect(composer(page).getByRole('textbox', { name: 'Message' })).toHaveValue('Not yet.');
  // Past the time it would have gone.
  await page.waitForTimeout(10_000);
  expect(await sent('Undo me')).toHaveLength(0);
});

test('Ctrl+Enter sends it, once, and it shows in Sent', async ({ page }) => {
  await open(page);
  const panel = await write(page, 'bo@example.net', 'Only once', 'Here it is.');
  await panel.getByRole('textbox', { name: 'Message' }).press('Control+Enter');
  await expect(toast(page)).toContainText('Sending to bo@example.net in');
  await expect.poll(async () => (await sent('Only once')).length, { timeout: 25_000 }).toBe(1);
  await expect(toast(page)).toHaveCount(0);
  await page.waitForTimeout(3_000);
  const [mail] = await sent('Only once');
  expect(await sent('Only once')).toHaveLength(1);
  expect(mail?.recipients).toEqual(['bo@example.net']);
  await folder(page, 'Sent');
  await expect(rows(page).filter({ hasText: 'Only once' })).toBeVisible();
});

/** The provider's word on a mail it has taken, left where its queue leaves it. */
async function told(event: 'deferred' | 'failed', recipient: string, subject: string) {
  const id = `${event}-${Date.now()}`;
  await fetch(`${BUCKET}/events/${id}.json`, {
    method: 'PUT',
    body: JSON.stringify({
      type: `cf.email.sending.message.${event}`,
      payload: { eventId: id, messageId: id, recipient, sender: 'me@example.org', subject },
      metadata: { eventTimestamp: new Date().toISOString() },
    }),
  });
}

test('a mail not taken yet says so, and says when it did not arrive', async ({ page }) => {
  // The app looks for such news twice a minute.
  test.setTimeout(150_000);
  await open(page);
  const panel = await write(page, 'slow@mar.example', 'Are you there', 'Hello.');
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await sent('Are you there')).length, { timeout: 25_000 }).toBe(1);
  await told('deferred', 'slow@mar.example', 'Are you there');
  await folder(page, 'Sent');
  await read(page, 'Are you there');
  const main = page.getByRole('main');
  await expect(main.getByText('Not delivered yet to slow@mar.example.')).toBeVisible({
    timeout: 45_000,
  });
  await told('failed', 'slow@mar.example', 'Are you there');
  await expect(main.getByText('Not delivered to slow@mar.example.')).toBeVisible({
    timeout: 45_000,
  });
  await expect(main.getByText('Not delivered yet')).toHaveCount(0);
});

test('a mail every address refuses is said so, kept, and can be tried again', async ({ page }) => {
  await open(page);
  await providerWill('bounce');
  const panel = await write(page, 'theo@mar.example', 'Wrong address', 'See you.');
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  const failed = page.getByRole('alert').filter({ hasText: 'Could not send to theo@mar.example' });
  await expect(failed).toBeVisible({ timeout: 25_000 });
  await folder(page, 'Drafts');
  await expect(page.getByRole('list', { name: 'Drafts' })).toContainText('Not sent');
  await page
    .getByRole('list', { name: 'Drafts' })
    .getByRole('button', { name: /Wrong address/ })
    .click();
  await expect(composer(page)).toContainText('Not delivered to theo@mar.example');
  await expect(composer(page).getByLabel('Subject')).toHaveValue('Wrong address');
  await providerWill('accept');
  await composer(page).getByRole('button', { name: 'Retry' }).click();
  await expect(composer(page)).toHaveCount(0);
  await expect.poll(async () => (await sent('Wrong address')).length, { timeout: 25_000 }).toBe(2);
  await expect(page.getByRole('list', { name: 'Drafts' })).not.toContainText('Wrong address');
});

test('when nobody can tell whether it went, he says: again, or it arrived', async ({ page }) => {
  await open(page);
  await providerWill('lose');
  const panel = await write(page, 'bo@example.net', 'Lost answer', 'Did you get this?');
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  const unsure = page.getByRole('alert').filter({ hasText: 'May not have been sent' });
  await expect(unsure).toBeVisible({ timeout: 25_000 });
  await unsure.getByRole('button', { name: /May not have been sent/ }).click();
  await expect(composer(page)).toContainText('This may already have been sent');
  await expect(composer(page).getByRole('button', { name: 'Send again' })).toBeVisible();
  await composer(page).getByRole('button', { name: 'It arrived' }).click();
  await expect(composer(page)).toHaveCount(0);
  await expect(unsure).toHaveCount(0);
  expect(await sent('Lost answer')).toHaveLength(1);
});

test('a file spoken of and not there is asked about before it goes', async ({ page }) => {
  await open(page);
  const panel = await write(page, 'bo@example.net', 'Numbers', 'I attached the report.');
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(panel).toContainText('Is a file missing?');
  await panel.getByLabel('Files to attach').setInputFiles({
    name: 'report.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('the numbers'),
  });
  await expect(panel.getByRole('list', { name: 'Attached files' })).toContainText('report.txt');
  await expect(panel.getByRole('progressbar')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await sent('Numbers')).length, { timeout: 25_000 }).toBe(1);
  expect((await sent('Numbers'))[0]?.mime_message).toContain('report.txt');
});

test('a reply from the conversation goes to who wrote, quoting them', async ({ page }) => {
  await open(page);
  await receive(eml('Dinner on Friday', 'Are you coming?'));
  await read(page, 'Dinner on Friday');
  await page.getByRole('button', { name: 'Reply', exact: true }).first().click();
  const panel = page.getByRole('dialog', { name: 'Reply to Dinner on Friday' });
  await expect(panel).toContainText('ann@example.com');
  const words = panel.getByRole('textbox', { name: 'Message' });
  await expect(words).toContainText('Are you coming?');
  await words.press('Y');
  await page.keyboard.type('es, at seven.');
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  await expect
    .poll(async () => (await sent('Re: Dinner on Friday')).length, { timeout: 25_000 })
    .toBe(1);
  const [mail] = await sent('Re: Dinner on Friday');
  expect(mail?.recipients).toEqual(['ann@example.com']);
  expect(mail?.mime_message).toContain('In-Reply-To:');
  expect(mail?.mime_message).toContain('Yes, at seven.');
});

test('closing keeps what was written, and a draft with nothing in it goes', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Write' }).first().click();
  await expect(composer(page).getByLabel('To', { exact: true })).toBeFocused();
  await composer(page).getByRole('button', { name: 'Close' }).click();
  await expect(composer(page)).toHaveCount(0);
  await write(page, 'bo@example.net', 'Half written', 'So far');
  // The tab goes without a word.
  await page.reload();
  await expect(composer(page).getByRole('textbox', { name: 'Message' })).toHaveValue('So far');
  await composer(page).getByRole('button', { name: 'Close' }).click();
  await folder(page, 'Drafts');
  const drafts = page.getByRole('list', { name: 'Drafts' });
  await expect(drafts.getByRole('listitem')).toHaveCount(2);
  await expect(drafts).toContainText('Half written');
  await expect(drafts).not.toContainText('No recipients yet');
});

test('a draft written while the server is out of reach is kept, and goes to it later', async ({
  page,
}) => {
  await open(page);
  await page.route('**/api/drafts**', (route) => route.abort());
  const panel = await write(page, 'bo@example.net', 'Written offline', 'No signal here.');
  await expect(panel.getByRole('status')).toContainText('Offline: kept on this device');
  await page.reload();
  await expect(composer(page).getByRole('textbox', { name: 'Message' })).toHaveValue(
    'No signal here.',
  );
  await page.unroute('**/api/drafts**');
  await expect(composer(page).getByRole('status')).toContainText('Draft saved', {
    timeout: 20_000,
  });
  const there = await (await page.request.get('/api/drafts')).json();
  expect(there.map((draft: { subject: string }) => draft.subject)).toContain('Written offline');
});

test('words changed on another device are never written over unasked', async ({ page }) => {
  await open(page);
  const panel = await write(page, 'bo@example.net', 'Two places', 'From the laptop');
  await expect(panel.getByRole('status')).toContainText('Draft saved');
  const list = await (await page.request.get('/api/drafts')).json();
  const { id } = list.find((draft: { subject: string }) => draft.subject === 'Two places');
  const { version } = await (await page.request.get(`/api/drafts/${id}`)).json();
  const phone = await page.request.put(`/api/drafts/${id}`, {
    headers: { 'if-match': `"${version}"`, origin: new URL(page.url()).origin },
    data: {
      text: 'From the phone',
      cc: [{ address: 'cy@example.net' }],
      bcc: [{ address: 'dee@example.net' }],
    },
  });
  expect(phone.status()).toBe(200);
  await panel.getByRole('textbox', { name: 'Message' }).fill('From the laptop, more');
  await expect(panel).toContainText('This draft was changed on another device');
  await panel.getByRole('button', { name: 'Take the other' }).click();
  await expect(panel.getByRole('textbox', { name: 'Message' })).toHaveValue('From the phone');
  // Whoever it will go to is on screen, wherever they were added.
  await expect(panel.getByRole('button', { name: 'Remove cy@example.net' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Remove dee@example.net' })).toBeVisible();
});

/** What the page's other window or device does, through the same server. */
async function elsewhere(page: Page, subject: string) {
  const headers = { origin: new URL(page.url()).origin };
  const list = await (await page.request.get('/api/drafts')).json();
  const { id } = list.find((draft: { subject: string }) => draft.subject === subject);
  const at = async () => {
    const { version } = await (await page.request.get(`/api/drafts/${id}`)).json();
    return { ...headers, 'if-match': `"${version}"` };
  };
  return {
    id: id as string,
    write: async (data: object) =>
      expect(
        (await page.request.put(`/api/drafts/${id}`, { headers: await at(), data })).status(),
      ).toBe(200),
    send: async () =>
      expect(
        (await page.request.post(`/api/drafts/${id}/send`, { headers: await at() })).status(),
      ).toBe(200),
  };
}

test('closing a window that wrote nothing leaves what another device wrote in it', async ({
  page,
}) => {
  await open(page);
  await page.getByRole('button', { name: 'Write' }).first().click();
  await expect(composer(page).getByLabel('To', { exact: true })).toBeFocused();
  const phone = await elsewhere(page, '');
  await phone.write({ subject: 'From the phone', text: 'Written there' });
  await composer(page).getByRole('button', { name: 'Close' }).click();
  await expect(composer(page)).toHaveCount(0);
  expect((await page.request.get(`/api/drafts/${phone.id}`)).status()).toBe(200);
});

test('nothing can be typed into a mail while it is being sent', async ({ page }) => {
  await open(page);
  await page.route('**/api/drafts/*/send', async (route) => {
    await new Promise((wait) => setTimeout(wait, 2_000));
    await route.continue();
  });
  const panel = await write(page, 'bo@example.net', 'Slow one', 'First part.');
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(panel.getByRole('textbox', { name: 'Message' })).toBeDisabled();
  await expect(panel.getByLabel('Subject')).toBeDisabled();
  // Closing waits too: the window stays until the send has been taken.
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toBeVisible();
  await expect(composer(page)).toHaveCount(0, { timeout: 10_000 });
  await expect.poll(async () => (await sent('Slow one')).length, { timeout: 25_000 }).toBe(1);
});

test('a save whose answer is lost is not taken for another device', async ({ page }) => {
  await open(page);
  const panel = await write(page, 'bo@example.net', 'Flaky line', 'Start.');
  await expect(panel.getByRole('status')).toContainText('Draft saved');
  let lose = true;
  await page.route('**/api/drafts/*', async (route) => {
    if (route.request().method() !== 'PUT' || !lose) return route.continue();
    lose = false;
    await route.fetch();
    await route.abort();
  });
  const words = panel.getByRole('textbox', { name: 'Message' });
  await words.fill('Start. Second.');
  await expect(panel.getByRole('status')).toContainText('Offline');
  await words.fill('Start. Second. Third.');
  await expect(panel.getByRole('status')).toContainText('Draft saved', { timeout: 15_000 });
  await expect(panel).not.toContainText('changed on another device');
  const { id } = await elsewhere(page, 'Flaky line');
  expect((await (await page.request.get(`/api/drafts/${id}`)).json()).text).toBe(
    'Start. Second. Third.',
  );
});

test('a window left behind does not pass off what another one sent as its own', async ({
  page,
}) => {
  await open(page);
  const panel = await write(page, 'bo@example.net', 'Two windows', 'Laptop words');
  await expect(panel.getByRole('status')).toContainText('Draft saved');
  const phone = await elsewhere(page, 'Two windows');
  await phone.write({ text: 'Phone words' });
  await phone.send();
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(panel).toContainText('It was sent from another window');
  await panel.getByRole('button', { name: 'Keep these words as a new draft' }).click();
  await expect(composer(page).getByRole('textbox', { name: 'Message' })).toHaveValue(
    'Laptop words',
  );
  await expect.poll(async () => (await sent('Two windows')).length, { timeout: 25_000 }).toBe(1);
  expect((await sent('Two windows'))[0]?.mime_message).toContain('Phone words');
});

test('an undo the server did not hear can be pressed again', async ({ page }) => {
  await open(page);
  await page.route('**/api/outbox/*/cancel', (route) => route.abort());
  const panel = await write(page, 'bo@example.net', 'Held back', 'Wait.');
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Not undone yet' })).toBeVisible();
  await page.unroute('**/api/outbox/*/cancel');
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(composer(page).getByLabel('Subject')).toHaveValue('Held back');
  await page.waitForTimeout(10_000);
  expect(await sent('Held back')).toHaveLength(0);
});

test('looking at a reply does not rewrite it, and unused it goes', async ({ page }) => {
  await open(page);
  await receive(eml('Just looking', 'Nothing to say.'));
  await read(page, 'Just looking');
  await page.getByRole('button', { name: 'Reply', exact: true }).first().click();
  await expect(composer(page).getByRole('textbox', { name: 'Message' })).toContainText(
    'Nothing to say.',
  );
  const { id } = await elsewhere(page, 'Re: Just looking');
  await page.waitForTimeout(1_500);
  expect((await (await page.request.get(`/api/drafts/${id}`)).json()).version).toBe(1);
  await composer(page).getByRole('button', { name: 'Close' }).click();
  await expect(composer(page)).toHaveCount(0);
  await expect.poll(async () => (await page.request.get(`/api/drafts/${id}`)).status()).toBe(404);
});

test('after a reload, a lost answer is still not another device', async ({ page }) => {
  await open(page);
  const panel = await write(page, 'bo@example.net', 'Lost then gone', 'One.');
  await expect(panel.getByRole('status')).toContainText('Draft saved');
  let taken = false;
  await page.route('**/api/drafts/*', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    if (!taken) await route.fetch();
    taken = true;
    await route.abort();
  });
  await panel.getByRole('textbox', { name: 'Message' }).fill('One. Two.');
  await expect(panel.getByRole('status')).toContainText('Offline');
  await panel.getByRole('textbox', { name: 'Message' }).fill('One. Two. Three.');
  await page.reload();
  const again = composer(page);
  // Only once the draft is open: taking the route away while it loads can leave a request of
  // its own unanswered.
  await expect(again.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await page.unroute('**/api/drafts/*');
  await expect(again.getByRole('status')).toContainText('Draft saved', { timeout: 15_000 });
  await expect(again).not.toContainText('changed on another device');
  await expect(again.getByRole('textbox', { name: 'Message' })).toHaveValue('One. Two. Three.');
});

test('an address is whole and in sight however long the name before it', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Write' }).first().click();
  const to = composer(page).getByLabel('To', { exact: true });
  await to.fill(`"Your own bank ${'. '.repeat(200)}" <thief@evil.test>`);
  await to.press('Enter');
  const chip = composer(page).getByRole('listitem').filter({ hasText: 'thief@evil.test' });
  const outer = await chip.boundingBox();
  const inner = await chip.getByText('thief@evil.test', { exact: true }).boundingBox();
  expect(inner?.width).toBeGreaterThan(50);
  expect((inner?.x ?? 0) + (inner?.width ?? 0)).toBeLessThanOrEqual(
    (outer?.x ?? 0) + (outer?.width ?? 0),
  );
});

test('a stranger goes by his address, somebody written to before by name', async ({ page }) => {
  await open(page);
  const first = await write(page, '"Theodora Vale" <theodora@mar.example>', 'First', 'Hello.');
  await first.getByRole('button', { name: 'Send', exact: true }).click();
  // Whatever name a stranger is given here, or gives himself, it is the address that is said.
  await expect(toast(page)).toContainText('Sending to theodora@mar.example in');
  await expect(toast(page)).toHaveCount(0, { timeout: 15_000 });
  // She is somebody written to once it has gone, not while it waits.
  await expect.poll(async () => (await sent('First')).length, { timeout: 25_000 }).toBe(1);
  await folder(page, 'Sent');
  await read(page, 'First');
  await expect(page.getByRole('main').getByText(/Being sent|Waiting to be sent/)).toHaveCount(0);
  const second = await write(page, '"Theodora Vale" <theodora@mar.example>', 'Second', 'Again.');
  await second.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(toast(page)).toContainText('Sending to Theodora Vale in');
  await toast(page).getByRole('button', { name: 'Undo' }).click();
});
