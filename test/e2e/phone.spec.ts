/// <reference lib="dom" />
/** Ordinary mail on a phone: all of it on the screen, none of it off to the side. */
import { expect, type Page, test } from '@playwright/test';
import { eml, jodmai, mailbox, signIn } from './mail.ts';
import { SHAPES } from './phone.ts';

const WIDTH = 360;
/** Words drawn much smaller than sent are not words that read well. */
const SMALLEST = 0.7;

const subject = (name: string) => `phone ${name}.`;

/** The conversation of each subject, through as many pages of the list as it takes. */
async function conversations(page: Page): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  let cursor = '';
  do {
    const answer = await page.request.get(`/api/threads?folder=inbox&limit=100${cursor}`);
    const { items, next } = (await answer.json()) as {
      items: { id: string; subject: string }[];
      next: string | null;
    };
    for (const item of items) found.set(item.subject, item.id);
    cursor = next ? `&cursor=${encodeURIComponent(next)}` : '';
  } while (cursor);
  return found;
}

/** What is wrong with the mail on the screen, in the app's page and in the mail's frame. */
const faults = ([name, smallest]: readonly [string, number]) => {
  const found: string[] = [];
  const frame = document.querySelector('iframe');
  for (const [where, page] of [
    ['app', document],
    ['mail', frame?.contentDocument],
  ] as const) {
    if (!page) continue;
    const root = page.documentElement;
    const beyond = root.scrollWidth - root.clientWidth;
    if (beyond > 1) found.push(`${where} scrolls ${beyond}px sideways`);
    const view = page.defaultView as Window;
    for (const element of page.querySelectorAll('*')) {
      const { overflowX, overflowY } = view.getComputedStyle(element);
      if (/auto|scroll/.test(overflowX) && element.scrollWidth > element.clientWidth + 1) {
        found.push(`${where} <${element.localName}> scrolls sideways`);
      }
      // Cut off, or a line or more run over what follows. (Large letters stick out of their
      // line by a few pixels as sent.)
      const slack = /hidden|clip/.test(overflowY) ? 4 : 20;
      if (
        where === 'mail' &&
        !/auto|scroll/.test(overflowY) &&
        element.clientHeight >= 8 &&
        element.scrollHeight > element.clientHeight + slack
      ) {
        found.push(`${where} <${element.localName}> is too low for its words`);
      }
    }
    // Words past the edge are cut off where nothing scrolls to them. Word by word: a space
    // at the end of a line hangs past it unseen, by as much as the machine's font is wide.
    const walker = page.createTreeWalker(page.body, NodeFilter.SHOW_TEXT);
    const range = page.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const over = Math.max(
        0,
        ...Array.from(node.textContent?.matchAll(/\S+/g) ?? [], (word) => {
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          return Math.round(range.getBoundingClientRect().right - root.clientWidth);
        }),
      );
      if (over > 1) {
        found.push(`${where} words reach ${over}px past the edge`);
        break;
      }
    }
  }
  const mail = frame?.contentDocument;
  if (mail) {
    const root = mail.documentElement;
    if (root.scrollHeight > root.clientHeight + 1) found.push('mail is cut off at the foot');
    const zoom = Number(mail.body.style.zoom) || 1;
    if (zoom < smallest) found.push(`mail is drawn at ${zoom.toFixed(2)}`);
  }
  const shown = mail?.body ?? document.querySelector('main');
  // biome-ignore lint/performance/useDomNodeTextContent: what is on the screen, not what is hidden
  if (!(shown as HTMLElement | null)?.innerText.includes(`end of ${name}`)) {
    found.push('words are missing');
  }
  return found;
};

test('real-looking mail reads on a phone without scrolling sideways', async ({ page }) => {
  test.setTimeout(300_000);
  const names = Object.keys(SHAPES);
  expect(names.length).toBeGreaterThanOrEqual(50);
  await signIn(page);
  jodmai(
    'import',
    mailbox(
      Object.fromEntries(
        names.map((name) => {
          const { type = 'text/html', body } = SHAPES[name] as (typeof SHAPES)[string];
          return [`Inbox/phone-${name}.eml`, eml(subject(name), body, { type })];
        }),
      ),
    ),
  );
  const ids = await conversations(page);
  await page.setViewportSize({ width: WIDTH, height: 780 });
  const wrong: string[] = [];
  for (const name of names) {
    await page.goto(`/inbox/${ids.get(subject(name))}`);
    if (SHAPES[name]?.type) await expect(page.getByRole('main')).toContainText(`end of ${name}`);
    else
      await expect(page.locator('iframe').contentFrame().locator('body')).toContainText('end of');
    // The mark a mail leaves while it is laid out goes once it has been painted.
    await page.waitForFunction(() =>
      Object.keys(localStorage).every((key) => !key.startsWith('jodmai.opening.')),
    );
    const problems = await page.evaluate(faults, [name, SMALLEST] as const);
    wrong.push(...problems.map((problem) => `${name}: ${problem}`));
  }
  expect(wrong).toEqual([]);
});
