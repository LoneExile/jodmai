/**
 * The mail loop: the other side sends, Jodmai fetches, the screen reads and answers, and what
 * went each way is compared with what arrived. The same checks against the stand-in and
 * against the real provider; only the settings differ.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { fingerprint } from '../../../packages/core/src/fingerprint.ts';
import { parseMail } from '../../../packages/core/src/mime.ts';
import { virtualAuthenticator } from '../passkey.ts';
import { type Arrival, arrivals, send } from './peer.ts';
import { ORIGIN, SETUP_CODE, settings } from './settings.ts';

test.describe.configure({ mode: 'serial' });

/** Marks this run's mails, so that an earlier run's are never taken for them. */
const RUN = Date.now().toString(36);
const WAIT = { timeout: settings.waitMs, intervals: [2_000, 5_000] };
const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const HELLO = 'สวัสดีครับ มะม่วงออกดอกแล้ว\nพรุ่งนี้เจอกันที่ร้านเดิม';

let page: Page;
/** The Message-ID the provider gave the first mail, and the one of the app's answer. */
let first = '';
let answered = '';

// The log of a real run shows no address: they are named by their part in the loop, and
// what holds them is compared as true or false.
const ROLES = new Map(
  (['me', 'peer', 'bcc', 'bounce', 'defer'] as const).map((role) => [settings[role], role]),
);
const role = (address: string) => ROLES.get(address.toLowerCase()) ?? 'another';

/** Types what a failed step must not repeat. */
const typeAddress = (field: Locator, value: string) =>
  field.fill(value).catch(() => {
    throw new Error('an address could not be typed into its field');
  });

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const bare = (id: string) => id.replace(/^<|>$/g, '');
const headOf = (raw: Uint8Array) =>
  Buffer.from(raw).toString('latin1').split('\r\n\r\n')[0] as string;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ baseURL: ORIGIN });
  await virtualAuthenticator(page);
  await page.goto('/');
  await page.getByLabel('Setup code').fill(SETUP_CODE);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Your name').fill('Arin Example');
  await page.getByRole('button', { name: 'Create passkey' }).click();
  await page.getByRole('button', { name: 'Do not keep it' }).click();
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
  const added = await page.request.post('/api/addresses', {
    headers: { origin: ORIGIN },
    data: { address: settings.me },
  });
  expect(added.status()).toBe(201);
});
test.afterAll(() => page.close());
// Whatever failed: a send of the app's own that the filter stopped is the reason to give.
// biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixtures from the pattern.
test.afterEach(async ({}, info) => {
  if (info.status === info.expectedStatus) return;
  const drafts = (await (await page.request.get('/api/drafts')).json()) as { id: string }[];
  for (const { id } of drafts) {
    const { send: stands } = await (await page.request.get(`/api/drafts/${id}`)).json();
    if (stands?.reason?.includes(ADDRESS_FILTER)) throw new Error(NOT_OURS);
  }
});

const conversations = (subject: string) =>
  page
    .getByRole('list', { name: 'Conversations' })
    .getByRole('button')
    .filter({ hasText: subject });

/** Opens the conversation once the mail has made its way there. */
async function arrived(subject: string, folder = 'inbox') {
  await expect(async () => {
    await page.goto(`/${folder}`);
    await expect(conversations(subject).first()).toBeVisible({ timeout: 2_000 });
  }).toPass(WAIT);
  await conversations(subject).first().click();
  await expect(page.getByRole('heading', { level: 2, name: subject })).toBeVisible();
}

type Listed = { id: string; subject: string };
type Summary = {
  id: string;
  send?: { state: string; recipients: { address: string; state: string }[] };
};

/** The newest message of the conversation under this subject, as the app tells it. */
async function newest(subject: string, folder = 'inbox'): Promise<Summary> {
  const list = await (await page.request.get(`/api/threads?folder=${folder}`)).json();
  const thread = (list.items as Listed[]).find((item) => item.subject.endsWith(subject));
  expect(thread, `a conversation "${subject}" in ${folder}`).toBeDefined();
  const view = await (await page.request.get(`/api/threads/${thread?.id}?folder=${folder}`)).json();
  return (view.messages as Summary[]).at(-1) as Summary;
}

async function stored(id: string, keep?: string): Promise<Uint8Array> {
  const raw = await (await page.request.get(`/api/messages/${id}/raw`)).body();
  if (keep && settings.evidence) {
    mkdirSync(settings.evidence, { recursive: true, mode: 0o700 });
    writeFileSync(join(settings.evidence, `${keep}-${RUN}.eml`), raw, { mode: 0o600 });
  }
  return raw;
}

type File = { id: string; filename: string; size: number };

async function files(id: string): Promise<Map<string, string>> {
  const view = await (await page.request.get(`/api/messages/${id}`)).json();
  const found = new Map<string, string>();
  for (const file of view.attachments as File[]) {
    const bytes = await (await page.request.get(`/api/attachments/${file.id}`)).body();
    found.set(file.filename, sha(bytes));
  }
  return found;
}

