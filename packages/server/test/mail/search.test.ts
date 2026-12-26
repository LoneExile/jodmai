/** Search: every operator, Thai inside words, literal signs, Spam and Bin, and whose mail. */
import type { SearchPage } from '@jodmai/core/api';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../../src/db/migrate.ts';
import { acceptImport, acceptInbound } from '../../src/ingest/accept.ts';
import { indexDelivery } from '../../src/ingest/index-message.ts';
import { type Browser, type Harness, harness, jsonOf } from '../auth/app.ts';

let server: Harness;
let browser: Browser;
let owner: string;
let keys = 0;

beforeEach(async () => {
  server = await harness();
  browser = server.browser();
  await browser.claim();
  await browser.post('/api/addresses', { address: 'me@example.org' });
  owner = (await server.db.selectFrom('users').select('id').executeTakeFirstOrThrow()).id;
});

afterEach(async () => {
  await server.close();
});

type Mail = {
  from?: string;
  to?: string;
  subject?: string;
  body?: string;
  date?: string;
  file?: string;
};

function eml({ from, to, subject, body, date, file }: Mail) {
  const head = [
    `From: ${from ?? 'Ann <ann@example.com>'}`,
    `To: ${to ?? 'me@example.org'}`,
    `Subject: ${subject ?? 'Lunch'}`,
    `Date: ${date ?? 'Sun, 1 Nov 2026 10:00:00 +0000'}`,
    `Message-ID: <${++keys}@mail.example>`,
    'MIME-Version: 1.0',
  ];
  const text = ['Content-Type: text/plain; charset=utf-8', '', body ?? 'Hello.', ''];
  if (!file) return [...head, ...text].join('\r\n');
  return [
    ...head,
    'Content-Type: multipart/mixed; boundary=b',
    '',
    '--b',
    ...text,
    '--b',
    'Content-Type: application/pdf',
    `Content-Disposition: attachment; filename*=utf-8''${encodeURIComponent(file)}`,
    '',
    'x',
    '--b--',
    '',
  ].join('\r\n');
}

/** A mail that arrived, or with `folder` one brought in by an import. */
async function arrive(mail: Mail, folder?: string) {
  const raw = new TextEncoder().encode(eml(mail));
  const at = new Date(mail.date ?? '2026-11-01T10:00:00Z');
  const { deliveryId } = folder
    ? await acceptImport(server.deps, owner, raw, { folder, fromSent: true }, at)
    : await acceptInbound(server.deps, owner, {
        auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
        key: `${++keys}.eml`,
        from: 'bounce@example.com',
        to: 'me@example.org',
        receivedAt: at,
        raw: async () => raw,
      });
  return (await indexDelivery(server.deps, deliveryId)).messageId as string;
}

const find = async (q: string, more = '', as = browser) =>
  jsonOf<SearchPage>(await as.request(`/api/search?q=${encodeURIComponent(q)}${more}`));
const subjects = async (q: string) => (await find(q)).items.map((item) => item.subject);

async function move(action: 'junk' | 'trash', messageId: string) {
  const upTo = (await find('@')).items.length + 1_000;
  const answer = await browser.post('/api/actions', {
    action,
    target: { messageIds: [messageId] },
    upTo,
  });
  expect(answer.status).toBe(200);
}

