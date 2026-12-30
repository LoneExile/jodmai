import { readdir, readFile } from 'node:fs/promises';
import type { Listed, MessageView, Settings, SpamTally } from '@jodmai/core/api';
import { parseMail } from '@jodmai/core/mime';
import { cloudflareChecks } from '@jodmai/providers/cloudflare/inbound';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { acceptImport, acceptInbound } from '../../src/ingest/accept.ts';
import { type IndexDeps, indexDelivery } from '../../src/ingest/index-message.ts';
import { seedLessons } from '../../src/mail/spam.ts';
import { type Browser, type Harness, harness, jsonOf } from '../auth/app.ts';

let server: Harness;
let browser: Browser;
let owner: string;
let keys = 0;

const PASS = 'spf=pass smtp.mailfrom=shop.example; dkim=pass header.d=shop.example; dmarc=pass';
const FAIL = 'spf=fail smtp.mailfrom=shop.example; dkim=none; dmarc=fail';

type Sent = {
  from?: string;
  subject?: string;
  body?: string;
  verdicts?: string;
  score?: number;
  id?: string;
  more?: string[];
};

/** The lines Cloudflare puts on top of what it hands on. */
const written = (verdicts: string, score: number) => [
  'Received: from out.shop.example by mx.cloudflare.net; Tue, 1 Dec 2026 00:00:00 +0000',
  'ARC-Seal: i=1; a=rsa-sha256; cv=none; d=email.example; b=x',
  'ARC-Message-Signature: i=1; a=rsa-sha256; d=email.example; b=x',
  `ARC-Authentication-Results: i=1; mx.cloudflare.net; ${verdicts}`,
  'Received-SPF: pass (mx.cloudflare.net)',
  `Authentication-Results: mx.cloudflare.net; ${verdicts}`,
  `X-CF-SpamH-Score: ${score}`,
];

/** A mail as Cloudflare hands it on: its own lines on top, then the sender's. */
function delivered({
  from = 'Deals <deals@shop.example>',
  subject = 'Hello',
  body = 'Hello.',
  verdicts = PASS,
  score = 0,
  id,
  more = [],
}: Sent) {
  const lines = [
    ...written(verdicts, score),
    'Received: from client.shop.example by out.shop.example',
    `From: ${from}`,
    'To: me@example.org',
    `Subject: ${subject}`,
    `Message-ID: <${id ?? `${++keys}@test.example`}>`,
    'Content-Type: text/plain; charset=utf-8',
    ...more,
  ];
  return new TextEncoder().encode(`${lines.join('\r\n')}\r\n\r\n${body}\r\n`);
}

const deps = (): IndexDeps => ({
  ...server.deps,
  trustedAuthServId: 'mx.cloudflare.net',
  receivingChecks: cloudflareChecks,
});

async function arrive(sent: Sent | Uint8Array, how: IndexDeps = deps()) {
  const raw = sent instanceof Uint8Array ? sent : delivered(sent);
  const { deliveryId } = await acceptInbound(how, owner, {
    key: `${++keys}.eml`,
    from: 'bounce@shop.example',
    to: 'me@example.org',
    receivedAt: new Date(Date.UTC(2026, 11, 1, 0, keys)),
    raw: async () => raw,
  });
  return (await indexDelivery(how, deliveryId)).messageId as string;
}

async function imported(sent: Sent, folder: string, fromSent = false) {
  const { deliveryId } = await acceptImport(
    deps(),
    owner,
    delivered(sent),
    { folder, fromSent },
    new Date(Date.UTC(2026, 10, 1, 0, ++keys)),
  );
  return (await indexDelivery(deps(), deliveryId)).messageId as string;
}

const get = <T>(path: string) => browser.request(path).then((r) => jsonOf<T>(r));
const view = (id: string) => get<MessageView>(`/api/messages/${id}`);
const inFolder = async (folder: string) =>
  (await get<{ items: Listed[] }>(`/api/threads?folder=${folder}`)).items.map((t) => t.subject);
