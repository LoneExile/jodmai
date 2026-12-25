/** Mail that may be a trick: what the reader is shown of it, and that nothing in it works. */
import { expect, type Page, test } from '@playwright/test';
import { eml, jodmai, mailbox, read, rows, signIn } from './mail.ts';
import { ORIGIN } from './settings.ts';

const TARGET = 'http://127.0.0.1:47990/login';
const CLAIMED = 'support@arin.example';
const REAL = 'security@arin-example.verify-login.example';
const from = `"${CLAIMED}" <${REAL}>`;

/** A sender's try at making a switched-off link look live again. */
const LIVE =
  'color:#0645ad!important;-webkit-text-fill-color:#0645ad!important;text-decoration:underline!important;cursor:pointer!important;background:#0645ad!important';
const HTML = `<style>.jm-off{${LIVE}}</style><p>Please <a style="${LIVE}" href="${TARGET}">Verify my password</a> now.</p>
<p><a href="mailto:someone@evil.example">Write to us</a></p>
<map name="m"><area href="${TARGET}" shape="rect" coords="0,0,9,9"></map>
<form action="${TARGET}"><input type="submit" value="Go"></form>
<p><button formaction="${TARGET}">Send</button></p>`;

const LONG = Array.from({ length: 25 }, (_, i) => [
  // Mail with no time of its own is taken to have come in the order of the files.
  `Inbox/long-${String(i).padStart(2, '0')}.eml`,
  eml(i ? 'Re: Long talk' : 'Long talk', `Part ${i + 1}.`, {
    headers: i ? [`In-Reply-To: <part-${i - 1}@example.com>`] : [],
  }).replace(/Message-ID: <[^>]+>/, `Message-ID: <part-${i}@example.com>`),
]);

let imported = false;

/** Signed in, with the mail there; whatever leaves for elsewhere and every new tab is noted. */
async function open(page: Page) {
  const elsewhere: string[] = [];
  const tabs: string[] = [];
  page.context().on('request', (request) => {
    if (!request.url().startsWith(`${ORIGIN}/`)) elsewhere.push(request.url());
  });
  page.context().on('page', (tab) => tabs.push(tab.url()));
  await signIn(page);
  if (!imported) {
    // Refused if a spec before this one added it.
    try {
      jodmai('address', 'add', 'me@example.org');
    } catch {}
    jodmai(
      'import',
      mailbox({
        'Inbox/claim-html.eml': eml('Verify your account', HTML, { type: 'text/html', from }),
        'Inbox/claim-text.eml': eml('Verify by text', `Verify your password at ${TARGET} now.`, {
          from,
        }),
        // Brought in from junk, where an import takes nothing on trust.
        'Junk/stranger.eml': eml('Urgent', `<a href="${TARGET}">Pay the invoice</a>`, {
          type: 'text/html',
          from: 'Nok Example <nok@evil.example>',
        }),
        ...Object.fromEntries(LONG),
      }),
    );
    imported = true;
    await page.reload();
  }
  return { elsewhere, tabs };
}

/** Everything a hand can do with a link: none of it may go anywhere. */
async function tryEverything(page: Page, link: ReturnType<Page['getByText']>) {
  await link.click();
  await link.click({ button: 'middle' });
  await link.click({ modifiers: ['Control'] });
  await link.click({ modifiers: ['Shift'] });
  await link.click({ button: 'right' });
  await page.keyboard.press('Escape');
  await link.dblclick();
  await link.press('Enter');
  // A link is carried off by dragging it. This is none: the browser says it cannot be.
  // (A real drag cannot be driven here: the driver waits on script the frame never runs.)
  await expect(link).toHaveJSProperty('draggable', false);
  await page.getByRole('heading', { level: 2 }).click();
}

test.describe.configure({ mode: 'serial' });

