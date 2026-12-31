import { expect, test } from '@playwright/test';
import { answerKeeping } from './mail.ts';
import { virtualAuthenticator } from './passkey.ts';
import { ORIGIN, SETUP_CODE } from './settings.ts';

test('claims a new server with a passkey, signs out and back in', async ({ page }) => {
  const problems: string[] = [];
  page.on('console', (message) => {
    // Refused attempts are expected to log their status.
    if (message.type() === 'error' && !/status of 40[13]/.test(message.text())) {
      problems.push(message.text());
    }
  });
  page.on('request', (request) => {
    if (!request.url().startsWith(ORIGIN)) problems.push(`request to ${request.url()}`);
  });
  await virtualAuthenticator(page);
  await page.goto('/');

  // This server was given its code: the page sends nobody to a log that does not hold it.
  await expect(page.getByText('grep SETUP_CODE .env')).toBeVisible();
  await expect(page.getByText('server log')).toHaveCount(0);
  await page.getByLabel('Setup code').fill('WRONG-CODE');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert')).toBeVisible();

  await page.getByLabel('Setup code').fill(SETUP_CODE.toLowerCase());
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Your name').fill('Arin Example');
  await page.getByRole('button', { name: 'Create passkey' }).click();
  await answerKeeping(page);
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
  expect((await (await page.request.get('/api/me')).json()).name).toBe('Arin Example');

  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  expect((await page.request.get('/api/me')).status()).toBe(401);

  // The notices of what is shipped are one click away, without signing in.
  await expect(page.getByRole('link', { name: 'Licences' })).toHaveAttribute(
    'href',
    '/third-party.txt',
  );
  const notices = await (await page.request.get('/third-party.txt')).text();
  expect(notices).toContain('Copyright 2026 LoneExile');
  expect(notices).toContain('SIL OPEN FONT LICENSE');
  expect(notices).toMatch(/dompurify \S+ \(/);

  await page.getByRole('button', { name: 'Use a passkey' }).click();
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();

  // Said at the click what a device that is offline keeps.
  page.once('dialog', (asked) => {
    expect(asked.message()).toContain('has not reached this server is deleted');
    void asked.accept();
  });
  await page.getByRole('button', { name: 'Sign out all other devices' }).click();
  await expect(page.getByRole('heading', { name: 'Devices' })).toBeVisible();
  expect((await page.request.get('/api/me')).status()).toBe(200);
  expect(problems).toEqual([]);
});
