/** Desk and Talk are two views of one mailbox, and changing between them changes nothing else. */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { eml, jodmai, mailbox, read, receive, root, rows, signIn } from './mail.ts';
import { ENV_FILE, ORIGIN } from './settings.ts';

test.describe.configure({ mode: 'serial' });

const NOI = 'Noi Parity <noi@parity.example>';
const from = (subject: string, body: string) =>
  receive(eml(subject, body, { from: NOI }), 'noi@parity.example');
const choose = async (page: Page, layout: 'desk' | 'talk') => {
  const made = await page.request.patch('/api/settings', {
    data: { layout },
    headers: { origin: ORIGIN },
  });
  expect(made.status()).toBe(204);
};

/** An import says what it could not read by failing; the rest of it is in all the same. */
function bring(path: string): string {
  try {
    return jodmai('import', path);
  } catch (error) {
    return String((error as { stdout?: string }).stdout);
  }
}

let brought = false;
async function open(page: Page, at = '/inbox') {
  await signIn(page);
  if (!brought) {
    brought = true;
    // Refused if a spec before this one added them.
    for (const address of ['me@example.org', 'arin@arin.example']) {
      try {
        jodmai('address', 'add', address);
      } catch {}
    }
    const hello = eml('Hello Noi', 'Hi.', { from: 'me@example.org', to: NOI });
    for (const path of [
      mailbox({ 'Sent/noi.eml': hello }),
      join(root, 'test/corpus/demo'),
      join(root, 'test/corpus'),
    ]) {
      expect(bring(path)).toMatch(/[1-9]\d* found/);
    }
    await from('Alpha', 'The first of the two.');
    await from('Beta', 'The second of the two.');
  }
  await page.goto(at);
}

test.afterEach(async ({ page }) => {
  await choose(page, 'desk');
});

