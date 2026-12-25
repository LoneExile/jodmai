/** Talk: conversations, what a line shows and what it sends, and who it is told of. */
import { expect, type Page, test } from '@playwright/test';
import { eml, jodmai, mailbox, receive, rows, signIn } from './mail.ts';
import { BUCKET_PORT, ORIGIN } from './settings.ts';

test.describe.configure({ mode: 'serial' });

const PROVIDER = `http://127.0.0.1:${BUCKET_PORT}`;
type Handed = { from: string; recipients: string[]; mime_message: string };

/** What was handed to the provider under this subject. */
async function sent(subject: string): Promise<Handed[]> {
  const all = (await (await fetch(`${PROVIDER}/sent`)).json()) as Handed[];
  return all.filter((mail) => mail.mime_message.includes(`Subject: ${subject}\r\n`));
}

const NID = 'Nid Talk <nid@talk.example>';
const PIM = 'Pim Talk <pim@talk.example>';
const SAM = 'sam@talk.example';
const id = (subject: string) => `<${subject.replaceAll(' ', '.')}@example.com>`;

async function arrive(
  subject: string,
  body: string,
  from: string,
  more: { to?: string; type?: string; headers?: string[] } = {},
) {
  const address = /<([^>]+)>/.exec(from)?.[1] ?? from;
  await receive(eml(subject, body, { from, ...more }), address);
}

const choose = async (page: Page, layout: 'desk' | 'talk') => {
  const made = await page.request.patch('/api/settings', {
    data: { layout },
    headers: { origin: ORIGIN },
  });
  expect(made.status()).toBe(204);
};
// The specs that come after read in Desk.
test.afterEach(async ({ page }) => {
  await choose(page, 'desk');
});

let brought = false;
async function open(page: Page, at = '/talk/people') {
  await fetch(`${PROVIDER}/outcome`, { method: 'PUT', body: 'accept' });
  await signIn(page);
  await choose(page, 'talk');
  if (!brought) {
    brought = true;
    // Refused if a spec before this one added it.
    try {
      jodmai('address', 'add', 'me@example.org');
    } catch {}
    // He has written to them, so they are people he knows.
    const hello = (to: string, name: string) =>
      eml(`Hello ${name}`, `Hi ${name}.`, { from: 'me@example.org', to });
    jodmai(
      'import',
      mailbox({ 'Sent/nid.eml': hello(NID, 'Nid'), 'Sent/pim.eml': hello(PIM, 'Pim') }),
    );
    await arrive(
      'Garden plan',
      'The mango is flowering.\r\n\r\nOn Tue, 1 Dec 2026, Arin wrote:\r\n> Hi Nid.',
      NID,
    );
    await arrive(
      'Harvest letter',
      '<table width="600"><tr><td><h1>Harvest</h1><p>Come and see it.</p></td></tr></table>',
      NID,
      { type: 'text/html' },
    );
    await arrive(
      'Weekend',
      '<p>Are <b>you</b> free? <a href="https://example.net/w">Plan</a><img src="https://example.net/x.png"></p>',
      NID,
      { type: 'text/html' },
    );
    await arrive('Trip to Nan', 'Who drives?', NID, { to: `me@example.org, ${PIM}` });
    await arrive('Re: Trip to Nan', 'I can.', PIM, {
      to: `me@example.org, ${SAM}`,
      headers: [`In-Reply-To: ${id('Trip to Nan')}`],
    });
    await arrive('Lunch Friday', 'Noodles?', PIM);
    await arrive('Your parcel', 'It is on its way.', 'Shop <no-reply@shop.example>');
    await arrive('Pottery class', 'This is Kanya from Saturday.', 'Kanya <kanya@pots.example>');
  }
  await page.goto(at);
}

const chat = (page: Page, name: string) => rows(page).filter({ hasText: name });
const heading = (page: Page, name: string) =>
  page.getByRole('main').getByRole('heading', { level: 2, name });
