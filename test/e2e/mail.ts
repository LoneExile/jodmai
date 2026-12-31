/** What the specs that read mail share: signing in, making mail and bringing it in. */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';
import { POKE_HEADER, pokeSignature } from '../../packages/providers/src/cloudflare/wire.ts';
import { virtualAuthenticator } from './passkey.ts';
import { BUCKET, ENV_FILE, ORIGIN, POKE_SECRET, SETUP_CODE } from './settings.ts';

export const root = fileURLToPath(new URL('../..', import.meta.url));

export const jodmai = (...args: string[]) =>
  execFileSync(process.execPath, [join(root, 'packages/server/src/cli.ts'), ...args], {
    env: { ...process.env, ...JSON.parse(readFileSync(ENV_FILE, 'utf8')) },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

export function eml(
  subject: string,
  body: string,
  {
    type = 'text/plain',
    from = 'Ann <ann@example.com>',
    to = 'me@example.org',
    headers = [] as string[],
  } = {},
): string {
  return [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    `Message-ID: <${subject.replaceAll(' ', '.')}@example.com>`,
    'Date: Tue, 01 Dec 2026 09:00:00 +0700',
    ...headers,
    'MIME-Version: 1.0',
    `Content-Type: ${type}; charset=utf-8`,
    '',
    body,
    '',
  ].join('\r\n');
}

/** A mail arriving: left in the bucket as the Worker leaves it, and the app told of it. */
export async function receive(raw: string, from = 'ann@example.com'): Promise<void> {
  const domain = from.split('@')[1];
  const verdict = `Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=${domain}`;
  await fetch(`${BUCKET}/inbound/${Date.now()}-${randomUUID()}.eml`, {
    method: 'PUT',
    headers: { 'x-amz-meta-from': from, 'x-amz-meta-to': 'me@example.org', 'x-amz-meta-v': '1' },
    body: `${verdict}\r\n${raw}`,
  });
  const t = Math.floor(Date.now() / 1000);
  const n = randomUUID();
  const v1 = await pokeSignature(POKE_SECRET, t, n, '');
  const poked = await fetch(`${ORIGIN}/api/poke`, {
    method: 'POST',
    headers: { [POKE_HEADER]: `t=${t},n=${n},v1=${v1}` },
  });
  expect(poked.status).toBe(204);
}

/** A directory holding these files, each under its folder, ready for `jodmai import`. */
export function mailbox(files: Record<string, string>): string {
  const directory = mkdtempSync(join(tmpdir(), 'mail-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), content);
  }
  return directory;
}

/** The first spec claims the server with its passkey; the others get in by a recovery link. */
export async function signIn(
  page: Page,
  keeps: 'Keep mail here' | 'Do not keep it' = 'Keep mail here',
): Promise<void> {
  await virtualAuthenticator(page);
  await page.goto('/');
  const { claimed } = await (await page.request.get('/api/setup/state')).json();
  if (!claimed) {
    await page.getByLabel('Setup code').fill(SETUP_CODE);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByLabel('Your name').fill('Arin Example');
    await page.getByRole('button', { name: 'Create passkey' }).click();
  } else {
    const link = /http\S+/.exec(jodmai('recover'))?.[0] as string;
    await page.goto(link);
    await page.getByRole('button', { name: 'Sign in with this link' }).click();
    await page.getByRole('button', { name: 'Not now' }).click();
  }
  await answerKeeping(page, keeps);
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
}

/** Each browser is asked once whether mail stays in it. */
export async function answerKeeping(
  page: Page,
  keeps: 'Keep mail here' | 'Do not keep it' = 'Keep mail here',
): Promise<void> {
  await page.waitForFunction(
    () => localStorage.getItem('jodmai.keep') !== null || document.querySelector('dialog[open]'),
  );
  const answer = page.getByRole('button', { name: keeps });
  if (await answer.isVisible()) await answer.click();
}

export const rows = (page: Page) =>
  page.getByRole('list', { name: 'Conversations' }).getByRole('button');

/** Opens a conversation by its subject, with its newest page of messages. */
export async function read(page: Page, subject: string) {
  await rows(page).filter({ hasText: subject }).first().click();
  await expect(page.getByRole('heading', { level: 2, name: subject })).toBeVisible();
  await expect(page.getByRole('main').getByText('Loading…')).toHaveCount(0);
}

/** The contrast of two opaque colours as WCAG measures it. */
export function contrast(one: string, other: string): number {
  const light = (colour: string) => {
    const [r = 0, g = 0, b = 0] = (colour.match(/[\d.]+/g) ?? []).slice(0, 3).map((part) => {
      const value = Number(part) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [high, low] = [light(one), light(other)].sort((a, b) => b - a) as [number, number];
  return (high + 0.05) / (low + 0.05);
}
