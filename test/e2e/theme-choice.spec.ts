/// <reference lib="dom" />
/**
 * The theme chosen on this device, System, Light or Dark: there before anything is painted,
 * and followed by the app, by the frame a mail is shown in and by the browser's own bars.
 */
import { type Browser, expect, type Page, test } from '@playwright/test';
import { contrast, eml, jodmai, mailbox, read, signIn } from './mail.ts';
import { ORIGIN } from './settings.ts';

const WHITE = 'rgb(255, 255, 255)';
const DARK = 'rgb(21, 23, 28)';
/** The raised surface of the dark theme, which a mail with no colour of its own lies on. */
const DARK_SHEET = 'rgb(29, 32, 39)';
const APP = { light: WHITE, dark: DARK };
const BAR = { light: '#ffffff', dark: '#15171c' };
const CHOICES = ['System', 'Light', 'Dark'] as const;
const SYSTEMS = ['light', 'dark'] as const;

/** What a choice comes to on a system. */
const effective = (choice: (typeof CHOICES)[number], system: 'light' | 'dark') =>
  choice === 'System' ? system : choice === 'Light' ? 'light' : 'dark';

const behind = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const bars = (page: Page) =>
  page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'),
      (meta) => meta.content,
    ),
  );
const scheme = (page: Page) =>
  page.evaluate(
    () => document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content,
  );

const radio = (page: Page, name: string) =>
  page.getByRole('group', { name: 'Theme' }).getByRole('radio', { name, exact: true });

/** Chooses through the command palette, so that what is open stays open. */
async function command(page: Page, choice: (typeof CHOICES)[number]) {
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Command' }).fill(`theme ${choice}`);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: 'Command' })).toHaveCount(0);
}

test('each choice holds under each system setting', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/appearance');
  await expect(page.getByRole('heading', { level: 1, name: 'Appearance' })).toBeVisible();
  await expect(radio(page, 'System')).toBeChecked();
  for (const system of SYSTEMS) {
    await page.emulateMedia({ colorScheme: system });
    // System last: choosing what is chosen already changes nothing.
    for (const choice of ['Light', 'Dark', 'System'] as const) {
      await radio(page, choice).check();
      const want = effective(choice, system);
      await expect.poll(() => behind(page), `${choice} on ${system}`).toBe(APP[want]);
      // A forced choice gives both bars its colour; System leaves each system's own.
      expect(await bars(page), `${choice} on ${system}`).toEqual(
        choice === 'System' ? [BAR.light, BAR.dark] : [BAR[want], BAR[want]],
      );
      expect(await scheme(page)).toBe(choice === 'System' ? 'light dark' : want);
    }
  }
});

test('each preview is drawn in its own theme, whatever the app is in', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/appearance');
  const drawn = (name: string) =>
    page
      .locator('label')
      .filter({ has: page.getByRole('radio', { name, exact: true }) })
      .locator('[aria-hidden="true"] > span')
      .evaluateAll((panes) => panes.map((pane) => getComputedStyle(pane).backgroundColor));
  for (const choice of ['Light', 'Dark'] as const) {
    await radio(page, choice).check();
    expect(await drawn('Light'), choice).toEqual([WHITE]);
    expect(await drawn('Dark'), choice).toEqual([DARK]);
    expect(await drawn('System'), choice).toEqual([WHITE, DARK]);
  }
});