const line = (page: Page) => page.getByRole('main').getByRole('textbox', { name: 'Message' });
const toast = (page: Page) => page.getByRole('status').filter({ hasText: 'Sending to' });

/** A list names those of a group by their first names; its heading names them in full. */
async function openChat(page: Page, name: string, listed = name) {
  await chat(page, listed).click();
  await expect(heading(page, name)).toBeVisible();
}

test('a conversation marks topics, keeps quotes folded and shows no HTML in a line', async ({
  page,
}) => {
  await open(page);
  await openChat(page, 'Nid Talk');
  const main = page.getByRole('main');
  for (const topic of ['Garden plan', 'Weekend']) {
    await expect(main.getByRole('heading', { level: 3, name: topic })).toBeVisible();
  }
  const mango = main.getByRole('article', { name: 'Message from Nid Talk' }).filter({
    hasText: 'mango',
  });
  await expect(mango).not.toContainText('Hi Nid.');
  await mango.getByRole('button', { name: 'Show quoted text' }).click();
  await expect(mango).toContainText('Hi Nid.');

  const plain = main.getByRole('article', { name: 'Message from Nid Talk' }).filter({
    hasText: 'free?',
  });
  await expect(plain).toContainText('Plan');
  await expect(plain.locator('b, img, iframe, table')).toHaveCount(0);

  const letter = main.getByRole('article', { name: 'Letter from Nid Talk' });
  await expect(letter).toContainText('Harvest letter');
  await letter.getByRole('button', { name: 'Read letter' }).click();
  await expect(main.frameLocator('iframe').getByText('Come and see it.')).toBeVisible();
  await main.getByRole('button', { name: 'Back to conversation' }).click();
  await expect(letter).toBeVisible();
});

test('who was added and who was left out is written out', async ({ page }) => {
  await open(page);
  await openChat(page, 'Nid Talk, Pim Talk', 'Nid, Pim');
  const added = page.getByRole('main').getByRole('article').filter({ hasText: 'I can.' });
  await expect(added).toContainText(`+ ${SAM}`);
  await expect(added).toContainText('without Nid');
});

test('a line says whom it goes to and from where, and answers the newest mail', async ({
  page,
}) => {
  await open(page);
  await openChat(page, 'Nid Talk');
  const main = page.getByRole('main');
  await expect(main.getByText('To:').locator('..')).toContainText('Nid Talk');
  await expect(main.getByText('From:').locator('..')).toContainText('me@example.org');
  await expect(main.getByRole('button', { name: /^Topic:/ })).toContainText('Re: Weekend');
  await line(page).fill('Yes, see you there.');
  await line(page).press('Control+Enter');
  await expect(toast(page)).toContainText('Sending to Nid Talk in');
  await expect.poll(async () => (await sent('Re: Weekend')).length, { timeout: 30_000 }).toBe(1);
  const [mail] = await sent('Re: Weekend');
  expect(mail?.recipients).toEqual(['nid@talk.example']);
  expect(mail?.mime_message).toContain(`In-Reply-To: ${id('Weekend')}`);
  expect(mail?.mime_message).toContain('Yes, see you there.');
  await expect(main.getByRole('article', { name: 'Message from you' }).last()).toContainText(
    'Yes, see you there.',
  );
});

test('a new topic is a new mail that answers none', async ({ page }) => {
  await open(page);
  await openChat(page, 'Nid Talk');
  const main = page.getByRole('main');
  await main.getByRole('button', { name: /^Topic:/ }).click();
  await main.getByRole('radio', { name: /Start a new topic/ }).check();
  await main.getByRole('textbox', { name: 'New subject' }).fill('Dinner on the 30th');
  await line(page).fill('Where shall we eat?');
  await main.getByRole('button', { name: 'Send', exact: true }).click();
  await expect
    .poll(async () => (await sent('Dinner on the 30th')).length, { timeout: 30_000 })
    .toBe(1);
  const [mail] = await sent('Dinner on the 30th');
  expect(mail?.recipients).toEqual(['nid@talk.example']);
  expect(mail?.mime_message).not.toMatch(/^(In-Reply-To|References):/im);
});

