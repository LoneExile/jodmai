/** Drafts and Send as the page uses them. */
import { randomUUID } from 'node:crypto';
import type { Draft, DraftListed, QueuedSend, ThreadView } from '@jodmai/core/api';
import { parseMail, readParts } from '@jodmai/core/mime';
import { createFakeProvider, type FakeProvider } from '@jodmai/providers/fake';
import { memoryObjectStore } from '@jodmai/providers/object-store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashOf } from '../../src/blobs/index.ts';
import { acceptInbound } from '../../src/ingest/accept.ts';
import { indexDelivery } from '../../src/ingest/index-message.ts';
import { sendMarkers } from '../../src/outbox/markers.ts';
import { sendNext } from '../../src/outbox/sender.ts';
import { type Browser, type Harness, harness, jsonOf } from '../auth/app.ts';

let server: Harness;
let browser: Browser;
let owner: string;
let fake: FakeProvider;
const markers = sendMarkers(memoryObjectStore());
const LIMIT = 200_000;
let keys = 0;

beforeEach(async () => {
  fake = createFakeProvider();
  server = await harness({}, { send: { markers, limits: { bytes: LIMIT, recipients: 50 } } });
  browser = server.browser();
  await browser.claim('Arin Example');
  owner = (await server.db.selectFrom('users').select('id').executeTakeFirstOrThrow()).id;
  await browser.post('/api/addresses', { address: 'arin@example.org' });
  await browser.post('/api/addresses', { address: 'shop@example.org' });
});
afterEach(async () => {
  await server.close();
});

async function deliver(raw: string, to = 'arin@example.org', check: 'pass' | 'fail' = 'pass') {
  const { deliveryId } = await acceptInbound(server.deps, owner, {
    key: `${++keys}.eml`,
    from: 'ann@example.com',
    to,
    receivedAt: new Date(server.clock.now.getTime() - 60_000),
    auth: { spf: check, dkim: check, dmarc: check },
    raw: async () => new TextEncoder().encode(raw),
  });
  return (await indexDelivery(server.deps, deliveryId)).messageId as string;
}

const lunch = () =>
  [
    'From: Ann <ann@example.com>',
    'To: arin@example.org, bo@example.net',
    'Cc: cy@example.net',
    'Subject: Lunch',
    'Message-ID: <lunch-1@example.com>',
    'References: <start@example.com>',
    'Date: Mon, 30 Nov 2026 10:00:00 +0000',
    '',
    'Are you free?',
    '',
  ].join('\r\n');

const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const designed = [
  'From: Ann <ann@example.com>',
  'To: arin@example.org',
  'Subject: Tickets',
  'Message-ID: <tickets@example.com>',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="a"',
  '',
  '--a',
  'Content-Type: multipart/related; boundary="b"',
  '',
  '--b',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<p>Your <b>tickets</b></p><img src="cid:map@x">',
  '--b',
  'Content-Type: image/png',
  'Content-ID: <map@x>',
  'Content-Transfer-Encoding: base64',
  '',
  PIXEL,
  '--b--',
  '--a',
  'Content-Type: application/pdf; name="seat.pdf"',
  'Content-Disposition: attachment; filename="seat.pdf"',
  '',
  'seat 12A',
  '--a--',
  '',
].join('\r\n');

const made = async (response: Response) => {
  expect(response.status).toBe(201);
  return jsonOf<Draft>(response);
};
const reply = (messageId: string, mode = 'all') =>
  browser.post('/api/replies', { messageId, mode, timeZone: 'Asia/Bangkok' }).then(made);
const fresh = (fields: object = {}) =>
  browser
    .post('/api/drafts', { to: [{ address: 'ann@example.com' }], subject: 'Hi', ...fields })
    .then(made);
const get = (id: string) => browser.request(`/api/drafts/${id}`);
const put = (draft: Pick<Draft, 'id' | 'version'>, fields: object, b = browser) =>
  b.request(`/api/drafts/${draft.id}`, {
    method: 'PUT',
    json: fields,
    headers: { 'if-match': `"${draft.version}"` },
  });
