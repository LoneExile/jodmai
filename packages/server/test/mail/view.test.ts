/** What the pages are told of mail that may be a trick, and how much of anything at once. */
import type { Listed, MessageView, ThreadView } from '@jodmai/core/api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { acceptImport, acceptInbound } from '../../src/ingest/accept.ts';
import { indexDelivery } from '../../src/ingest/index-message.ts';
import { type Browser, type Harness, harness, jsonOf } from '../auth/app.ts';

let server: Harness;
let browser: Browser;
let owner: string;
let keys = 0;

const eml = (headers: Record<string, string>, body = 'Hello.') =>
  `${Object.entries({ To: 'me@example.org', 'Message-ID': `<${++keys}@t.example>`, ...headers })
    .map(([name, value]) => `${name}: ${value}`)
    .join('\r\n')}\r\n\r\n${body}\r\n`;
const passed = (domain: string) => ({
  'Authentication-Results': `mx.example; dmarc=pass header.from=${domain}`,
});

async function arrive(text: string, auth: 'pass' | 'fail' = 'pass') {
  const { deliveryId } = await acceptInbound(server.deps, owner, {
    key: `${++keys}.eml`,
    from: 'bounce@example.com',
    to: 'me@example.org',
    receivedAt: new Date(Date.UTC(2026, 11, 1, 0, 0, ++keys)),
    auth: { spf: auth, dkim: auth, dmarc: auth },
    raw: async () => new TextEncoder().encode(text),
  });
  return (await indexDelivery(server.deps, deliveryId)).messageId as string;
}
async function sent(to: string) {
  const text = eml({ From: 'me@example.org', To: to, Subject: `to ${to}` });
  const { deliveryId } = await acceptImport(
    server.deps,
    owner,
    new TextEncoder().encode(text),
    { folder: 'Sent', fromSent: true },
    new Date(Date.UTC(2026, 10, 1, 0, 0, ++keys)),
  );
  await indexDelivery(server.deps, deliveryId);
}

const get = async <T>(path: string) => jsonOf<T>(await browser.request(path));
const view = (id: string) => get<MessageView>(`/api/messages/${id}`);
const thread = async (id: string, query = '') => {
  const { threadId } = await view(id);
  return get<ThreadView>(`/api/threads/${threadId}${query}`);
};
const listed = async (subject: string) =>
  (await get<{ items: Listed[] }>('/api/threads?folder=inbox&limit=100')).items.find(
    (item) => item.subject === subject,
  ) as Listed;

beforeAll(async () => {
  server = await harness();
  browser = server.browser();
  await browser.claim('Arin Example');
  owner = (await server.db.selectFrom('users').select('id').executeTakeFirstOrThrow()).id;
  await browser.post('/api/addresses', { address: 'me@example.org' });
  await sent('Noi Srisai <noi@friends.example>');
});
afterAll(() => server.close());

const PHISH = `<p><a href="https://verify-login.example/a">Verify my password</a></p>
  <form action="https://verify-login.example/f"><button formaction="https://verify-login.example/g">Go</button></form>
  <map name="m"><area href="https://verify-login.example/m"></map>`;
const trick = (from: string, subject: string) =>
  eml(
    { From: from, Subject: subject, 'Content-Type': 'text/html', ...passed('login.example') },
    PHISH,
  );