test('a formatted answer is left to the editor, as it was', async ({ page }) => {
  await open(page);
  await openChat(page, 'Pim Talk');
  const draft = await page.evaluate(async () => {
    const ask = async (path: string, body?: object) =>
      (
        await fetch(path, {
          method: body ? 'POST' : 'GET',
          ...(body && {
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }),
        })
      ).json();
    const chats = await ask('/api/chats?lane=people');
    const pim = chats.items.find((one: { subject: string }) => one.subject === 'Lunch Friday');
    const view = await ask(`/api/chats/${pim.id}/messages`);
    return ask('/api/replies', { messageId: view.messages.at(-1).id, mode: 'sender' });
  });
  await page.reload();
  const main = page.getByRole('main');
  await expect(main.getByRole('button', { name: 'Continue in the editor' })).toBeVisible();
  await expect(line(page)).toHaveCount(0);
  await main.getByRole('button', { name: 'Continue in the editor' }).click();
  await expect(page.getByRole('dialog').getByLabel('Subject')).toHaveValue('Re: Lunch Friday');
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click();
  const after = await page.evaluate(
    async (draftId) => (await fetch(`/api/drafts/${draftId}`)).json(),
    draft.id,
  );
  expect(after).toMatchObject({ version: draft.version, html: draft.html });
});

test('what was typed in a line is there again after a reload', async ({ page }) => {
  await open(page);
  await openChat(page, 'Nid Talk');
  await line(page).fill('Not finished yet');
  await expect(page.getByRole('main').getByRole('status')).toContainText('Draft saved');
  await page.reload();
  await expect(line(page)).toHaveValue('Not finished yet');
  // Emptied and left, it is no draft any more.
  await line(page).fill('');
  await chat(page, 'Pim Talk').click();
  await expect(heading(page, 'Pim Talk')).toBeVisible();
  await expect
    .poll(async () =>
      page.evaluate(
        async () =>
          ((await (await fetch('/api/drafts')).json()) as { preview: string }[]).filter((one) =>
            one.preview.includes('Not finished'),
          ).length,
      ),
    )
    .toBe(0);
});

test('a sender who takes no replies is written to only on his word', async ({ page }) => {
  await open(page, '/talk/updates');
  await page
    .getByRole('main')
    .getByRole('button', { name: /Your parcel/ })
    .click();
  const main = page.getByRole('main');
  await expect(main.getByText('This sender takes no replies.')).toBeVisible();
  await expect(line(page)).toHaveCount(0);
  await main.getByRole('button', { name: 'Write anyway' }).click();
  await expect(line(page)).toBeVisible();
});

test('the panel sets whether a conversation or a person rings', async ({ page }) => {
  await open(page);
  const about = async () => {
    await openChat(page, 'Nid Talk');
    await page.getByRole('main').getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: 'About this conversation' }).click();
    return page.getByRole('complementary', { name: 'About this conversation' });
  };
  let panel = await about();
  const chosen = () =>
    panel.getByRole('group', { name: 'Notify me about this conversation' }).getByRole('button', {
      name: 'Always',
    });
  await chosen().click();
  await expect(chosen()).toHaveAttribute('aria-pressed', 'true');
  await panel.getByRole('button', { name: /nid@talk\.example/ }).click();
  const person = panel.getByRole('group', { name: /Notify me about mail from Nid/ });
  await person.getByRole('button', { name: 'Never' }).click();
  await expect(person.getByRole('button', { name: 'Never' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.reload();
  panel = await about();
  await expect(chosen()).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByRole('button', { name: /nid@talk\.example/ })).toContainText('Never');
  // Back to the rules, for the specs that come after.
  await panel.getByRole('button', { name: /nid@talk\.example/ }).click();
  for (const name of ['Notify me about this conversation', /Notify me about mail from Nid/]) {
    const choice = panel.getByRole('group', { name }).getByRole('button', { name: 'Default' });
    await choice.click();
    await expect(choice).toHaveAttribute('aria-pressed', 'true');
  }
});

