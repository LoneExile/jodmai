import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assignMissingChats } from '../../src/ingest/runner.ts';
import { removeMail } from '../../src/ingest/thread.ts';
import { type Fixture, threadStore } from './thread-store.ts';

const [me, ann, bo, eve] = ['me', 'ann', 'bo', 'eve'].map((name) => `${name}@example.org`) as [
  string,
  string,
  string,
  string,
];

let store: Awaited<ReturnType<typeof threadStore>>;
beforeAll(async () => {
  store = await threadStore(me);
});
afterAll(async () => {
  await store.close();
});
beforeEach(async () => {
  for (const table of ['messages', 'threads', 'chats', 'chat_prefs', 'people'] as const) {
    await store.db.deleteFrom(table).execute();
  }
});

/** Each mail's conversation, by the mail's key; addresses stand for the people in its key. */
async function chats(): Promise<Record<string, string>> {
  const { rows } = await sql<{ fingerprint: string; key: string }>`
    select m.fingerprint, c.key from messages m join chats c on c.id = m.chat_id
  `.execute(store.db);
  const people = await store.db.selectFrom('person_addresses').selectAll().execute();
  const who = new Map(people.map((p) => [p.person_id, p.address.split('@')[0] as string]));
  return Object.fromEntries(
    rows.map((row) => [
      row.fingerprint,
      row.key.replace(/[\da-f]{8}-[\da-f-]{27}/g, (id) => who.get(id) ?? id),
    ]),
  );
}

const group: Fixture[] = [
  { key: 'plan', day: 1, from: ann, to: [me, bo] },
  { key: 'yes', day: 2, from: bo, to: [me, ann], cites: ['plan@id'], subject: 'Re: Lunch' },
  { key: 'aside', day: 3, from: ann, to: [me], cites: ['yes@id'], subject: 'Re: Lunch' },
  { key: 'late', day: 4, from: eve, to: [me], cites: ['plan@id'], subject: 'Re: Lunch' },
];

describe('conversations of Talk', () => {
  it('keeps a thread together, and takes out what was between two of them', async () => {
    for (const mail of group) await store.add(mail);
    const got = await chats();
    expect(got.plan).toBe(got.yes);
    expect(
      got.plan
        ?.replace(/^talk:/, '')
        .split(',')
        .sort(),
    ).toEqual(['ann', 'bo']);
    expect(got.aside).toBe('talk:ann');
    expect(got.late).toBe('new:eve');
  });

  it('puts whatever has none into one, as after an update', async () => {
    for (const mail of group) await store.add(mail);
    const before = await chats();
    await store.db.updateTable('messages').set({ chat_id: null }).execute();
    await store.db.deleteFrom('chats').execute();
    await assignMissingChats(store.db, { info: () => {}, error: () => {} });
    expect(await chats()).toEqual(before);
    const loose = await store.db
      .selectFrom('messages')
      .select('id')
      .where('chat_id', 'is', null)
      .execute();
    expect(loose).toEqual([]);
  });

  it('drops a conversation with its last mail and keeps what was chosen for it', async () => {
    for (const mail of group) await store.add(mail);
    await store.db
      .insertInto('chat_prefs')
      .values({
        owner_id: store.ownerId,
        key: 'x',
        notify: 'never',
        category: null,
        archived_up_to: null,
      })
      .execute();
    const aside = await store.db
      .selectFrom('messages')
      .select('id')
      .where('fingerprint', '=', 'aside')
      .executeTakeFirstOrThrow();
    await store.db.transaction().execute((trx) => removeMail(trx, store.ownerId, [aside.id]));
    const keys = await store.db.selectFrom('chats').select('key').execute();
    expect(keys.filter((c) => c.key.startsWith('talk:') && !c.key.includes(','))).toEqual([]);
    expect(await store.db.selectFrom('chat_prefs').select('key').execute()).toEqual([{ key: 'x' }]);
  });
});
