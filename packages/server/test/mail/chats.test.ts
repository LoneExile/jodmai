/** What is made anew keeps what the owner chose, and who is one person is his word alone. */
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { reindexMail } from '../../src/cli/reindex.ts';
import { acceptImport, acceptInbound } from '../../src/ingest/accept.ts';
import { indexDelivery } from '../../src/ingest/index-message.ts';
import { assignMissingChats } from '../../src/ingest/runner.ts';
import { act } from '../../src/mail/actions.ts';
import { chooseForChat, mergePeople, splitAddress } from '../../src/mail/people.ts';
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

async function arrive(
  from: string,
  subject: string,
  more: string[] = [],
  dmarc: 'pass' | 'fail' = 'pass',
) {
  const id = `<${++keys}@mail.example>`;
  const text = [
    `From: ${from}`,
    'To: me@example.org',
    `Subject: ${subject}`,
    `Message-ID: ${id}`,
    ...more,
    '',
    'Hello.',
    '',
  ].join('\r\n');
  const { deliveryId } = await acceptInbound(server.deps, owner, {
    auth: { spf: dmarc, dkim: dmarc, dmarc },
    key: `${keys}.eml`,
    from: 'bounce@example.com',
    to: 'me@example.org',
    receivedAt: new Date(Date.UTC(2026, 10, 1, 0, keys)),
    raw: async () => new TextEncoder().encode(text),
  });
  return (await indexDelivery(server.deps, deliveryId)).messageId as string;
}

/** Every conversation as what it is between: the addresses of its members, and its mails. */
async function chats(): Promise<string[]> {
  const { rows } = await sql<{ line: string }>`
    select c.kind || ' ' || coalesce((
        select string_agg(a.address_key, ',' order by a.address_key) from chat_members k
          join person_addresses a on a.person_id = k.person_id where k.chat_id = c.id), '')
      || ': ' || (select string_agg(m.subject, ', ' order by m.received_at) from messages m
          where m.chat_id = c.id) as line
      from chats c
  `.execute(server.db);
  return rows.map((row) => row.line).sort();
}

const person = async (address: string) =>
  (
    await server.db
      .selectFrom('person_addresses')
      .select('person_id')
      .where('address_key', '=', address)
      .executeTakeFirstOrThrow()
  ).person_id;

/** All that must not change when mail is made anew. */
async function kept() {
  return {
    messages: await server.db
      .selectFrom('messages')
      .select(['id', 'fingerprint', 'wire_id', 'seen', 'starred', 'direction'])
      .orderBy('id')
      .execute(),
    labels: await server.db
      .selectFrom('message_labels')
      .select(['message_id', 'label_id'])
      .orderBy('message_id')
      .orderBy('label_id')
      .execute(),
    bcc: await server.db
      .selectFrom('message_participants')
      .select(['message_id', 'address'])
      .where('role', '=', 'bcc')
      .orderBy('message_id')
      .orderBy('address')
      .execute(),
  };
}

describe('mail made anew', () => {
  it('keeps every id, mark, label and blind copy, and his conversations', async () => {
    const first = await arrive('Ann <ann@example.com>', 'Lunch');
    await arrive('Ann <ann@example.com>', 'Offers', ['List-Unsubscribe: <mailto:x@example.com>']);
    await act(server.db, owner, { target: { messageIds: [first] }, action: 'read', upTo: 100 });
    await act(server.db, owner, { target: { messageIds: [first] }, action: 'star', upTo: 100 });
    const draft = await jsonOf<{ id: string; version: number }>(
      await browser.post('/api/drafts', {
        to: [{ address: 'ann@example.com' }],
        bcc: [{ address: 'secret@example.net' }],
        subject: 'Sent with a blind copy',
        text: 'Hi',
      }),
    );
    server.clock.now = new Date(server.clock.now.getTime() + 1000);
    const before = { kept: await kept(), chats: await chats() };
    expect(await reindexMail(server.deps, owner, null)).toBe(0);
    expect(await kept()).toEqual(before.kept);
    expect(await chats()).toEqual(before.chats);
    expect(draft.id).toBeTruthy();
  });

  it('keeps names, blocks and what he chose for a conversation', async () => {
    await arrive('Ann <ann@example.com>', 'Lunch');
    const ann = await person('ann@example.com');
    await server.db
      .updateTable('people')
      .set({ name: 'Annie', name_locked: true, blocked: true })
      .where('id', '=', ann)
      .execute();
    await server.db
      .insertInto('chat_prefs')
      .values({
        owner_id: owner,
        key: `talk:${ann}`,
        notify: 'never',
        category: null,
        archived_up_to: 7,
      })
      .execute();
    await reindexMail(server.deps, owner, null);
    expect(
      await server.db
        .selectFrom('people')
        .select(['name', 'blocked'])
        .where('id', '=', ann)
        .executeTakeFirst(),
    ).toEqual({ name: 'Annie', blocked: true });
    const prefs = await server.db
      .selectFrom('chat_prefs as p')
      .innerJoin('chats as c', 'c.key', 'p.key')
      .select(['p.notify', 'p.archived_up_to'])
      .executeTakeFirst();
    expect(prefs).toEqual({ notify: 'never', archived_up_to: 7 });
  });
});