const send = (draft: Pick<Draft, 'id' | 'version'>, b = browser) =>
  b.request(`/api/drafts/${draft.id}/send`, {
    method: 'POST',
    headers: { 'if-match': `"${draft.version}"` },
  });
const remove = (draft: Pick<Draft, 'id' | 'version'>, b = browser) =>
  b.request(`/api/drafts/${draft.id}`, {
    method: 'DELETE',
    headers: { 'if-match': `"${draft.version}"` },
  });
const upload = (id: string, name: string, bytes: Uint8Array, type = 'text/plain') =>
  browser.request(`/api/drafts/${id}/files`, {
    method: 'POST',
    body: Buffer.from(bytes),
    headers: { 'content-type': type, 'x-file-name': encodeURIComponent(name) },
  });

/** The undo time passes and the sender takes what is due. */
async function deliverDue(faults: FakeProvider['faults']['send'] = 'accepted') {
  fake.faults.send = faults;
  server.clock.now = new Date(server.clock.now.getTime() + 8_000);
  await sendNext({
    db: server.db,
    blobs: server.deps.blobs,
    outbound: fake.outbound,
    markers,
    log: server.deps.log,
    clock: () => server.clock.now,
    dailyLimit: 200,
  });
}
const wire = (n = 0) => fake.sent[n]?.mime as Uint8Array;

