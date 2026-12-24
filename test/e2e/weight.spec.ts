/** No mail holds up the tab it is opened in, however it is written. */
import { expect, type Page, test } from '@playwright/test';
import { HEAVY, heavyMail } from './heavy.ts';
import { jodmai, mailbox, rows, signIn } from './mail.ts';

/** The longest the tab may be blocked, in ms; shared build machines are slower. */
const LIMIT = process.env.CI ? 2_500 : 1_000;

/**
 * Opens a conversation and gives the longest the page went without running a 10 ms timer,
 * from the click until it has been quiet for a second.
 */
async function blocked(page: Page, subject: string): Promise<number> {
  await page.goto('/inbox');
  const row = rows(page).filter({ hasText: subject });
  await rows(page).first().waitFor();
  // The button goes as the last page arrives.
  while (!(await row.isVisible())) {
    await page
      .getByRole('button', { name: 'Load more' })
      .click({ timeout: 2_000 })
      .catch(() => {});
  }
  await page.evaluate(() => {
    const ticks = { last: performance.now(), longest: 0, slow: performance.now() };
    Object.assign(window, { ticks });
    setInterval(() => {
      const now = performance.now();
      ticks.longest = Math.max(ticks.longest, now - ticks.last);
      if (now - ticks.last > 50) ticks.slow = now;
      ticks.last = now;
    }, 10);
  });
  await row.click();
  await expect(page.getByRole('heading', { level: 2, name: subject })).toBeVisible();
  await expect(page.getByRole('main').getByText('Loading…')).toHaveCount(0);
  await page.waitForFunction(() => {
    const { ticks } = window as unknown as { ticks: { slow: number } };
    return performance.now() - ticks.slow > 1_000;
  });
  return page.evaluate(() =>
    Math.round((window as unknown as { ticks: { longest: number } }).ticks.longest),
  );
}

test('opening any mail of up to 5 MB keeps the tab answering', async ({ browser }) => {
  test.setTimeout(900_000);
  const names = Object.keys(HEAVY);
  const files = Object.fromEntries(names.map((name) => [`Inbox/${name}.eml`, heavyMail(name)]));
  for (const file of Object.values(files)) {
    expect(Buffer.byteLength(file)).toBeLessThanOrEqual(5 * 1024 * 1024);
  }
  const context = await browser.newContext();
  const first = await context.newPage();
  await signIn(first);
  jodmai('import', mailbox(files));
  await first.close();

  const over: string[] = [];
  for (const name of names) {
    // A page of its own: what one mail did to it says nothing about the next.
    const page = await context.newPage();
    const longest = await blocked(page, `heavy ${name}.`);
    if (longest > LIMIT) over.push(`${name}: ${longest} ms`);
    await page.close();
  }
  await context.close();
  expect(over).toEqual([]);
});
