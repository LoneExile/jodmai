import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it } from 'vitest';
import { createRecoveryLink } from '../../src/auth/sessions.ts';
import { type Browser, CODE, type Harness, harness, jsonOf, ORIGIN } from './app.ts';
import { type Authenticator, authenticator } from './authenticator.ts';

let h: Harness;
const open = async (env: Record<string, string> = {}) => {
  h = await harness(env);
  return h;
};
afterEach(() => h?.close());

const minutes = (n: number) => {
  h.clock.now = new Date(h.clock.now.getTime() + n * 60_000);
};

async function signIn(browser: Browser, key: Authenticator) {
  const options = await jsonOf(await browser.post('/api/auth/passkey/options'));
  return browser.post('/api/auth/passkey/verify', { response: key.signIn(options.challenge) });
}

describe('a server nobody has claimed', () => {
  it('refuses everything but setup', async () => {
    const browser = (await open()).browser();
    for (const path of ['/api/me', '/api/addresses', '/api/nothing', '/api/threads']) {
      expect((await browser.request(path)).status, path).toBe(403);
    }
    expect((await browser.post('/api/auth/passkey/options')).status).toBe(403);
    expect((await browser.post('/api/auth/recover', { token: 'x' })).status).toBe(403);
    const state = await browser.request('/api/setup/state');
    expect(await state.json()).toEqual({
      claimed: false,
      guided: true,
      sso: false,
      codeInLog: true,
    });
    expect((await browser.request('/healthz')).status).toBe(200);
  });

  it('says that the setup code is not in the log when the settings name one', async () => {
    const browser = (await open({ SETUP_CODE: CODE })).browser();
    const state = await browser.request('/api/setup/state');
    expect(await state.json()).toMatchObject({ claimed: false, codeInLog: false });
  });

  it('gives nothing without the setup code', async () => {
    const browser = (await open()).browser();
    for (const code of [undefined, '', 'WRONG-CODE-0000', 42]) {
      const options = await browser.post('/api/setup/register/options', { code, name: 'Eve' });
      expect(options.status).toBe(403);
      const verify = await browser.post('/api/setup/register/verify', {
        code,
        name: 'Eve',
        response: authenticator(ORIGIN).register('x'),
      });
      expect(verify.status).toBe(403);
    }
    expect(await h.db.selectFrom('users').selectAll().execute()).toEqual([]);
  });

  it('accepts the code however it is typed', async () => {
    const browser = (await open()).browser();
    const typed = ` ${CODE.toLowerCase().replaceAll('-', ' ')} `;
    expect((await browser.post('/api/setup/register/options', { code: typed })).status).toBe(200);
  });

  it('needs the challenge it issued, once', async () => {
    const browser = (await open()).browser();
    const made = authenticator(ORIGIN).register('bm90LWlzc3VlZA');
    const forged = await browser.post('/api/setup/register/verify', {
      code: CODE,
      name: 'Ann',
      response: made,
    });
    expect(forged.status).toBe(403);
  });
});

describe('claiming', () => {
  it('makes the owner, signs them in with a locked-down cookie and keeps only its hash', async () => {
    const browser = (await open()).browser();
    const { response, key } = await browser.claim('  Ann Arin  ');
    expect(response.status).toBe(200);
    const cookie = response.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^__Host-session=[\w-]{43};/);
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) {
      expect(cookie).toContain(flag);
    }
    expect(cookie).not.toMatch(/Domain=/i);

    const token = browser.cookie().split('=')[1] as string;
    const sessions = await h.db.selectFrom('sessions').selectAll().execute();
    expect(sessions.map((s) => s.token_hash)).toEqual([
      createHash('sha256').update(token).digest('hex'),
    ]);
    expect(await (await browser.request('/api/me')).json()).toMatchObject({
      name: 'Ann Arin',
      role: 'owner',
    });
    const passkey = await h.db.selectFrom('passkeys').selectAll().executeTakeFirstOrThrow();
    expect(passkey.id).toBe(key.id);
  });

  it('closes setup for good once there is an owner', async () => {
    const browser = (await open()).browser();
    await browser.claim();
    const other = h.browser();
    expect(await (await other.request('/api/setup/state')).json()).toEqual({
      claimed: true,
      guided: true,
      sso: false,
      codeInLog: true,
    });
    expect((await other.post('/api/setup/register/options', { code: CODE })).status).toBe(403);
    expect((await other.claim('Eve')).response.status).toBe(403);
    expect(await h.db.selectFrom('users').select('name').execute()).toEqual([{ name: 'Ann' }]);
  });

  it('makes one owner when two claim at the same moment', async () => {
    await open();
    const results = await Promise.all([h.browser().claim('A'), h.browser().claim('B')]);
    expect(results.map((r) => r.response.status).sort()).toEqual([200, 403]);
    expect(await h.db.selectFrom('users').selectAll().execute()).toHaveLength(1);
    expect(await h.db.selectFrom('passkeys').selectAll().execute()).toHaveLength(1);
  });

  it('wants a name', async () => {
    const browser = (await open()).browser();
    for (const name of ['', '   ', 'x'.repeat(101), 7]) {
      const response = await browser.post('/api/setup/register/verify', {
        code: CODE,
        name,
        response: {},
      });
      expect(response.status).toBe(400);
    }
  });
});

