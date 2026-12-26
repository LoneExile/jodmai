import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { createSession } from '../../src/auth/sessions.ts';
import { testDatabase } from '../database.ts';
import { type Harness, harness, jsonOf } from './app.ts';

let h: Harness;
afterEach(() => h?.close());

async function owner() {
  h = await harness();
  const browser = h.browser();
  await browser.claim();
  return browser;
}

describe('addresses', () => {
  it('adds, lists, changes and removes my addresses', async () => {
    const browser = await owner();
    const first = await browser.post('/api/addresses', { address: ' Me@Example.ORG ' });
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({
      address: 'me@example.org',
      kind: 'primary',
      canSend: true,
    });
    await browser.post('/api/addresses', { address: 'shop@example.org' });
    await browser.post('/api/addresses', { address: 'old@example.com', kind: 'external' });

    const patched = await browser.request('/api/addresses/shop%40example.org', {
      method: 'PATCH',
      json: { displayName: 'Shop', signature: '-- \nme', enabled: false },
    });
    expect(await patched.json()).toMatchObject({ displayName: 'Shop', enabled: false });

    const listed = await jsonOf<{ address: string; kind: string }[]>(
      await browser.request('/api/addresses'),
    );
    expect(listed.map((a) => [a.address, a.kind])).toEqual([
      ['me@example.org', 'primary'],
      ['old@example.com', 'external'],
      ['shop@example.org', 'alias'],
    ]);
    expect(
      (await browser.request('/api/addresses/Shop%40example.org', { method: 'DELETE' })).status,
    ).toBe(204);
    expect(
      (await browser.request('/api/addresses/shop%40example.org', { method: 'DELETE' })).status,
    ).toBe(404);
  });

  it('refuses nonsense and repeats', async () => {
    const browser = await owner();
    for (const address of ['nobody', '', 'a@b@example.com', 5]) {
      expect((await browser.post('/api/addresses', { address })).status).toBe(400);
    }
    expect(
      (await browser.post('/api/addresses', { address: 'a@example.com', kind: 'god' })).status,
    ).toBe(400);
    await browser.post('/api/addresses', { address: 'a@example.com' });
    expect((await browser.post('/api/addresses', { address: 'A@example.com' })).status).toBe(409);
  });

  it('keeps another user out of my addresses', async () => {
    const browser = await owner();
    await browser.post('/api/addresses', { address: 'me@example.org' });
    const other = await h.db
      .insertInto('users')
      .values({ name: 'Bo', role: 'member' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const bo = h.browser();
    bo.setCookie(`__Host-session=${await createSession(h.db, other.id, '', h.clock.now, null)}`);
    expect(await (await bo.request('/api/addresses')).json()).toEqual([]);
    const patch = await bo.request('/api/addresses/me%40example.org', {
      method: 'PATCH',
      json: { displayName: 'taken' },
    });
    expect(patch.status).toBe(404);
    expect((await bo.request('/api/addresses/me%40example.org', { method: 'DELETE' })).status).toBe(
      404,
    );
    expect((await bo.post('/api/addresses', { address: 'me@example.org' })).status).toBe(409);
    expect(await (await browser.request('/api/addresses')).json()).toHaveLength(1);
  });
});

describe('the command line', () => {
  const cli = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));

  // Six processes of its own: slow on a busy machine.
  it('adds addresses and prints a recovery link for the owner', { timeout: 30_000 }, async () => {
    const database = await testDatabase();
    const env = {
      PATH: process.env.PATH,
      APP_URL: 'http://localhost:3000',
      APP_KEY: Buffer.alloc(32, 1).toString('base64'),
      DATABASE_URL: database.url,
    };
    const run = async (...args: string[]) => {
      try {
        const done = await promisify(execFile)(process.execPath, [cli, ...args], { env });
        return { code: 0, out: `${done.stdout}${done.stderr}` };
      } catch (error) {
        const failed = error as { code: number; stdout: string; stderr: string };
        return { code: failed.code, out: `${failed.stdout}${failed.stderr}` };
      }
    };
    try {
      expect(await run('recover')).toMatchObject({
        code: 1,
        out: expect.stringContaining('setup'),
      });
      expect(await run('address', 'add', 'me@example.org')).toMatchObject({ code: 1 });
      const { createDb } = await import('../../src/db/client.ts');
      const db = createDb(database.url);
      await db.insertInto('users').values({ name: 'Ann', role: 'owner' }).execute();

      expect((await run('address', 'add', 'Me@example.org')).code).toBe(0);
      expect((await run('address', 'add', 'old@example.com', '--external')).code).toBe(0);
      expect(await run('address', 'add', 'nobody')).toMatchObject({ code: 1 });
      const link = await run('recover');
      expect(link.out).toMatch(/http:\/\/localhost:3000\/recover#[\w-]{43}/);
      expect(await run('nonsense')).toMatchObject({ code: 2 });
      await db
        .insertInto('passkeys')
        .values({
          id: 'key-one',
          user_id: (await db.selectFrom('users').select('id').executeTakeFirstOrThrow()).id,
          public_key: Buffer.from([1]),
          counter: 0,
          name: 'Passkey',
          last_used_at: null,
        })
        .execute();
      const user = await db.selectFrom('users').select('id').executeTakeFirstOrThrow();
      await createSession(db, user.id, 'phone', new Date(), 'key-one');
      await createSession(db, user.id, 'laptop', new Date(), null);
      // Credential ids are random base64url: some begin with a dash.
      await db
        .insertInto('passkeys')
        .values({
          id: '-dash-key',
          user_id: user.id,
          public_key: Buffer.from([1]),
          counter: 0,
          name: 'Passkey',
          last_used_at: null,
        })
        .execute();
      expect((await run('passkey', 'remove', '-dash-key')).code).toBe(0);
      const count = async () =>
        (await db.selectFrom('sessions').selectAll().where('ended_at', 'is', null).execute())
          .length;

      expect((await run('passkey', 'list')).out).toMatch(/key-one/);
      expect(await run('passkey', 'remove', 'missing')).toMatchObject({ code: 1 });
      expect((await run('passkey', 'remove', 'key-one')).code).toBe(0);
      expect(await count()).toBe(1);
      expect((await run('sessions', 'end')).out).toContain('1');
      expect(await count()).toBe(0);
      const rows = await db
        .selectFrom('addresses')
        .select(['address', 'kind', 'can_send'])
        .orderBy('address')
        .execute();
      expect(rows).toEqual([
        { address: 'me@example.org', kind: 'primary', can_send: true },
        { address: 'old@example.com', kind: 'external', can_send: false },
      ]);
      await db.destroy();
    } finally {
      await database.drop();
    }
  });

  // A store may answer a refusal with the very token it refused.
  it('says what the storage refused without repeating the token', { timeout: 30_000 }, async () => {
    const store = createServer((_, response) => {
      response.writeHead(400, { 'content-type': 'application/xml' });
      response.end(
        '<Error><Code>ExpiredToken</Code><Message>It has expired.</Message><Token-0>told-token</Token-0></Error>',
      );
    }).listen(0, '127.0.0.1');
    await once(store, 'listening');
    const database = await testDatabase();
    try {
      const { createDb } = await import('../../src/db/client.ts');
      const { migrate } = await import('../../src/db/migrate.ts');
      const db = createDb(database.url);
      await migrate(db);
      await db.insertInto('users').values({ name: 'Ann', role: 'owner' }).execute();
      await db.destroy();
      const failed = await promisify(execFile)(process.execPath, [cli, 'resync'], {
        env: {
          PATH: process.env.PATH,
          APP_URL: 'http://localhost:3000',
          APP_KEY: Buffer.alloc(32, 1).toString('base64'),
          DATABASE_URL: database.url,
          MAIL_BUCKET: 'mail',
          MAIL_ENDPOINT: `http://127.0.0.1:${(store.address() as AddressInfo).port}`,
          MAIL_ACCESS_KEY_ID: 'id',
          MAIL_SECRET_ACCESS_KEY: 'secret',
          MAIL_SESSION_TOKEN: 'told-token',
        },
      }).then(
        () => ({ code: 0, out: '' }),
        (error: { code: number; stdout: string; stderr: string }) => ({
          code: error.code,
          out: `${error.stdout}${error.stderr}`,
        }),
      );
      expect(failed).toMatchObject({ code: 1, out: expect.stringContaining('ExpiredToken') });
      expect(failed.out).not.toContain('told-token');
    } finally {
      store.close();
      await database.drop();
    }
  });
});

describe('the web files', () => {
  it('are served, with the page for any path the page itself handles', async () => {
    const dist = await mkdtemp(join(tmpdir(), 'web-'));
    await mkdir(join(dist, 'assets'));
    await writeFile(join(dist, 'index.html'), '<title>app</title>');
    await writeFile(join(dist, 'assets/a-1234.js'), 'export {};');
    h = await harness({ WEB_DIR: dist });
    const get = (path: string) => h.app.request(`http://localhost:3000${path}`);
    for (const path of ['/', '/recover', '/mail/inbox']) {
      const page = await get(path);
      expect(await page.text()).toBe('<title>app</title>');
      expect(page.headers.get('cache-control')).toBe('no-cache');
    }
    const script = await get('/assets/a-1234.js');
    expect(script.headers.get('content-type')).toContain('javascript');
    expect(script.headers.get('cache-control')).toContain('immutable');
    expect((await get('/assets/missing.js')).status).toBe(404);
    expect((await get('/api/missing')).status).toBe(403);
    for (const path of ['/..%2f..%2fetc%2fpasswd', '/assets/..%2f..%2findex.html', '/%00']) {
      expect(await (await get(path)).text()).not.toContain('root:');
    }
    await rm(dist, { recursive: true, force: true });
  });
});