test('the choice is kept on the device, through a reload and in other tabs', async ({
  page,
  context,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await signIn(page);
  await page.goto('/settings/appearance');
  await radio(page, 'Dark').check();
  await page.reload();
  await expect(radio(page, 'Dark')).toBeChecked();
  expect(await behind(page)).toBe(DARK);

  const other = await context.newPage();
  await other.emulateMedia({ colorScheme: 'light' });
  await other.goto('/settings/appearance');
  await expect(radio(other, 'Dark')).toBeChecked();
  await page.evaluate(() => Object.assign(window, { stayed: true }));
  await radio(other, 'Light').check();
  await expect(radio(page, 'Light')).toBeChecked();
  expect(await behind(page)).toBe(WHITE);
  expect(await page.evaluate(() => 'stayed' in window)).toBe(true);
  await radio(other, 'System').check();
  await expect(radio(page, 'System')).toBeChecked();

  // Signing out says nothing about him, so the device keeps it.
  await radio(page, 'Dark').check();
  await page.getByRole('button', { name: 'Back to mail' }).click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
  expect(await behind(page)).toBe(DARK);
});

/** A page on which the app's own script never runs: what is seen is seen before it. */
async function beforeTheApp(browser: Browser, system: 'light' | 'dark', stored: string) {
  const context = await browser.newContext({
    baseURL: ORIGIN,
    colorScheme: system,
    serviceWorkers: 'block',
  });
  await context.addInitScript((value) => localStorage.setItem('jodmai.theme', value), stored);
  await context.route('**/assets/*.js', (route) =>
    /\/assets\/theme-/.test(route.request().url()) ? route.continue() : route.abort(),
  );
  const page = await context.newPage();
  const complaints: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) complaints.push(message.text());
  });
  return { context, page, complaints };
}

test('no page is painted in the wrong theme before the app has run', async ({ browser }) => {
  for (const [system, choice] of [
    ['light', 'dark'],
    ['dark', 'light'],
  ] as const) {
    const { context, page, complaints } = await beforeTheApp(browser, system, choice);
    for (const path of ['/', '/setup', '/recover', '/settings/appearance']) {
      await page.goto(path);
      await expect(page.locator('#root')).toBeEmpty();
      expect(await behind(page), `${path}: ${choice} on ${system}`).toBe(APP[choice]);
      expect(await bars(page)).toEqual([BAR[choice], BAR[choice]]);
      expect(await scheme(page)).toBe(choice);
    }
    expect(complaints).toEqual([]);
    await context.close();
  }
});

test('the theme holds with no network', async ({ page, context }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await signIn(page);
  await page.goto('/settings/appearance');
  await page.waitForFunction(() => localStorage.getItem('jodmai.savedAt') !== null);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  // The kept start page asks for the theme's script, and that is kept too: an old copy of
  // the one is never served without the other.
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const start = await (await caches.match('/'))?.text();
        const script = /\/assets\/theme-[\w-]+\.js/.exec(start ?? '')?.[0];
        return Boolean(script && (await caches.match(script)));
      }),
    )
    .toBe(true);
  await context.setOffline(true);
  // Chosen with no network, and there again after a reload with none.
  await radio(page, 'Dark').check();
  await page.reload();
  await expect(radio(page, 'Dark')).toBeChecked();
  expect(await behind(page)).toBe(DARK);
  await context.setOffline(false);
});

const long = (first: string) => `${first}${'<p>a line of the letter</p>'.repeat(60)}`;

/** What is seen in the frame: the ink of its first words, and what that ink lies on. */
const inFrame = (page: Page) =>
  page.evaluate(() => {
    const frame = document.querySelector<HTMLIFrameElement>('iframe[title="Message"]');
    const mail = frame?.contentDocument;
    const words = mail?.querySelector('p a') ?? mail?.querySelector('p');
    if (!frame || !words) return null;
    const opaque = (colour: string) => colour !== 'rgba(0, 0, 0, 0)';
    let behind = 'rgba(0, 0, 0, 0)';
    for (let at: Element | null = words; at && !opaque(behind); at = at.parentElement) {
      behind = (at.ownerDocument.defaultView ?? window).getComputedStyle(at).backgroundColor;
    }
    for (let at = frame.parentElement; at && !opaque(behind); at = at.parentElement) {
      behind = getComputedStyle(at).backgroundColor;
    }
    return { behind, ink: (frame.contentWindow as Window).getComputedStyle(words).color };
  });

