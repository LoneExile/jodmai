/** Mail set up from the app, from an empty server to the first mail both ways. */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { virtualAuthenticator } from './passkey.ts';
import { GUIDED_ENV_FILE, GUIDED_STAND_IN, SETUP_CODE } from './settings.ts';

const TOKEN = 'one-time-token';
const NOT_NOW = 'Not now, go to my mail';

const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();

/** In by a recovery link, as after a lost passkey, and a new passkey made. */
async function recover(page: Page) {
  const env = JSON.parse(readFileSync(GUIDED_ENV_FILE, 'utf8'));
  const cli = fileURLToPath(new URL('../../packages/server/src/cli.ts', import.meta.url));
  const said = execFileSync(process.execPath, [cli, 'recover'], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  await page.goto(/http\S+/.exec(said)?.[0] as string);
  await press(page, 'Sign in with this link');
  await press(page, 'Create passkey');
}

const stored = (page: Page) =>
  page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));

/** Time passes: the sign-in is now older than a change of where mail goes allows. */
async function ageSignIn() {
  const require = createRequire(new URL('../../packages/server/package.json', import.meta.url));
  const { DATABASE_URL } = JSON.parse(readFileSync(GUIDED_ENV_FILE, 'utf8')) as {
    DATABASE_URL: string;
  };
  const db = new (require('pg').Client)({ connectionString: DATABASE_URL });
  await db.connect();
  await db.query("update sessions set created_at = created_at - interval '11 minutes'");
  await db.end();
}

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
  // The question about keeping mail on this device waits for the mail: it would cover "Not now".
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Somebody who tries the app first is not held: the first run stays on the start address, so a
  // reload there shows the mail, which says where setup goes on.
  const inbox = page.getByRole('heading', { level: 1, name: 'Inbox' });
  const pending = page.getByRole('region', { name: 'Mail setup' });
  const goOn = () => press(page, 'Continue setup');
  await page.reload();
  await press(page, 'Do not keep it');
  await expect(inbox).toBeVisible();
  await expect(pending).toContainText('Mail setup is not finished.');
  await goOn();
  // Every step can be left, on a phone and by keyboard too, and what was typed stays.
  const wide = page.viewportSize() as { width: number; height: number };
  await page.setViewportSize({ width: 390, height: 844 });
  const domain = page.getByLabel('Domain', { exact: true });
  await domain.fill('post.example');
  await domain.press('Shift+Tab');
  await expect(page.getByRole('button', { name: NOT_NOW })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(pending).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await pending.getByRole('button', { name: 'Continue setup' }).press('Enter');
  await expect(domain).toHaveValue('post.example');
  await page.setViewportSize(wide);
  await ageSignIn();
  await page.getByLabel('Domain', { exact: true }).fill('post.example');
  await press(page, 'Continue');

  await expect(page.getByRole('heading', { name: 'Connect Cloudflare' })).toBeVisible();
  await expect(page.getByText('cannot check every right')).toBeVisible();
  // An old sign-in is renewed before there is anywhere to paste the token.
  await expect(page.getByRole('button', { name: 'Use your passkey' })).toBeVisible();
  await expect(page.getByLabel('API token')).toHaveCount(0);
  await press(page, 'Use your passkey');
  await page.getByLabel('API token').fill(TOKEN);
  // And one that runs out afterwards is renewed where he is: what he pasted is still there.
  await ageSignIn();
  await press(page, 'Show what it will do');
  await press(page, 'Use your passkey');
  await expect(page.getByLabel('API token')).toHaveValue(TOKEN);
  await press(page, NOT_NOW);
  await goOn();
  await expect(page.getByLabel('API token')).toHaveValue(TOKEN);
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

  expect(await stored(page)).not.toContain(TOKEN);

  await press(page, 'Undo setup');
  await press(page, 'Show what undo removes');
  const undo = page.getByRole('region', { name: 'Undo setup' });
  await expect(undo.getByRole('region', { name: 'Stays' })).toContainText('Email Routing');
  await undo.getByRole('button', { name: 'Close' }).click();

  // What is made at Cloudflare already is listed wherever setup is said to be unfinished.
  await press(page, NOT_NOW);
  await press(page, 'Settings');
  await expect(pending).toContainText('R2 bucket jodmai-mail');
  await expect(pending).toContainText('Routing rule on post.example');
  await goOn();
  await expect(page.getByText('made part of this already: R2 bucket')).toBeVisible();
  await press(page, 'Show what it will do');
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
  for (const secret of ['send-only-token', 'access-key', 'secret-key']) {
    expect(await stored(page)).not.toContain(secret);
  }
  // A reload of setup goes on from here; the start address shows the mail even so.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Checking your domain' })).toBeVisible();
  await page.goto('/');
  await expect(inbox).toBeVisible();
  await goOn();
  await expect(page.getByRole('heading', { name: 'Checking your domain' })).toBeVisible();
  await press(page, 'Continue');
  await press(page, 'Back to your mail');
  await goOn();
  await expect(page.getByRole('heading', { name: 'Test it both ways' })).toBeVisible();
  // Finished on another device, this one cannot tell: once mail arrives the note can be put away.
  await press(page, 'Back to your mail');
  await pending.getByRole('button', { name: 'Hide' }).click();
  await expect(pending).toHaveCount(0);
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(pending).toHaveCount(0);
  await press(page, 'Settings');
  await press(page, 'Mail setup');
  await press(page, 'Continue');

  // On the free plan Cloudflare refuses an address nobody has verified: the step says what to do.
  const answers = (outcome: string) =>
    fetch(`${GUIDED_STAND_IN}/outcome`, { method: 'PUT', body: outcome });
  await answers('unverified');
  await press(page, 'Send a test mail');
  const how = page.getByText('sends only to addresses you have verified');
  await expect(how).toBeVisible({ timeout: 45_000 });
  await expect(how.getByRole('link', { name: 'open your mail' })).toHaveAttribute('href', '/inbox');
  await answers('accept');
  await press(page, 'Send test again');
  await expect(page.getByText(/A test mail left at/)).toBeVisible({ timeout: 45_000 });
  await expect(how).toHaveCount(0);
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

  // Setup can be found again, to look at it or undo it, and left again; nothing is left to say.
  await page.goto('/settings');
  await page.waitForLoadState('networkidle');
  await expect(pending).toHaveCount(0);
  await press(page, 'Mail setup');
  await expect(page.getByRole('heading', { name: 'Checking your domain' })).toBeVisible();
  await press(page, 'Back');
  await expect(page.getByRole('button', { name: 'Undo setup' })).toBeVisible();
  await press(page, 'Back to your mail');
  await expect(page.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
});