describe('a mail that passes itself off', () => {
  it.each([
    ['a name showing another address', '"support@bank.example" <x@verify-login.example>'],
    ['the name of somebody he writes to', 'Noi  Srisai <noi@login.example>'],
    ['that name with a hidden mark in it', 'Noi Sri\u200Bsai <noi@login.example>'],
    ['the owner’s own name', 'Arin Example <arin@login.example>'],
  ])('is shown by its address: %s', async (subject, from) => {
    const id = await arrive(trick(from, subject));
    const address = /<(.*)>/.exec(from)?.[1];
    const claimed = from.slice(0, from.indexOf('<')).trim().replaceAll('"', '');
    const message = await view(id);
    expect(message.marks.suspicious).toBe(true);
    expect(message.from).toMatchObject({ name: null, address });
    expect(message.from.claimed?.replace(/\s+/g, ' ')).toBe(claimed.replace(/\s+/g, ' '));
    // The row and the header say the same.
    expect((await thread(id)).messages.at(-1)?.from).toEqual(message.from);
    expect((await listed(subject)).people).toEqual([{ ...message.from, you: false }]);
  });

  it('has no target left in it, and says where each link went', async () => {
    const id = await arrive(trick('"support@bank.example" <y@verify-login.example>', 'Targets'));
    const message = await view(id);
    expect(message.html).toContain('Verify my password');
    expect(message.html).not.toMatch(/verify-login|\bhref=|\baction=|<area/i);
    expect(message.linksOff).toEqual({
      links: [
        { text: 'Verify my password', target: 'https://verify-login.example/a' },
        { text: '', target: 'https://verify-login.example/m' },
      ],
      more: 0,
    });
  });

  it('is one too when the sender check failed, whatever the name says', async () => {
    const id = await arrive(trick('Sam <sam@somewhere.example>', 'Failed'), 'fail');
    const message = await view(id);
    expect(message.marks).toMatchObject({ suspicious: true, unverified: true });
    expect(message.from).toEqual({ name: 'Sam', address: 'sam@somewhere.example' });
    expect(message.linksOff?.links).toHaveLength(2);
  });

  it('leaves the real contact and ordinary senders alone', async () => {
    for (const from of ['Noi Srisai <noi@friends.example>', 'Sam <sam@somewhere.example>']) {
      const id = await arrive(
        eml(
          { From: from, Subject: from, 'Content-Type': 'text/html', ...passed('friends.example') },
          PHISH,
        ),
      );
      const message = await view(id);
      expect(message.marks.suspicious).toBe(false);
      expect(message.linksOff).toBeNull();
      expect(message.html).toContain('href="https://verify-login.example/a"');
    }
  });

  it('switches at once when the owner comes to know the sender, and back', async () => {
    const id = await arrive(trick('Noi Srisai <noi.work@login.example>', 'New address'));
    expect((await view(id)).linksOff).not.toBeNull();
    const { person_id } = await server.db
      .selectFrom('person_addresses')
      .select('person_id')
      .where('address_key', '=', 'noi.work@login.example')
      .executeTakeFirstOrThrow();
    const accept = (accepted: boolean) =>
      server.db.updateTable('people').set({ accepted }).where('id', '=', person_id).execute();
    await accept(true);
    const known = await view(id);
    expect(known.marks.suspicious).toBe(false);
    expect(known.linksOff).toBeNull();
    expect(known.from).toEqual({ name: 'Noi Srisai', address: 'noi.work@login.example' });
    await accept(false);
    expect((await view(id)).linksOff).not.toBeNull();
  });
});