test('a new sender is judged on the card, and moves to People on his word', async ({ page }) => {
  await open(page, '/talk/new');
  const card = page
    .getByRole('list', { name: 'New senders' })
    .getByRole('listitem')
    .filter({ hasText: 'Pottery class' });
  await expect(card).toContainText('kanya@pots.example');
  await card.getByRole('button', { name: 'Add to People' }).click();
  await expect(card).toHaveCount(0);
  await page
    .getByRole('navigation', { name: 'Tabs' })
    .getByRole('button', { name: /^People/ })
    .click();
  await expect(chat(page, 'Kanya')).toBeVisible();
});

test('a phone shows one thing at a time, with the tabs below', async ({ page }) => {
  // Signing in looks for its button on a wide screen.
  await open(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const sections = page.getByRole('navigation', { name: 'Sections' });
  await openChat(page, 'Nid Talk');
  await expect(sections).toBeHidden();
  await expect(line(page)).toBeVisible();
  await expect(rows(page)).toBeHidden();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(rows(page).first()).toBeVisible();
  await sections.getByRole('button', { name: 'Updates' }).click();
  await expect(page.getByRole('list', { name: 'Updates' })).toContainText('Your parcel');
  await sections.getByRole('button', { name: 'More' }).click();
  await page
    .getByRole('navigation', { name: 'Folders' })
    .getByRole('button', { name: 'Sent' })
    .click();
  await expect(page.getByRole('heading', { name: 'Sent' }).first()).toBeVisible();
});

const composer = (page: Page) => page.getByRole('main').locator('[data-composer]');

/** Somebody he has written to, with one mail from them. */
async function acquaint(address: string, name: string, subject: string, body: string) {
  jodmai(
    'import',
    mailbox({
      [`Sent/${address}.eml`]: eml(`Hello ${name}`, 'Hi.', {
        from: 'me@example.org',
        to: address,
      }),
    }),
  );
  await arrive(subject, body, `${name} <${address}>`);
}

/** The draft of a line takes a while to be made, as over a slow link. */
const slowDrafts = (page: Page) =>
  page.route('**/api/replies', async (route) => {
    if (route.request().method() === 'POST') await new Promise((done) => setTimeout(done, 2500));
    await route.continue();
  });

test('everybody a line writes to is named, however many, and a letter says whose it is', async ({
  page,
}) => {
  await open(page);
  jodmai(
    'import',
    mailbox({
      'Sent/ann.eml': eml('Hello Ann', 'Hi Ann.', {
        from: 'me@example.org',
        to: 'ann@many.example',
      }),
    }),
  );
  const others = ['bee@many.example', 'cat@many.example', 'dan@many.example'];
  const to = ['me@example.org', ...others].join(', ');
  await arrive('All of us', 'Hello all of you.', 'Ann Many <ann@many.example>', { to });
  await arrive(
    'Long one',
    '<table width="600"><tr><td><h1>Minutes</h1><p>As agreed.</p></td></tr></table>',
    'cat@many.example',
    {
      to: 'me@example.org, ann@many.example, bee@many.example, dan@many.example',
      type: 'text/html',
      headers: [`In-Reply-To: ${id('All of us')}`],
    },
  );
  await page.reload();
  await chat(page, 'Hello all of you').or(chat(page, 'Letter: Long one')).first().click();
  const main = page.getByRole('main');
  const recipients = main.getByText('To:').locator('..');
  for (const address of ['ann@many.example', ...others]) {
    await expect(recipients).toContainText(address);
  }
  await expect(main.getByRole('article', { name: /^Letter from/ })).toContainText(
    'cat@many.example',
  );
});

test('what is chosen while a draft is still being made is what goes, files and all', async ({
  page,
}) => {
  await open(page);
  await acquaint('cy@slow.example', 'Cy Slow', 'Old matter', 'The old secret plan.');
  await page.reload();
  await openChat(page, 'Cy Slow');
  const main = page.getByRole('main');
  await slowDrafts(page);
  await composer(page)
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'report.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF'),
    });
  await line(page).fill('About something else entirely.');
  await main.getByRole('button', { name: /^Topic:/ }).click();
  await main.getByRole('radio', { name: /Start a new topic/ }).check();
  await main.getByRole('textbox', { name: 'New subject' }).fill('Fresh matter');
  await main.getByRole('textbox', { name: 'New subject' }).press('Enter');
  const files = main.getByRole('list', { name: 'Attached files' });
  await expect(files).toContainText('report.pdf');
  await expect(main.getByRole('status')).toContainText('Draft saved');
  await main.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await sent('Fresh matter')).length, { timeout: 30_000 }).toBe(1);
  const [mail] = await sent('Fresh matter');
  expect(mail?.mime_message).not.toMatch(/^(In-Reply-To|References):/im);
  expect(mail?.mime_message).not.toContain('secret plan');
  expect(mail?.mime_message).toContain('report.pdf');
});