/** A sending token may be held to one address at the provider: say so, it is not Jodmai's. */
const ADDRESS_FILTER = '(9109)';
const NOT_OURS =
  'not a fault of Jodmai: Cloudflare turns the sending token down (9109). Compare the public IPv4 address of this machine with the client IP filter of the token.';

const taken = (result: Awaited<ReturnType<typeof send>>['result']) => {
  const why = result.kind === 'accepted' ? '' : result.reason;
  expect(why.includes(ADDRESS_FILTER) ? NOT_OURS : result.kind).toBe('accepted');
  return result.kind === 'accepted' ? result.providerMessageId : '';
};

test('a Thai mail arrives with the verdicts of the receiving server, as it was sent', async () => {
  const subject = `ทดสอบ ${RUN}`;
  first = taken((await send({ subject, text: HELLO, name: 'สมชาย ใจดี' })).result);
  await arrived(subject);
  await expect(page.getByRole('main').getByText('มะม่วงออกดอกแล้ว').first()).toBeVisible();
  const raw = await stored((await newest(subject)).id, 'small');
  const mail = await parseMail(raw, { trustedAuthServId: 'mx.cloudflare.net' });
  // Without these the loop proves nothing of a mail from outside.
  const { spf, dkim, dmarc } = mail.authResults;
  expect({ spf, dkim, dmarc }).toEqual({ spf: 'pass', dkim: 'pass', dmarc: 'pass' });
  expect(mail.from?.name).toBe('สมชาย ใจดี');
  expect(mail.text.replace(/\r\n/g, '\n').trim()).toBe(HELLO);
  expect(bare(mail.messageId ?? '') === bare(first), 'it has the id the provider answered').toBe(
    true,
  );
});

test('files with Thai names and a picture in the text arrive byte for byte', async () => {
  const subject = `ไฟล์แนบ ${RUN}`;
  const report = randomBytes(200_000);
  const picture = Buffer.from(PIXEL, 'base64');
  const sent = await send({
    subject,
    text: 'ดูรูปและรายงาน',
    html: '<p>ดูรูปและรายงาน <img src="cid:map@loop"></p>',
    files: [
      { filename: 'รายงาน ประจำปี.pdf', contentType: 'application/pdf', content: report },
      { filename: 'map.png', contentType: 'image/png', content: picture, contentId: 'map@loop' },
    ],
  });
  taken(sent.result);
  await arrived(subject);
  const found = await files((await newest(subject)).id);
  expect(found.get('รายงาน ประจำปี.pdf')).toBe(sha(report));
  expect([...found.values()]).toContain(sha(picture));
});

test(`a mail of ${settings.bigMegabytes} MB arrives whole`, async () => {
  const subject = `big ${RUN}`;
  const content = randomBytes(settings.bigMegabytes * 1_000_000);
  const sent = await send({
    subject,
    text: 'One large file.',
    files: [{ filename: 'large.bin', contentType: 'application/octet-stream', content }],
  });
  taken(sent.result);
  await arrived(subject);
  const { id } = await newest(subject);
  const raw = await stored(id, 'big');
  expect(raw.length).toBeGreaterThan(sent.bytes.length);
  expect((await files(id)).get('large.bin')).toBe(sha(content));
});

test('a reply from the screen keeps the thread, and the blind copy shows to nobody', async () => {
  const subject = `ทดสอบ ${RUN}`;
  await arrived(subject);
  await page.getByRole('button', { name: 'Reply', exact: true }).first().click();
  const panel = page.getByRole('dialog');
  await panel.getByRole('button', { name: 'Cc', exact: true }).click();
  await typeAddress(panel.getByLabel('Bcc', { exact: true }), settings.bcc);
  await panel.getByRole('textbox', { name: 'Message' }).fill('ได้เลยครับ เจอกัน');
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  let copies: Arrival[] = [];
  await expect(async () => {
    copies = await arrivals(`Re: ${subject}`);
    expect(copies.map((one) => role(one.to)).sort()).toEqual(['bcc', 'peer']);
  }).toPass(WAIT);
  for (const copy of copies) {
    expect(bare(copy.mail.inReplyTo[0] ?? '') === bare(first), 'it answers the first').toBe(true);
    expect(copy.mail.references.map(bare).includes(bare(first)), 'it cites the first').toBe(true);
    expect(/^(resent-)?bcc:/im.test(headOf(copy.raw)), 'no Bcc header').toBe(false);
    expect(copy.mail.text.includes('ได้เลยครับ เจอกัน'), 'the words written').toBe(true);
  }
  const toPeer = copies.find((one) => one.to === settings.peer) as Arrival;
  expect(headOf(toPeer.raw).toLowerCase().includes(settings.bcc), 'the blind one shows').toBe(
    false,
  );
  answered = toPeer.mail.messageId ?? '';
  expect(new Set(copies.map((one) => one.mail.messageId)).size).toBe(1);
});