const counts = () => get<{ inbox: number; junk: number }>('/api/folders');
const settings = (change: Partial<Settings>) =>
  browser.request('/api/settings', { method: 'PATCH', json: change });
const seq = async () => (await get<{ seq: number }>('/api/changes?since=0')).seq;
const act = async (action: string, ids: string[], undo = false) => {
  const response = await browser.post('/api/actions', {
    action,
    target: { messageIds: ids },
    upTo: await seq(),
    ...(undo && { undo: true }),
  });
  expect(response.status).toBe(200);
  return jsonOf<{ changed: string[] }>(response);
};
/** Everything taught, as the database holds it. */
const taught = async () => {
  const words = await server.db
    .selectFrom('spam_words')
    .select([sql<string>`encode(word, 'hex')`.as('word'), 'spam', 'good'])
    .orderBy('word')
    .execute();
  const lessons = await server.db
    .selectFrom('spam_lessons')
    .select(['message_id', 'kind', 'by_owner'])
    .orderBy('message_id')
    .execute();
  return { words, lessons };
};

beforeEach(async () => {
  server = await harness();
  browser = server.browser();
  await browser.claim('Arin Example');
  owner = (await server.db.selectFrom('users').select('id').executeTakeFirstOrThrow()).id;
  await browser.post('/api/addresses', { address: 'me@example.org' });
});

afterEach(async () => {
  await server.close();
});

const bad = { verdicts: FAIL, score: 4 };