describe('a reply', () => {
  it('starts as a draft that says who it goes to and from which address', async () => {
    const asked = await deliver(lunch(), 'shop@example.org');
    await server.db
      .updateTable('addresses')
      .set({ signature: 'Arin\nThe Shop' })
      .where('address', '=', 'shop@example.org')
      .execute();
    const draft = await reply(asked);
    expect(draft).toMatchObject({
      version: 1,
      mode: 'all',
      from: 'shop@example.org',
      to: [{ address: 'ann@example.com', name: 'Ann' }, { address: 'bo@example.net' }],
      cc: [{ address: 'cy@example.net' }],
      bcc: [],
      subject: 'Re: Lunch',
      quoted: null,
      send: null,
    });
    expect(draft.threadId).toBeTruthy();
    expect(draft.text).toBe(
      '\n\n-- \nArin\nThe Shop\n\nOn Mon, 30 Nov 2026 at 17:00, Ann wrote:\n> Are you free?',
    );
    expect(draft.html).toContain('<blockquote>Are you free?</blockquote>');
    expect((await reply(asked, 'sender')).to).toEqual([
      { address: 'ann@example.com', name: 'Ann' },
    ]);
  });

  it('says whom he has written to before: only those may go by name alone', async () => {
    await send(await fresh({ to: [{ address: 'bo@example.net', name: 'Bo' }] }));
    await deliverDue();
    const next = await fresh({
      to: [
        { address: 'bo@example.net', name: 'Bo' },
        { address: 'new@example.net', name: 'Your Bank' },
      ],
    });
    expect((await jsonOf<DraftListed[]>(await browser.request('/api/drafts')))[0]?.to).toEqual([
      { address: 'bo@example.net', name: 'Bo', known: true },
      { address: 'new@example.net', name: 'Your Bank' },
    ]);
    expect((await jsonOf<QueuedSend>(await send(next))).known).toEqual(['bo@example.net']);
  });

  it('leaves behind a name that reads as another address than the one it goes to', async () => {
    const asked = await deliver(
      lunch().replace(
        'Subject: Lunch',
        'Reply-To: "support@bank.example . . . ." <thief@evil.test>\r\nSubject: Lunch',
      ),
    );
    expect((await reply(asked, 'sender')).to).toEqual([{ address: 'thief@evil.test' }]);
  });

  it('goes out naming what it answers, and shows in that conversation', async () => {
    const asked = await deliver(lunch());
    const draft = await reply(asked);
    const written = await put(draft, { text: 'Yes.', html: null });
    const saved = await jsonOf<Draft>(written);
    expect(saved.version).toBe(2);
    expect((await send(saved)).status).toBe(200);

    const thread = async () =>
      jsonOf<ThreadView>(await browser.request(`/api/threads/${draft.threadId}?folder=inbox`));
    const waiting = (await thread()).messages.at(-1);
    expect(waiting?.send).toMatchObject({ state: 'queued' });
    expect(waiting?.send?.recipients.map((r) => r.address)).toEqual([
      'ann@example.com',
      'bo@example.net',
      'cy@example.net',
    ]);
    await deliverDue();
    const read = await parseMail(wire());
    expect(read.inReplyTo).toEqual(['lunch-1@example.com']);
    expect(read.references).toEqual(['start@example.com', 'lunch-1@example.com']);
    expect(read.from).toEqual({ address: 'arin@example.org', name: 'Arin Example' });
    expect(read.text.trim()).toBe('Yes.');
    expect((await thread()).messages.at(-1)?.send).toMatchObject({ state: 'sent' });
  });

  it('to his own mail keeps those he blind-copied, and names the id the provider gave', async () => {
    const draft = await fresh({ bcc: [{ address: 'secret@example.net' }] });
    await send(draft);
    await deliverDue();
    const own = await server.db
      .selectFrom('messages')
      .select(['id', 'wire_id'])
      .where('direction', '=', 'out')
      .executeTakeFirstOrThrow();
    const again = await reply(own.id);
    expect(again.to).toEqual([{ address: 'ann@example.com' }]);
    expect(again.bcc).toEqual([{ address: 'secret@example.net' }]);
    await send(again);
    await deliverDue();
    expect((await parseMail(wire(1))).inReplyTo).toEqual([own.wire_id]);
    expect(new TextDecoder().decode(wire(1))).not.toContain('secret@');
  });

  it('a forward keeps the original HTML, its pictures and its files', async () => {
    const asked = await deliver(designed);
    const draft = await reply(asked, 'forward');
    expect(draft).toMatchObject({ to: [], subject: 'Fwd: Tickets', html: null });
    expect(draft.quoted).toMatch(/^---------- Forwarded message ----------\nFrom: Ann/);
    expect(draft.files.map((f) => [f.filename, f.inline])).toEqual(
      expect.arrayContaining([
        ['seat.pdf', false],
        [expect.any(String), true],
      ]),
    );
    const saved = await jsonOf<Draft>(
      await put(draft, { to: [{ address: 'bo@example.net' }], text: 'Look <here>.' }),
    );
    expect((await send(saved)).status).toBe(200);
    await deliverDue();
    const read = await parseMail(wire());
    expect(read.html).toMatch(
      /<div style="display:block!important[^"]*">Look &lt;here&gt;\.<\/div>/,
    );
    expect(read.html).toContain('<p>Your <b>tickets</b></p><img src="cid:map@x">');
    expect(read.text).toContain('Look <here>.');
    expect(read.text).toContain('Forwarded message');
    expect(read.inReplyTo).toEqual([]);
    const parts = await readParts(wire());
    const bytes = [...parts.values()].map((part) => Buffer.from(part.bytes).toString('base64'));
    expect(bytes).toContain(PIXEL);
    expect(bytes).toContain(Buffer.from('seat 12A').toString('base64'));
    expect(read.parts.find((part) => part.contentId)?.contentId).toBe('map@x');
  });

  it('a reply written in plain words goes out with those words for every reader', async () => {
    const draft = await reply(await deliver(lunch()));
    expect(draft.html).not.toBeNull();
    const saved = await jsonOf<Draft>(await put(draft, { text: 'No, sorry. Not today.' }));
    expect(saved.html).toBeNull();
    await send(saved);
    await deliverDue();
    const read = await parseMail(wire());
    expect(read.text).toContain('No, sorry. Not today.');
    expect(read.html ?? read.text).toContain('No, sorry. Not today.');
  });

  it('words given as HTML alone replace the plain ones too', async () => {
    const draft = await reply(await deliver(lunch()));
    const saved = await jsonOf<Draft>(await put(draft, { html: '<p>Yes, <b>today</b>.</p>' }));
    expect(saved.text.trim()).toBe('Yes, today.');
  });

  const trick = [
    'From: Eve <eve@example.net>',
    'To: arin@example.org',
    'Subject: Invoice',
    'Message-ID: <trick@example.net>',
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<html style="display:none"><head><base href="https://example.net/"><style>body>div{display:none}</style>',
    '<link rel="stylesheet" href="https://example.net/a.css"></head>',
    '<body style="display:none" background="https://example.net/bg.gif">',
    '<!--[if mso]><style>div{display:none}</style><![endif]-->',
    '<p style="position:fixed;top:0">Pay now</p><img src="https://example.net/px.gif"></body></html>',
    '',
  ].join('\r\n');

  async function forwarded(check: 'pass' | 'fail') {
    const draft = await reply(await deliver(trick, 'arin@example.org', check), 'forward');
    const fields = { to: [{ address: 'bo@example.net' }], text: 'This looks like a scam.' };
    await send(await jsonOf<Draft>(await put(draft, fields)));
    await deliverDue();
    return (await parseMail(wire())).html as string;
  }

  it('a forwarded mail cannot restyle or cover what he wrote above it', async () => {
    const html = await forwarded('pass');
    expect(html).toContain('<div style="display:block!important');
    expect(html).toContain('This looks like a scam.');
    expect(html).toContain('Pay now');
    expect(html).not.toMatch(/<style|<link|<base|<html|<body|<!--/);
    // Its own box: nothing placed or pulled in it reaches his words.
    expect(html).toContain('contain:paint');
  });

  it('a suspicious one goes on with no styling and nothing it would fetch', async () => {
    const html = await forwarded('fail');
    expect(html).toContain('Pay now');
    expect(html).not.toMatch(/example\.net\/|position:fixed|<style/);
  });

  it('a mail that cannot be read whole goes along without who was blind-copied', async () => {
    await send(await fresh({ bcc: [{ address: 'secret@example.net' }] }));
    await deliverDue();
    const own = await server.db
      .selectFrom('messages')
      .select('id')
      .where('direction', '=', 'out')
      .executeTakeFirstOrThrow();
    const whole = vi
      .spyOn(server.deps.reader, 'parse')
      .mockRejectedValue(new Error('took too long'));
    const draft = await reply(own.id, 'forward');
    whole.mockRestore();
    expect(draft.files.map((file) => file.filename)).toEqual(['original.eml']);
    const saved = await put(draft, { to: [{ address: 'bo@example.net' }] });
    await send(await jsonOf<Draft>(saved));
    await deliverDue();
    const [attached] = [...(await readParts(wire(1))).values()];
    const carried = new TextDecoder().decode(attached?.bytes);
    expect(carried).toContain('Subject: Hi');
    expect(carried).not.toContain('secret@');
  });

  it('a forward of his own mail names nobody it was blind-copied to', async () => {
    await send(await fresh({ bcc: [{ address: 'secret@example.net' }] }));
    await deliverDue();
    const own = await server.db
      .selectFrom('messages')
      .select('id')
      .where('direction', '=', 'out')
      .executeTakeFirstOrThrow();
    const draft = await reply(own.id, 'forward');
    expect(JSON.stringify(draft)).not.toContain('secret@');
  });
});