describe('what is found', () => {
  it('finds words anywhere in a mail, inside other words too, each of them', async () => {
    await arrive({ subject: 'ต้นมะม่วงออกดอกแล้ว', body: 'ลองดูสวนหลังบ้านสิ' });
    await arrive({ subject: 'Trip', body: 'The Noodlehouse in Nan', file: 'map-nan.pdf' });
    expect(await subjects('มะม่วง')).toEqual(['ต้นมะม่วงออกดอกแล้ว']);
    expect(await subjects('หลังบ้าน')).toEqual(['ต้นมะม่วงออกดอกแล้ว']);
    expect(await subjects('noodle nan')).toEqual(['Trip']);
    expect(await subjects('noodle มะม่วง')).toEqual([]);
    expect(await subjects('"in nan"')).toEqual(['Trip']);
    expect(await subjects('ann@example')).toHaveLength(2);
    expect(await subjects('map-nan.pdf')).toEqual(['Trip']);
  });

  it('takes %, _, backslash and quotes as they are', async () => {
    await arrive({ subject: 'Sale', body: '100% off_now C:\\new "quoted"' });
    await arrive({ subject: 'Other', body: '100 offXnow C:new quoted' });
    for (const q of ['100%', 'off_now', 'C:\\new', '%', '_']) {
      expect(await subjects(q), q).toEqual(['Sale']);
    }
  });

  it('narrows by each operator', async () => {
    await arrive({ subject: 'Old', date: 'Sat, 31 Oct 2026 20:00:00 +0000' });
    await arrive({
      from: 'Bo <bo@example.net>',
      to: 'me@example.org, Cy <cy@example.com>',
      subject: 'New',
      date: 'Mon, 2 Nov 2026 10:00:00 +0000',
      file: 'plan.pdf',
    });
    expect(await subjects('from:bo')).toEqual(['New']);
    expect(await subjects('to:cy@example')).toEqual(['New']);
    expect(await subjects('subject:ol')).toEqual(['Old']);
    expect(await subjects('has:attachment')).toEqual(['New']);
    expect(await subjects('before:2026-11-01')).toEqual(['Old']);
    expect(await subjects('after:2026-11-01')).toEqual(['New']);
    // 20:00 UTC on the 31st is the 1st in Bangkok.
    expect((await find('after:2026-11-01', '&tz=Asia/Bangkok')).items).toHaveLength(2);
    expect((await find('after:2026-11-01', '&tz=%27;drop')).items).toHaveLength(1);
    expect(await subjects('is:unread hello')).toEqual(['New', 'Old']);
    await server.db
      .updateTable('messages')
      .set({ seen: true })
      .where('subject', '=', 'New')
      .execute();
    expect(await subjects('is:unread hello')).toEqual(['Old']);
    expect(await subjects('label:nothing hello')).toEqual([]);
  });

  it('asks nothing for nothing', async () => {
    await arrive({});
    for (const q of ['', '  ', 'from:', 'in:spam']) expect((await find(q)).items, q).toEqual([]);
  });

  it('gives a line a conversation, newest first, page by page, with where it was found', async () => {
    for (const day of [1, 2, 3]) {
      await arrive({
        subject: `Note ${day}`,
        body: `${'padding '.repeat(20)}the needle of day ${day}`,
        date: `${['Sun', 'Mon', 'Tue'][day - 1]}, ${day} Nov 2026 10:00:00 +0000`,
      });
    }
    const first = await find('needle', '&limit=2');
    expect(first.items.map((item) => item.subject)).toEqual(['Note 3', 'Note 2']);
    expect(first.items[0]?.preview).toMatch(/^….{0,31}the needle of day 3/);
    const rest = await find('needle', `&limit=2&cursor=${first.next}`);
    expect(rest.items.map((item) => item.subject)).toEqual(['Note 1']);
    expect(rest.next).toBeNull();
  });

  it('lists the files and people that answer', async () => {
    const id = await arrive({ from: 'Noi Srisai <noi@example.com>', file: 'noi-route.pdf' });
    const found = await find('noi');
    expect(found.files).toMatchObject([{ filename: 'noi-route.pdf', size: 1, place: null }]);
    expect(found.people).toMatchObject([
      { person: { name: 'Noi Srisai', address: 'noi@example.com' } },
    ]);
    expect(found.items[0]).toMatchObject({ messageId: id, chatId: found.people[0]?.chatId });
  });
});

describe('Spam and Bin', () => {
  it('leaves them out, says how much is there, and marks it when asked for', async () => {
    await arrive({ subject: 'Kept', body: 'needle' });
    const spam = await arrive({ subject: 'Junked', body: 'needle', file: 'needle.pdf' });
    const binned = await arrive({ subject: 'Binned', body: 'needle' });
    await move('junk', spam);
    await move('trash', binned);

    const usual = await find('needle');
    expect(usual.items.map((item) => item.subject)).toEqual(['Kept']);
    expect(usual).toMatchObject({ away: 2, files: [] });
    const places = async (q: string) =>
      (await find(q)).items.map((item) => [item.subject, item.place]).sort();
    expect(await places('needle in:spam')).toEqual([['Junked', 'spam']]);
    expect(await places('needle in:bin')).toEqual([['Binned', 'bin']]);
    expect(await places('needle in:anywhere')).toEqual([
      ['Binned', 'bin'],
      ['Junked', 'spam'],
      ['Kept', null],
    ]);
    expect((await find('needle in:anywhere')).files).toMatchObject([{ place: 'spam' }]);
  });

  it('names nobody all of whose mail is there', async () => {
    const id = await arrive({ from: 'Pest <pest@example.com>' });
    await move('junk', id);
    expect((await find('pest')).people).toEqual([]);
  });
});

describe('mail taken in before there was a search', () => {
  it('is given the same text as new mail', async () => {
    await arrive({
      from: 'Noi <noi@example.com>',
      to: 'me@example.org, Cy <cy@example.com>',
      subject: 'ต้น\u200bมะม่วง',
      body: 'cafe\u0301 un\u00adder, \u201cwon\u2019t\u201d',
      file: 'route.pdf',
    });
    await arrive({ subject: '', body: '' });
    const texts = async () =>
      (await server.db.selectFrom('messages').select('search').orderBy('search').execute()).map(
        (row) => row.search,
      );
    const indexed = await texts();
    await sql`alter table messages drop column search`.execute(server.db);
    await sql`delete from schema_migrations where name = '0007_search'`.execute(server.db);
    await migrate(server.db);
    expect(await texts()).toEqual(indexed);
    expect(await subjects('ต้นมะม่วง under')).toEqual(['ต้น\u200bมะม่วง']);
    // Typed on a desk or on a phone.
    for (const q of [
      "won't",
      'won\u2019t',
      '\u201cunder, "won\u2019t\u201d',
      'before:0000-01-01 under',
    ]) {
      const found = await find(q);
      expect(found.items, q).toHaveLength(q.startsWith('before') ? 0 : 1);
    }
  });
});