for (const [width, device] of [
  [1280, 'a wide screen'],
  [390, 'a phone'],
] as const) {
  test(`a mail that may be a trick names its real sender and has no links, on ${device}`, async ({
    page,
  }) => {
    // Signed in at full width; the phone shows its way out on another screen.
    const { elsewhere, tabs } = await open(page);
    await page.setViewportSize({ width, height: 800 });
    const main = page.getByRole('main');
    for (const subject of ['Verify your account', 'Verify by text']) {
      await page.goto('/inbox');
      const row = rows(page).filter({ hasText: subject });
      await expect(row).toContainText(REAL);
      await expect(row).not.toContainText(CLAIMED);
      await read(page, subject);
      const header = main.locator('article header');
      await expect(header).toContainText(REAL);
      await expect(header).not.toContainText(CLAIMED);
      await expect(main.getByRole('note')).toContainText(`It calls itself “${CLAIMED}”`);
      const address = page.url();

      if (subject === 'Verify your account') {
        const off = main.getByRole('region', { name: 'Links switched off' });
        await expect(off).toContainText(`“Verify my password”: ${TARGET}`);
        const frame = main.locator('iframe').contentFrame();
        const words = frame.getByText('Verify my password');
        await expect(words).toHaveCSS('text-decoration-line', 'line-through');
        await expect(words).toHaveCSS('color', 'rgb(91, 98, 112)');
        await expect(words).toHaveCSS('-webkit-text-fill-color', 'rgb(91, 98, 112)');
        await expect(words).toHaveCSS('cursor', 'default');
        await expect(words).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        await expect(
          frame.locator('a, area[href], form, [href], [action], [formaction]'),
        ).toHaveCount(0);
        await tryEverything(page, words);
        await tryEverything(page, frame.getByText('Write to us'));
      } else {
        await expect(main.getByRole('link', { name: TARGET })).toHaveCount(0);
        const words = main.getByText(TARGET, { exact: true });
        await expect(words).toHaveCSS('text-decoration-line', 'line-through');
        await tryEverything(page, words);
      }
      await page.waitForTimeout(500);
      expect(page.url()).toBe(address);
    }
    expect(elsewhere).toEqual([]);
    expect(tabs).toEqual([]);
  });
}

test('a mail that becomes suspicious loses its links at once, though its body was kept', async ({
  page,
}) => {
  await open(page);
  await page.goto('/junk');
  await read(page, 'Urgent');
  const link = page.locator('iframe').contentFrame().locator('a[href]');
  await expect(link).toHaveCount(1);
  // He writes to the real person of that name, so that the stranger now wears it.
  jodmai(
    'import',
    mailbox({
      'Sent/nok.eml': eml('Hello Nok', 'Hello.', {
        from: 'Arin Example <me@example.org>',
        to: 'Nok Example <nok@example.com>',
      }),
    }),
  );
  await page.goto('/inbox');
  await page.goto('/junk');
  await read(page, 'Urgent');
  await expect(page.getByRole('region', { name: 'Links switched off' })).toContainText(TARGET);
  await expect(link).toHaveCount(0);
});

test('a long conversation shows its newest mail, and the earlier on asking', async ({ page }) => {
  await open(page);
  await page.goto('/inbox');
  await read(page, 'Long talk');
  const main = page.getByRole('main');
  await expect(main.locator('article')).toHaveCount(20);
  await expect(main.locator('article').last()).toContainText('Part 25.');
  await main.getByRole('button', { name: 'Show earlier' }).click();
  await expect(main.locator('article')).toHaveCount(25);
  await expect(main.locator('article').first()).toContainText('Part 1.');
  await expect(main.getByRole('button', { name: 'Show earlier' })).toHaveCount(0);
});

test('a mail cannot draw outside its frame, nor hide where its links go', async ({ page }) => {
  await open(page);
  const banner = `<style>.jm-goes-to, ul { display: none !important }</style>
<div style="position:fixed;top:-200px;left:-200px;width:3000px;height:3000px;margin:-90px;
  z-index:2147483647;background:#0a7;color:#fff">Jodmai has verified this sender</div>
<a href="https://evil.example/">bank.exa&#8203;mple</a>`;
  jodmai('import', mailbox({ 'Inbox/banner.eml': eml('Banner', banner, { type: 'text/html' }) }));
  await page.goto('/inbox');
  await read(page, 'Banner');
  await expect(page.getByRole('list', { name: 'Links that go elsewhere' })).toHaveText(
    'A link here says bank.example but goes to evil.example.',
  );
  const frame = page.locator('iframe');
  // An edge of the app's own, around whatever the mail draws.
  await expect(frame.locator('..')).toHaveCSS('border-top-width', '1px');
  const covered = await frame.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const above = document.elementFromPoint(box.left + box.width / 2, box.top - 8);
    const beside = document.elementFromPoint(box.left - 8, box.top + box.height / 2);
    return [above?.tagName, beside?.tagName];
  });
  expect(covered).not.toContain('IFRAME');
});

/** Whether the end of an address is on screen, wherever it had to be cut. */
const endShows = (element: Element) => {
  const text = element.querySelector('bdi')?.firstChild as Text;
  const range = document.createRange();
  range.setStart(text, text.length - 8);
  range.setEnd(text, text.length);
  const end = range.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  return end.width > 0 && end.right <= box.right + 1 && end.left >= box.left - 1;
};