test('words in a line are there after a letter was read, and a lost answer is not "not sent"', async ({
  page,
}) => {
  await open(page);
  await acquaint('di@letter.example', 'Di Letter', 'Minutes', 'Short.');
  await arrive(
    'Long minutes',
    '<table width="600"><tr><td><h1>Minutes</h1><p>As agreed.</p></td></tr></table>',
    'Di Letter <di@letter.example>',
    { type: 'text/html' },
  );
  await page.reload();
  await openChat(page, 'Di Letter');
  const main = page.getByRole('main');
  // Read, and asked afresh after that: only then is the conversation older than the draft.
  await expect(chat(page, 'Di Letter').getByRole('img', { name: 'Unread' })).toHaveCount(0);
  await page.waitForTimeout(1_500);
  await line(page).fill('A long and careful answer.');
  // A draft holds the words now, and the conversation was asked before there was one.
  await expect(main.getByRole('status')).toContainText('Draft saved');
  await main.getByRole('button', { name: 'Read letter' }).click();
  await main.getByRole('button', { name: 'Back to conversation' }).click();
  await expect(line(page)).toHaveValue('A long and careful answer.');

  await page.route('**/api/drafts/*/send', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  await main.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(main.getByRole('alert')).toContainText('may not have been sent');
});

test('what is done to all updates is done to those not yet loaded', async ({ page }) => {
  await open(page);
  await arrive('First to page', 'One.', 'Depot <no-reply@depot.example>');
  await arrive('Second to page', 'Two.', 'Store <no-reply@store.example>');
  // Two pages of one, as a long list has pages of many; of these two alone, whatever
  // earlier specs left here.
  await page.route('**/api/chats?lane=updates*', async (route) => {
    const rest = new URL(route.request().url()).searchParams.get('cursor') === 'rest';
    const response = await route.fetch({
      url: route
        .request()
        .url()
        .replace(/&cursor=[^&]*/, ''),
    });
    const list = await response.json();
    const own = list.items.filter((one: { subject: string }) => one.subject.endsWith(' to page'));
    const items = rest ? own.slice(1) : own.slice(0, 1);
    const next = !rest && own.length > 1 ? 'rest' : null;
    await route.fulfill({ response, json: { ...list, items, next } });
  });
  await page.goto('/talk/updates');
  const cards = page.getByRole('main').getByRole('list', { name: 'Updates' });
  await expect(cards.getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('main').getByRole('button', { name: 'Show more' })).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'Archive all' }).click();
  await expect(page.getByRole('main').getByText('No updates.')).toBeVisible();
});