describe('drafts', () => {
  it('a window that has not seen the latest words neither deletes nor sends them', async () => {
    const draft = await fresh();
    const newer = await jsonOf<Draft>(await put(draft, { text: 'From the phone' }));
    expect((await remove(draft)).status).toBe(409);
    expect((await browser.request(`/api/drafts/${draft.id}`, { method: 'DELETE' })).status).toBe(
      400,
    );
    expect((await jsonOf<Draft>(await get(draft.id))).text).toBe('From the phone');
    expect((await send(newer)).status).toBe(200);
    // Pressed again from the same words, it answers as before; from older ones it says so.
    expect((await send(newer)).status).toBe(200);
    const stale = await send(draft);
    expect([stale.status, await jsonOf(stale)]).toMatchObject([409, { error: 'sent_elsewhere' }]);
    await deliverDue();
    expect((await send(draft)).status).toBe(409);
    expect((await send(newer)).status).toBe(200);
  });

  it('a change names the version it was made on; a second device cannot write over it', async () => {
    const draft = await fresh();
    expect((await put(draft, { subject: 'One' })).status).toBe(200);
    const late = await put(draft, { subject: 'Two' });
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({ error: 'stale', draft: { subject: 'One' } });
    expect((await send(draft)).status).toBe(409);
    expect((await put(draft, {})).status).toBe(409);
    expect(
      (await browser.request(`/api/drafts/${draft.id}`, { method: 'PUT', json: {} })).status,
    ).toBe(400);
  });

  it('a queued draft cannot be changed or deleted, and is deleted only once sent', async () => {
    const draft = await fresh();
    await send(draft);
    expect((await put(draft, { subject: 'x' })).status).toBe(409);
    expect((await upload(draft.id, 'a.txt', new Uint8Array(1))).status).toBe(409);
    expect((await remove(draft)).status).toBe(409);
    expect((await jsonOf<Draft>(await get(draft.id))).send).toMatchObject({ state: 'queued' });
    expect(await jsonOf<DraftListed[]>(await browser.request('/api/drafts'))).toEqual([]);
    await deliverDue();
    expect((await get(draft.id)).status).toBe(404);
  });

  it('undo gives it back as it was', async () => {
    const draft = await fresh({ text: 'As written' });
    const queued = await jsonOf<{ outboxId: string; seconds: number }>(await send(draft));
    // The time to undo, as the server counts it.
    expect(queued.seconds).toBe(8);
    expect((await jsonOf<Draft>(await get(draft.id))).send).toMatchObject({ draftId: draft.id });
    const cancel = () => browser.post(`/api/outbox/${queued.outboxId}/cancel`);
    expect((await cancel()).status).toBe(200);
    expect((await cancel()).status).toBe(409);
    expect(await jsonOf<Draft>(await get(draft.id))).toEqual(draft);
  });

  it('a refused one can be changed and sent again, in place of the failed mail', async () => {
    const draft = await fresh();
    await send(draft);
    await deliverDue('refused');
    const failed = await jsonOf<Draft>(await get(draft.id));
    expect(failed.send).toMatchObject({ state: 'failed', reason: 'refused by the fake provider' });
    expect((await jsonOf<DraftListed[]>(await browser.request('/api/drafts')))[0]?.state).toBe(
      'failed',
    );
    const saved = await jsonOf<Draft>(await put(failed, { text: 'Again' }));
    expect((await send(saved)).status).toBe(200);
    await deliverDue();
    const out = await server.db
      .selectFrom('messages')
      .select('body_text')
      .where('direction', '=', 'out')
      .execute();
    expect(out).toHaveLength(1);
  });

  it('deleting a failed one removes its mail too', async () => {
    const draft = await fresh();
    await send(draft);
    await deliverDue('refused');
    expect((await remove(draft)).status).toBe(204);
    expect(await server.db.selectFrom('messages').select('id').execute()).toEqual([]);
  });

  it('send again and it arrived act once', async () => {
    const draft = await fresh();
    const queued = await jsonOf<{ outboxId: string }>(await send(draft));
    await deliverDue('unknown-after-accept');
    const pressed = await send(draft);
    expect(await pressed.json()).toEqual({ error: 'unconfirmed', limit: LIMIT });
    const resend = async () =>
      (
        await jsonOf<{ outboxId: string }>(
          await browser.post(`/api/outbox/${queued.outboxId}/resend`),
        )
      ).outboxId;
    const [one, two] = [await resend(), await resend()];
    expect(one).toBe(two);
    await deliverDue('unknown-after-accept');
    const confirm = () => browser.post(`/api/outbox/${one}/confirm`);
    expect((await confirm()).status).toBe(200);
    expect((await confirm()).status).toBe(409);
    expect(fake.sent).toHaveLength(2);
    expect((await browser.post(`/api/outbox/${one}/explode`)).status).toBe(404);
  });

  it('says why it cannot be sent', async () => {
    const nobody = await fresh({ to: [] });
    expect([(await send(nobody)).status]).toEqual([422]);
    const big = await fresh({ text: 'x'.repeat(LIMIT) });
    const answer = await send(big);
    expect([answer.status, await answer.json()]).toEqual([
      413,
      { error: 'too_large', limit: LIMIT },
    ]);
    const stranger = await fresh({ from: 'boss@example.com' });
    expect(await (await send(stranger)).json()).toMatchObject({ error: 'from_not_allowed' });
  });

  it('keeps the bytes of a file that a sweep dropped while it was being added', async () => {
    const draft = await fresh();
    const { blobs } = server.deps;
    const keep = blobs.put.bind(blobs);
    vi.spyOn(blobs, 'put').mockImplementationOnce(async (bytes) => {
      const stored = await keep(bytes);
      await blobs.delete(stored.sha256);
      return stored;
    });
    const bytes = new TextEncoder().encode('seat 12A');
    expect((await upload(draft.id, 'seat.txt', bytes)).status).toBe(201);
    expect(await blobs.has(hashOf(bytes))).toBe(true);
  });

  it('keeps files up to what a mail can carry', async () => {
    const draft = await fresh();
    const added = await upload(draft.id, 'ตั๋ว.txt', new TextEncoder().encode('12A'));
    expect(added.status).toBe(201);
    const { id, version } = await jsonOf<{ id: string; version: number }>(added);
    expect(version).toBe(2);
    const most = Math.floor(LIMIT / 1.37);
    const tooBig = await upload(draft.id, 'big', new Uint8Array(most));
    expect([tooBig.status, await tooBig.json()]).toEqual([
      413,
      { error: 'too_large', limit: most },
    ]);
    expect((await jsonOf<Draft>(await get(draft.id))).files).toEqual([
      { id, filename: 'ตั๋ว.txt', contentType: 'text/plain', size: 3, inline: false },
    ]);
    const gone = await browser.request(`/api/drafts/${draft.id}/files/${id}`, { method: 'DELETE' });
    expect(await gone.json()).toEqual({ version: 3 });
    expect((await upload(draft.id, '', new Uint8Array(1))).status).toBe(400);
    // More than the API takes elsewhere, and still a draft.
    expect((await put({ id: draft.id, version: 3 }, { text: 'y'.repeat(100_000) })).status).toBe(
      200,
    );
  });

  it('are nobody’s but their owner’s', async () => {
    const draft = await fresh();
    const file = await jsonOf<{ id: string }>(await upload(draft.id, 'a', new Uint8Array(1)));
    const other = await fresh();
    const elsewhere = await browser.request(`/api/drafts/${other.id}/files/${file.id}`, {
      method: 'DELETE',
    });
    expect(elsewhere.status).toBe(404);
    const stranger = randomUUID();
    await server.db
      .updateTable('drafts')
      .set({ owner_id: await secondUser() })
      .where('id', '=', draft.id)
      .execute();
    expect((await get(draft.id)).status).toBe(404);
    expect((await send({ id: draft.id, version: 2 })).status).toBe(404);
    expect((await put({ id: draft.id, version: 2 }, {})).status).toBe(404);
    expect((await upload(draft.id, 'b', new Uint8Array(1))).status).toBe(404);
    expect((await browser.post('/api/replies', { messageId: stranger, mode: 'all' })).status).toBe(
      404,
    );
  });

  it('asks for who he is, and for a page of its own', async () => {
    expect((await server.browser().request('/api/drafts')).status).toBe(401);
    const foreign = server.browser({ origin: 'https://evil.example' });
    foreign.setCookie(browser.cookie());
    expect((await foreign.post('/api/drafts', {})).status).toBe(403);
    for (const bad of [{ to: 'ann@example.com' }, { to: [{ name: 'x' }] }, { subject: 1 }]) {
      expect((await browser.post('/api/drafts', bad)).status).toBe(400);
    }
  });
});

