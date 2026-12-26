/** Leaving a list: by request, by a mail to send, or by its page; never a trick's, never inward. */
import { createServer, request as overHttp } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ChatList, Draft, DraftListed, MessageView } from '@jodmai/core/api';
import { createFakeProvider } from '@jodmai/providers/fake';
import { memoryObjectStore } from '@jodmai/providers/object-store';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { reindexMail } from '../../src/cli/reindex.ts';
import { acceptInbound } from '../../src/ingest/accept.ts';
import { indexDelivery } from '../../src/ingest/index-message.ts';
import { oneClickPost } from '../../src/mail/unsubscribe.ts';
import { resolvePublic } from '../../src/net/public-address.ts';
import { sendMarkers } from '../../src/outbox/markers.ts';
import { sendNext } from '../../src/outbox/sender.ts';
import { type Browser, type Harness, harness, jsonOf } from '../auth/app.ts';

let server: Harness;
let browser: Browser;
let owner: string;
let keys = 0;
/** What the lists were asked, and how they answer. */
const asked: string[] = [];
let answers = 200;
const markers = sendMarkers(memoryObjectStore());

beforeAll(async () => {
  server = await harness(
    {},
    {
      send: { markers, limits: { bytes: 200_000, recipients: 50 } },
      oneClick: async (url) => {
        if (url.hostname !== 'list.example') return oneClickPost()(url);
        asked.push(url.href);
        return answers;
      },
    },
  );
  browser = server.browser();
  await browser.claim();
  await browser.post('/api/addresses', { address: 'me@example.org' });
  owner = (await server.db.selectFrom('users').select('id').executeTakeFirstOrThrow()).id;
});
afterAll(() => server.close());

async function arrive(
  headers: string[],
  auth: 'pass' | 'fail' = 'pass',
  name = 'News',
  to = 'me@example.org',
) {
  const n = ++keys;
  const text = [
    `From: ${name} <news@list.example>`,
    `To: ${to}`,
    `Subject: Issue ${n}`,
    `Message-ID: <issue${n}@list.example>`,
    'List-Id: <news.list.example>',
    ...headers,
    '',
    'Hello.',
    '',
  ].join('\r\n');
  const { deliveryId } = await acceptInbound(server.deps, owner, {
    key: `${n}.eml`,
    from: 'bounce@list.example',
    to,
    receivedAt: new Date(Date.UTC(2026, 11, 1, 0, 0, n)),
    auth: { spf: auth, dkim: auth, dmarc: auth },
    raw: async () => new TextEncoder().encode(text),
  });
  return (await indexDelivery(server.deps, deliveryId)).messageId as string;
}

type Answer = { done?: string; draftId?: string; url?: string; error?: string };
const leave = async (id: string, as = browser) => {
  const response = await as.post(`/api/messages/${id}/unsubscribe`);
  return { status: response.status, ...(await jsonOf<Answer>(response)) };
};
const view = async (id: string) =>
  jsonOf<MessageView>(await browser.request(`/api/messages/${id}`));

const ONE_CLICK = [
  'List-Unsubscribe: <mailto:leave@list.example>, <https://list.example/u/abc>',
  'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
];

const MAIL_ONLY = ['List-Unsubscribe: <mailto:leave@list.example>'];

/** The time to undo passes and what is due goes. */
async function sendQueued() {
  server.clock.now = new Date(server.clock.now.getTime() + 8_000);
  await sendNext({
    db: server.db,
    blobs: server.deps.blobs,
    outbound: createFakeProvider().outbound,
    markers,
    log: server.deps.log,
    clock: () => server.clock.now,
    dailyLimit: 200,
  });
}