const toLayout = async (page: Page, layout: 'desk' | 'talk') => {
  await page.keyboard.press('g');
  await page.keyboard.press('l');
  await expect(page).toHaveURL(layout === 'talk' ? /\/talk\// : /^(?!.*\/talk).*$/);
};
const inChat = (page: Page) =>
  page.getByRole('main').getByRole('heading', { level: 2, name: 'Noi Parity' });
const row = (page: Page, text: string) => rows(page).filter({ hasText: text });
const folder = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Folders' }).getByRole('button', { name });
/** Chosen with the button: keys pressed in a field are words. */
const pick = async (page: Page, button: string, layout: 'Desk' | 'Talk') => {
  await page.getByRole('button', { name: button, exact: true }).click();
  await page.getByRole('group', { name: 'Layout' }).getByRole('button', { name: layout }).click();
  // What is pressed next should be the other layout's own.
  await expect(page).toHaveURL(layout === 'Talk' ? /\/talk\// : /^(?!.*\/talk).*$/);
};

/** Every message each layout can bring on screen, asked of the server as its pages ask. */
async function reachable(page: Page) {
  const get = async <T>(path: string) => {
    const answer = await page.request.get(`/api${path}`);
    expect(answer.status(), path).toBe(200);
    return (await answer.json()) as T;
  };
  type Page_<T> = { items: T[]; next: string | null };
  const listed = async <T>(path: string) => {
    const all: T[] = [];
    let cursor = '';
    do {
      const page = await get<Page_<T>>(`${path}${cursor}`);
      all.push(...page.items);
      cursor = page.next ? `&cursor=${encodeURIComponent(page.next)}` : '';
    } while (cursor);
    return all;
  };
  const read = async (path: string, into: Set<string>) => {
    let before = '';
    do {
      const view = await get<{ messages: { id: string }[]; earlier: string | null }>(
        `${path}${before}`,
      );
      for (const message of view.messages) into.add(message.id);
      const join_ = path.includes('?') ? '&' : '?';
      before = view.earlier ? `${join_}before=${encodeURIComponent(view.earlier)}` : '';
    } while (before);
  };
  const folderInto = async (name: string, into: Set<string>) => {
    for (const thread of await listed<{ id: string }>(`/threads?folder=${name}`)) {
      await read(`/threads/${thread.id}?folder=${name}`, into);
    }
  };
  const desk = new Set<string>();
  for (const name of ['inbox', 'starred', 'sent', 'archive', 'updates', 'junk', 'trash']) {
    await folderInto(name, desk);
  }
  const talk = new Set<string>();
  for (const lane of ['people', 'updates', 'new']) {
    for (const chat of await listed<{ id: string }>(`/chats?lane=${lane}`)) {
      await read(`/chats/${chat.id}/messages`, talk);
    }
  }
  for (const name of ['sent', 'archive', 'junk', 'trash']) await folderInto(name, talk);
  return { desk, talk };
}

test('every message of one layout is in the other', async ({ page }) => {
  await open(page);
  await expect(row(page, 'Beta')).toBeVisible();
  const { desk, talk } = await reachable(page);
  expect(desk.size).toBeGreaterThan(40);
  expect([...desk].filter((id) => !talk.has(id))).toEqual([]);
  expect([...talk].filter((id) => !desk.has(id))).toEqual([]);
});

test('what is read, starred or archived in one shows so in the other', async ({ page }) => {
  await open(page);
  await read(page, 'Alpha');
  await page.keyboard.press('s');
  await expect(row(page, 'Alpha').getByLabel('Starred')).toBeVisible();

  // The conversation opens at the thread that was open, and reading it reads all of it.
  await toLayout(page, 'talk');
  await expect(inChat(page)).toBeVisible();
  await expect(page.getByRole('main').getByText('The first of the two.')).toBeInViewport();
  await expect(row(page, 'Noi Parity').getByRole('img', { name: 'Unread' })).toHaveCount(0);

  await page.keyboard.press('s');
  await toLayout(page, 'desk');
  // And back at the newest thread of the conversation.
  await expect(page.getByRole('heading', { level: 2, name: 'Beta' })).toBeVisible();
  await expect(row(page, 'Alpha').getByLabel('Starred')).toHaveCount(0);

  await toLayout(page, 'talk');
  await expect(inChat(page)).toBeVisible();
  await page.keyboard.press('e');
  await expect(row(page, 'Noi Parity')).toHaveCount(0);
  await toLayout(page, 'desk');
  await expect(row(page, 'Alpha')).toHaveCount(0);
  await folder(page, 'Archive').click();
  await expect(row(page, 'Alpha')).toBeVisible();
  await expect(row(page, 'Beta')).toBeVisible();
});

/** The specs that come after count their own drafts. */
async function discardDrafts(page: Page) {
  const listed = (await (await page.request.get('/api/drafts')).json()) as { id: string }[];
  for (const { id } of listed) {
    const { version } = (await (await page.request.get(`/api/drafts/${id}`)).json()) as {
      version: number;
    };
    const gone = await page.request.delete(`/api/drafts/${id}`, {
      headers: { origin: ORIGIN, 'if-match': `"${version}"` },
    });
    expect(gone.status()).toBe(204);
  }
}

test('what is being written goes with him', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Write' }).first().click();
  const composer = page.getByRole('dialog');
  await composer.getByLabel('To', { exact: true }).fill('noi@parity.example');
  await composer.getByLabel('To', { exact: true }).press('Enter');
  await composer.getByLabel('Subject').fill('Carried over');
  await composer.getByRole('textbox', { name: 'Message' }).fill('Half written');

  await pick(page, 'Layout: Desk', 'Talk');
  await expect(page).toHaveURL(/\/talk\//);
  await expect(composer.getByLabel('Subject')).toHaveValue('Carried over');
  await expect(composer.getByRole('textbox', { name: 'Message' })).toHaveText('Half written');
  await pick(page, 'Layout', 'Desk');
  await expect(composer.getByRole('textbox', { name: 'Message' })).toHaveText('Half written');
  await composer.getByRole('button', { name: 'Close', exact: true }).click();

  // What is typed in a line of Talk is a draft of Desk.
  await from('Gamma', 'Are you there?');
  await read(page, 'Gamma');
  await toLayout(page, 'talk');
  await page.getByRole('main').getByRole('textbox', { name: 'Message' }).fill('From the line');
  await pick(page, 'Layout', 'Desk');
  await expect(page).not.toHaveURL(/\/talk/);
  await folder(page, 'Drafts').click();
  const drafts = page.getByRole('list', { name: 'Drafts' });
  await expect(drafts).toContainText('From the line');
  await expect(drafts).toContainText('Carried over');
  await discardDrafts(page);
});

/** A digest of every table but the one the choice is in. */
async function dump(): Promise<Record<string, string>> {
  const pg = createRequire(join(root, 'packages/server/package.json'))('pg');
  const { DATABASE_URL } = JSON.parse(readFileSync(ENV_FILE, 'utf8')) as { DATABASE_URL: string };
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  try {
    const tables = await db.query(
      `select table_name from information_schema.tables where table_schema = 'public'
        and table_type = 'BASE TABLE' and table_name <> 'settings' order by table_name`,
    );
    const all: Record<string, string> = {};
    for (const { table_name: table } of tables.rows as { table_name: string }[]) {
      const { rows } = await db.query(
        `select md5(coalesce(string_agg(t::text, ',' order by t::text), '')) as sum from "${table}" t`,
      );
      all[table] = (rows[0] as { sum: string }).sum;
    }
    return all;
  } finally {
    await db.end();
  }
}

test('G then L changes the layout without a reload and stores only the choice', async ({
  page,
}) => {
  await open(page);
  await read(page, 'Gamma');
  await toLayout(page, 'talk');
  await expect(inChat(page)).toBeVisible();
  await expect(row(page, 'Noi Parity').getByRole('img', { name: 'Unread' })).toHaveCount(0);
  await toLayout(page, 'desk');
  await expect(page.getByRole('heading', { level: 2 })).toBeVisible();
  await page.evaluate(() => Object.assign(window, { stayed: true }));

  const before = await dump();
  for (let time = 0; time < 10; time++) {
    await toLayout(page, time % 2 ? 'desk' : 'talk');
    await expect(page.getByRole('main').getByRole('heading', { level: 2 })).toBeVisible();
  }
  expect(await dump()).toEqual(before);
  expect(await page.evaluate(() => 'stayed' in window)).toBe(true);
});

test('the choice is made in the settings and is the account’s', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  await page.getByRole('radio', { name: 'Talk' }).check();
  await expect(page.getByRole('radio', { name: 'Talk' })).toBeChecked();
  await page.getByRole('button', { name: 'Back to mail' }).click();
  await expect(page).toHaveURL(/\/talk\//);
  // Another visit, and an address of the other layout, both open in the chosen one.
  await page.goto('/');
  await expect(page).toHaveURL(/\/talk\/people/);
  await page.goto('/archive');
  await expect(page).toHaveURL(/\/talk\/archive/);
});

/** Threads of the inbox with something unread, as the folders count them. */
const unreadThreads = async (page: Page) =>
  ((await (await page.request.get('/api/folders')).json()) as { inbox: number }).inbox;
const atOld = async (page: Page) => {
  await read(page, 'Way back');
  await toLayout(page, 'talk');
  await expect(page.getByRole('main').getByText('The old one.')).toBeInViewport();
};

test('opening at an older mail reads nothing he has not seen, and asks no more than once', async ({
  page,
}) => {
  await open(page);
  await from('Way back', 'The old one.');
  await read(page, 'Way back');
  // More than a page of the conversation comes after it.
  for (let n = 1; n <= 35; n++) await from(`Later ${n}`, `The number ${n}.`);
  await expect(row(page, 'Later 35')).toBeVisible();
  const unread = await unreadThreads(page);
  await atOld(page);
  await page.waitForTimeout(1_000);
  expect(await unreadThreads(page)).toBe(unread);
  await page.getByRole('main').getByText('The old one.').hover();
  await page.mouse.wheel(0, 100_000);
  await expect.poll(() => unreadThreads(page)).toBeLessThanOrEqual(unread - 35);

  // Older pages that fail to come are not asked for again and again.
  await toLayout(page, 'desk');
  let asked = 0;
  await page.route(
    (url) => url.searchParams.has('before'),
    (route) => {
      asked += 1;
      return route.fulfill({ status: 500, body: '{}' });
    },
  );
  // A new page: the older ones are not already in hand.
  await page.reload();
  await read(page, 'Way back');
  await toLayout(page, 'talk');
  await expect.poll(() => asked).toBeGreaterThan(0);
  await page.waitForTimeout(1_500);
  expect(asked).toBeLessThan(3);
  // Mail that arrives afterwards still shows in the open conversation.
  await from('Later 36', 'And one more.');
  await expect(page.getByRole('main').getByText('And one more.')).toBeVisible();
});

test('words typed before the line knows whom they go to are still a draft', async ({ page }) => {
  await open(page);
  await from('Delta', 'One more.');
  await read(page, 'Delta');
  await page.route(
    (url) => url.pathname === '/api/replies' && url.searchParams.has('mode'),
    async (route) => {
      await new Promise((later) => setTimeout(later, 2_000));
      await route.continue();
    },
  );
  await toLayout(page, 'talk');
  await page.getByRole('main').getByRole('textbox', { name: 'Message' }).fill('Typed early');
  await pick(page, 'Layout', 'Desk');
  await folder(page, 'Drafts').click();
  await expect(page.getByRole('list', { name: 'Drafts' })).toContainText('Typed early');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await discardDrafts(page);
});

test('a line left before its draft was made has it again on return', async ({ page }) => {
  await open(page);
  await from('Echo', 'Still there?');
  await read(page, 'Echo');
  await page.route(
    (url) => url.pathname === '/api/replies',
    async (route) => {
      if (route.request().method() === 'POST') {
        await new Promise((later) => setTimeout(later, 2_000));
      }
      await route.continue();
    },
  );
  await toLayout(page, 'talk');
  const line = page.getByRole('main').getByRole('textbox', { name: 'Message' });
  await expect(page.getByRole('main').getByText('To:')).toBeVisible();
  await line.fill('Left in a hurry');
  await pick(page, 'Layout', 'Desk');
  await folder(page, 'Drafts').click();
  await expect(page.getByRole('list', { name: 'Drafts' })).toContainText('Left in a hurry');
  await toLayout(page, 'talk');
  await page.getByRole('button', { name: 'People' }).first().click();
  await row(page, 'Noi Parity').first().click();
  await expect(line).toHaveValue('Left in a hurry');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await discardDrafts(page);
});

for (const layout of ['desk', 'talk'] as const) {
  test(`the keys, the help and the commands work in ${layout}, and none while typing`, async ({
    page,
  }) => {
    await open(page);
    await choose(page, layout);
    await page.goto(layout === 'desk' ? '/inbox' : '/talk/people');
    await expect(page.getByRole('searchbox')).toBeVisible();
    // Enter opens the first of a list: there is none to open until the list has come.
    await expect(rows(page).first()).toBeVisible();
    // Typed in the search field, they are words.
    await page.getByRole('searchbox').click();
    await page.keyboard.type('?c');
    await page.keyboard.press('Control+k');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('searchbox').fill('');
    await page.getByRole('searchbox').blur();

    await page.keyboard.press('?');
    const help = page.getByRole('dialog', { name: 'Keyboard' });
    await expect(help.getByText('Reply to all')).toBeVisible();
    // Behind it, nothing moves.
    await page.keyboard.press('c');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(layout === 'desk' ? /\/inbox\/.+/ : /\/talk\/people\/.+/);

    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Control+k');
    const commands = page.getByRole('dialog', { name: 'Commands' });
    await commands.getByRole('combobox').fill('go arch');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(layout === 'desk' ? /\/archive/ : /\/talk\/archive/);
  });
}

/** Every key the help lists. Escape is left out: each surface closes at it. */
const MAIL_KEYS = [
  'j',
  'k',
  'Enter',
  'e',
  '#',
  's',
  'u',
  'z',
  'c',
  'r',
  'a',
  'f',
  '/',
  '?',
  'Control+k',
  'Control+Enter',
  'g i',
  'g l',
];

/** What the mail behind is, as the server has it: what is in each folder, read and starred. */
const mailBehind = (page: Page) =>
  Promise.all(
    ['inbox', 'starred', 'archive', 'junk', 'trash'].map(async (name) => {
      const { items } = (await (await page.request.get(`/api/threads?folder=${name}`)).json()) as {
        items: { id: string; unread: boolean; starred: boolean }[];
      };
      return items.map(({ id, unread, starred }) => ({ id, unread, starred }));
    }),
  );

const letGo = (page: Page) =>
  page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
const inSurface = (page: Page) =>
  page.evaluate(() => !!document.activeElement?.closest('[data-composer]'));
const openSurfaces = (page: Page) =>
  page.evaluate(
    () =>
      document.querySelectorAll('[role="dialog"], dialog[open], [role="menu"], :popover-open')
        .length,
  );

/**
 * Loses the focus in each of the ways, then presses every key: nothing behind may change, and
 * what is open stays as it is.
 */
async function pressEverything(page: Page, losses: Record<string, () => Promise<unknown>>) {
  const where = page.url();
  const mail = await mailBehind(page);
  const surfaces = await openSurfaces(page);
  for (const [how, lose] of Object.entries(losses)) {
    for (const keys of MAIL_KEYS) {
      await lose();
      for (const key of keys.split(' ')) await page.keyboard.press(key);
      expect(page.url(), `${keys} after ${how}`).toBe(where);
      expect(await openSurfaces(page), `${keys} after ${how}`).toBe(surfaces);
    }
    expect(await mailBehind(page), how).toEqual(mail);
  }
}

const FILE = { name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('A note.') };

test('while a mail is written, no key reaches the mail, wherever the focus went', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page);
  await from('Put by', 'To be put away.');
  await from('Left alone', 'To stay.');
  await read(page, 'Put by');
  // Something for `z` to take back.
  await page.keyboard.press('e');
  await expect(row(page, 'Put by')).toHaveCount(0);
  await read(page, 'Left alone');
  await page.keyboard.press('c');
  const composer = page.getByRole('dialog');
  await composer.getByRole('textbox', { name: 'Message' }).fill('Half a thought.');
  await expect(composer.getByRole('status')).toHaveText(/Draft saved/);

  await pressEverything(page, {
    'the focus is let go': () => letGo(page),
    'a press on the window itself': () => composer.getByRole('heading').click(),
    'a press outside it': () => page.locator('body').click({ position: { x: 5, y: 5 } }),
    'a file is taken off': async () => {
      await composer.getByLabel('Files to attach').setInputFiles(FILE);
      await composer.getByRole('button', { name: `Remove ${FILE.name}` }).click();
      await expect(composer.getByRole('button', { name: `Remove ${FILE.name}` })).toHaveCount(0);
      // Nor is whoever uses a keyboard or a screen reader left nowhere.
      await expect.poll(() => inSurface(page)).toBe(true);
    },
  });
  await expect(composer.getByRole('textbox', { name: 'Message' })).toContainText('Half a thought.');
  await discardDrafts(page);
});

