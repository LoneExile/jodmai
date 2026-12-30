/// <reference lib="dom" />
/**
 * On a dark screen a mail with no colour of its own is dark like the app, and one that sets
 * any colour is exactly what it is on a light screen: half-changed colours cannot be read.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { eml, jodmai, mailbox, read, root, signIn } from './mail.ts';

const html = (subject: string, body: string) => eml(subject, body, { type: 'text/html' });

/** A link, a table with its own lines and a ruled box: nothing here names a colour. */
const PLAIN =
  '<h1>Notes</h1><p>See <a href="https://shop.example/x">the list</a>.</p><table border="1"><tr><td style="border:1px solid; background:none">a cell</td></tr></table><blockquote>quoted words</blockquote><pre>set as typed</pre>';

const COLOURED: Record<string, string> = {
  'colour attribute style.': '<p style="color:#333">grey words</p><p>others</p>',
  'colour in a sheet.': '<style>p{background:#eee}</style><p>words</p>',
  'colour on a table.': '<table bgcolor="#ffffff"><tr><td>words</td></tr></table>',
  'colour of a font.': '<p><font color="red">red words</font> and others</p>',
  'colour as a gradient.':
    '<div style="background-image:linear-gradient(#fff,#eee)"><p>words</p></div>',
  // These two put back black words, or paint a box, without naming any colour.
  'colour put back by all.': '<div style="all:initial">words</div>',
  'colour as a border picture.':
    '<p style="border-style:solid;border-image:linear-gradient(#eceef3,#eceef3) fill 1">words</p>',
  'colour by blending.': '<p style="mix-blend-mode:multiply">words</p>',
  // Its own dark rules would put light words on the app's white.
  'colour with dark rules.':
    '<style>p{color:#222}@media (prefers-color-scheme: dark){p{color:#fff}}</style><p>words</p>',
};

/** The colour of each run of words in the frames and of what is behind it. */
const painted = (themedOnly: boolean) => {
  const found: { words: string; colour: string; behind: string }[] = [];
  for (const frame of document.querySelectorAll('iframe')) {
    if (themedOnly && !frame.srcdoc.includes('color-scheme: dark;')) continue;
    const mail = frame.contentDocument;
    // Between two documents, while it loads the other scheme.
    if (!mail?.body) continue;
    const view = mail.defaultView as Window;
    const behind = (element: Element | null): string => {
      if (!element) return 'rgba(0, 0, 0, 0)';
      const { backgroundColor, backgroundImage } = view.getComputedStyle(element);
      if (backgroundImage !== 'none') return backgroundImage;
      return backgroundColor === 'rgba(0, 0, 0, 0)'
        ? behind(element.parentElement)
        : backgroundColor;
    };
    const walker = mail.createTreeWalker(mail.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const element = node.parentElement as Element;
      const words = node.textContent?.trim().slice(0, 20);
      if (!words || element.getClientRects().length === 0) continue;
      found.push({ words, colour: view.getComputedStyle(element).color, behind: behind(element) });
    }
  }
  return found;
};

/** The contrast of two opaque colours as WCAG measures it. */
function contrast(one: string, other: string): number {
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

async function opened(page: Page, subject: string) {
  await page.goto('/inbox');
  await read(page, subject);
  await expect(page.locator('iframe').contentFrame().locator('body')).toBeVisible();
  await page.waitForFunction(() =>
    Object.keys(localStorage).every((key) => !key.startsWith('jodmai.opening.')),
  );
  return page.evaluate(painted, false);
}

const WHITE = 'rgb(255, 255, 255)';

test.use({ colorScheme: 'dark' });

test('a mail with no colour of its own follows a dark screen, one with any stays on white', async ({
  page,
}) => {
  // Every test mail is opened in both themes: twenty seconds alone, more on a loaded machine.
  test.setTimeout(60_000);
  await signIn(page);
  jodmai(
    'import',
    mailbox({
      'Inbox/theme-plain.eml': html('no colour of its own.', PLAIN),
      ...Object.fromEntries(
        Object.entries(COLOURED).map(([subject, body], i) => [
          `Inbox/theme-${i}.eml`,
          html(subject, body),
        ]),
      ),
    }),
  );

  for (const run of await opened(page, 'no colour of its own.')) {
    expect(run.behind, run.words).not.toBe(WHITE);
    expect(contrast(run.colour, run.behind), run.words).toBeGreaterThanOrEqual(4.5);
  }
  // The reader may have it on white, and back.
  const button = page.getByRole('button', { name: 'Light background' });
  await button.click();
  await expect.poll(async () => (await page.evaluate(painted, false))[0]?.behind).toBe(WHITE);
  await page.getByRole('button', { name: 'Dark background' }).click();
  await expect.poll(async () => (await page.evaluate(painted, false))[0]?.behind).not.toBe(WHITE);

  for (const subject of Object.keys(COLOURED)) {
    const dark = await opened(page, subject);
    await expect(button).toHaveCount(0);
    await page.emulateMedia({ colorScheme: 'light' });
    expect(await opened(page, subject), subject).toEqual(dark);
    await page.emulateMedia({ colorScheme: 'dark' });
    for (const run of dark) {
      expect(run.behind, subject).not.toBe('rgb(29, 32, 39)');
      expect(contrast(run.colour, WHITE), `${subject} ${run.words}`).toBeGreaterThanOrEqual(3);
    }
  }
});

test('every mail on the server that follows a dark screen is readable on it', async ({ page }) => {
  test.setTimeout(600_000);
  await signIn(page);
  // The corpus, and whatever the specs before this one brought in.
  const directory = mkdtempSync(join(tmpdir(), 'theme-'));
  mkdirSync(join(directory, 'Inbox'));
  const corpus = join(root, 'test/corpus');
  for (const name of readdirSync(corpus)) {
    if (name.endsWith('.eml')) copyFileSync(join(corpus, name), join(directory, 'Inbox', name));
  }
  jodmai('import', directory);
  const ids: string[] = [];
  let cursor = '';
  do {
    const answer = await page.request.get(`/api/threads?folder=inbox&limit=100${cursor}`);
    const { items, next } = (await answer.json()) as {
      items: { id: string }[];
      next: string | null;
    };
    ids.push(...items.map((item) => item.id));
    cursor = next ? `&cursor=${encodeURIComponent(next)}` : '';
  } while (cursor);
  const unreadable: string[] = [];
  let themed = 0;
  for (const id of ids) {
    await page.goto(`/inbox/${id}`);
    await expect(page.getByRole('heading', { level: 2 })).toBeVisible();
    await expect(page.getByRole('main').getByText('Loading…')).toHaveCount(0);
    await page.waitForFunction(() =>
      Object.keys(localStorage).every((key) => !key.startsWith('jodmai.opening.')),
    );
    const runs = await page.evaluate(painted, true);
    if (runs.length > 0) themed++;
    for (const run of runs) {
      const ratio = contrast(run.colour, run.behind);
      if (ratio < 4.5) unreadable.push(`${run.words}: ${ratio.toFixed(1)}`);
    }
  }
  expect(unreadable).toEqual([]);
  expect(themed).toBeGreaterThan(5);
});