/** Where the open mail stands on the screen, after scrolling the box that holds it by `by`. */
const place = (page: Page, by = 0) =>
  page.evaluate((down) => {
    const frame = document.querySelector('iframe[title="Message"]') as HTMLIFrameElement;
    let box = frame.parentElement;
    while (box && !(box.scrollHeight > box.clientHeight && box.clientHeight > 0)) {
      box = box.parentElement;
    }
    if (box) box.scrollTop += down;
    return Math.round(frame.getBoundingClientRect().top);
  }, by);

test('an open mail follows the choice, not the system', async ({ page }) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ colorScheme: 'light' });
  await signIn(page);
  jodmai(
    'import',
    mailbox({
      // A link in a box that names itself as the dark: a mail cannot borrow the dark's colours.
      'Inbox/look-plain.eml': eml(
        'A letter with no colour',
        long('<div class="jm-dark"><p><a href="https://shop.example/x">plain words</a></p></div>'),
        { type: 'text/html' },
      ),
      'Inbox/look-own.eml': eml(
        'A letter with its own colour',
        long('<p style="color:#333333">grey words</p>'),
        { type: 'text/html' },
      ),
    }),
  );
  const lighter = page.getByRole('button', { name: 'Light background' });
  for (const [subject, own] of [
    ['A letter with no colour', false],
    ['A letter with its own colour', true],
  ] as const) {
    await page.goto('/inbox');
    await read(page, subject);
    await expect(page.locator('iframe').contentFrame().getByText('words')).toBeVisible();
    // The same document throughout: a choice neither fetches the mail again nor moves it.
    await page.evaluate(() => {
      const frame = document.querySelector<HTMLIFrameElement>('iframe[title="Message"]');
      Object.assign(frame?.contentWindow ?? {}, { stayed: true });
    });
    const start = await place(page);
    // Far enough down that the start of the mail is out of sight.
    const readTo = await place(page, 500);
    expect(readTo).toBeLessThan(start - 400);
    for (const system of SYSTEMS) {
      await page.emulateMedia({ colorScheme: system });
      for (const choice of ['Light', 'Dark', 'System'] as const) {
        await command(page, choice);
        const dark = effective(choice, system) === 'dark';
        const how = `${subject}: ${choice} on ${system}`;
        await expect
          .poll(async () => (await inFrame(page))?.behind, how)
          .toBe(own ? WHITE : dark ? DARK_SHEET : WHITE);
        const seen = await inFrame(page);
        expect(contrast(seen?.ink ?? '', seen?.behind ?? ''), how).toBeGreaterThanOrEqual(4.5);
        await expect(lighter, how).toBeVisible({ visible: dark && !own });
      }
    }
    expect(Math.abs((await place(page)) - readTo)).toBeLessThanOrEqual(1);
    expect(
      await page.evaluate(() => {
        const frame = document.querySelector<HTMLIFrameElement>('iframe[title="Message"]');
        return 'stayed' in (frame?.contentWindow ?? {});
      }),
    ).toBe(true);
  }
});

test('a warning stays apart from a mail in both themes', async ({ page }) => {
  await signIn(page);
  jodmai(
    'import',
    mailbox({
      'Junk/look-trick.eml': eml(
        'A look at a trick',
        '<p><a href="https://evil.example/">Pay</a></p>',
        {
          type: 'text/html',
          // A sender of this spec's own: one that another spec vouches for is not warned of.
          from: 'Look Example <look@evil.example>',
        },
      ),
    }),
  );
  await page.goto('/junk');
  await read(page, 'A look at a trick');
  const warning = page
    .getByRole('main')
    .getByRole('note')
    .filter({ hasText: 'could not be verified' });
  await expect(warning).toBeVisible();
  for (const choice of ['Light', 'Dark'] as const) {
    await command(page, choice);
    const seen = await warning.evaluate((note) => {
      const words = note.querySelector('p') as Element;
      const sheet = document.querySelector('iframe[title="Message"]')?.parentElement as Element;
      return {
        ink: getComputedStyle(words).color,
        behind: getComputedStyle(note).backgroundColor,
        mail: getComputedStyle(sheet).backgroundColor,
        page: getComputedStyle(document.body).backgroundColor,
      };
    });
    expect(contrast(seen.ink, seen.behind), choice).toBeGreaterThanOrEqual(4.5);
    expect(seen.behind, choice).not.toBe(seen.mail);
    expect(seen.behind, choice).not.toBe(seen.page);
  }
});