test('single sign-on lets in the linked account alone, and cannot move the mail', async ({
  page,
  browser,
}) => {
  await virtualAuthenticator(page);
  // The server's owner from the test before; this browser has no passkey of his, so it
  // gets one the way a lost passkey is replaced.
  await recover(page);
  await press(page, 'Do not keep it');
  await page.goto('/settings/devices');
  // The link signed him in, and a recovery sign-in links nothing: his passkey is asked for.
  await press(page, 'Link an account');
  await press(page, 'Use your passkey');
  await expect(page.getByRole('status').filter({ hasText: 'linked' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Single sign-on' })).toContainText('arin');

  // A device that came by single sign-on does not sign the passkey device out by itself, and
  // says first what goes with a device.
  const elsewhere = await browser.newContext({ baseURL: new URL(page.url()).origin });
  const other = await elsewhere.newPage();
  await other.goto('/');
  await press(other, 'Sign in with single sign-on');
  await press(other, 'Do not keep it');
  await other.goto('/settings/devices');
  let asked = '';
  other.once('dialog', (dialog) => {
    asked = dialog.message();
    void dialog.accept();
  });
  await press(other, 'Sign out all other devices');
  await expect(other.getByRole('region', { name: 'Confirm it is you' })).toBeVisible();
  expect(asked).toContain('has not reached this server');
  expect((await page.request.get('/api/me')).status()).toBe(200);
  await other.screenshot({ path: test.info().outputPath('asks-for-passkey.png') });
  await elsewhere.close();

  // Its own, not the one beside the other device.
  const settings = page.getByRole('navigation', { name: 'Settings' });
  await settings.getByRole('button', { name: 'Sign out', exact: true }).click();
  await press(page, 'Sign in with single sign-on');
  await expect(page.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
  // Signed in this moment, and still not enough to change where mail goes.
  await page.goto('/setup');
  await press(page, 'Back');
  await expect(page.getByRole('button', { name: 'Use your passkey' })).toBeVisible();
  await expect(page.getByLabel('API token')).toHaveCount(0);

  await page.goto('/settings/devices');
  await settings.getByRole('button', { name: 'Sign out', exact: true }).click();
  const { OIDC_ISSUER } = JSON.parse(readFileSync(GUIDED_ENV_FILE, 'utf8'));
  const stranger = { sub: 'somebody-else', email: 'me@example.org' };
  await fetch(`${OIDC_ISSUER}/person`, { method: 'PUT', body: JSON.stringify(stranger) });
  await press(page, 'Sign in with single sign-on');
  await expect(page.getByRole('alert')).toContainText('That account is not linked');
  await press(page, 'Close');
  await expect(page.getByRole('button', { name: 'Use a passkey' })).toBeVisible();
});
