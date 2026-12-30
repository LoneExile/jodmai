/** Guided setup over the API: who may, what is kept, what is never kept. */
import { memoryObjectStore } from '@jodmai/providers/object-store';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeAccount, SEND_TOKEN, TOKEN } from '../../../providers/test/cloudflare-account.ts';
import type { Deps } from '../../src/deps.ts';
import { acceptInbound } from '../../src/ingest/accept.ts';
import { indexDelivery } from '../../src/ingest/index-message.ts';
import { createPullStatus } from '../../src/ingest/puller.ts';
import { sendMarkers } from '../../src/outbox/markers.ts';
import { mailConnection } from '../../src/setup/mail.ts';
import { type Browser, type Harness, harness, jsonOf } from '../auth/app.ts';

let h: Harness;
let browser: Browser;
let account: ReturnType<typeof fakeAccount>;
let bucket: ReturnType<typeof memoryObjectStore>;
let changed = 0;
let keys = 0;

const KEYS = { sendToken: SEND_TOKEN, accessKeyId: 'key-id', secretAccessKey: 'key-secret' };
const where = { domain: 'example.org', address: 'me@example.org' };

async function start(env: Record<string, string> = {}, more: Partial<Deps> = {}) {
  account = fakeAccount();
  account.routingOn('example.org');
  bucket = memoryObjectStore();
  changed = 0;
  h = await harness(env, {
    setup: {
      fetch: account.fetch,
      lookup: {
        mx: async () => ['route1.mx.cloudflare.net'],
        txt: async () => [],
      },
      worker: async () => 'export default {}',
      store: (mail) => {
        if (mail.secretAccessKey === 'wrong') {
          return { ...bucket, list: async () => Promise.reject(new Error('AccessDenied')) };
        }
        if (mail.secretAccessKey === 'read-only') {
          return { ...bucket, put: async () => Promise.reject(new Error('AccessDenied')) };
        }
        return bucket;
      },
      tooWide: async (mail) => mail.secretAccessKey === 'every-bucket',
    },
    send: {
      markers: sendMarkers(memoryObjectStore()),
      limits: { bytes: 5_000_000, recipients: 50 },
    },
    mailChanged: async () => void changed++,
    pull: createPullStatus(() => new Date()),
    ...more,
  });
  browser = h.browser();
  await browser.claim('Arin');
}
afterEach(() => h.close());

const post = (path: string, body: object) => browser.post(`/api/mail-setup/${path}`, body);
const put = (body: object) =>
  browser.request('/api/mail-setup/keys', { method: 'PUT', json: body });
const minutes = (count: number) => {
  h.clock.now = new Date(h.clock.now.getTime() + count * 60_000);
};
/** Everything the database holds of the setup, the sealed bytes as they are. */
const stored = async () =>
  JSON.stringify((await sql`select *, encode(keys, 'escape') from mail_setup`.execute(h.db)).rows);