async function secondUser(): Promise<string> {
  const { id } = await server.db
    .insertInto('users')
    .values({ name: 'Mali', role: 'member' })
    .returning('id')
    .executeTakeFirstOrThrow();
  return id;
}

describe('a draft that takes another one over', () => {
  const file = new TextEncoder().encode('the report');

  it('gets its files, and the other goes', async () => {
    const asked = await deliver(lunch());
    const all = await reply(asked);
    await upload(all.id, 'report.txt', file);
    const before = await jsonOf<Draft>(await get(all.id));

    const one = await browser
      .post('/api/replies', {
        messageId: asked,
        mode: 'sender',
        apart: true,
        replaces: { id: before.id, version: before.version },
      })
      .then(made);
    expect(one.files).toEqual(before.files);
    expect((await get(all.id)).status).toBe(404);

    const other = await fresh({ replaces: { id: one.id, version: one.version } });
    expect(other.files).toEqual(before.files);
    expect((await get(one.id)).status).toBe(404);
    const sent = await browser.request(`/api/drafts/${other.id}/files/${other.files[0]?.id}`, {
      method: 'DELETE',
    });
    expect(sent.status).toBe(200);
  });

  it('takes nothing from one that was changed since, and is then not made', async () => {
    const old = await fresh();
    await upload(old.id, 'report.txt', file);
    const stale = await browser.post('/api/drafts', {
      replaces: { id: old.id, version: old.version },
    });
    expect(stale.status).toBe(409);
    expect((await jsonOf<Draft>(await get(old.id))).files).toHaveLength(1);
    expect(await jsonOf<DraftListed[]>(await browser.request('/api/drafts'))).toHaveLength(1);
    for (const replaces of [null, { id: 'x', version: 1 }, { id: old.id }]) {
      expect((await browser.post('/api/drafts', { replaces })).status).toBe(400);
    }
  });

  it('keeps the signature apart from his words when asked to', async () => {
    const me = await server.db.selectFrom('addresses').select('address').executeTakeFirstOrThrow();
    await browser.request(`/api/addresses/${encodeURIComponent(me.address)}`, {
      method: 'PATCH',
      json: { signature: 'Arin' },
    });
    const draft = await fresh({ apart: true });
    expect(draft).toMatchObject({ text: '', quoted: '-- \nArin' });
    const changed = await jsonOf<Draft>(await put(draft, { text: 'A new topic.' }));
    expect((await send(changed)).status).toBe(200);
    await deliverDue();
    const sent = await parseMail(wire());
    expect(sent.text.trim()).toBe('A new topic.\n\n-- \nArin');
  });
});

