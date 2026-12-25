/** Address suggestions: those the owner knows, never a stranger, and never another owner's. */
import type { Addr } from '@jodmai/core/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { acceptImport, acceptInbound } from '../../src/ingest/accept.ts';
import { indexDelivery } from '../../src/ingest/index-message.ts';
import { type Browser, type Harness, harness, jsonOf } from '../auth/app.ts';

let server: Harness;
let browser: Browser;
let owner: string;
let keys = 0;

beforeAll(async () => {
  server = await harness();
  browser = server.browser();
  await browser.claim();
  await browser.post('/api/addresses', { address: 'me@example.org' });
  owner = (await server.db.selectFrom('users').select('id').executeTakeFirstOrThrow()).id;
  await wrote('Theo Marr <theo@marr.example>', 1);
  await wrote('Mali Thepwong <mali@thepwong.example>', 2);
  await wrote('me@example.org', 3);
  const raw = new TextEncoder().encode(
    'From: Thad <thad@stranger.example>\r\nTo: me@example.org\r\nMessage-ID: <t@x.example>\r\n\r\nHi\r\n',
  );
  const { deliveryId } = await acceptInbound(server.deps, owner, {
    key: `${++keys}.eml`,
    from: 'thad@stranger.example',
    to: 'me@example.org',
    receivedAt: new Date('2026-12-01T00:00:00Z'),
    auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
    raw: async () => raw,
  });
  await indexDelivery(server.deps, deliveryId);
});
afterAll(() => server.close());

/** A mail he sent, as an import of his Sent folder brings it. */
async function wrote(to: string, day: number) {
  const raw = new TextEncoder().encode(
    `From: me@example.org\r\nTo: ${to}\r\nSubject: s${++keys}\r\nMessage-ID: <w${keys}@x.example>\r\n\r\nHi\r\n`,
  );
  const { deliveryId } = await acceptImport(
    server.deps,
    owner,
    raw,
    { folder: 'Sent', fromSent: true },
    new Date(Date.UTC(2026, 10, day)),
  );
  await indexDelivery(server.deps, deliveryId);
}

const suggest = async (q: string, as = browser) =>
  jsonOf<Addr[]>(await as.request(`/api/people/suggest?q=${encodeURIComponent(q)}`));
const addresses = async (q: string) => (await suggest(q)).map((one) => one.address);

describe('address suggestions', () => {
  it('are of those he has written to, the latest first, by name or address', async () => {
    expect(await suggest('th')).toEqual([
      { name: 'Mali Thepwong', address: 'mali@thepwong.example' },
      { name: 'Theo Marr', address: 'theo@marr.example' },
    ]);
    expect(await addresses('marr theo')).toEqual(['theo@marr.example']);
    expect(await addresses('MALI@')).toEqual(['mali@thepwong.example']);
  });

  it('leave out strangers, his own address, and signs typed as signs', async () => {
    expect(await addresses('thad')).toEqual([]);
    expect(await addresses('me@example')).toEqual([]);
    expect(await addresses('%')).toEqual([]);
    expect(await addresses('  ')).toEqual([]);
  });

  it('are nobody’s but his', async () => {
    const other = await server.db
      .insertInto('users')
      .values({ name: 'Cy', role: 'member' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await server.db.updateTable('people').set({ owner_id: other.id }).execute();
    expect(await addresses('th')).toEqual([]);
    expect((await server.browser().request('/api/people/suggest?q=th')).status).toBe(401);
  });
});