describe('how much at once', () => {
  it('pages a long conversation, the newest first', async () => {
    let first = '';
    let last = '';
    for (let i = 0; i < 45; i++) {
      last = await arrive(
        eml(
          {
            From: 'Sam <sam@somewhere.example>',
            Subject: 'Re: long',
            'Message-ID': `<long${i}@t.example>`,
            ...(i > 0 && { 'In-Reply-To': `<long${i - 1}@t.example>` }),
            ...passed('somewhere.example'),
          },
          `Number ${i}.`,
        ),
      );
      first ||= last;
    }
    const newest = await thread(last);
    expect(newest.messages.map((m) => m.preview)).toEqual(
      Array.from({ length: 20 }, (_, i) => `Number ${25 + i}.`),
    );
    const older = await thread(last, `?before=${newest.earlier}`);
    expect(older.messages[0]?.preview).toBe('Number 5.');
    const oldest = await thread(last, `?before=${older.earlier}`);
    expect(oldest.messages.map((m) => m.id)).toContain(first);
    expect(oldest.messages).toHaveLength(5);
    expect(oldest.earlier).toBeNull();
  }, 60_000);

  it('lists only so many of a message’s recipients, and says how many more', async () => {
    const many = Array.from({ length: 300 }, (_, i) => `p${i}@many.example`).join(', ');
    const id = await arrive(
      eml({ From: 'Sam <sam@somewhere.example>', To: many, Cc: many, Subject: 'Many' }),
    );
    const [summary] = (await thread(id)).messages;
    expect(summary?.to).toHaveLength(10);
    expect(summary?.unlisted).toBe(580);
    const message = await view(id);
    expect(message.to).toHaveLength(100);
    expect(message.unlisted).toBe(400);
  });

  const pictures = (count: number, bytes: number, shown = count, disposition = 'inline') => {
    const data = Buffer.alloc(bytes, 1).toString('base64');
    const parts = Array.from(
      { length: count },
      (_, i) =>
        `--b\r\nContent-Type: image/png\r\nContent-Disposition: ${disposition}; filename="p${i}.png"\r\nContent-ID: <p${i}>\r\nContent-Transfer-Encoding: base64\r\n\r\n${data}\r\n`,
    );
    return eml(
      {
        From: 'Sam <sam@somewhere.example>',
        Subject: `pictures ${count}`,
        'Content-Type': 'multipart/related; boundary=b',
      },
      `--b\r\nContent-Type: text/html\r\n\r\n<p>Look${Array.from({ length: shown }, (_, i) => `<img src="cid:p${i}">`).join('')}</p>\r\n${parts.join('')}--b--`,
    );
  };

  it('serves pictures one by one, and none of a mail with too many', async () => {
    const some = await view(await arrive(pictures(100, 10)));
    expect(some.picturesTooLarge).toBe(false);
    const one = await browser.request(`/api/attachments/${some.attachments[0]?.id}`);
    expect(one.status).toBe(200);
    expect(one.headers.get('content-type')).toBe('image/png');
    const many = await view(await arrive(pictures(101, 10)));
    expect(many.picturesTooLarge).toBe(true);
    expect((await browser.request(`/api/attachments/${many.attachments[0]?.id}`)).status).toBe(413);
    expect((await browser.request(`/api/messages/${many.id}/raw`)).status).toBe(200);
  });

  it('never refuses a file that is only attached, Content-ID or not', async () => {
    // As a webmail attaches photographs: each with an id that nothing in the mail refers to.
    const photos = await view(await arrive(pictures(3, 8 * 1024 * 1024, 0, 'attachment')));
    expect(photos.picturesTooLarge).toBe(false);
    expect(photos.attachments.map((a) => a.inline)).toEqual([false, false, false]);
    const one = await browser.request(`/api/attachments/${photos.attachments[2]?.id}`);
    expect(one.status).toBe(200);
    expect((await one.arrayBuffer()).byteLength).toBe(8 * 1024 * 1024);
  });

  it('counts their size too', async () => {
    const heavy = await view(await arrive(pictures(3, 8 * 1024 * 1024)));
    expect(heavy.picturesTooLarge).toBe(true);
    expect((await browser.request(`/api/attachments/${heavy.attachments[0]?.id}`)).status).toBe(
      413,
    );
  }, 60_000);

  it('answers a cursor that says an impossible time with 400, not a fault', async () => {
    const id = await arrive(eml({ From: 'sam@somewhere.example', Subject: 'Cursor' }));
    const { threadId } = await view(id);
    for (const at of [
      '9999-99-99 00:00:00+00',
      '2026-02-30 00:00:00+00',
      '2026-01-01 00:00:00+99',
    ]) {
      const cursor = Buffer.from(`${at}|${threadId}`).toString('base64url');
      expect((await browser.request(`/api/threads?cursor=${cursor}`)).status, at).toBe(400);
      expect((await browser.request(`/api/threads/${threadId}?before=${cursor}`)).status, at).toBe(
        400,
      );
    }
  });
});