describe('who is who', () => {
  it('never makes one person of two by their name', async () => {
    await arrive('Ann Lee <ann@example.com>', 'Lunch');
    await arrive('Ann Lee <ann.lee@evil.test>', 'Money');
    expect(await chats()).toEqual([
      'direct ann.lee@evil.test: Money',
      'direct ann@example.com: Lunch',
    ]);
  });

  it('joins two on his word, keeps what he chose, and parts them again', async () => {
    await arrive('Ann <ann@example.com>', 'Lunch');
    await arrive('Ann at work <ann@work.example>', 'Report');
    const apart = await chats();
    const home = await person('ann@example.com');
    const work = await person('ann@work.example');
    await server.db
      .insertInto('chat_prefs')
      .values({
        owner_id: owner,
        key: `talk:${work}`,
        notify: 'always',
        category: null,
        archived_up_to: null,
      })
      .execute();
    expect(
      await server.db.transaction().execute((trx) => mergePeople(trx, owner, home, work)),
    ).toBe(true);
    expect(await chats()).toEqual(['direct ann@example.com,ann@work.example: Lunch, Report']);
    expect(await server.db.selectFrom('chat_prefs').select('key').execute()).toEqual([
      { key: `talk:${home}` },
    ]);
    const parted = await server.db
      .transaction()
      .execute((trx) => splitAddress(trx, owner, home, 'Ann@Work.example'));
    expect(parted).not.toBeNull();
    expect(await chats()).toEqual(apart);
    // Nothing is left to part of one address, and nobody else's is taken.
    const again = await server.db
      .transaction()
      .execute((trx) => splitAddress(trx, owner, home, 'ann@example.com'));
    expect(again).toBeNull();
  });
});

/** A mail of his, as his Sent folder had it. */
async function wrote(to: string, subject: string) {
  const text = `From: me@example.org\r\nTo: ${to}\r\nSubject: ${subject}\r\nMessage-ID: <${++keys}@mail.example>\r\n\r\nHello.\r\n`;
  const { deliveryId } = await acceptImport(
    server.deps,
    owner,
    new TextEncoder().encode(text),
    { folder: 'Sent', fromSent: true },
    new Date(Date.UTC(2026, 10, 1, 0, keys)),
  );
  await indexDelivery(server.deps, deliveryId);
}