describe('signing in', () => {
  it('lets the passkey in and remembers its use', async () => {
    await open();
    const { key } = await h.browser().claim();
    const browser = h.browser();
    expect((await browser.request('/api/me')).status).toBe(401);
    expect((await signIn(browser, key)).status).toBe(200);
    expect((await browser.request('/api/me')).status).toBe(200);
    const passkey = await h.db.selectFrom('passkeys').selectAll().executeTakeFirstOrThrow();
    expect(passkey.counter).toBe(2);
    expect(passkey.last_used_at).toEqual(h.clock.now);
  });

  it('refuses a stranger, a forged signature and a replayed answer', async () => {
    await open();
    const { key } = await h.browser().claim();
    const browser = h.browser();
    expect((await signIn(browser, authenticator(ORIGIN))).status).toBe(403);

    const options = await jsonOf(await browser.post('/api/auth/passkey/options'));
    const answer = key.signIn(options.challenge);
    const forged = {
      ...authenticator(ORIGIN).signIn(options.challenge),
      id: key.id,
      rawId: key.id,
    };
    expect((await browser.post('/api/auth/passkey/verify', { response: forged })).status).toBe(403);
    // The challenge was used up by the forged answer.
    expect((await browser.post('/api/auth/passkey/verify', { response: answer })).status).toBe(403);

    const next = await jsonOf(await browser.post('/api/auth/passkey/options'));
    const good = key.signIn(next.challenge);
    expect((await browser.post('/api/auth/passkey/verify', { response: good })).status).toBe(200);
    expect((await h.browser().post('/api/auth/passkey/verify', { response: good })).status).toBe(
      403,
    );
    expect((await browser.post('/api/auth/passkey/verify', { response: null })).status).toBe(403);
  });

  it('refuses a challenge that is too old', async () => {
    await open();
    const { key } = await h.browser().claim();
    const browser = h.browser();
    const options = await jsonOf(await browser.post('/api/auth/passkey/options'));
    minutes(6);
    const late = await browser.post('/api/auth/passkey/verify', {
      response: key.signIn(options.challenge),
    });
    expect(late.status).toBe(403);
  });

  it('ends the session on sign-out', async () => {
    const browser = (await open()).browser();
    await browser.claim();
    const stolen = browser.cookie();
    const out = await browser.post('/api/auth/logout');
    expect(out.status).toBe(204);
    expect(out.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(out.headers.get('clear-site-data')).toBe('"cache"');
    browser.setCookie(stolen);
    expect((await browser.request('/api/me')).status).toBe(401);
    expect(await h.db.selectFrom('sessions').selectAll().execute()).toEqual([]);
  });

  it('lets a session lapse after 30 days without use', async () => {
    const browser = (await open()).browser();
    await browser.claim();
    minutes(29 * 24 * 60);
    expect((await browser.request('/api/me')).status).toBe(200);
    minutes(29 * 24 * 60);
    expect((await browser.request('/api/me')).status).toBe(200);
    minutes(31 * 24 * 60);
    expect((await browser.request('/api/me')).status).toBe(401);
  });

  it('counts the 30 days from the last use, not from the last day it was noted', async () => {
    const browser = (await open()).browser();
    await browser.claim();
    minutes(23 * 60);
    expect((await browser.request('/api/me')).status).toBe(200);
    minutes(29 * 24 * 60 + 23 * 60);
    expect((await browser.request('/api/me')).status).toBe(200);
  });

  it('gives a cookie for half a year, which is also the most a session lasts', async () => {
    const browser = (await open()).browser();
    const { response } = await browser.claim();
    expect(response.headers.get('set-cookie')).toMatch(
      new RegExp(
        `__Host-session=[\\w-]+; Max-Age=${180 * 86_400};.*HttpOnly; Secure; SameSite=Lax`,
      ),
    );
    for (let day = 0; day < 8; day++) {
      minutes(20 * 24 * 60);
      expect((await browser.request('/api/me')).status).toBe(200);
    }
    minutes(21 * 24 * 60);
    expect((await browser.request('/api/me')).status).toBe(401);
  });

  it('adds another passkey to the signed-in account', async () => {
    await open();
    const browser = h.browser();
    await browser.claim();
    expect((await h.browser().post('/api/passkeys/register/options')).status).toBe(401);
    const second = authenticator(ORIGIN);
    const options = await jsonOf(await browser.post('/api/passkeys/register/options'));
    const added = await browser.post('/api/passkeys/register/verify', {
      response: second.register(options.challenge),
    });
    expect(added.status).toBe(204);
    expect((await signIn(h.browser(), second)).status).toBe(200);
  });
});

describe('a recovery link', () => {
  const token = (link: string) => new URL(link).hash.slice(1);

  it('signs the owner in once, within ten minutes', async () => {
    await open();
    await h.browser().claim();
    const owner = await h.db.selectFrom('users').select('id').executeTakeFirstOrThrow();
    const link = await createRecoveryLink(h.db, owner.id, h.config.appUrl, h.clock.now);
    expect(link).toMatch(new RegExp(`^${ORIGIN}/recover#[\\w-]{43}$`));
    const stored = await h.db.selectFrom('sign_in_links').selectAll().executeTakeFirstOrThrow();
    expect(stored.token_hash).not.toContain(token(link));

    const browser = h.browser();
    expect((await browser.post('/api/auth/recover', { token: token(link) })).status).toBe(200);
    expect((await browser.request('/api/me')).status).toBe(200);
    expect((await h.browser().post('/api/auth/recover', { token: token(link) })).status).toBe(403);

    const late = await createRecoveryLink(h.db, owner.id, h.config.appUrl, h.clock.now);
    minutes(11);
    expect((await h.browser().post('/api/auth/recover', { token: token(late) })).status).toBe(403);
  });
});

describe('limits', () => {
  it('stops after ten wrong codes, even for the right one, until the window passes', async () => {
    const browser = (await open()).browser();
    const attempt = (code: string) => browser.post('/api/setup/register/options', { code });
    for (let i = 0; i < 10; i++) expect((await attempt('WRONG')).status).toBe(403);
    expect((await attempt('WRONG')).status).toBe(429);
    expect((await attempt(CODE)).status).toBe(429);
    minutes(16);
    expect((await attempt(CODE)).status).toBe(200);
  });

  it('does not count attempts that succeed', async () => {
    const browser = (await open()).browser();
    for (let i = 0; i < 30; i++) {
      expect((await browser.post('/api/setup/register/options', { code: CODE })).status).toBe(200);
    }
  });

  /** A listening server, so that requests arrive at the same moment over their own sockets. */
  async function listening() {
    await open();
    const server = serve({ fetch: h.app.fetch, port: 0, hostname: '127.0.0.1' });
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    const post = async (path: string, json: unknown) =>
      (
        await fetch(`http://127.0.0.1:${port}${path}`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify(json),
        })
      ).status;
    return { post, close: () => new Promise((resolve) => server.close(resolve)) };
  }
  const tally = (statuses: number[]) => {
    const counts: Record<number, number> = {};
    for (const status of statuses) counts[status] = (counts[status] ?? 0) + 1;
    return counts;
  };

  it('lets exactly ten of 200 simultaneous wrong codes be checked', async () => {
    const server = await listening();
    const statuses = await Promise.all(
      Array.from({ length: 200 }, () =>
        server.post('/api/setup/register/options', { code: 'WRONG-CODE-0000' }),
      ),
    );
    expect(tally(statuses)).toEqual({ 403: 10, 429: 190 });
    await server.close();
  });

  it('counts a burst of wrong recovery tokens and still honours a right one among them', async () => {
    const server = await listening();
    await h.browser().claim();
    const owner = await h.db.selectFrom('users').select('id').executeTakeFirstOrThrow();
    const link = await createRecoveryLink(h.db, owner.id, h.config.appUrl, h.clock.now);
    const tokens = Array.from({ length: 100 }, (_, i) => `wrong-${i}`);
    tokens.splice(90, 0, new URL(link).hash.slice(1));
    const statuses = await Promise.all(
      tokens.map((token) => server.post('/api/auth/recover', { token })),
    );
    expect(statuses[90]).toBe(200);
    expect(tally(statuses)).toEqual({ 200: 1, 403: 10, 429: 90 });
    await server.close();
  });

  it('never keeps the owner out: junk from their own address does not stop them', async () => {
    await open();
    const { key } = await h.browser().claim();
    const owner = await h.db.selectFrom('users').select('id').executeTakeFirstOrThrow();
    const shared = h.browser({}, '203.0.113.7');
    for (let i = 0; i < 15; i++) {
      await signIn(shared, authenticator(ORIGIN));
      await shared.post('/api/auth/recover', { token: 'junk' });
      await shared.post('/api/setup/register/options', { code: 'junk' });
    }
    expect((await signIn(shared, authenticator(ORIGIN))).status).toBe(429);
    expect((await signIn(shared, key)).status).toBe(200);
    const link = await createRecoveryLink(h.db, owner.id, h.config.appUrl, h.clock.now);
    const token = new URL(link).hash.slice(1);
    expect((await h.browser({}, '203.0.113.7').post('/api/auth/recover', { token })).status).toBe(
      200,
    );
  });

  it('gives the recovery link a limit of its own', async () => {
    await open();
    await h.browser().claim();
    const browser = h.browser({}, '203.0.113.7');
    for (let i = 0; i < 10; i++) await signIn(browser, authenticator(ORIGIN));
    expect((await browser.post('/api/auth/recover', { token: 'junk' })).status).toBe(403);
  });

  it('keeps the owner’s pending challenge through a flood of requests for new ones', async () => {
    await open();
    const { key } = await h.browser().claim();
    const owner = h.browser();
    const options = await jsonOf(await owner.post('/api/auth/passkey/options'));
    const stranger = h.browser();
    for (let i = 0; i < 101; i++) {
      await Promise.all(
        Array.from({ length: 100 }, () => stranger.post('/api/auth/passkey/options')),
      );
    }
    const response = await owner.post('/api/auth/passkey/verify', {
      response: key.signIn(options.challenge),
    });
    expect(response.status).toBe(200);
  }, 60_000);

  it('accepts no challenge it did not sign', async () => {
    await open();
    const { key } = await h.browser().claim();
    const browser = h.browser();
    const options = await jsonOf(await browser.post('/api/auth/passkey/options'));
    const bytes = Buffer.from(options.challenge, 'base64url');
    bytes[0] = (bytes[0] as number) ^ 1;
    for (const challenge of [bytes.toString('base64url'), 'AAAA', '']) {
      const response = await browser.post('/api/auth/passkey/verify', {
        response: key.signIn(challenge),
      });
      expect(response.status).toBe(403);
    }
  });

  it('believes the client address only from the configured proxy', async () => {
    await open({ TRUSTED_PROXY_HEADER: 'X-Forwarded-For', TRUSTED_PROXY: '10.0.0.0/8, ::1' });
    const guess = (chain: string, peer: string) =>
      h
        .browser({ 'x-forwarded-for': chain }, peer)
        .post('/api/setup/register/options', { code: 'no' });
    for (let i = 0; i < 10; i++) await guess(`198.51.100.${i}, 203.0.113.7`, '10.1.2.3');
    // The proxy appends the address it saw: what the client wrote before it is not believed.
    expect((await guess('198.51.100.99, 203.0.113.7', '::ffff:10.1.2.3')).status).toBe(429);
    expect((await guess('203.0.113.8', '10.1.2.3')).status).toBe(403);
    // Someone connecting directly cannot choose who they are.
    for (let i = 0; i < 10; i++) await guess(`198.51.100.${i}`, '192.0.2.1');
    expect((await guess('198.51.100.200', '192.0.2.1')).status).toBe(429);
  });

  it('says once that a proxy header arrives and no proxy is configured', async () => {
    await open();
    for (let i = 0; i < 3; i++) {
      await h
        .browser({ 'x-forwarded-for': '203.0.113.7' })
        .post('/api/setup/register/options', { code: 'no' });
    }
    expect(h.logged.filter((line) => line.includes('TRUSTED_PROXY'))).toHaveLength(1);
  });
});