describe('guided setup over the API', () => {
  beforeEach(() => start());

  it('shows first, makes it, and keeps the one-time token nowhere', async () => {
    const plan = await post('plan', { ...where, token: TOKEN });
    expect(plan.status).toBe(200);
    expect(account.changes).toEqual([]);
    expect((await post('apply', { ...where, token: TOKEN })).status).toBe(200);
    expect(account.buckets.map((one) => one.name)).toEqual(['jodmai-mail']);
    account.changes.length = 0;
    expect((await post('apply', { ...where, token: TOKEN })).status).toBe(200);
    expect(account.changes).toEqual([]);
    expect(await stored()).not.toContain(TOKEN);
    expect(h.logged.join('\n')).not.toContain(TOKEN);
    const addresses = await h.db.selectFrom('addresses').select('address').execute();
    expect(addresses.map((one) => one.address)).toEqual(['me@example.org']);
    const state = await jsonOf<object>(await browser.request('/api/mail-setup/state'));
    expect(state).toMatchObject({
      by: null,
      made: ['R2 bucket jodmai-mail', 'Worker jodmai-door', 'Routing rule on example.org'],
    });
  });

  it('does one thing at a time: a second tab is told to wait', async () => {
    const apply = () => post('apply', { ...where, token: TOKEN });
    const reached = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    account.hold = () => {
      reached.resolve();
      return released.promise;
    };
    const first = apply();
    await reached.promise;
    const second = await apply();
    released.resolve();
    expect(second.status).toBe(409);
    expect((await first).status).toBe(200);
    expect(account.rules).toHaveLength(1);
    expect((await apply()).status).toBe(200);
  });

  it('keeps the domain of a working setup when another one is refused', async () => {
    await post('apply', { ...where, token: TOKEN });
    const other = { domain: 'other.example', address: 'me@other.example' };
    expect((await post('apply', { ...other, token: TOKEN })).ok).toBe(false);
    const state = await jsonOf<object>(await browser.request('/api/mail-setup/state'));
    expect(state).toMatchObject({ domain: 'example.org' });
  });

  it('keeps no storage key that can only read, and leaves nothing of its own behind', async () => {
    const keys = { ...where, ...KEYS, accountId: 'account-1' };
    const refused = await put({ ...keys, secretAccessKey: 'read-only' });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain('could not write');
    expect(await mailConnection(h.db, h.config)).toBeUndefined();
    expect((await put(keys)).status).toBe(204);
    expect(await bucket.list('', 10)).toEqual([]);
  });

  it('says how long the sign-in still serves, so it can be asked for before a secret', async () => {
    const left = async () =>
      (await jsonOf<{ left: number }>(await browser.request('/api/mail-setup/sign-in'))).left;
    expect(await left()).toBe(600);
    minutes(4);
    expect(await left()).toBe(360);
    minutes(10);
    expect(await left()).toBe(0);
  });

  it('keeps no sending token that Cloudflare does not know', async () => {
    const keys = { ...where, ...KEYS, accountId: 'account-1', sendToken: 'mistyped' };
    expect((await put(keys)).status).toBe(400);
    expect(await mailConnection(h.db, h.config)).toBeUndefined();
  });

  it('answers with what stands in the way, having made nothing', async () => {
    account.records.push({ id: 'x', type: 'MX', name: 'example.org', content: 'mx.other.example' });
    const refused = await post('apply', { ...where, token: TOKEN, confirmed: ['catch-all'] });
    expect(refused.status).toBe(409);
    expect(await jsonOf(refused)).toMatchObject({ plan: { stops: [{ id: 'mail-elsewhere' }] } });
    expect(account.changes).toEqual([]);
  });

  it('undoes what it made after saying what stays, and only then forgets the keys', async () => {
    await post('apply', { ...where, token: TOKEN });
    await put({ ...where, ...KEYS, sendToken: '', accountId: 'account-1' });
    await bucket.put('done/a.eml', new TextEncoder().encode('mail'));
    account.changes.length = 0;
    const shown = await jsonOf<{ removals: { remove: boolean }[] }>(
      await post('undo/plan', { token: TOKEN }),
    );
    expect(shown.removals.map((one) => one.remove)).toEqual([true, true, false]);
    expect(account.changes).toEqual([]);
    expect((await post('undo', { token: TOKEN })).status).toBe(200);
    expect(account.workers.size).toBe(0);
    expect(account.buckets).toHaveLength(1);
    expect(await mailConnection(h.db, h.config)).toBeDefined();
    await bucket.delete('done/a.eml');
    await post('undo', { token: TOKEN });
    expect(account.buckets).toEqual([]);
    expect(await mailConnection(h.db, h.config)).toBeUndefined();
  });

  it('turns down keys that reach further than their work', async () => {
    const wide = { ...where, ...KEYS, sendToken: '', accountId: 'account-1' };
    const storage = await put({ ...wide, secretAccessKey: 'every-bucket' });
    expect(storage.status).toBe(400);
    expect(await storage.text()).toContain('reaches more than the bucket');
    account.extra.add('/user/tokens');
    const sending = await put({ ...wide, sendToken: SEND_TOKEN });
    expect(sending.status).toBe(400);
    expect(await sending.text()).toContain('can do more than send');
    expect(await mailConnection(h.db, h.config)).toBeUndefined();
    expect(changed).toBe(0);
  });

  it('says what Cloudflare refused, without the token', async () => {
    account.refuse.set('GET /zones', { status: 403, code: 9109, message: 'Invalid access token' });
    const refused = await post('plan', { ...where, token: TOKEN });
    expect(refused.status).toBe(400);
    const said = await refused.text();
    expect(said).toContain('Invalid access token');
    expect(said).not.toContain(TOKEN);
  });

  it('keeps the two keys sealed, and connects with them', async () => {
    const wrong = { ...where, ...KEYS, accountId: 'account-1', secretAccessKey: 'wrong' };
    expect((await put(wrong)).status).toBe(400);
    expect(await mailConnection(h.db, h.config)).toBeUndefined();
    expect(changed).toBe(0);
    expect((await put({ ...where, ...KEYS, accountId: 'account-1' })).status).toBe(204);
    expect(changed).toBe(1);
    const text = await stored();
    for (const secret of Object.values(KEYS)) expect(text).not.toContain(secret);
    expect(await mailConnection(h.db, h.config)).toEqual({
      bucket: 'jodmai-mail',
      region: 'auto',
      endpoint: `https://${'account-1'}.r2.cloudflarestorage.com`,
      accessKeyId: KEYS.accessKeyId,
      secretAccessKey: KEYS.secretAccessKey,
      send: { accountId: 'account-1', sendToken: KEYS.sendToken },
    });
    const otherKey = { ...h.config, appKey: new Uint8Array(32) };
    expect(await mailConnection(h.db, otherKey)).toBeNull();
    const state = await jsonOf<object>(await browser.request('/api/mail-setup/state'));
    expect(state).toMatchObject({ by: 'app', domain: 'example.org' });
    expect(JSON.stringify(state)).not.toContain('secret');
  });

  it('changes where mail goes only on a fresh sign-in, and only for the owner', async () => {
    minutes(11);
    for (const call of [
      () => post('plan', { ...where, token: TOKEN }),
      () => post('apply', { ...where, token: TOKEN }),
      () => put({ ...where, ...KEYS, accountId: 'account-1' }),
    ]) {
      const refused = await call();
      expect(refused.status).toBe(403);
      expect(await jsonOf(refused)).toMatchObject({ fresh: true });
    }
    await h.db.updateTable('users').set({ role: 'member' }).execute();
    expect((await browser.request('/api/mail-setup/state')).status).toBe(403);
    expect((await h.browser().request('/api/mail-setup/state')).status).toBe(401);
    expect(account.changes).toEqual([]);
  });

  it('says what a domain receives mail at today, with no token', async () => {
    const said = await browser.request('/api/mail-setup/domain?domain=example.org');
    expect(await jsonOf<object>(said)).toEqual({
      mx: ['route1.mx.cloudflare.net'],
      elsewhere: false,
    });
    expect((await browser.request('/api/mail-setup/domain?domain=a/b')).status).toBe(400);
  });

  it('takes no address of another domain, nor a name that is none', async () => {
    for (const body of [
      { domain: 'example.org', address: 'me@other.example' },
      { domain: 'example.org/..', address: 'me@example.org' },
      { domain: 'localhost', address: 'me@localhost' },
    ]) {
      expect((await post('plan', { ...body, token: TOKEN })).status).toBe(400);
    }
    const account_ = { ...where, ...KEYS, accountId: 'a.evil.example/' };
    expect((await put(account_)).status).toBe(400);
  });

  it('checks the domain, and says what each failure needs', async () => {
    await put({ ...where, ...KEYS, accountId: 'account-1' });
    const checks = await jsonOf<{ id: string; ok: boolean }[]>(
      await browser.request('/api/mail-setup/checks'),
    );
    expect(checks.map((check) => `${check.id}:${check.ok}`)).toEqual([
      'mx:true',
      'spf:false',
      'dkim:false',
      'dmarc:false',
      'bucket:true',
      'worker:true',
    ]);
  });

  it('follows a test mail out, back in, and one from elsewhere', async () => {
    await put({ ...where, ...KEYS, accountId: 'account-1' });
    const test = () => browser.request('/api/mail-setup/test').then((r) => jsonOf<object>(r));
    expect((await browser.post('/api/mail-setup/test', {})).status).toBe(204);
    expect(await test()).toMatchObject({ sent: null, arrived: null, elsewhere: null });
    const { test_subject: subject } = await h.db
      .selectFrom('mail_setup')
      .select('test_subject')
      .executeTakeFirstOrThrow();
    const owner = await h.db.selectFrom('users').select('id').executeTakeFirstOrThrow();
    const arrive = async (from: string, title: string) => {
      minutes(1);
      const raw = `From: ${from}\r\nTo: me@example.org\r\nSubject: ${title}\r\nMessage-ID: <${++keys}@x.example>\r\n\r\nHi.\r\n`;
      const { deliveryId } = await acceptInbound(h.deps, owner.id, {
        key: `${keys}.eml`,
        from,
        to: 'me@example.org',
        receivedAt: h.clock.now,
        raw: async () => new TextEncoder().encode(raw),
      });
      await indexDelivery(h.deps, deliveryId);
    };
    expect(await test()).toMatchObject({ onlyVerified: false });
    await h.db
      .updateTable('outbox')
      .set({ state: 'failed', code: '10208', reason: 'this plan sends only to verified addresses' })
      .execute();
    expect(await test()).toMatchObject({ onlyVerified: true });
    await arrive('me@example.org', subject as string);
    expect(await test()).toMatchObject({ arrived: expect.any(String), elsewhere: null });
    await arrive('friend@other.example', 'Hello');
    expect(await test()).toMatchObject({ elsewhere: expect.any(String) });
  });
});