describe('who a mail stands with, once more is known', () => {
  it('sets apart a forged mail that came before he wrote to whom it claims to be', async () => {
    await arrive('Cy <cy@example.com>', 'Pay me', [], 'fail');
    expect(await chats()).toEqual(['direct cy@example.com: Pay me']);
    await wrote('cy@example.com', 'Lunch?');
    expect((await chats()).filter((line) => line.startsWith('direct'))).toEqual([
      'direct cy@example.com: Lunch?',
    ]);
    expect((await chats()).some((line) => line.startsWith('unverified'))).toBe(true);
  });

  it('keeps a mail of somebody outside a thread with them after they are joined to another', async () => {
    const first = `${keys + 1}@mail.example`;
    await arrive('ann@example.com', 'Lunch');
    await arrive('eve@example.com', 'Me too', [`In-Reply-To: <${first}>`]);
    await arrive('eve@work.example', 'Report');
    const home = await person('eve@example.com');
    const work = await person('eve@work.example');
    await server.db.transaction().execute((trx) => mergePeople(trx, owner, work, home));
    expect(await chats()).toContain('newcomer eve@example.com,eve@work.example: Me too');
  });

  // As a code host's notices are: the address to answer at stands in List-Post alone.
  it('places list mail whose posting address is nowhere else on it', async () => {
    await arrive('dee@example.com', 'Review wanted', [
      'List-Id: <repo.lists.example>',
      'List-Post: <mailto:reply+abc@reply.lists.example>',
    ]);
    expect(await chats()).toEqual(['list : Review wanted']);
  });

  it('sets apart a forged answer from outside a thread once he writes to whom it claims', async () => {
    const first = `${keys + 1}@mail.example`;
    await arrive('ann@example.com', 'Lunch');
    await arrive('cy@example.com', 'Pay me', [`In-Reply-To: <${first}>`], 'fail');
    expect(await chats()).toContain('newcomer cy@example.com: Pay me');
    await wrote('cy@example.com', 'Hi');
    expect((await chats()).filter((line) => line.startsWith('newcomer'))).toEqual([]);
    expect((await chats()).some((line) => line.startsWith('unverified'))).toBe(true);
  });

  it('keeps what he chose for a conversation of many when two of them are joined', async () => {
    const many = Array.from({ length: 12 }, (_, i) => `p${i}@example.com`);
    await arrive('ann@example.com', 'Plans', [`Cc: ${many.join(', ')}`]);
    const { id: chat } = await server.db.selectFrom('chats').select('id').executeTakeFirstOrThrow();
    await server.db
      .transaction()
      .execute((trx) => chooseForChat(trx, owner, chat, { notify: 'never' }));
    await server.db.transaction().execute(async (trx) => {
      const [one, two] = [await person('p1@example.com'), await person('p2@example.com')];
      await mergePeople(trx, owner, one, two);
    });
    const chosen = await server.db
      .selectFrom('chats as c')
      .innerJoin('chat_prefs as p', 'p.key', 'c.key')
      .select('p.notify')
      .execute();
    expect(chosen).toEqual([{ notify: 'never' }]);
  });

  it('takes an address he adds later out of the conversations it was somebody in', async () => {
    await arrive('ann@example.com', 'Both', ['Cc: me+shop@example.net']);
    await arrive('bo@example.com', 'Tagged', ['Cc: other+news@example.net']);
    expect(await chats()).toEqual([
      'group ann@example.com,me+shop@example.net: Both',
      'group bo@example.com,other+news@example.net: Tagged',
    ]);
    // One he names without the tag it came with, and one with it.
    await browser.post('/api/addresses', { address: 'me@example.net', kind: 'external' });
    await browser.post('/api/addresses', { address: 'other+news@example.net', kind: 'external' });
    // The indexer places them.
    await assignMissingChats(server.db, { info: () => {}, error: () => {} });
    expect(await chats()).toEqual([
      'direct ann@example.com: Both',
      'direct bo@example.com: Tagged',
    ]);
  });

  it('puts the other threads in conversations when one cannot be', async () => {
    await arrive('ann@example.com', 'Boom');
    await arrive('bo@example.com', 'Fine');
    await server.db.updateTable('messages').set({ chat_id: null }).execute();
    await server.db.deleteFrom('chats').execute();
    await sql`create function refuse() returns trigger language plpgsql as
      $$ begin raise exception 'no'; end $$`.execute(server.db);
    await sql`create trigger refuse before update of chat_id on messages for each row
      when (new.subject = 'Boom') execute function refuse()`.execute(server.db);
    const failed = new Set<string>();
    const log = { info: () => {}, error: () => {} };
    expect(await assignMissingChats(server.db, log, failed)).toBe(2);
    expect(await chats()).toEqual(['direct bo@example.com: Fine']);
    expect(failed.size).toBe(1);
    expect(await assignMissingChats(server.db, log, failed)).toBe(0);
  });
});
