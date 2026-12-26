/** Mail set up from the app, from an empty server to the first mail both ways. */
import { randomUUID } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { virtualAuthenticator } from './passkey.ts';
import { GUIDED_STAND_IN, SETUP_CODE } from './settings.ts';

const TOKEN = 'one-time-token';

const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();

/** The Worker's part: a mail left in the bucket. */
async function arrives(from: string, raw: string) {
  const domain = from.split('@')[1];
  const verdict = `Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=${domain}`;
  await fetch(`${GUIDED_STAND_IN}/jodmai-mail/inbound/${Date.now()}-${randomUUID()}.eml`, {
    method: 'PUT',
    headers: {
      'x-amz-meta-from': from,
      'x-amz-meta-to': 'arin@post.example',
      'x-amz-meta-v': '1',
    },
    body: `${verdict}\r\n${raw}`,
  });
}

test('shows before it makes, waits for the step by hand, and tests mail both ways', async ({
  page,
}) => {
  // The app looks in the bucket every half minute: no Worker tells it sooner here.
  test.setTimeout(180_000);
  await virtualAuthenticator(page);
  await page.goto('/');
  await page.getByLabel('Setup code').fill(SETUP_CODE);
  await press(page, 'Continue');
  await page.getByLabel('Your name').fill('Arin Example');
  await press(page, 'Create passkey');

  await expect(page.getByRole('heading', { name: 'Which domain is your mail on?' })).toBeVisible();
  // The question about keeping mail on this device comes first on a new one.
  await press(page, 'Do not keep it');
  await page.getByLabel('Domain', { exact: true }).fill('post.example');
  await press(page, 'Continue');

  await expect(page.getByRole('heading', { name: 'Connect Cloudflare' })).toBeVisible();
  await expect(page.getByText('cannot check every right')).toBeVisible();
  await page.getByLabel('API token').fill(TOKEN);
  await press(page, 'Show what it will do');
  // Routing is the owner's to switch on; until then nothing can be made.
  const byHand = page.getByRole('region', { name: 'To do by hand' });
  await expect(byHand).toContainText('Switch Email Routing on for post.example');
  await expect(byHand.getByRole('link')).toHaveAttribute('href', /dash\.cloudflare\.com/);
  await expect(page.getByRole('button', { name: 'Make these' })).toBeDisabled();
  await fetch(`${GUIDED_STAND_IN}/zones/by-hand`, { method: 'POST' });
  await expect(byHand).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByRole('region', { name: 'Will be made' })).toContainText(
    'R2 bucket jodmai-mail',
  );
  await press(page, 'Make these');
  await expect(page.getByRole('region', { name: 'Made already' })).toContainText('Routing rule');

  await press(page, 'Undo setup');
  await press(page, 'Show what undo removes');
  const undo = page.getByRole('region', { name: 'Undo setup' });
  await expect(undo.getByRole('region', { name: 'Stays' })).toContainText('Email Routing');
  await undo.getByRole('button', { name: 'Close' }).click();

  await press(page, 'Continue');
  await expect(page.getByRole('heading', { name: 'Sending' })).toBeVisible();
  await press(page, 'Show what it will do');
  // No DMARC record: what a new one would hit is said, and the tick starts empty.
  const dmarc = page.getByRole('checkbox', { name: /has no DMARC record/ });
  await expect(dmarc).not.toBeChecked();
  await expect(page.getByText('refuse mail from this domain')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Make these' })).toBeDisabled();
  await dmarc.check();
  await press(page, 'Make these');
  await press(page, 'Continue');

  await expect(page.getByRole('heading', { name: 'The keys the app keeps' })).toBeVisible();
  await page.getByLabel('Email sending token').fill('send-only-token');
  await page.getByLabel('Storage access key').fill('access-key');
  await page.getByLabel('Storage secret').fill('secret-key');
  await press(page, 'Continue');

  await expect(page.getByRole('heading', { name: 'Checking your domain' })).toBeVisible();
  await expect(page.getByText('Can read and write')).toBeVisible();
  // Left and come back to: it goes on from here.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Checking your domain' })).toBeVisible();
  await press(page, 'Continue');

  await press(page, 'Send a test mail');
  await expect(page.getByText(/A test mail left at/)).toBeVisible({ timeout: 45_000 });
  const sent = (await (await fetch(`${GUIDED_STAND_IN}/sent`)).json()) as {
    mime_message: string;
  }[];
  await arrives('arin@post.example', sent.at(-1)?.mime_message ?? '');
  await expect(page.getByText(/Received through Cloudflare/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();
  await arrives(
    'friend@other.example',
    `From: friend@other.example\r\nTo: arin@post.example\r\nSubject: Hello\r\nMessage-ID: <${randomUUID()}@other.example>\r\n\r\nHi.\r\n`,
  );
  await expect(page.getByText('One has arrived')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('link', { name: 'API tokens' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await press(page, 'Continue');

  await expect(page.getByRole('radio', { name: 'Desk' })).toBeChecked();
  await press(page, 'Open your mail');
  await expect(page.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
});