test('a mail arriving while the draft is made does not change whom Send reaches', async ({
  page,
}) => {
  await open(page);
  const jon = 'jon@picnic.example';
  await acquaint('ivy@picnic.example', 'Ivy Picnic', 'Hello again', 'Hi.');
  await arrive('Picnic plan', 'Who brings food?', 'Ivy Picnic <ivy@picnic.example>', {
    to: `me@example.org, ${jon}`,
  });
  await page.reload();
  await chat(page, 'Who brings food?').click();
  const main = page.getByRole('main');
  await expect(main.getByText('To:').locator('..')).toContainText(jon);
  // Out of reach while he types: the words are kept, and there is no draft.
  await page.route('**/api/replies', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  );
  await line(page).fill('Our private figure is 4200.');
  await expect(main.getByRole('alert')).toBeVisible();
  await page.unroute('**/api/replies');
  await slowDrafts(page);
  await main.getByRole('button', { name: 'Send', exact: true }).click();
  // She adds somebody: an answer to this newer mail would reach them too.
  await arrive('Re: Picnic plan', 'Adding a friend.', 'Ivy Picnic <ivy@picnic.example>', {
    to: `me@example.org, ${jon}, eve@picnic.example`,
    headers: [`In-Reply-To: ${id('Picnic plan')}`],
  });
  await expect
    .poll(async () => (await sent('Re: Picnic plan')).length, { timeout: 30_000 })
    .toBe(1);
  const [mail] = await sent('Re: Picnic plan');
  expect(mail?.recipients.toSorted()).toEqual(['ivy@picnic.example', jon]);
});

test('what is chosen while a draft is being opened is what stands', async ({ page }) => {
  await open(page);
  await acquaint('hal@open.example', 'Hal Open', 'Old news', 'The old secret.');
  await page.reload();
  await openChat(page, 'Hal Open');
  const main = page.getByRole('main');
  await page.route('**/api/drafts/*', async (route) => {
    if (route.request().method() === 'GET') await new Promise((done) => setTimeout(done, 2500));
    await route.continue();
  });
  // Made at once, and then slow to open.
  const made = page.waitForResponse('**/api/replies');
  await line(page).fill('About something else entirely.');
  await made;
  await main.getByRole('button', { name: /^Topic:/ }).click();
  await main.getByRole('radio', { name: /Start a new topic/ }).check();
  await main.getByRole('textbox', { name: 'New subject' }).fill('Newer matter');
  await main.getByRole('textbox', { name: 'New subject' }).press('Enter');
  // Sent at once: it waits for the draft, which has to give way first.
  await main.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await sent('Newer matter')).length, { timeout: 30_000 }).toBe(1);
  const [mail] = await sent('Newer matter');
  expect(mail?.mime_message).not.toMatch(/^(In-Reply-To|References):/im);
});

test('a blocked sender can be let in again, at once and later from Settings', async ({ page }) => {
  await open(page);
  await arrive('Cheap watches', 'Buy now.', 'Pest Seller <pest@block.example>');
  page.on('dialog', (dialog) => void dialog.accept());
  await page.goto('/talk/new');
  const card = page
    .getByRole('main')
    .getByRole('listitem')
    .filter({ hasText: 'pest@block.example' });
  const block = () => card.getByRole('button', { name: 'Block' }).click();
  await block();
  await expect(card).toHaveCount(0);
  const toast = page.getByRole('status').filter({ hasText: 'Blocked Pest Seller.' });
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(card).toHaveCount(1);

  await block();
  await expect(card).toHaveCount(0);
  await page.goto('/settings/blocked');
  const row = page
    .getByRole('main')
    .getByRole('listitem')
    .filter({ hasText: 'pest@block.example' });
  await expect(row).toContainText('Pest Seller');
  await row.getByRole('button', { name: 'Unblock Pest Seller' }).click();
  await expect(row).toHaveCount(0);
  await expect(page.getByRole('main')).toContainText('Nobody is blocked.');
  await page.goto('/talk/new');
  await expect(card).toContainText('Cheap watches');
});