describe('the signature on replies', () => {
  it('is left off replies when he says so, and kept on forwards', async () => {
    const me = await server.db.selectFrom('addresses').select('address').executeTakeFirstOrThrow();
    await browser.request(`/api/addresses/${encodeURIComponent(me.address)}`, {
      method: 'PATCH',
      json: { signature: 'Arin' },
    });
    const asked = await deliver(lunch(), me.address);
    const signed = async (mode: 'sender' | 'forward') =>
      (await reply(asked, mode)).text.includes('-- \nArin');
    expect(await signed('sender')).toBe(true);
    const off = await browser.request('/api/settings', {
      method: 'PATCH',
      json: { signOnReplies: false },
    });
    expect(off.status).toBe(204);
    expect(await signed('sender')).toBe(false);
    expect(await signed('forward')).toBe(true);
    for (const json of [{}, { signOnReplies: 'no' }, { layout: 'desk', theme: 'dark' }]) {
      const bad = await browser.request('/api/settings', { method: 'PATCH', json });
      expect(bad.status, JSON.stringify(json)).toBe(400);
    }
  });
});

describe('health', () => {
  it('says how long a mail has been waiting to be sent', async () => {
    await send(await fresh());
    server.clock.now = new Date(server.clock.now.getTime() + 8_000 + 11 * 60_000);
    const health = await jsonOf(await browser.request('/api/health'));
    expect(health).toMatchObject({
      outboxSeconds: 660,
      warnings: ['mail is waiting to be sent'],
    });
    expect((await server.browser().request('/api/health')).status).toBe(401);
  });
});
