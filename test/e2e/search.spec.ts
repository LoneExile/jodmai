/** Search in both layouts: words inside Thai, what is opened, the filters, Spam said as such. */
import { expect, type Page, test } from '@playwright/test';
import { eml, jodmai, mailbox, read, receive, signIn } from './mail.ts';
import { ORIGIN } from './settings.ts';

test.describe.configure({ mode: 'serial' });

const results = (page: Page) => page.getByRole('list', { name: 'Search results' });
const field = (page: Page) => page.getByRole('searchbox');

const sent = (subject: string, body: string, from = 'Ann <ann@example.com>') =>
  receive(eml(subject, body, { from }), /<(.+)>/.exec(from)?.[1]);

// The specs that come after read in Desk. A test here may end before the switch back to it is
// saved, or fail in Talk.
test.afterEach(async ({ page }) => {
  await page.request.patch('/api/settings', {
    data: { layout: 'desk' },
    headers: { origin: ORIGIN },
  });
});

/** The draft on the screen, so that the specs that count drafts find none of these. */
async function discard(page: Page) {
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Discard draft' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

/** Arrived once, however often a test is run again. */
let brought = false;

async function open(page: Page) {
  await signIn(page);
  if (!brought) {
    brought = true;
    await sent('Seek one', 'ลองดูต้นมะม่วงหลังบ้านสิ zebrafinch');
    await sent(
      'Seek two',
      `${'Nothing here. '.repeat(60)}At the end: zebrafinch.`,
      'Zeb <zeb@seek.example>',
    );
    for (let i = 0; i < 2; i++) await sent('Seek two', `later ${i}`, 'Zeb <zeb@seek.example>');
    await sent('Seek junk', 'zebrafinch prize', 'Pest <pest@seek.example>');
  }
  await page.goto('/inbox');
  await expect(results(page).or(page.getByRole('list', { name: 'Conversations' }))).toBeVisible();
}

test('words are found inside Thai, the mail is opened at them, and Esc leaves', async ({
  page,
}) => {
  await open(page);
  await page.keyboard.press('/');
  await expect(field(page)).toBeFocused();
  await field(page).fill('มะม่วง zebra');
  await expect(results(page).getByRole('button')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: '1 conversation' })).toBeVisible();
  await results(page).getByRole('button').click();
  await expect(page.getByRole('heading', { level: 2, name: 'Seek one' })).toBeVisible();

  await field(page).fill('seek zebrafinch');
  const two = results(page).getByRole('button').filter({ hasText: 'Seek two' });
  await expect(two).toContainText('At the end: zebrafinch');
  await two.click();
  const main = page.getByRole('main');
  await expect(main.getByText('At the end: zebrafinch')).toBeInViewport();

  // Back to the list, and the search stays through a reload.
  await page.reload();
  await expect(field(page)).toHaveValue('seek zebrafinch');
  await expect(results(page).getByRole('button')).toHaveCount(3);
  await field(page).press('Escape');
  await expect(page.getByRole('list', { name: 'Conversations' })).toBeVisible();
});