describe('a server that only receives', () => {
  beforeEach(() => start({}, { send: undefined }));

  it('asks nothing of sending, and waits for one mail from elsewhere', async () => {
    await put({ ...where, ...KEYS, sendToken: '', accountId: 'account-1' });
    expect(await mailConnection(h.db, h.config)).not.toHaveProperty('send');
    const checks = await jsonOf<{ id: string }[]>(await browser.request('/api/mail-setup/checks'));
    expect(checks.map((check) => check.id)).toEqual(['mx', 'bucket', 'worker']);
    expect((await browser.post('/api/mail-setup/test', {})).status).toBe(204);
    const test = await jsonOf<object>(await browser.request('/api/mail-setup/test'));
    expect(test).toMatchObject({ since: expect.any(String), sent: null, elsewhere: null });
    expect(await h.db.selectFrom('outbox').select('id').execute()).toEqual([]);
  });
});

describe('where the environment says where mail goes', () => {
  beforeEach(() =>
    start({
      MAIL_BUCKET: 'mine',
      MAIL_ACCESS_KEY_ID: 'a',
      MAIL_SECRET_ACCESS_KEY: 'b',
    }),
  );

  it('leaves it to the environment', async () => {
    expect(await jsonOf<object>(await browser.request('/api/mail-setup/state'))).toMatchObject({
      by: 'environment',
    });
    expect((await post('apply', { ...where, token: TOKEN })).status).toBe(409);
    expect((await put({ ...where, ...KEYS, accountId: 'account-1' })).status).toBe(409);
    expect(account.changes).toEqual([]);
  });
});