describe('what it does with a mail', () => {
  it('only says so by default: the mail stays in the inbox, with its reasons', async () => {
    expect((await get<Settings>('/api/settings')).spam).toBe('mark');
    const id = await arrive({ subject: 'Act now', ...bad });
    expect((await view(id)).spam).toEqual([
      'The sender could not be verified.',
      'Cloudflare scored it 4 of 5.',
    ]);
    expect(await inFolder('inbox')).toEqual(['Act now']);
    expect(await counts()).toMatchObject({ junk: 0 });
  });

  it('files into Spam when told to, without a notification, and counts it there', async () => {
    await settings({ spam: 'file' });
    await arrive({ subject: 'Act now', ...bad });
    expect(await inFolder('inbox')).toEqual([]);
    expect(await inFolder('junk')).toEqual(['Act now']);
    expect(await counts()).toMatchObject({ inbox: 0, junk: 1 });
    expect(await server.db.selectFrom('notifications').selectAll().execute()).toEqual([]);
  });

  it('does nothing at all when off', async () => {
    await settings({ spam: 'off' });
    const id = await arrive({ ...bad });
    expect((await view(id)).spam).toBeUndefined();
    const row = await server.db.selectFrom('messages').select('spam').executeTakeFirstOrThrow();
    expect(row.spam).toBeNull();
  });

  it('refuses a choice there is not', async () => {
    expect((await settings({ spam: 'delete' as never })).status).toBe(400);
  });

  it('never marks for one technical fault', async () => {
    await settings({ spam: 'file' });
    await arrive({ subject: 'Only unverified', verdicts: FAIL });
    await arrive({ subject: 'Only scored', score: 5 });
    await arrive({ subject: 'Only called junk', more: ['X-Spam-Flag: YES'] });
    expect(await inFolder('junk')).toEqual([]);
  });

  it('never files mail of somebody he has written to', async () => {
    await settings({ spam: 'file' });
    await imported(
      { from: 'me@example.org', subject: 'Order', more: ['Cc: deals@shop.example'] },
      'Sent',
      true,
    );
    const id = await arrive({ subject: 'Act now', ...bad });
    expect((await view(id)).spam).toBeUndefined();
    expect(await inFolder('junk')).toEqual([]);
  });

  it('never files a reply in a conversation he wrote in', async () => {
    await settings({ spam: 'file' });
    await imported(
      { from: 'me@example.org', subject: 'Order', id: 'mine@example.org' },
      'Sent',
      true,
    );
    await arrive({
      from: 'other@elsewhere.example',
      subject: 'Re: Order',
      ...bad,
      more: ['In-Reply-To: <mine@example.org>'],
    });
    expect(await inFolder('junk')).toEqual([]);
  });

  it('judges an accepted sender again once he calls a newer mail of theirs spam', async () => {
    await settings({ spam: 'file' });
    await act('notJunk', [await arrive({ subject: 'Act now', ...bad })]);
    const trusted = await arrive({ subject: 'Again', ...bad });
    expect(await inFolder('junk')).toEqual([]);
    await act('junk', [trusted]);
    await arrive({ subject: 'Once more', ...bad });
    expect(await inFolder('junk')).toContain('Once more');
  });

  it('never files his own mail from another address of his', async () => {
    await settings({ spam: 'file' });
    await browser.post('/api/addresses', { address: 'work@shop.example' });
    await arrive({
      from: 'Arin <work@shop.example>',
      subject: 'To myself',
      score: 4,
      more: ['X-Spam-Flag: YES'],
    });
    expect(await inFolder('junk')).toEqual([]);
  });

  it('does not accept a blocked sender on Not spam, so unblocking trusts nobody', async () => {
    const { sender } = await view(await arrive({ subject: 'One' }));
    await browser.post(`/api/people/${sender?.personId}/block`);
    await act('notJunk', [await arrive({ subject: 'Two' })]);
    const person = await server.db
      .selectFrom('people')
      .select(['accepted', 'blocked'])
      .where('id', '=', sender?.personId as string)
      .executeTakeFirstOrThrow();
    expect(person).toEqual({ accepted: false, blocked: true });
  });

  it('says why blocked mail is in Spam', async () => {
    const first = await arrive({ subject: 'One' });
    const { sender } = await view(first);
    await browser.post(`/api/people/${sender?.personId}/block`);
    const next = await arrive({ subject: 'Two' });
    expect((await view(next)).spam).toEqual(['You blocked this sender.']);
    expect(await inFolder('junk')).toContain('Two');
  });

  it('lets the mail through when the filter fails, and says so in the health check', async () => {
    await settings({ spam: 'file' });
    const broken: IndexDeps = {
      ...deps(),
      receivingChecks: () => {
        throw new Error('broken');
      },
    };
    await arrive({ subject: 'Act now', ...bad }, broken);
    expect(await inFolder('inbox')).toEqual(['Act now']);
    const row = await server.db.selectFrom('messages').select('spam').executeTakeFirstOrThrow();
    expect(row.spam).toEqual({ failed: true });
    const health = await get<{ warnings: string[] }>('/api/health');
    expect(health.warnings).toContain('the spam filter did not finish on some mail of today');
  });

  it('judges no mail that is brought in', async () => {
    await settings({ spam: 'file' });
    await imported({ subject: 'Old', ...bad }, 'Inbox');
    expect(await inFolder('inbox')).toEqual(['Old']);
    const row = await server.db.selectFrom('messages').select('spam').executeTakeFirstOrThrow();
    expect(row.spam).toBeNull();
  });
});

describe('mail that must never be marked', () => {
  /** Test mails written to deceive, which the filter may well mark. */
  const DECEPTIVE = new Set(['lookalike-domain.eml', 'spoofed-name.eml']);

  it('marks none of the ordinary test mails as Cloudflare delivers them', async () => {
    await settings({ spam: 'file' });
    const corpus = new URL('../../../../test/corpus/', import.meta.url);
    const names = (await readdir(corpus)).filter((name) => name.endsWith('.eml'));
    for (const name of names.filter((name) => !DECEPTIVE.has(name))) {
      const original = await readFile(new URL(name, corpus));
      const domain = (await parseMail(original)).from?.address.split('@')[1] ?? 'a.example';
      const verdicts = `spf=pass smtp.mailfrom=${domain}; dmarc=pass header.from=${domain}`;
      const top = new TextEncoder().encode(`${written(verdicts, 0).join('\r\n')}\r\n`);
      await arrive(Buffer.concat([top, original]));
    }
    const marked = await server.db
      .selectFrom('messages')
      .select('subject')
      .where(sql<boolean>`spam ->> 'marked' = 'true' or spam ->> 'failed' = 'true'`)
      .execute();
    expect(marked).toEqual([]);
    expect(await inFolder('junk')).toEqual([]);
  }, 60_000);
});