describe('a lost or stolen device', () => {
  const claimed = async () => {
    await open();
    const lost = h.browser();
    const { key } = await lost.claim();
    return { lost, key };
  };
  const me = async (browser: Browser) => (await browser.request('/api/me')).status;
  const link = async () => {
    const owner = await h.db.selectFrom('users').select('id').executeTakeFirstOrThrow();
    return new URL(
      await createRecoveryLink(h.db, owner.id, h.config.appUrl, h.clock.now),
    ).hash.slice(1);
  };

  it('is shut out by “sign out all other devices”', async () => {
    const { lost, key } = await claimed();
    const mine = h.browser();
    await signIn(mine, key);
    expect((await mine.post('/api/sessions/end-others')).status).toBe(204);
    expect([await me(lost), await me(mine)]).toEqual([401, 200]);
    expect((await h.browser().post('/api/sessions/end-others')).status).toBe(401);
  });

  it('is shut out when a recovery link is used, which also voids other links', async () => {
    const { lost } = await claimed();
    const [first, second] = [await link(), await link()];
    const mine = h.browser();
    expect((await mine.post('/api/auth/recover', { token: first })).status).toBe(200);
    expect([await me(lost), await me(mine)]).toEqual([401, 200]);
    expect((await h.browser().post('/api/auth/recover', { token: second })).status).toBe(403);
  });

  it('cannot plant a passkey of its own with an old session', async () => {
    const { lost } = await claimed();
    minutes(11);
    const response = await lost.post('/api/passkeys/register/options');
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ fresh: true });
  });

  it('is signed out for good after half a year, however much it is used', async () => {
    const { lost } = await claimed();
    for (let day = 20; day < 180; day += 20) {
      minutes(20 * 24 * 60);
      expect(await me(lost)).toBe(200);
    }
    minutes(21 * 24 * 60);
    expect(await me(lost)).toBe(401);
  });
});

