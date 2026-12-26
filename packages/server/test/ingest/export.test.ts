/** All mail out as mbox files, and into an empty app again as it was. */
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fsBlobStore } from '../../src/blobs/fs.ts';
import { exportMail } from '../../src/cli/export.ts';
import { importMail } from '../../src/cli/import.ts';
import { reindexMail } from '../../src/cli/reindex.ts';
import { createDb } from '../../src/db/client.ts';
import { migrate } from '../../src/db/migrate.ts';
import { acceptInbound } from '../../src/ingest/accept.ts';
import { type IndexDeps, indexDelivery } from '../../src/ingest/index-message.ts';
import { labelId } from '../../src/ingest/records.ts';
import { addAddress } from '../../src/mail/addresses.ts';
import { acceptPerson } from '../../src/mail/people.ts';
import { judgeMessage } from '../../src/mail/queries.ts';
import { createMailReader } from '../../src/mail/reader.ts';
import { addFile, createDraft } from '../../src/outbox/drafts.ts';
import { testDatabase } from '../database.ts';

let directory: string;
const closing: (() => Promise<unknown>)[] = [];

/** An app with nothing in it, its owner at me@example.org. */
async function app(name: string) {
  const database = await testDatabase();
  const db = createDb(database.url);
  await migrate(db);
  const logged: string[] = [];
  const deps: IndexDeps = {
    db,
    blobs: fsBlobStore(join(directory, name)),
    reader: createMailReader(),
    trustedAuthServId: 'mx.example',
    log: { info: (m) => void logged.push(m), error: (m) => void logged.push(m) },
  };
  closing.push(async () => {
    await deps.reader.close();
    await db.destroy();
    await database.drop();
  });
  const { id: owner } = await db
    .insertInto('users')
    .values({ name: 'Ann', role: 'owner' })
    .returning('id')
    .executeTakeFirstOrThrow();
  await addAddress(db, owner, 'me@example.org', false);
  return { deps, owner, logged };
}

type App = Awaited<ReturnType<typeof app>>;

const mail = (subject: string, from = 'bo@example.com', body = 'Hello.') =>
  [
    `From: ${from}`,
    `To: ${from === 'me@example.org' ? 'bo@example.com' : 'me@example.org'}`,
    `Subject: ${subject}`,
    `Message-ID: <${subject.replaceAll(' ', '.')}@example.com>`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    body,
    '',
  ].join('\r\n');

/** Lines that read as the start of another message, quoted once, twice or not yet. */
const TRICKY = [
  'From the start.',
  '>From a quote.',
  '>>From two.',
  'From bo@example.com Tue Dec  1 09:00:00 2026',
  'Subject: not one',
  'สวัสดี From here',
].join('\r\n');

/** What an app holds of its mail, message by message. */
async function held({ deps }: App) {
  const rows = await deps.db
    .selectFrom('messages')
    .select(['id', 'subject', 'direction', 'received_at', 'blob'])
    .orderBy('subject')
    .execute();
  const labels = await deps.db
    .selectFrom('message_labels')
    .innerJoin('labels', 'labels.id', 'label_id')
    .select(['message_id', 'system', 'name'])
    .execute();
  return rows.map(({ id, ...row }) => ({
    ...row,
    labels: labels
      .filter((label) => label.message_id === id)
      .map((label) => label.system ?? label.name)
      .sort(),
  }));
}

let source: App;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'export-'));
  source = await app('source');
  const line = (day: number) => `From bo@example.com Tue Dec  ${day} 09:00:00 2026`;
  const folders: Record<string, string[]> = {
    Inbox: [mail('in the inbox', 'bo@example.com', TRICKY), mail('two folders')],
    Sent: [mail('sent by me', 'me@example.org')],
    Work: [mail('two folders'), mail('filed only')],
    'Trips/North': [mail('nested')],
    Spam: [mail('junked')],
    Bin: [mail('binned')],
    Archive: [mail('put away')],
  };
  let day = 1;
  for (const [folder, mails] of Object.entries(folders)) {
    const path = join(directory, 'in', `${folder}.mbox`);
    await mkdir(join(path, '..'), { recursive: true });
    const quoted = mails.map((one) => one.replace(/^(>*From )/gm, '>$1'));
    await writeFile(path, quoted.map((one) => `${line(day++)}\n${one}\n`).join(''));
  }
  expect(await importMail(source.deps, source.owner, join(directory, 'in'), {})).toBe(0);
});

