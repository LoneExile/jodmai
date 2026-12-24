/**
 * A mail that asks too much of the browser is read as its words, never as an empty page, and
 * one that takes the tab down cannot keep the app from opening again.
 */
import { expect, type Page, test } from '@playwright/test';
import { eml, jodmai, mailbox, read, rows, signIn } from './mail.ts';

const LAST = 'the last words of the letter';

/** Both versions, the plain one only standing in for the HTML. */
const stubbed = (subject: string, html: string) =>
  eml(
    subject,
    [
      '--a',
      'Content-Type: text/plain',
      '',
      'View this message in your browser.',
      '--a',
      'Content-Type: text/html',
      '',
      html,
      '--a--',
    ].join('\r\n'),
    { type: 'multipart/alternative; boundary="a"' },
  );

const LETTER = `<p>${'A whole sentence of the letter. '.repeat(40)}</p><p>${LAST}</p>`;

const OVER = {
  // More elements than a page is given, which the server sees.
  'over budget: elements.': `${'<b></b>'.repeat(31_000)}${LETTER}`,
  // More style than a page is given, which only the page sees: a short letter, whose words
  // are those of the HTML and not of the plain part standing in for it.
  'over budget: styles.': `<style>${'p{color:red}\n'.repeat(20_000)}</style><p>${LAST}</p>`,
  // Rules and functions nested so deep that the browser would crash reading them.
  'over budget: nesting.': `<style>${'a{'.repeat(60_000)}</style>${LETTER}`,
  'over budget: functions.': `<div style="width:calc${'('.repeat(60_000)}">x</div>${LETTER}`,
};

test('a mail over a budget is shown as its words, with a note and the original', async ({
  page,
}) => {
  await signIn(page);
  jodmai(
    'import',
    mailbox(
      Object.fromEntries(
        Object.entries(OVER).map(([subject, html], i) => [
          `Inbox/over-${i}.eml`,
          stubbed(subject, html),
        ]),
      ),
    ),
  );
  await page.goto('/inbox');
  for (const subject of Object.keys(OVER)) {
    await read(page, subject);
    const main = page.getByRole('main');
    // Its own style sheet may be all a browser needs to set this one aside.
    const shown = main.getByText('This message is too complex').or(page.locator('iframe'));
    await expect(shown).toBeVisible();
    if (await page.locator('iframe').isVisible()) {
      await expect(page.locator('iframe').contentFrame().getByText(LAST)).toBeVisible();
    } else {
      await expect(main.getByText(LAST)).toBeVisible();
      await expect(
        main.getByText('This message is too complex').getByRole('link', { name: 'Download' }),
      ).toBeVisible();
    }
  }
});

const marks = (page: Page) =>
  page.evaluate(
    () => Object.keys(localStorage).filter((key) => key.startsWith('jodmai.opening.')).length,
  );

test('a mail that took the tab down is read as its words, and the app opens again', async ({
  context,
  page,
}) => {
  await signIn(page);
  const picture = [
    '--r',
    'Content-Type: text/html; charset=utf-8',
    '',
    `<p>${LAST}</p><img src="cid:dot@example.com" width="10" height="10">`,
    '--r',
    'Content-Type: image/gif',
    'Content-ID: <dot@example.com>',
    'Content-Transfer-Encoding: base64',
    '',
    'R0lGODlhAQABAIAAAP///////yH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==',
    '--r--',
  ].join('\r\n');
  jodmai(
    'import',
    mailbox({
      'Inbox/crash.eml': eml('takes the tab down.', picture, {
        type: 'multipart/related; boundary="r"',
      }),
    }),
  );
  // The picture never arrives, so the mail is still being laid out when the tab dies.
  await page.route('**/api/attachments/**', () => {});
  await page.goto('/inbox');
  await rows(page).filter({ hasText: 'takes the tab down.' }).first().click();
  await expect(page.locator('iframe')).toBeAttached();
  expect(await marks(page)).toBe(1);
  const address = page.url();
  const crashed = page.waitForEvent('crash');
  const devtools = await context.newCDPSession(page);
  void devtools.send('Page.crash').catch(() => {});
  await crashed;
  await page.close();

  const next = await context.newPage();
  await next.goto(address);
  const main = next.getByRole('main');
  await expect(main.getByText('did not open cleanly')).toBeVisible();
  await expect(main.getByText(LAST)).toBeVisible();
  await expect(
    main.getByText('did not open cleanly').getByRole('link', { name: 'Download the original' }),
  ).toBeVisible();
  await expect(next.locator('iframe')).toHaveCount(0);
  // Asked for, it is built again, and a mail that then opens well leaves no mark.
  await main.getByRole('button', { name: 'Show it as sent' }).click();
  await expect(next.locator('iframe').contentFrame().getByText(LAST)).toBeVisible();
  await expect.poll(() => marks(next)).toBe(0);
});