describe('leaving a list', () => {
  it('asks the list where it takes a request and the mail passed its check', async () => {
    const id = await arrive(ONE_CLICK);
    expect((await view(id)).unsubscribable).toBe(true);
    expect(asked).toEqual([]);
    expect(await leave(id)).toEqual({ status: 200, done: 'sent' });
    expect(asked).toEqual(['https://list.example/u/abc']);
    answers = 500;
    expect((await leave(id)).status).toBe(502);
    answers = 200;
  });

  it('writes a mail for him to send where there is no request to make', async () => {
    const id = await arrive([
      'List-Unsubscribe: <mailto:leave@list.example?subject=stop%20it%0D%0ABcc:%20x@example.net>',
    ]);
    const done = await leave(id);
    expect(done).toMatchObject({ status: 200, done: 'draft' });
    const drafts = await jsonOf<DraftListed[]>(await browser.request('/api/drafts'));
    expect(drafts.find((draft) => draft.id === done.draftId)).toMatchObject({
      to: [{ address: 'leave@list.example' }],
      subject: 'stop it Bcc: x@example.net',
    });
  });

  it('writes from the address the list wrote to', async () => {
    await browser.post('/api/addresses', { address: 'shop@example.org' });
    const id = await arrive(MAIL_ONLY, 'pass', 'News', 'shop@example.org');
    const done = await leave(id);
    const draft = await jsonOf<Draft>(await browser.request(`/api/drafts/${done.draftId}`));
    expect(draft.from).toBe('shop@example.org');
  });

  it('makes nobody known by the address the list chose, sent or read again', async () => {
    const done = await leave(await arrive(['List-Unsubscribe: <mailto:gone@other.example>']));
    const draft = await jsonOf<Draft>(await browser.request(`/api/drafts/${done.draftId}`));
    // Somebody the owner adds himself is somebody he writes to.
    const changed = await jsonOf<Draft>(
      await browser.request(`/api/drafts/${draft.id}`, {
        method: 'PUT',
        headers: { 'if-match': `"${draft.version}"` },
        json: { to: [{ address: 'gone@other.example' }, { address: 'pal@friend.example' }] },
      }),
    );
    await browser.request(`/api/drafts/${changed.id}/send`, {
      method: 'POST',
      headers: { 'if-match': `"${changed.version}"` },
    });
    await sendQueued();
    const known = async () => {
      const rows = await server.db
        .selectFrom('people as p')
        .innerJoin('person_addresses as a', 'a.person_id', 'p.id')
        .select('a.address_key')
        .where('p.known', '=', true)
        .where('a.address_key', 'in', ['gone@other.example', 'pal@friend.example'])
        .execute();
      return rows.map((row) => row.address_key);
    };
    expect(await known()).toEqual(['pal@friend.example']);
    await server.db.updateTable('people').set({ known: false }).execute();
    await reindexMail(server.deps, owner, null);
    expect(await known()).toEqual(['pal@friend.example']);
  });

  it('keeps a request to be left among the updates, not as a person to judge', async () => {
    const done = await leave(await arrive(['List-Unsubscribe: <mailto:off@quiet.example>']));
    const draft = await jsonOf<Draft>(await browser.request(`/api/drafts/${done.draftId}`));
    await browser.request(`/api/drafts/${draft.id}/send`, {
      method: 'POST',
      headers: { 'if-match': `"${draft.version}"` },
    });
    await sendQueued();
    const lane = async (name: string) => {
      const list = await jsonOf<ChatList>(await browser.request(`/api/chats?lane=${name}`));
      return list.items.flatMap((chat) => chat.members.map((member) => member.address));
    };
    expect(await lane('updates')).toContain('off@quiet.example');
    expect(await lane('new')).not.toContain('off@quiet.example');
  });

  it('names the page to open where the list takes only that', async () => {
    const id = await arrive(['List-Unsubscribe: <https://list.example/page>']);
    expect(await leave(id)).toEqual({
      status: 200,
      done: 'page',
      url: 'https://list.example/page',
    });
  });

  it('asks nothing inside the server’s own network', async () => {
    for (const url of ['https://127.0.0.1/u', 'https://[::1]/u', 'https://10.1.2.3/u']) {
      const id = await arrive([
        `List-Unsubscribe: <${url}>`,
        'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
      ]);
      expect((await leave(id)).status, url).toBe(422);
    }
    // A name that answers with an inward address is refused too.
    const inward = oneClickPost({
      resolve: (url, protocols) =>
        resolvePublic(url, protocols, async () => [{ address: '10.1.2.4', family: 4 }]),
    });
    await expect(inward(new URL('https://list.example/u'))).rejects.toThrow('not a public');
  });

  it('writes to nothing a trick names, and only for the one whose mail it is', async () => {
    const trick = await arrive(ONE_CLICK, 'fail');
    expect((await view(trick)).unsubscribable).toBe(false);
    expect((await leave(trick)).status).toBe(422);
    const real = await arrive(ONE_CLICK);
    expect((await leave(real, server.browser())).status).toBe(401);
    expect((await leave('00000000-0000-4000-8000-000000000000')).status).toBe(404);
    const plain = await arrive([]);
    expect((await leave(plain)).status).toBe(422);
  });

  it('posts what RFC 8058 says, to the address it checked, following no redirect', async () => {
    const got: string[] = [];
    const list = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        got.push(`${request.method} ${request.url} ${request.headers['content-type']} ${body}`);
        response.writeHead(302, { location: '/elsewhere' }).end();
      });
    });
    await new Promise<void>((done) => list.listen(0, '127.0.0.1', done));
    const { port } = list.address() as AddressInfo;
    const post = oneClickPost({
      resolve: async () => ({ address: '127.0.0.1', family: 4 }),
      request: overHttp,
      protocols: ['http:'],
    });
    expect(await post(new URL(`http://list.example:${port}/u?k=1`))).toBe(302);
    await new Promise((done) => list.close(done));
    expect(got).toEqual([
      'POST /u?k=1 application/x-www-form-urlencoded List-Unsubscribe=One-Click',
    ]);
  });
});