afterAll(async () => {
  for (const close of closing) await close();
  await rm(directory, { recursive: true, force: true });
});

describe('export', () => {
  it('comes back into an empty app with every message, date and folder, byte for byte', async () => {
    const out = join(directory, 'out');
    expect(await exportMail(source.deps, source.owner, out)).toBe(0);
    expect((await readdir(out, { recursive: true })).sort()).toEqual([
      'Archive.mbox',
      'Bin.mbox',
      'Inbox.mbox',
      'Sent.mbox',
      'Spam.mbox',
      'Trips',
      'Trips/North.mbox',
      'Work.mbox',
      'jodmai-state.jsonl',
    ]);
    const target = await app('target');
    expect(await importMail(target.deps, target.owner, out, {})).toBe(0);
    const before = await held(source);
    expect(before).toHaveLength(8);
    expect(before.find((one) => one.subject === 'two folders')?.labels).toEqual(['Work', 'inbox']);
    expect(await held(target)).toEqual(before);
  });

  it('keeps a label named as a folder of its own apart from that folder', async () => {
    const own = await app('named');
    const file = join(directory, 'named.mbox');
    await writeFile(file, `From bo@example.com Tue Dec  1 09:00:00 2026\n${mail('a label')}\n`);
    expect(await importMail(own.deps, own.owner, file, {})).toBe(0);
    const { id } = await own.deps.db.selectFrom('messages').select('id').executeTakeFirstOrThrow();
    // Labels he made himself may be named anything.
    for (const name of ['Inbox', 'Archive', 'old/Sent', '../up']) {
      const label = await own.deps.db
        .insertInto('labels')
        .values({ owner_id: own.owner, name })
        .returning('id')
        .executeTakeFirstOrThrow();
      await own.deps.db
        .insertInto('message_labels')
        .values({ message_id: id, label_id: label.id, owner_id: own.owner })
        .execute();
    }
    const out = join(directory, 'out-named');
    expect(await exportMail(own.deps, own.owner, out)).toBe(0);
    expect((await readdir(out, { recursive: true })).sort()).toEqual([
      'Archive (label).mbox',
      'Inbox (label).mbox',
      // Nothing leads out of the directory.
      '_.',
      '_./up.mbox',
      'jodmai-state.jsonl',
      'named.mbox',
      'old',
      'old/Sent (label).mbox',
    ]);
  });

  it('keeps labels that differ in capitals alone in files of their own', async () => {
    const own = await app('capitals');
    const file = join(directory, 'capitals.mbox');
    await writeFile(file, `From bo@example.com Tue Dec  1 09:00:00 2026\n${mail('cased')}\n`);
    expect(await importMail(own.deps, own.owner, file, {})).toBe(0);
    const { id } = await own.deps.db.selectFrom('messages').select('id').executeTakeFirstOrThrow();
    for (const name of ['Work', 'work']) {
      const label = await labelId(own.deps.db, own.owner, { name });
      await own.deps.db
        .insertInto('message_labels')
        .values({ message_id: id, label_id: label, owner_id: own.owner })
        .execute();
    }
    const out = join(directory, 'out-capitals');
    expect(await exportMail(own.deps, own.owner, out)).toBe(0);
    const names = (await readdir(out)).map((name) => name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
  });

  it('leaves out what has not gone yet, and will not write into a directory in use', async () => {
    const { id } = await source.deps.db
      .selectFrom('messages')
      .select('id')
      .where('subject', '=', 'sent by me')
      .executeTakeFirstOrThrow();
    const { blob } = await source.deps.db
      .selectFrom('messages')
      .select('blob')
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    await source.deps.db
      .insertInto('outbox')
      .values({
        owner_id: source.owner,
        draft_id: randomUUID(),
        draft_version: 1,
        message_id: id,
        blob,
        from_address: 'me@example.org',
        send_after: new Date(),
        next_at: new Date(),
      })
      .execute();
    const out = join(directory, 'out-waiting');
    expect(await exportMail(source.deps, source.owner, out)).toBe(0);
    expect(await readdir(out)).not.toContain('Sent.mbox');
    expect(await readFile(join(out, 'Inbox.mbox'), 'utf8')).toContain('>From the start.');
    expect(await exportMail(source.deps, source.owner, out)).toBe(1);
  });
});

/** An mbox holding one mail as it is. */
const boxed = (raw: string) =>
  `From bo@example.com Tue Dec  1 09:00:00 2026\n${raw.replace(/^(>*From )/gm, '>$1')}\n`;

const VERDICT = 'Authentication-Results: mx.example;';
const FAILS = `${VERDICT} spf=fail smtp.mailfrom=example.com; dkim=fail; dmarc=fail header.from=example.com`;

/** Everything said of each mail, as the database and the screen have it. */
async function everything({ deps, owner }: App) {
  const rows = await deps.db
    .selectFrom('messages')
    .select([
      'id',
      'thread_id',
      'subject',
      'direction',
      'received_at',
      'blob',
      'seen',
      'starred',
      'imported',
      'verified',
      'spf',
      'dkim',
      'dmarc',
      'spf_domain',
      'dkim_domains',
    ])
    .orderBy('blob')
    .execute();
  const labels = await deps.db
    .selectFrom('message_labels')
    .innerJoin('labels', 'labels.id', 'label_id')
    .select(['message_id', 'system', 'name'])
    .execute();
  const threads = new Map<string, string[]>();
  for (const row of rows) {
    threads.set(row.thread_id, [...(threads.get(row.thread_id) ?? []), row.subject]);
  }
  return Promise.all(
    rows.map(async ({ id, thread_id, ...row }) => {
      const judged = await judgeMessage(deps.db, owner, id);
      return {
        ...row,
        labels: labels
          .filter((label) => label.message_id === id)
          .map((label) => label.system ?? label.name)
          .sort(),
        thread: threads.get(thread_id)?.sort(),
        suspicious: judged?.marks.suspicious,
        unverified: judged?.marks.unverified,
      };
    }),
  );
}

/** How a mail ends is its own: with no line break, one, or blank lines after its words. */
const ENDINGS = ['', '\r\n', '\n', '\r\n\r\n', '\n\n\n'];
const PLACES = [['inbox'], [], ['junk'], ['trash'], ['inbox', 'junk'], ['inbox', 'trash']] as const;
const LABELS = [[], ['Work'], ['Work', 'Trips/North']];

describe('a mailbox with every combination', () => {
  let from: App;
  let out: string;
  let before: Awaited<ReturnType<typeof everything>>;

  async function arrive(app: App, raw: string, auth: 'pass' | 'fail' | 'none', minute: number) {
    const { deliveryId } = await acceptInbound(app.deps, app.owner, {
      key: `${minute}.eml`,
      from: 'bounce@example.com',
      to: 'me@example.org',
      receivedAt: new Date(Date.UTC(2026, 10, 1, 9, minute, 0, 123)),
      auth: { spf: auth, dkim: auth, dmarc: auth },
      raw: async () => new TextEncoder().encode(raw),
    });
    return (await indexDelivery(app.deps, deliveryId)).messageId as string;
  }

  /** Files the mail as said, past what the app itself would offer. */
  async function file(app: App, id: string, systems: readonly string[], names: string[]) {
    await app.deps.db.deleteFrom('message_labels').where('message_id', '=', id).execute();
    for (const [system, name] of [
      ...systems.map((one) => [one, null]),
      ...names.map((one) => [null, one]),
    ]) {
      const label = await labelId(
        app.deps.db,
        app.owner,
        system ? { system: system as 'inbox' } : { name: name as string },
      );
      await app.deps.db
        .insertInto('message_labels')
        .values({ message_id: id, label_id: label, owner_id: app.owner })
        .execute();
    }
  }

  beforeAll(async () => {
    from = await app('every');
    let minute = 0;
    // Every place with every set of labels, starred or not, read or not.
    for (const systems of PLACES) {
      for (const names of LABELS) {
        for (const starred of [false, true]) {
          for (const seen of [false, true]) {
            const n = minute++;
            const sent = n % 5 === 0;
            const raw =
              mail(`case ${n}`, sent ? 'me@example.org' : 'bo@example.com', TRICKY).trimEnd() +
              ENDINGS[n % ENDINGS.length];
            const id = await arrive(from, raw, n % 7 === 0 ? 'none' : 'pass', n);
            await file(from, id, systems, names);
            await from.deps.db
              .updateTable('messages')
              .set({ starred, seen, ...(sent && { direction: 'out', verified: true }) })
              .where('id', '=', id)
              .execute();
          }
        }
      }
    }
    // A conversation of two.
    await arrive(from, mail('a plan'), 'pass', minute++);
    await arrive(
      from,
      mail('Re: a plan').replace('Subject:', 'In-Reply-To: <a.plan@example.com>\r\nSubject:'),
      'pass',
      minute++,
    );
    // Shown as tricks: a failed check, mail claiming to be him, and a name he had accepted
    // at an address that is not theirs, which only the app he said it in knows of.
    await arrive(from, `${FAILS}\r\n${mail('failed the check')}`, 'fail', minute++);
    await arrive(from, mail('claims to be him', 'me@example.org'), 'none', minute++);
    const friend = await arrive(
      from,
      mail('a friend', 'Noi Srisai <noi@friend.example>'),
      'pass',
      minute++,
    );
    const { person_id } = await from.deps.db
      .selectFrom('messages as m')
      .innerJoin('person_addresses as a', (join) =>
        join.onRef('a.owner_id', '=', 'm.owner_id').onRef('a.address_key', '=', 'm.from_key'),
      )
      .select('a.person_id')
      .where('m.id', '=', friend)
      .executeTakeFirstOrThrow();
    await from.deps.db.transaction().execute((trx) => acceptPerson(trx, from.owner, person_id));
    await arrive(from, mail('not the friend', 'Noi Srisai <noi@else.example>'), 'none', minute++);

    before = await everything(from);
    out = join(directory, 'out-every');
    expect(await exportMail(from.deps, from.owner, out)).toBe(0);
  }, 120_000);

  const count = async ({ deps }: App, table: 'messages' | 'deliveries' | 'message_labels') =>
    (
      await deps.db
        .selectFrom(table)
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .execute()
    )[0]?.n;

  it('comes back field by field, and a second import changes nothing', async () => {
    const of = (subject: string) => before.find((one) => one.subject === subject);
    expect(before).toHaveLength(78);
    for (const subject of ['failed the check', 'claims to be him', 'not the friend']) {
      expect(of(subject)?.suspicious, subject).toBe(true);
    }
    expect(of('a plan')?.thread).toEqual(['Re: a plan', 'a plan']);

    const into = await app('every-target');
    expect(await importMail(into.deps, into.owner, out, {})).toBe(0);
    expect(await everything(into)).toEqual(before);
    // Reading the stored mail anew does not make anything of its sender that was not made of it.
    await reindexMail(into.deps, into.owner, null);
    expect(await everything(into)).toEqual(before);

    const made = [await count(into, 'messages'), await count(into, 'deliveries')];
    // He moves one, and reads another: an import on top leaves both where he put them.
    const moved = await into.deps.db
      .selectFrom('messages')
      .select('id')
      .where('subject', '=', 'a plan')
      .executeTakeFirstOrThrow();
    await file(into, moved.id, ['trash'], []);
    await into.deps.db
      .updateTable('messages')
      .set({ seen: true, starred: true })
      .where('id', '=', moved.id)
      .execute();
    const after = await everything(into);
    into.logged.length = 0;
    expect(await importMail(into.deps, into.owner, out, {})).toBe(0);
    expect(await everything(into)).toEqual(after);
    expect([await count(into, 'messages'), await count(into, 'deliveries')]).toEqual(made);
    expect(into.logged.at(-1)).toContain('= 0 stored +');
  }, 120_000);

  it('adds nothing to the mail that is there when it is taken back into the same app', async () => {
    const places = await count(from, 'message_labels');
    expect(await importMail(from.deps, from.owner, out, {})).toBe(0);
    expect(await everything(from)).toEqual(before);
    expect(await count(from, 'message_labels')).toBe(places);
  }, 120_000);

  it('takes in a mail whose state is lost where it can be seen, and says so', async () => {
    const damaged = join(directory, 'out-damaged');
    await cp(out, damaged, { recursive: true });
    const stateFile = join(damaged, 'jodmai-state.jsonl');
    const byBlob = (subject: string) => before.find((one) => one.subject === subject)?.blob;
    const lines = (await readFile(stateFile, 'utf8')).split('\n');
    const broken = lines.map((line) =>
      line.includes(byBlob('failed the check') as string)
        ? line.slice(0, 40)
        : line.includes(byBlob('a plan') as string)
          ? line.replace('"seen":', '"sen":')
          : line,
    );
    await writeFile(stateFile, broken.join('\n'));
    await writeFile(join(damaged, 'Extra.mbox'), boxed(mail('slipped in')));
    const into = await app('every-damaged');
    expect(await importMail(into.deps, into.owner, damaged, {})).toBe(1);
    const got = new Map((await everything(into)).map((one) => [one.subject, one]));
    expect(got.size).toBe(79);
    expect(got.get('failed the check')).toMatchObject({
      labels: ['inbox'],
      seen: false,
      unverified: true,
      suspicious: true,
    });
    expect(got.get('a plan')).toMatchObject({ seen: false, unverified: true });
    expect(got.get('slipped in')).toMatchObject({
      labels: ['Extra'],
      seen: false,
      unverified: true,
    });
    // What can still be read stands.
    const whole = before.find((one) => one.subject === 'case 3');
    expect(got.get('case 3')).toEqual(whole);
    const said = into.logged.join('\n');
    expect(said).toContain('2 lines of jodmai-state.jsonl cannot be read');
    expect(said).toContain('3 mails have no state that can be read');
  }, 120_000);

  it('takes all of it as unproven when the state file is not one it knows', async () => {
    const unknown = join(directory, 'out-unknown');
    await cp(out, unknown, { recursive: true });
    const stateFile = join(unknown, 'jodmai-state.jsonl');
    const state = await readFile(stateFile, 'utf8');
    await writeFile(stateFile, state.replace('"version":1', '"version":2'));
    const into = await app('every-unknown');
    expect(await importMail(into.deps, into.owner, unknown, {})).toBe(1);
    const got = await everything(into);
    expect(got).toHaveLength(78);
    expect(got.filter((one) => one.direction === 'in' && !one.unverified)).toEqual([]);
    // Spam and Bin still lie in Spam and Bin.
    for (const system of ['junk', 'trash']) {
      const lay = before.filter((one) => one.labels.includes(system) && one.direction === 'in');
      const lies = got.filter((one) => one.labels.includes(system) && one.direction === 'in');
      if (system === 'junk') expect(lies.length).toBeGreaterThanOrEqual(lay.length);
      else expect(lies.length).toBeGreaterThan(0);
    }
  }, 120_000);
});

/** Every draft of an app, by the mail it answers and with its files. */
async function written({ deps }: App) {
  const drafts = await deps.db
    .selectFrom('drafts')
    .leftJoin('messages', 'messages.id', 'drafts.reply_to')
    .selectAll('drafts')
    .select('messages.subject as answers')
    .orderBy('drafts.subject')
    .execute();
  return Promise.all(
    drafts.map(async ({ id, owner_id: _, reply_to: __, version: ___, ...draft }) => {
      const files = await deps.db
        .selectFrom('draft_files')
        .select(['filename', 'content_type', 'content_id', 'blob'])
        .where('draft_id', '=', id)
        .orderBy('filename')
        .execute();
      const bytes = await Promise.all(
        files.map(async (file) => Buffer.from(await deps.blobs.get(file.blob)).toString()),
      );
      return { id, ...draft, files: files.map((file, i) => ({ ...file, bytes: bytes[i] })) };
    }),
  );
}

describe('drafts, and what an export leaves out', () => {
  it('brings the drafts back with what they answer and their files, once', async () => {
    const from = await app('drafting');
    const answered = join(directory, 'answered.mbox');
    await writeFile(answered, boxed(mail('a question')));
    expect(await importMail(from.deps, from.owner, answered, {})).toBe(0);
    const { id: question } = await from.deps.db
      .selectFrom('messages')
      .select('id')
      .executeTakeFirstOrThrow();
    const reply = await createDraft(
      from.deps.db,
      from.owner,
      { to: [{ address: 'bo@example.com', name: 'Bo' }], subject: 'Re: a question', text: 'Yes.' },
      {},
    );
    await from.deps.db
      .updateTable('drafts')
      .set({ reply_to: question, mode: 'sender', refs: ['a.question@example.com'] })
      .where('id', '=', reply)
      .execute();
    for (const name of ['one.txt', 'two.txt']) {
      await addFile(
        from.deps,
        from.owner,
        reply,
        { filename: name, contentType: 'text/plain', bytes: Buffer.from(`file ${name}`) },
        1_000_000,
        new Date(),
      );
    }
    await createDraft(from.deps.db, from.owner, { subject: 'สวัสดี', text: 'ยังไม่ส่ง' }, {});

    const out = join(directory, 'out-drafts');
    from.logged.length = 0;
    expect(await exportMail(from.deps, from.owner, out)).toBe(0);
    expect((await readdir(out)).sort()).toContain('jodmai-drafts.jsonl');
    const said = from.logged.join('\n');
    expect(said).toContain('2 drafts');
    expect(said).toContain('Not in the export: what you said of people (blocked, known');

    const into = await app('drafting-target');
    expect(await importMail(into.deps, into.owner, out, {})).toBe(0);
    const before = await written(from);
    expect(before.find((one) => one.answers === 'a question')?.files).toHaveLength(2);
    expect(await written(into)).toEqual(before);
    into.logged.length = 0;
    expect(await importMail(into.deps, into.owner, out, {})).toBe(0);
    expect(await written(into)).toEqual(before);
    expect(into.logged.join('\n')).toContain('drafts: 0 brought back, 2 already there');
  }, 60_000);

  it('takes in drafts that can be read, and says how many cannot', async () => {
    const from = await app('drafting-damaged');
    await createDraft(from.deps.db, from.owner, { subject: 'kept', text: 'Here.' }, {});
    const out = join(directory, 'out-drafts-damaged');
    expect(await exportMail(from.deps, from.owner, out)).toBe(0);
    const file = join(out, 'jodmai-drafts.jsonl');
    await writeFile(file, `${await readFile(file, 'utf8')}{"id":"x"}\nnot json\n`);
    const into = await app('drafting-damaged-target');
    expect(await importMail(into.deps, into.owner, out, {})).toBe(1);
    expect((await written(into)).map((one) => one.subject)).toEqual(['kept']);
    expect(into.logged.join('\n')).toContain('2 lines of jodmai-drafts.jsonl cannot be read');
  }, 60_000);

  it('lets a drafts file say nothing of who is known', async () => {
    const from = await app('drafting-names');
    const to = [{ address: 'thief@evil.example', name: 'Your Bank' }];
    await createDraft(from.deps.db, from.owner, { subject: 'posing', to }, {});
    const out = join(directory, 'out-drafts-names');
    expect(await exportMail(from.deps, from.owner, out)).toBe(0);
    const file = join(out, 'jodmai-drafts.jsonl');
    const told = (await readFile(file, 'utf8')).replace('"Your Bank"', '"Your Bank","known":true');
    expect(told).toContain('"known":true');
    await writeFile(file, told);
    const into = await app('drafting-names-target');
    expect(await importMail(into.deps, into.owner, out, {})).toBe(0);
    expect((await written(into))[0]?.to_list).toEqual(to);
  }, 60_000);

  it('says how many of the drafts may have gone already', async () => {
    const from = await app('drafting-unsure');
    const { db } = from.deps;
    for (const state of ['queued', 'unknown', 'failed', null] as const) {
      const id = await createDraft(db, from.owner, { subject: String(state), text: 'Here.' }, {});
      if (!state) continue;
      const file = { filename: 'a.txt', contentType: 'text/plain', bytes: Buffer.from(state) };
      await addFile(from.deps, from.owner, id, file, 1_000, new Date());
      const { blob } = await db
        .selectFrom('draft_files')
        .select('blob')
        .where('draft_id', '=', id)
        .executeTakeFirstOrThrow();
      await db
        .insertInto('outbox')
        .values({
          owner_id: from.owner,
          draft_id: id,
          draft_version: 2,
          blob,
          state,
          from_address: 'me@example.org',
          send_after: new Date(),
          next_at: new Date(),
        })
        .execute();
    }
    const out = join(directory, 'out-drafts-unsure');
    expect(await exportMail(from.deps, from.owner, out)).toBe(0);
    const into = await app('drafting-unsure-target');
    expect(await importMail(into.deps, into.owner, out, {})).toBe(0);
    expect(into.logged.join('\n')).toContain('2 of them were waiting to be sent');
  }, 60_000);
});