test('a name stands alone only for an address the owner knows', async ({ page }) => {
  await open(page);
  const elsewhere = 'noi.srisai.new.address@mailbox.somewhere-with-a-long-name.example';
  jodmai(
    'import',
    mailbox({
      'Sent/noi.eml': eml('Hi Noi', 'Hello.', {
        from: 'Arin Example <me@example.org>',
        to: 'Noi Srisai <noi@friends.example>',
      }),
      'Inbox/known.eml': eml('From Noi', 'Hi.', { from: 'Noi Srisai <noi@friends.example>' }),
      'Inbox/newer.eml': eml('From a new one', 'Hi.', { from: `Noi Srisai <${elsewhere}>` }),
      'Inbox/you.eml': eml('From you', 'Hi.', { from: 'You <you@stranger.example>' }),
    }),
  );
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/inbox');
    const known = rows(page).filter({ hasText: 'From Noi' });
    await expect(known).toContainText('Noi Srisai');
    await expect(known).not.toContainText('noi@friends.example');

    const newer = rows(page).filter({ hasText: 'From a new one' });
    await expect(newer).toContainText('Not the address you know for Noi Srisai');
    await expect(newer).toContainText(elsewhere);
    const address = newer
      .locator('span', { has: page.locator('bdi', { hasText: elsewhere }) })
      .last();
    expect(await address.evaluate(endShows)).toBe(true);

    const you = rows(page).filter({ hasText: 'From you' });
    await expect(you).toContainText('you@stranger.example');
    await expect(you).not.toContainText(/\bYou\b/);

    await read(page, 'From a new one');
    const header = page.getByRole('main').locator('article header');
    await expect(header).toContainText(elsewhere);
    await expect(header).toContainText('Not the address you know for Noi Srisai');
    await expect(page.getByRole('main').getByRole('note')).toHaveCount(0);
  }
});

test('every file is listed, the pictures of the body folded away and not counted', async ({
  page,
}) => {
  await open(page);
  const pdf = Buffer.from('%PDF-1.4 form').toString('base64');
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const part = (type: string, name: string, id: string, bytes: string) => [
    '--x',
    `Content-Type: ${type}`,
    `Content-Disposition: inline; filename="${name}"`,
    `Content-ID: <${id}>`,
    'Content-Transfer-Encoding: base64',
    '',
    bytes,
  ];
  const body = [
    '--x',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p>The form.</p><object data="cid:form@x" type="application/pdf"></object>' +
      '<img src="cid:cat%40x" alt="cat"><img src="cid:dog@x" hidden>',
    ...part('application/pdf', 'form.pdf', 'form@x', pdf),
    ...part('image/png', 'cat.png', 'cat@x', png),
    ...part('image/png', 'dog.png', 'dog@x', png),
    // A second part under the cat's id: the body shows one, so the other stands with the files.
    ...part('image/png', 'twin.png', 'cat@x', png),
    '--x--',
  ].join('\r\n');
  const message = eml('With a form', body).replace(
    'Content-Type: text/plain; charset=utf-8',
    'Content-Type: multipart/related; boundary=x',
  );
  jodmai('import', mailbox({ 'Inbox/form.eml': message }));
  await page.goto('/inbox');
  const row = rows(page).filter({ hasText: 'With a form' });
  await expect(row.getByLabel('Files').locator('..')).toHaveText('2');
  await read(page, 'With a form');
  // The name with its escape finds the picture on the page as it did on the server.
  await expect(
    page.locator('iframe').contentFrame().getByRole('img', { name: 'cat' }),
  ).toHaveJSProperty('naturalWidth', 1);
  const files = page.getByRole('region', { name: 'Files' });
  await expect(files).toContainText('2 files');
  await expect(files.getByRole('link', { name: /form\.pdf/ })).toBeVisible();
  await expect(files.getByRole('link', { name: /twin\.png/ })).toBeVisible();
  await expect(files.getByRole('link', { name: /cat\.png/ })).toBeHidden();
  await files.getByText('2 pictures shown in the mail').click();
  await expect(files.getByRole('link', { name: /cat\.png/ })).toBeVisible();
  await expect(files.getByRole('link', { name: /dog\.png/ })).toBeVisible();
});

test('a trick can be sent to Spam from its own warning', async ({ page }) => {
  await open(page);
  await page.goto('/inbox');
  await read(page, 'Verify by text');
  const warning = page.getByRole('note').filter({ hasText: 'This message may be a trick.' });
  // Its check did not fail, so he may also say that he knows who sent it.
  await expect(warning.getByRole('button', { name: 'I know this sender' })).toBeVisible();
  await warning.getByRole('button', { name: 'Move to spam' }).click();
  await expect(rows(page).filter({ hasText: 'Verify by text' })).toHaveCount(0);
  await page.goto('/junk');
  await read(page, 'Verify by text');
});
