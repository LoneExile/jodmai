/**
 * The restore drill with mail in the outbox: the database goes back to a backup, the mail
 * bucket and the provider do not, and nothing is sent a second time.
 */
import { createFakeProvider } from '@jodmai/providers/fake';
import { memoryObjectStore } from '@jodmai/providers/object-store';
import { afterEach, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/db/client.ts';
import { sendMarkers } from '../../src/outbox/markers.ts';
import { recoverSending, type SenderDeps, sendNext } from '../../src/outbox/sender.ts';
import { type Browser, type Harness, harness, jsonOf } from '../auth/app.ts';
import { testDatabase } from '../database.ts';

let server: Harness;
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
  await server.close();
});

async function queue(browser: Browser, subject: string): Promise<void> {
  const draft = await jsonOf<{ id: string; version: number }>(
    await browser.post('/api/drafts', { to: [{ address: 'ann@example.com' }], subject }),
  );
  const sent = await browser.request(`/api/drafts/${draft.id}/send`, {
    method: 'POST',
    headers: { 'if-match': `"${draft.version}"` },
  });
  expect(sent.status).toBe(200);
}

async function outbox() {
  const fake = createFakeProvider();
  const markers = sendMarkers(memoryObjectStore());
  server = await harness({}, { send: { markers, limits: { bytes: 200_000, recipients: 50 } } });
  const browser = server.browser();
  await browser.claim();
  await browser.post('/api/addresses', { address: 'me@example.org' });
  const sender = (db: Db): SenderDeps => ({
    db,
    blobs: server.deps.blobs,
    outbound: fake.outbound,
    markers,
    log: server.deps.log,
    clock: () => server.clock.now,
    dailyLimit: 200,
  });
  const wait = (seconds: number) => {
    server.clock.now = new Date(server.clock.now.getTime() + seconds * 1000);
  };
  return { fake, browser, sender, wait };
}

it('after a restore, what went before or after the backup is not sent again', async () => {
  const { fake, browser, sender, wait } = await outbox();
  const subjects = () =>
    fake.sent.map((one) => /^Subject: (.*)$/m.exec(new TextDecoder().decode(one.mime))?.[1]);

  // One mail has gone before the backup is taken, two wait in the outbox.
  await queue(browser, 'Before');
  wait(8);
  while (await sendNext(sender(server.db)));
  await queue(browser, 'Gone since');
  wait(1);
  await queue(browser, 'Still waiting');
  const source = new URL(server.config.databaseUrl).pathname.slice(1);
  await server.db.destroy();
  const backup = await testDatabase(undefined, source);
  cleanup.push(backup.drop);

  // After the backup one of the two goes; then the database is lost and the backup put back.
  const live = createDb(server.config.databaseUrl);
  wait(7);
  expect(await sendNext(sender(live))).toBe(true);
  await live.destroy();
  expect(subjects()).toEqual(['Before', 'Gone since']);

  const restored = createDb(backup.url);
  cleanup.push(() => restored.destroy());
  wait(60);
  await recoverSending(sender(restored));
  while (await sendNext(sender(restored)));
  wait(48 * 3600);
  while (await sendNext(sender(restored)));

  expect(subjects()).toEqual(['Before', 'Gone since', 'Still waiting']);
  const states = await restored
    .selectFrom('outbox as o')
    .innerJoin('messages as m', 'm.id', 'o.message_id')
    .select(['m.subject', 'o.state'])
    .orderBy('m.subject')
    .execute();
  // The one that went unrecorded is for him to settle; it is never sent by itself.
  expect(states).toEqual([
    { subject: 'Before', state: 'sent' },
    { subject: 'Gone since', state: 'unknown' },
    { subject: 'Still waiting', state: 'sent' },
  ]);
});

it('a mail that has waited past the life of its note is not sent', async () => {
  const { fake, browser, sender, wait } = await outbox();
  await queue(browser, 'Long ago');
  // As a database put back from a very old backup would find it: the note, if any, is gone.
  wait(90 * 24 * 3600);
  while (await sendNext(sender(server.db)));
  expect(fake.sent).toEqual([]);
  const { state } = await server.db.selectFrom('outbox').select('state').executeTakeFirstOrThrow();
  expect(state).toBe('unknown');
});
