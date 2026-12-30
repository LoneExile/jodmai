import type { Listed, MessageView, ThreadView } from '@jodmai/core/api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { acceptImport, acceptInbound } from '../../src/ingest/accept.ts';
import { indexDelivery } from '../../src/ingest/index-message.ts';
import { type Browser, type Harness, harness, jsonOf } from '../auth/app.ts';

let server: Harness;
let browser: Browser;
let owner: string;
let keys = 0;

const source = (headers: Record<string, string>, body = 'Hello.') =>
  `${Object.entries(headers)
    .map(([name, value]) => `${name}: ${value}`)
    .join('\r\n')}\r\n\r\n${body}\r\n`;
const mail = (from: string, subject: string, more: Record<string, string> = {}, body?: string) =>
  source(
    {
      'Authentication-Results': `mx.example; dmarc=pass header.from=${from.split('@')[1]?.replace('>', '')}`,
      From: from,
      To: 'me@example.org',
      Subject: subject,
      'Message-ID': `<${++keys}@test.example>`,
      ...more,
    },
    body,
  );

async function arrive(text: string, userId = owner) {
  const { deliveryId } = await acceptInbound(server.deps, userId, {
    key: `${++keys}.eml`,
    from: 'bounce@example.com',
    to: 'me@example.org',
    receivedAt: new Date(Date.UTC(2026, 11, 1, 0, keys)),
    raw: async () => new TextEncoder().encode(text),
  });
  const { messageId } = await indexDelivery(server.deps, deliveryId);
  return messageId as string;
}

async function imported(text: string, folder: string, fromSent = false) {
  const { deliveryId } = await acceptImport(
    server.deps,
    owner,
    new TextEncoder().encode(text),
    { folder, fromSent },
    new Date(Date.UTC(2026, 10, 1, 0, ++keys)),
  );
  return (await indexDelivery(server.deps, deliveryId)).messageId as string;
}

const get = <T>(path: string) => browser.request(path).then((r) => jsonOf<T>(r));
const list = async (folder: string) =>
  (await get<{ items: Listed[] }>(`/api/threads?folder=${folder}`)).items;
const subjects = async (folder: string) => (await list(folder)).map((item) => item.subject);

beforeAll(async () => {
  server = await harness();
  browser = server.browser();
  // Not "Ann": a sender called what the owner is called is shown by address.
  await browser.claim('Arin Example');
  owner = (await server.db.selectFrom('users').select('id').executeTakeFirstOrThrow()).id;
  await browser.post('/api/addresses', { address: 'me@example.org' });
});

afterAll(async () => {
  await server.close();
});