test('mail in Spam is left out, said to be there, and marked when shown', async ({ page }) => {
  await open(page);
  await page.getByRole('list', { name: 'Conversations' }).getByText('Seek junk').click();
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('button', { name: 'Report spam' }).click();
  await field(page).fill('zebrafinch');
  await expect(results(page).getByRole('button')).toHaveCount(2);
  await expect(results(page)).not.toContainText('Seek junk');
  await expect(page.getByText('1 mail in Spam or Bin matches too.')).toBeVisible();
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  const junk = results(page).getByRole('button').filter({ hasText: 'Seek junk' });
  await expect(junk).toContainText('Spam');
  await expect(page.getByText('Spam and Bin are included.')).toBeVisible();
  await junk.click();
  await expect(page).toHaveURL(/\/junk\//);
  await expect(page.getByRole('main').getByText('zebrafinch prize')).toBeVisible();
});

test('the filters write themselves into the field', async ({ page }) => {
  await open(page);
  await field(page).fill('zebrafinch');
  await page.getByRole('button', { name: 'From', exact: true }).click();
  await expect(field(page)).toHaveValue('zebrafinch from:');
  await field(page).pressSequentially('zeb@');
  await expect(results(page).getByRole('button')).toHaveCount(1);
  await page.getByRole('button', { name: 'Has files' }).click();
  await expect(page.getByText('No mail matches. Try fewer words.')).toBeVisible();
  await page.getByRole('button', { name: 'Everything' }).click();
  await expect(field(page)).toHaveValue('zebrafinch');
  await page.getByRole('button', { name: 'Date', exact: true }).click();
  await page.getByLabel('From day').fill('2027-01-01');
  await expect(field(page)).toHaveValue('zebrafinch after:2027-01-01');
});

test('Talk finds the person and opens the conversation at the mail', async ({ page }) => {
  await open(page);
  await field(page).fill('zeb@seek');
  await page.keyboard.press('Tab');
  await page.locator('body').click({ position: { x: 700, y: 5 } });
  await page.keyboard.press('g');
  await page.keyboard.press('l');
  // The same search, as Talk lists it.
  await expect(field(page)).toHaveValue('zeb@seek');
  await page.getByRole('list', { name: 'People found' }).getByRole('button').click();
  // Somebody he has never written to is under New.
  await expect(page).toHaveURL(/\/talk\/new\//);
  await field(page).fill('end: zebrafinch');
  await results(page).getByRole('button').first().click();
  // So long a mail is a letter here, of which the conversation shows the beginning.
  await expect(
    page.getByRole('main').getByRole('article', { name: /^Letter from Zeb/ }),
  ).toBeInViewport();
  await page.keyboard.press('g');
  await page.keyboard.press('l');
});

test('a list is left on his yes, and by a mail where the list asks for one', async ({ page }) => {
  await open(page);
  await receive(
    eml('Weekly seeds', 'Plant now.', {
      from: 'Seeds <news@seeds.example>',
      headers: [
        'List-Id: <seeds.example>',
        'List-Unsubscribe: <mailto:leave@seeds.example?subject=leave%20seeds>',
      ],
    }),
    'news@seeds.example',
  );
  await page.goto('/updates');
  await read(page, 'Weekly seeds');
  const button = page.getByRole('main').getByRole('button', { name: 'Unsubscribe' });
  page.once('dialog', (dialog) => void dialog.dismiss());
  await button.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  page.once('dialog', (dialog) => void dialog.accept());
  await button.click();
  const draft = page.getByRole('dialog');
  await expect(draft.getByLabel('Subject')).toHaveValue('leave seeds');
  await expect(draft).toContainText('leave@seeds.example');
  await discard(page);
});

test('an address being typed is offered from those he has written to', async ({ page }) => {
  await open(page);
  jodmai(
    'import',
    mailbox({
      'Sent/theo.eml': eml('Hello Theo', 'Hi.', {
        from: 'Arin Example <me@example.org>',
        to: 'Theo Marr <theo@marr.example>',
      }),
    }),
  );
  await page.getByRole('button', { name: 'Write' }).first().click();
  const composer = page.getByRole('dialog');
  const to = composer.getByRole('combobox', { name: 'To' });
  await to.fill('marr');
  const offered = composer.getByRole('listbox', { name: 'People' }).getByRole('option');
  await expect(offered).toHaveText(/Theo Marr.*theo@marr\.example/);
  // Escape puts the list away and leaves the window.
  await to.press('Escape');
  await expect(offered).toHaveCount(0);
  await expect(composer).toBeVisible();
  await to.fill('mar');
  await expect(offered).toHaveCount(1);
  // A list that still answers what stood there a moment ago gives Enter nothing.
  await page.route('**/api/people/suggest**', async (route) => {
    await new Promise((done) => setTimeout(done, 1_500));
    await route.continue();
  });
  await to.fill('marx');
  await to.press('Enter');
  await expect(to).toHaveValue('marx');
  await expect(composer.getByRole('button', { name: 'Remove theo@marr.example' })).toHaveCount(0);
  await expect(offered).toHaveCount(0);
  await page.unroute('**/api/people/suggest**');
  await to.fill('mar');
  await expect(offered).toHaveCount(1);
  await to.press('Enter');
  await expect(composer.getByRole('button', { name: 'Remove theo@marr.example' })).toBeVisible();
  await expect(to).toHaveValue('');
  await discard(page);
});

test('a signature is written for each address, and follows the From line', async ({ page }) => {
  await open(page);
  await page.goto('/settings/addresses');
  const addresses = page.getByRole('list', { name: 'Your addresses' });
  await expect(addresses.getByRole('listitem').first()).toBeVisible();
  await page.getByRole('button', { name: 'Add address' }).click();
  await page.getByLabel('Address', { exact: true }).fill('shop@example.org');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(addresses).toContainText('shop@example.org');
  await page.getByRole('button', { name: 'Edit shop@example.org' }).click();
  await page.getByLabel('Name').fill('The Shop');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(addresses.getByRole('listitem').filter({ hasText: 'shop@' })).toContainText(
    'The Shop · can send',
  );

  await page.getByRole('button', { name: 'Signature', exact: true }).click();
  for (const [address, signature] of [
    ['me@example.org', 'Arin'],
    ['shop@example.org', 'The Shop\nOpen daily'],
  ] as const) {
    await page.getByRole('button', { name: address, exact: true }).click();
    await page.getByLabel(`Signature of ${address}`).fill(signature);
    await page.getByRole('button', { name: 'Save signature' }).click();
    await expect(page.getByRole('status')).toHaveText('Saved');
  }

  await page.goto('/inbox');
  await page.getByRole('button', { name: 'Write' }).first().click();
  const composer = page.getByRole('dialog');
  const body = composer.getByRole('textbox', { name: 'Message' });
  const from = composer.getByRole('combobox', { name: 'From' });
  const format = async () => {
    await composer.getByRole('button', { name: 'Formatting' }).click();
    await composer.getByRole('button', { name: 'Use formatting' }).click();
    await expect(composer.getByRole('button', { name: 'Plain text' })).toBeVisible();
  };
  await from.selectOption('me@example.org');
  await expect(body).toHaveValue('\n\n-- \nArin');
  await body.fill('See you.\n\n-- \nArin');
  await from.selectOption('shop@example.org');
  await expect(body).toHaveValue('See you.\n\n-- \nThe Shop\nOpen daily');
  // And in formatted words.
  await format();
  await from.selectOption('me@example.org');
  await expect(body).toContainText('Arin');
  await expect(body).not.toContainText('Open daily');
  await expect(body).toContainText('See you.');
  await discard(page);

  // A quote he answers under is part of his words: a signature that is new goes below both.
  const sign = (signature: string) =>
    page.request.patch(`/api/addresses/${encodeURIComponent('me@example.org')}`, {
      data: { signature },
      headers: { origin: ORIGIN },
    });
  expect((await sign('')).ok()).toBe(true);
  await page.reload();
  await page.getByRole('button', { name: 'Write' }).first().click();
  await from.selectOption('me@example.org');
  await format();
  await body.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('About your offer:');
  await page.keyboard.press('Enter');
  await composer.getByRole('button', { name: 'Quote' }).click();
  await page.keyboard.type('the old price');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('I do not agree.');
  await from.selectOption('shop@example.org');
  await expect(body).toHaveText(/the old price.*I do not agree\..*The Shop/);
  expect((await sign('Arin')).ok()).toBe(true);
  await discard(page);
});

test('pictures from elsewhere wait to be asked for, and come through the server', async ({
  page,
}) => {
  await open(page);
  await receive(
    eml('Picture news', '<p>Look</p><img alt="far" src="https://pictures.seeds.example/a.png">', {
      from: 'Seeds <news@seeds.example>',
      type: 'text/html',
    }),
    'news@seeds.example',
  );
  const asked: string[] = [];
  page.on('request', (request) => asked.push(request.url()));
  await page.goto('/inbox');
  await read(page, 'Picture news');
  const picture = page.frameLocator('iframe').getByRole('img', { name: 'far' });
  await expect(page.getByText('Remote images are blocked')).toBeVisible();
  await expect(picture).not.toHaveAttribute('src');
  await page.getByRole('button', { name: 'Show images' }).click();
  // The name leads nowhere: the server says it cannot have it, and the page asks only the server.
  await expect(picture).toHaveAttribute('src', /^\/api\/image\?u=https/);
  await expect.poll(() => asked.some((url) => url.includes('/api/image?'))).toBe(true);
  expect(asked.filter((url) => new URL(url).hostname !== 'localhost')).toEqual([]);
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('button', { name: 'Remote images' }).click();
  await expect(page.getByRole('switch', { name: 'Block remote images' })).toBeChecked();
});