describe('pictures shown in a mail', () => {
  it('are not found by their names', async () => {
    const raw = new TextEncoder().encode(
      [
        'From: Sam <sam@example.com>',
        'To: me@example.org',
        'Subject: Signed',
        'Message-ID: <signed@mail.example>',
        'MIME-Version: 1.0',
        'Content-Type: multipart/related; boundary=r',
        '',
        '--r',
        'Content-Type: text/html',
        '',
        '<p>Hi <img src="cid:sig"></p>',
        '--r',
        'Content-Type: image/png',
        'Content-ID: <sig>',
        'Content-Disposition: inline; filename="scribble.png"',
        '',
        'x',
        '--r--',
        '',
      ].join('\r\n'),
    );
    const { deliveryId } = await acceptImport(
      server.deps,
      owner,
      raw,
      { folder: 'Inbox', fromSent: false },
      new Date('2026-11-01T10:00:00Z'),
    );
    await indexDelivery(server.deps, deliveryId);
    expect(await subjects('signed')).toEqual(['Signed']);
    expect(await subjects('scribble')).toEqual([]);
  });
});

describe('whose mail', () => {
  it('never finds another owner’s', async () => {
    await arrive({ subject: 'Private needle', body: 'needle', file: 'needle.pdf' });
    const other = await server.db
      .insertInto('users')
      .values({ name: 'Cy', role: 'member' })
      .returning('id')
      .executeTakeFirstOrThrow();
    for (const table of ['messages', 'attachments', 'people'] as const) {
      await server.db.updateTable(table).set({ owner_id: other.id }).execute();
    }
    expect(await find('needle')).toMatchObject({ items: [], files: [], people: [], away: 0 });
    expect((await server.browser().request('/api/search?q=needle')).status).toBe(401);
  });
});

describe('Thai as it may be written', () => {
  it('finds sara am typed as its two signs, and Thai digits by the others', async () => {
    await arrive({ subject: 'น\u0e49\u0e33 ๑๒ ขวด' });
    await arrive({ subject: 'น\u0e4d\u0e49\u0e32 other' });
    for (const q of ['น\u0e49\u0e33', 'น\u0e4d\u0e49\u0e32', 'subject:น\u0e49\u0e33']) {
      expect((await subjects(q)).length, q).toBe(2);
    }
    for (const q of ['12', '๑๒']) expect(await subjects(q), q).toEqual(['น้ำ ๑๒ ขวด']);
  });
});

/** Runs `work` while nothing can be read of the mail. */
async function locked(work: () => Promise<void>) {
  await server.db.transaction().execute(async (trx) => {
    await sql`lock table messages in access exclusive mode`.execute(trx);
    await work();
  });
}

const kept = async () => {
  const { rows } = await sql<{ n: number }>`
    select count(*)::int as n from pg_stat_activity
    where datname = current_database() and wait_event_type = 'Lock'
  `.execute(server.db);
  return rows[0]?.n;
};

const asked = (q: string) => browser.request(`/api/search?q=${encodeURIComponent(q)}`);

describe('what a search may take', () => {
  it('refuses more than five filters of a field at once', async () => {
    const many = 'from:a to:b subject:c label:d from:e';
    expect((await asked(many)).status).toBe(200);
    const refused = await asked(`${many} to:f`);
    expect(refused.status).toBe(422);
    expect(await refused.json()).toEqual({ error: expect.stringContaining('at most 5') });
  });

  it('runs two at once, and lets the rest wait for their turn', async () => {
    await arrive({ subject: 'Waiting' });
    const all: Promise<Response>[] = [];
    await locked(async () => {
      for (let i = 0; i < 5; i++) all.push(Promise.resolve(asked('Waiting')));
      await expect.poll(kept).toBe(2);
      await new Promise((later) => setTimeout(later, 200));
      expect(await kept()).toBe(2);
    });
    expect((await Promise.all(all)).map((one) => one.status)).toEqual([200, 200, 200, 200, 200]);
  });

  it('gives up on a search that takes too long, and says so', async () => {
    await locked(async () => {
      const given = await asked('anything');
      expect(given.status).toBe(503);
      expect(await given.json()).toEqual({ error: expect.stringContaining('too long') });
    });
  }, 20_000);
});