describe('reading', () => {
  let lunch: string;
  let reply: string;

  beforeAll(async () => {
    lunch = await arrive(
      mail('Ann <ann@example.com>', 'Lunch', { 'Message-ID': '<lunch@example.com>' }, 'Friday?'),
    );
    reply = await arrive(
      mail('Bo <bo@example.com>', 'Re: Lunch', {
        'In-Reply-To': '<lunch@example.com>',
        To: 'me@example.org, ann@example.com',
      }),
    );
    await arrive(
      mail('News <news@letters.example>', 'Issue 1', {
        'List-Unsubscribe': '<mailto:u@x.example>',
      }),
    );
    await imported(mail('old@example.com', 'Kept'), 'Archive');
    await imported(mail('win@spam.example', 'Win'), 'Junk');
    await imported(mail('me@example.org', 'Sent one', { To: 'ann@example.com' }), 'Sent', true);
  });

  it('lists each folder’s conversations, latest first', async () => {
    expect(await subjects('inbox')).toEqual(['Issue 1', 'Re: Lunch']);
    expect(await subjects('updates')).toEqual(['Issue 1']);
    expect(await subjects('archive')).toEqual(['Kept']);
    expect(await subjects('junk')).toEqual(['Win']);
    expect(await subjects('sent')).toEqual(['Sent one']);
    expect(await subjects('trash')).toEqual([]);
    expect(await subjects('starred')).toEqual([]);
    const conversation = (await list('inbox'))[1];
    expect(conversation).toMatchObject({
      count: 2,
      unread: true,
      starred: false,
      preview: 'Hello.',
      people: [
        { name: 'Bo', address: 'bo@example.com' },
        { name: 'Ann', address: 'ann@example.com' },
      ],
      marks: { unverified: false, suspicious: false },
    });
    expect(await get('/api/folders')).toEqual({ inbox: 2, updates: 1, junk: 0 });
  });

  it('pages through a folder without repeating or losing a conversation', async () => {
    const first = await get<{ items: Listed[]; next: string }>('/api/threads?folder=inbox&limit=1');
    const second = await get<{ items: Listed[]; next: string | null }>(
      `/api/threads?folder=inbox&limit=1&cursor=${first.next}`,
    );
    expect([...first.items, ...second.items].map((i) => i.subject)).toEqual([
      'Issue 1',
      'Re: Lunch',
    ]);
    expect(second.next).toBeNull();
    for (const query of ['folder=other', 'folder=inbox&cursor=x', 'folder=inbox&limit=9999']) {
      expect((await browser.request(`/api/threads?${query}`)).status, query).toBe(400);
    }
  });

  it('shows a conversation and one message of it', async () => {
    const [, item] = await list('inbox');
    const thread = await get<ThreadView>(`/api/threads/${item?.id}`);
    expect(thread.messages.map((m) => m.id)).toEqual([lunch, reply]);
    const message = await get<MessageView>(`/api/messages/${lunch}`);
    expect(message).toMatchObject({
      subject: 'Lunch',
      from: { name: 'Ann', address: 'ann@example.com' },
      to: [{ address: 'me@example.org' }],
      text: 'Friday?\n',
      html: null,
      auth: { verified: true, dmarc: 'pass' },
      marks: { unverified: false, you: false },
    });
  });

  it('marks mail whose sender could not be checked, and a name showing another address', async () => {
    const forged = await arrive(
      source({
        From: '"bank@bank.example" <x@evil.example>',
        To: 'me@example.org',
        Subject: 'Pay',
      }),
    );
    const message = await get<MessageView>(`/api/messages/${forged}`);
    expect(message.marks).toMatchObject({ unverified: true, suspicious: true });
  });

  it('calls the owner’s own authentic mail “You”, never new or suspicious', async () => {
    const self = await arrive(mail('me@example.org', 'Note to self'));
    const message = await get<MessageView>(`/api/messages/${self}`);
    expect(message.marks).toMatchObject({ you: true, suspicious: false, newInThread: false });
  });

  it('serves html as it is for the page to clean, and says when it is too complex', async () => {
    const html = { 'Content-Type': 'text/html; charset=utf-8' };
    const small = await arrive(mail('ann@example.com', 'Html', html, '<p>Hi <b>there</b></p>'));
    expect((await get<MessageView>(`/api/messages/${small}`)).html).toContain('<b>there</b>');
    const deep = await arrive(mail('ann@example.com', 'Deep', html, `${'<div>'.repeat(40_000)}x`));
    expect(await get<MessageView>(`/api/messages/${deep}`)).toMatchObject({
      html: null,
      tooComplex: true,
    });
  });

  it('hands out the raw message and its files only as downloads', async () => {
    const body = [
      '--b',
      '',
      'See the file.',
      '--b',
      'Content-Type: text/html',
      'Content-Disposition: attachment; filename="../../x"',
      '',
      '<script>alert(1)</script>',
      '--b',
      'Content-Type: image/png',
      'Content-Disposition: inline; filename="รูป.png"',
      'Content-ID: <p1>',
      'Content-Transfer-Encoding: base64',
      '',
      'iVBORw0KGgo=',
      '--b--',
    ].join('\r\n');
    const id = await arrive(
      mail('ann@example.com', 'Files', { 'Content-Type': 'multipart/mixed; boundary="b"' }, body),
    );
    const message = await get<MessageView>(`/api/messages/${id}`);
    expect(message.attachments.map((a) => [a.filename, a.contentId])).toEqual([
      ['x', null],
      ['รูป.png', 'p1'],
    ]);

    const raw = await browser.request(`/api/messages/${id}/raw`);
    expect(raw.headers.get('content-disposition')).toBe('attachment; filename="message.eml"');
    expect(await raw.text()).toContain('See the file.');

    const [script, picture] = await Promise.all(
      message.attachments.map((a) => browser.request(`/api/attachments/${a.id}`)),
    );
    for (const response of [raw, script, picture] as Response[]) {
      expect(response.status).toBe(200);
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
      expect(response.headers.get('content-disposition')).toMatch(/^attachment;/);
    }
    // A page is never served as one; only pictures keep their type.
    expect(script?.headers.get('content-type')).toBe('application/octet-stream');
    expect(script?.headers.get('content-disposition')).toBe(
      `attachment; filename="x"; filename*=UTF-8''x`,
    );
    expect(picture?.headers.get('content-type')).toBe('image/png');
    expect(picture?.headers.get('content-disposition')).toContain(
      `filename*=UTF-8''${encodeURIComponent('รูป.png')}`,
    );
  });

  it('starts a new account on the desk layout', async () => {
    expect(await get('/api/settings')).toEqual({
      layout: 'desk',
      theme: 'system',
      signOnReplies: true,
      blockImages: true,
      spam: 'mark',
    });
  });

  it('knows nothing of another owner’s mail', async () => {
    const other = (
      await server.db
        .insertInto('users')
        .values({ name: 'Other', role: 'member' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const theirs = await arrive(mail('ann@example.com', 'Theirs'), other);
    const { thread_id } = await server.db
      .selectFrom('messages')
      .select('thread_id')
      .where('id', '=', theirs)
      .executeTakeFirstOrThrow();
    const { id: attachment } = await server.db
      .insertInto('attachments')
      .values({
        message_id: theirs,
        owner_id: other,
        part_id: '0',
        filename: 'a',
        content_type: 'text/plain',
        size: 1,
        content_id: null,
        placed: false,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    expect(await subjects('inbox')).not.toContain('Theirs');
    const byId = [
      `/api/messages/${theirs}`,
      `/api/messages/${theirs}/raw`,
      `/api/threads/${thread_id}`,
      `/api/attachments/${attachment}`,
    ];
    for (const path of [
      ...byId,
      '/api/messages/nonsense',
      '/api/threads/00000000-0000-4000-8000-000000000000',
    ]) {
      expect((await browser.request(path)).status, path).toBe(404);
    }
    // Without a session nothing of the mail answers at all.
    const stranger = server.browser();
    for (const path of [...byId, '/api/threads', '/api/folders', '/api/settings']) {
      expect((await stranger.request(path)).status, path).toBe(401);
    }
  });
});
