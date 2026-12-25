/** Mail arriving while the page is open, and what the owner does with it. */
import { expect, type Page, test } from '@playwright/test';
import { eml, jodmai, read, receive, rows, signIn } from './mail.ts';

test.describe.configure({ mode: 'serial' });

/** Each spec of this file has mail of its own, among whatever the others left. */
const row = (page: Page, subject: string) => rows(page).filter({ hasText: subject });
const folder = async (page: Page, name: string) => {
  await page.getByRole('navigation', { name: 'Folders' }).getByRole('button', { name }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
};
const action = (page: Page, name: string) =>
  page.getByRole('main').getByRole('button', { name, exact: true });
const done = (page: Page) => page.getByRole('status').filter({ hasText: 'Undo' });

async function open(page: Page) {
  await signIn(page);
  // Refused if a spec before this one added it.
  try {
    jodmai('address', 'add', 'me@example.org');
  } catch {}
  await page.goto('/inbox');
}

test('arriving mail appears on the open page, and reading it marks it read', async ({ page }) => {
  await open(page);
  await expect(row(page, 'Ferry times')).toHaveCount(0);
  await receive(eml('Ferry times', 'The last one leaves at seven.'));
  await expect(row(page, 'Ferry times')).toBeVisible();
  await read(page, 'Ferry times');
  await expect
    .poll(async () => {
      const list = await (await page.request.get('/api/threads?folder=inbox')).json();
      return list.items.find((item: { subject: string }) => item.subject === 'Ferry times')?.unread;
    })
    .toBe(false);
});

test('new mail still shows after the live stream was refused once', async ({ page }) => {
  await open(page);
  // As a proxy answers while the server restarts: the browser gives such a stream up.
  let asked = 0;
  await page.route('**/api/events', (route) =>
    asked++ === 0 ? route.fulfill({ status: 502 }) : route.continue(),
  );
  await page.reload();
  await expect(row(page, 'Ferry times')).toBeVisible();
  await expect.poll(() => asked).toBeGreaterThan(0);
  await receive(eml('Tide table', 'Low water at noon.'));
  await expect(row(page, 'Tide table')).toBeVisible({ timeout: 20_000 });
});

test('archive, undo, star and bin hold after a reload', async ({ page }) => {
  await open(page);
  await receive(eml('Roof repair', 'The man can come on Monday.'));
  await receive(eml('Choir night', 'We start at six.'));
  await read(page, 'Roof repair');
  await action(page, 'Archive').click();
  await expect(row(page, 'Roof repair')).toHaveCount(0);
  await done(page).getByRole('button', { name: 'Undo' }).click();
  await expect(row(page, 'Roof repair')).toBeVisible();

  await read(page, 'Roof repair');
  await action(page, 'Archive').click();
  await expect(row(page, 'Roof repair')).toHaveCount(0);
  await read(page, 'Choir night');
  await action(page, 'More actions').click();
  await page.getByRole('button', { name: 'Star', exact: true }).click();
  await expect(row(page, 'Choir night').getByLabel('Starred')).toBeVisible();
  await page.reload();
  await expect(row(page, 'Roof repair')).toHaveCount(0);
  await folder(page, 'Archive');
  await expect(row(page, 'Roof repair')).toBeVisible();
  await folder(page, 'Starred');
  await expect(row(page, 'Choir night')).toBeVisible();

  await read(page, 'Choir night');
  await action(page, 'Move to bin').click();
  await expect(row(page, 'Choir night')).toHaveCount(0);
  await page.reload();
  await folder(page, 'Bin');
  await read(page, 'Choir night');
  await action(page, 'Restore').click();
  await expect(row(page, 'Choir night')).toHaveCount(0);
  await folder(page, 'Inbox');
  await expect(row(page, 'Choir night')).toBeVisible();
});

test('a label is made, carried and taken off again', async ({ page }) => {
  await open(page);
  await receive(eml('Seed order', 'Twelve packets.'));
  await read(page, 'Seed order');
  await action(page, 'More actions').click();
  await action(page, 'New label').click();
  await page.getByLabel('Name of the new label').fill('Garden');
  await page.keyboard.press('Enter');
  const garden = page.getByRole('checkbox', { name: 'Garden' });
  await expect(garden).toBeChecked();
  await page.reload();
  await read(page, 'Seed order');
  await action(page, 'More actions').click();
  await expect(garden).toBeChecked();
  // It shows what the server holds, so it changes once the server has it.
  await garden.click();
  await expect(garden).not.toBeChecked();
});

test('the keys archive, take it back and move between conversations', async ({ page }) => {
  await open(page);
  await receive(eml('Key cutting', 'Ready on Friday.'));
  await read(page, 'Key cutting');
  await page.keyboard.press('e');
  await expect(row(page, 'Key cutting')).toHaveCount(0);
  await page.keyboard.press('z');
  await expect(row(page, 'Key cutting')).toBeVisible();
  await page.keyboard.press('j');
  await expect(page.getByRole('heading', { level: 2 })).toBeVisible();
  // Typed into a field, a letter is a letter.
  await action(page, 'More actions').click();
  await action(page, 'New label').click();
  await page.getByLabel('Name of the new label').fill('e');
  await expect(page.getByRole('heading', { level: 2 })).toBeVisible();
});

test('on a phone the list and a conversation are screens of their own', async ({ page }) => {
  await open(page);
  await receive(eml('Spare room', `Free from the ${'first '.repeat(60)}of May.`));
  await page.setViewportSize({ width: 390, height: 800 });
  const sideways = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
  await expect(row(page, 'Spare room')).toBeVisible();
  expect(await sideways()).toBeLessThanOrEqual(0);
  await read(page, 'Spare room');
  await expect(row(page, 'Spare room')).toBeHidden();
  await expect(action(page, 'Archive')).toBeVisible();
  expect(await sideways()).toBeLessThanOrEqual(0);
  await action(page, 'Archive').click();
  await expect(row(page, 'Spare room')).toHaveCount(0);
  await done(page).getByRole('button', { name: 'Undo' }).click();
  await expect(row(page, 'Spare room')).toBeVisible();
});