test('the choice is made by keyboard and by touch, and read in both themes', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await signIn(page);
  await page.goto('/settings/appearance');
  await radio(page, 'System').check();
  await radio(page, 'System').focus();
  await page.keyboard.press('ArrowRight');
  await expect(radio(page, 'Light')).toBeChecked();
  await page.keyboard.press('ArrowRight');
  await expect(radio(page, 'Dark')).toBeChecked();
  await expect(radio(page, 'Dark')).toBeFocused();
  await expect(radio(page, 'Dark')).toHaveCSS('outline-style', 'solid');
  await expect.poll(() => behind(page)).toBe(DARK);

  await page.setViewportSize({ width: 390, height: 844 });
  for (const choice of CHOICES) {
    const chosen = page.getByRole('radio', { name: choice, exact: true });
    const box = await page.locator('label').filter({ has: chosen }).boundingBox();
    expect(box?.width, choice).toBeGreaterThanOrEqual(44);
    expect(box?.height, choice).toBeGreaterThanOrEqual(44);
  }
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);

  for (const choice of ['Light', 'Dark'] as const) {
    await radio(page, choice).check();
    const faint = await page.evaluate(() =>
      Array.from(document.querySelectorAll('main h1, main h2, main label span, main p'))
        .filter((one) => one.childElementCount === 0 && one.textContent?.trim())
        .filter((one) => one.getClientRects().length > 0)
        .map((one) => {
          let behind = 'rgba(0, 0, 0, 0)';
          for (let at: Element | null = one; at && behind === 'rgba(0, 0, 0, 0)'; ) {
            behind = getComputedStyle(at).backgroundColor;
            at = at.parentElement;
          }
          return { words: one.textContent, ink: getComputedStyle(one).color, behind };
        }),
    );
    expect(faint.length).toBeGreaterThan(5);
    for (const one of faint) {
      expect(contrast(one.ink, one.behind), `${choice}: ${one.words}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test('the old address of the page and the command palette lead to it', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/layout');
  await expect(page.getByRole('heading', { level: 1, name: 'Appearance' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Theme' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Layout' })).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Appearance' }),
  ).toHaveAttribute('aria-current', 'page');
  // The palette is the mail's own: its keys do nothing among the settings.
  await page.goto('/inbox');
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Command' }).fill('theme');
  await expect(page.getByRole('option')).toHaveText([
    'Theme: System',
    'Theme: Light',
    'Theme: Dark',
  ]);
});

test('blocked storage gives System and no error', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: ORIGIN, colorScheme: 'dark' });
  await context.addInitScript(() => {
    for (const name of ['localStorage', 'sessionStorage']) {
      Object.defineProperty(window, name, {
        configurable: true,
        get() {
          throw new DOMException('blocked', 'SecurityError');
        },
      });
    }
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
  expect(await behind(page)).toBe(DARK);
  expect(await bars(page)).toEqual([BAR.light, BAR.dark]);
  expect(errors).toEqual([]);
  await context.close();
});

test('a choice that cannot be kept holds for the page it was made on', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript(() => {
    for (const name of ['getItem', 'setItem', 'removeItem'] as const) {
      const real = Storage.prototype[name] as (...args: string[]) => unknown;
      Object.defineProperty(Storage.prototype, name, {
        configurable: true,
        value(this: Storage, ...args: string[]) {
          if (args[0] === 'jodmai.theme') throw new DOMException('blocked', 'SecurityError');
          return real.apply(this, args);
        },
      });
    }
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signIn(page);
  await page.goto('/settings/appearance');
  await radio(page, 'Dark').check();
  await expect.poll(() => behind(page)).toBe(DARK);
  await page.reload();
  await expect(radio(page, 'System')).toBeChecked();
  expect(await behind(page)).toBe(WHITE);
  expect(errors).toEqual([]);
});