test('a line in Talk that holds words keeps the keys off', async ({ page }) => {
  test.setTimeout(120_000);
  await open(page);
  await choose(page, 'talk');
  await page.goto('/talk/people');
  await row(page, 'Noi Parity').first().click();
  const main = page.getByRole('main');
  const line = main.getByRole('textbox', { name: 'Message' });
  await line.fill('Half a thought.');
  await expect(main.getByText('Draft saved')).toBeVisible();

  // The button that takes a file off goes with it, and the line has the focus again.
  await main.locator('input[type="file"]').first().setInputFiles(FILE);
  await main.getByRole('button', { name: `Remove ${FILE.name}` }).click();
  await expect(main.getByRole('button', { name: `Remove ${FILE.name}` })).toHaveCount(0);
  await expect.poll(() => inSurface(page)).toBe(true);

  await pressEverything(page, {
    'the focus is let go': () => letGo(page),
    'a press on what is around the line': () =>
      page.locator('[data-composer]').click({ position: { x: 3, y: 3 } }),
    'a press outside it': () => page.locator('body').click({ position: { x: 5, y: 5 } }),
  });
  await expect(line).toHaveValue('Half a thought.');
  await line.fill('');
  await discardDrafts(page);
});

test('an open menu or window keeps the keys off', async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  const surfaces: [string, 'desk' | 'talk', () => Promise<unknown>][] = [
    ['More actions', 'desk', () => page.getByRole('button', { name: 'More actions' }).click()],
    [
      'Layout',
      'desk',
      () =>
        page
          .getByRole('button', { name: /^Layout/ })
          .first()
          .click(),
    ],
    ['Help', 'desk', () => page.keyboard.press('?')],
    ['Commands', 'desk', () => page.keyboard.press('Control+k')],
    ['More', 'talk', () => page.getByRole('main').getByRole('button', { name: 'More' }).click()],
    [
      'Message actions',
      'talk',
      () => page.getByRole('button', { name: 'Message actions' }).first().click(),
    ],
  ];
  for (const [name, layout, show] of surfaces) {
    await choose(page, layout);
    await page.goto(layout === 'desk' ? '/inbox' : '/talk/people');
    if (layout === 'desk') await read(page, 'Left alone');
    else await row(page, 'Noi Parity').first().click();
    await expect(page.getByRole('main').getByText('Loading…')).toHaveCount(0);
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    expect(await openSurfaces(page), name).toBe(0);
    await show();
    await expect.poll(() => openSurfaces(page), { message: name }).toBeGreaterThan(0);
    await pressEverything(page, { [`${name}, the focus let go`]: () => letGo(page) });
    await page.keyboard.press('Escape');
    await expect.poll(() => openSurfaces(page), { message: `${name}, closed` }).toBe(0);
  }
});