test('the answer to that reply joins the same conversation', async () => {
  const subject = `ทดสอบ ${RUN}`;
  const sent = await send({
    subject: `Re: ${subject}`,
    text: 'รับทราบ พบกันพรุ่งนี้',
    inReplyTo: bare(answered),
    references: [bare(first), bare(answered)],
  });
  taken(sent.result);
  await expect(async () => {
    await arrived(subject);
    await expect(page.getByRole('main').getByText('รับทราบ พบกันพรุ่งนี้').first()).toBeVisible({
      timeout: 2_000,
    });
  }).toPass(WAIT);
  await page.goto('/inbox');
  await expect(conversations(subject)).toHaveCount(1);
});

for (const length of [1_900, 6_000]) {
  test(`a References line of ${length} bytes comes through as it was written`, async () => {
    const subject = `refs ${length} ${RUN}`;
    const ids: string[] = [];
    while (ids.join(' ').length < length) ids.push(`<${randomUUID()}@loop.invalid>`);
    const sent = await send({ subject, text: 'Long thread.', referencesHeader: ids.join(' ') });
    taken(sent.result);
    await arrived(subject);
    const raw = await stored((await newest(subject)).id);
    const header = /^references:(.*(\r\n[ \t].*)*)/im.exec(headOf(raw))?.[1] ?? '';
    expect(header.replace(/\r\n/g, '').trim().split(/\s+/)).toEqual(ids);
  });
}

test('the provider refuses a wrong key and a sender it is not set up for', async () => {
  const bad = await send({ subject: `refused ${RUN}`, text: 'x' }, 'not-the-token');
  expect(bad.result.kind).toBe('refused');
  const stranger = await send({ subject: `refused ${RUN}`, text: 'x', from: 'me@not.example' });
  expect(stranger.result.kind).toBe('refused');
});

/** Writes a new mail on the screen and sends it. */
async function write(to: string, subject: string, body: string) {
  await page.goto('/inbox');
  await page.getByRole('button', { name: 'Write' }).first().click();
  const panel = page.getByRole('dialog');
  await typeAddress(panel.getByLabel('To', { exact: true }), to);
  await panel.getByLabel('Subject').fill(subject);
  await panel.getByRole('textbox', { name: 'Message' }).fill(body);
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

const states = async (subject: string) =>
  Object.fromEntries(
    ((await newest(subject, 'sent')).send?.recipients ?? []).map((one) => [
      role(one.address),
      one.state,
    ]),
  );

test('a delivery and a bounce are told on the screen', async () => {
  test.skip(!settings.events, 'no delivery events are subscribed');
  const subject = `events ${RUN}`;
  await write(`${settings.peer}, ${settings.bounce}`, subject, 'One of you does not exist.');
  await expect(async () => {
    expect(await states(subject)).toEqual({ peer: 'delivered', bounce: 'bounced' });
  }).toPass(WAIT);
  await arrived(subject, 'sent');
  const told = `Not delivered to ${settings.bounce}`;
  await expect
    .poll(async () => (await page.getByRole('main').innerText()).includes(told))
    .toBe(true);
});

test('a mail the other side puts off reads as not delivered yet', async () => {
  // Seen only where mail is turned away for longer than the news of it takes to arrive.
  test.skip(!settings.events || settings.retryMs < 90_000, 'no delivery events, or too short');
  const subject = `put off ${RUN}`;
  await write(settings.defer, subject, 'Not yet.');
  await expect(async () => {
    expect(await states(subject)).toEqual({ defer: 'deferred' });
  }).toPass(WAIT);
  await arrived(subject, 'sent');
  const told = `Not delivered yet to ${settings.defer}.`;
  await expect
    .poll(async () => (await page.getByRole('main').innerText()).includes(told))
    .toBe(true);
});

test('a mail turned away is tried again, and recognised as the same mail', async () => {
  test.setTimeout(settings.waitMs * 2 + settings.retryMs);
  const subject = `deferred ${RUN}`;
  await write(settings.defer, subject, 'Come back later.');
  let copies: Arrival[] = [];
  await expect(async () => {
    copies = await arrivals(subject);
    expect(copies.some((one) => !one.taken)).toBe(true);
    expect(copies.some((one) => one.taken)).toBe(true);
  }).toPass({ timeout: settings.waitMs + settings.retryMs, intervals: WAIT.intervals });
  const prints = await Promise.all(copies.map((one) => fingerprint(one.mail)));
  expect(new Set(prints).size).toBe(1);
  if (settings.events) {
    await expect(async () => {
      expect(await states(subject)).toEqual({ defer: 'delivered' });
    }).toPass(WAIT);
  }
});