describe('input', () => {
  it('refuses control characters where they would break something', async () => {
    const browser = (await open()).browser();
    await browser.claim();
    const nul = await browser.post('/api/auth/passkey/verify', { response: { id: 'a\u0000b' } });
    expect(nul.status).toBe(400);
    await browser.post('/api/addresses', { address: 'me@example.org' });
    for (const displayName of ['A\r\nBcc: x@example.com', 'A\u0000', 'A\tb']) {
      const patch = await browser.request('/api/addresses/me%40example.org', {
        method: 'PATCH',
        json: { displayName },
      });
      expect(patch.status, JSON.stringify(displayName)).toBe(400);
    }
    expect((await browser.request('/api/addresses/a%00', { method: 'DELETE' })).status).toBe(400);
  });

  it('keeps one primary address when two are added at once', async () => {
    const browser = (await open()).browser();
    await browser.claim();
    await Promise.all(
      ['a@example.org', 'b@example.org', 'c@example.org'].map((address) =>
        browser.post('/api/addresses', { address }),
      ),
    );
    const listed = await jsonOf<{ kind: string }[]>(await browser.request('/api/addresses'));
    expect(listed.map((a) => a.kind).sort()).toEqual(['alias', 'alias', 'primary']);
  });
});

describe('every response', () => {
  it('refuses changes from another origin', async () => {
    const browser = (await open()).browser();
    await browser.claim();
    for (const origin of ['https://evil.example', 'null', 'http://localhost:3001']) {
      const response = await browser.request('/api/auth/logout', {
        method: 'POST',
        headers: { origin },
      });
      expect(response.status).toBe(403);
    }
    const bare = await h.app.request(`${ORIGIN}/api/auth/logout`, {
      method: 'POST',
      headers: { cookie: browser.cookie() },
    });
    expect(bare.status).toBe(403);
    expect((await browser.request('/api/me')).status).toBe(200);
  });

  it('carries the content security policy and the other headers', async () => {
    const browser = (await open()).browser();
    for (const path of ['/healthz', '/api/setup/state', '/api/me', '/nothing']) {
      const { headers } = await browser.request(path);
      expect(headers.get('content-security-policy'), path).toBe(
        "script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      );
      expect(headers.get('x-content-type-options')).toBe('nosniff');
      expect(headers.get('referrer-policy')).toBe('same-origin');
      expect(headers.get('cross-origin-opener-policy')).toBe('same-origin');
      expect(headers.get('cross-origin-resource-policy')).toBe('same-origin');
      expect(headers.get('strict-transport-security')).toBeNull();
    }
    expect((await browser.request('/api/setup/state')).headers.get('cache-control')).toBe(
      'no-store',
    );
  });

  it('asks browsers to stay on https when served over it', async () => {
    await open({ APP_URL: 'https://mail.example.org' });
    const response = await h.app.request('https://mail.example.org/healthz');
    expect(response.headers.get('strict-transport-security')).toBe('max-age=31536000');
  });

  it('answers a broken request without details', async () => {
    const browser = (await open()).browser();
    const response = await browser.request('/api/setup/register/options', {
      method: 'POST',
      body: '{not json',
      headers: { 'content-type': 'application/json' },
    });
    expect(response.status).toBe(400);
    const huge = await browser.post('/api/setup/register/options', { code: 'x'.repeat(100_000) });
    expect(huge.status).toBe(413);
  });
});