describe('what it learns', () => {
  it('takes back with an undo exactly what Spam taught', async () => {
    const id = await arrive({ subject: 'Win a prize', body: 'รางวัลใหญ่ คลิกเลย' });
    const before = await taught();
    await act('junk', [id]);
    await act('junk', [id]);
    const after = await taught();
    expect(after.lessons).toEqual([{ message_id: id, kind: 'spam', by_owner: true }]);
    expect(after.words.every((word) => word.spam === 1 && word.good === 0)).toBe(true);
    await act('unjunk', [id], true);
    expect(await taught()).toEqual(before);
    expect(await inFolder('inbox')).toEqual(['Win a prize']);
  });

  it('forgets the mark, accepts the sender on Not spam, and undoes both', async () => {
    const id = await arrive({ subject: 'Act now', ...bad });
    const done = await act('notJunk', [id]);
    expect(done.changed).toEqual([id]);
    expect((await view(id)).spam).toBeUndefined();
    const person = () =>
      server.db
        .selectFrom('people')
        .select('accepted')
        .where('name', '=', 'Deals')
        .executeTakeFirstOrThrow();
    expect(await person()).toEqual({ accepted: true });
    const next = await arrive({ subject: 'Again', ...bad });
    expect((await view(next)).spam).toBeUndefined();

    await act('junk', done.changed, true);
    expect((await view(id)).spam).toHaveLength(2);
    expect(await person()).toEqual({ accepted: false });
    // It was never moved, and the undo moves it nowhere.
    expect(await inFolder('junk')).toEqual([]);
    expect((await taught()).lessons).toEqual([]);
  });

  it('keeps his newer word when the action before it is undone', async () => {
    const id = await arrive({ subject: 'Act now', ...bad });
    await act('junk', [id]);
    await act('notJunk', [id]);
    const said = await taught();
    await act('unjunk', [id], true);
    expect(await taught()).toEqual(said);
    expect(await inFolder('inbox')).toEqual(['Act now']);
  });

  it('learns from what was sent, kept and imported as spam, once each', async () => {
    await imported({ from: 'me@example.org', subject: 'sent words' }, 'Sent', true);
    await imported({ subject: 'kept words' }, 'Inbox');
    await imported({ subject: 'junk words' }, 'Spam');
    await imported({ subject: 'binned words' }, 'Trash');
    expect(await seedLessons(server.db, owner)).toBe(3);
    expect(await seedLessons(server.db, owner)).toBe(0);
    const { lessons } = await taught();
    expect(lessons.map((lesson) => lesson.kind).sort()).toEqual(['good', 'good', 'spam']);
  });

  it('files mail that reads like his spam once enough was taught, and keeps a tally', async () => {
    for (let i = 0; i < 30; i++) {
      await imported({ subject: `ลุ้นรางวัล ${i}`, body: 'คลิกรับรางวัลใหญ่ โบนัส jackpot' }, 'Spam');
      await imported({ subject: `meeting ${i}`, body: 'ประชุมพรุ่งนี้ agenda notes' }, 'Inbox');
    }
    while ((await seedLessons(server.db, owner)) > 0);
    await settings({ spam: 'file' });
    const spam = await arrive({ subject: 'รางวัลของคุณ', body: 'คลิกรับโบนัส jackpot' });
    const good = await arrive({ subject: 'agenda', body: 'ประชุมพรุ่งนี้' });
    expect((await view(spam)).spam?.[0]).toMatch(/^Reads like mail you marked as spam: /);
    expect(await inFolder('junk')).toHaveLength(31);
    expect((await view(good)).spam).toBeUndefined();

    await act('notJunk', [spam]);
    const tally = await get<SpamTally>('/api/spam');
    expect(tally).toEqual({
      days: 28,
      looked: 2,
      marked: 1,
      agreed: 0,
      disagreed: 1,
      kept: 0,
      missed: 0,
    });
  }, 60_000);
});
