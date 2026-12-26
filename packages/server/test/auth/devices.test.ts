/** The devices signed in, and what is said of one signed out from elsewhere. */
import type { Device } from '@jodmai/core/api';
import { afterEach, describe, expect, it } from 'vitest';
import { createRecoveryLink, createSession } from '../../src/auth/sessions.ts';
import { type Browser, type Harness, harness, jsonOf } from './app.ts';
import type { Authenticator } from './authenticator.ts';

let h: Harness;
afterEach(() => h?.close());

const DAY = 24 * 60 * 60_000;
const later = (ms: number) => {
  h.clock.now = new Date(h.clock.now.getTime() + ms);
};

async function signIn(browser: Browser, key: Authenticator) {
  const options = await jsonOf(await browser.post('/api/auth/passkey/options'));
  await browser.post('/api/auth/passkey/verify', { response: key.signIn(options.challenge) });
}

/** Two devices of one owner: `mine`, and `other`, which keeps mail. */
async function two() {
  h = await harness();
  const mine = h.browser({ 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0' });
  const { key } = await mine.claim();
  const other = h.browser({ 'user-agent': 'Mozilla/5.0 (Linux; Android 15) Chrome/140.0' });
  await signIn(other, key);
  await other.request('/api/sessions/current', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ keeps: true }),
  });
  return { mine, other, key };
}

const devices = async (browser: Browser) =>
  jsonOf<Device[]>(await browser.request('/api/sessions'));
const gone = async (browser: Browser) => (await devices(browser)).filter((one) => one.ended);
const endOthers = async (browser: Browser) =>
  expect((await browser.post('/api/sessions/end-others')).status).toBe(204);

describe('the list of devices', () => {
  it('names each, this one first, and never by anything that signs in', async () => {
    const { mine, other } = await two();
    const listed = await devices(mine);
    expect(listed.map((one) => [one.current, one.keeps, one.ended])).toEqual([
      [true, null, null],
      [false, true, null],
    ]);
    expect(listed[1]?.agent).toContain('Android');
    for (const browser of [mine, other]) {
      const token = browser.cookie().split('=')[1] as string;
      expect(JSON.stringify(listed)).not.toContain(token);
    }
    expect((await h.browser().request('/api/sessions')).status).toBe(401);
  });

  it('signs out one device, not this one, and only the owner’s', async () => {
    const { mine, other } = await two();
    const [here, there] = await devices(mine);
    for (const id of [here?.id, '00000000-0000-4000-8000-000000000000', 'x']) {
      expect((await mine.post(`/api/sessions/${id}/end`)).status, String(id)).toBe(404);
    }
    const bo = await h.db
      .insertInto('users')
      .values({ name: 'Bo', role: 'member' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const theirs = h.browser();
    theirs.setCookie(`__Host-session=${await createSession(h.db, bo.id, '', h.clock.now, null)}`);
    expect((await theirs.post(`/api/sessions/${there?.id}/end`)).status).toBe(404);
    expect((await other.request('/api/me')).status).toBe(200);

    expect((await mine.post(`/api/sessions/${there?.id}/end`)).status).toBe(204);
    expect((await other.request('/api/me')).status).toBe(401);
    expect((await mine.request('/api/me')).status).toBe(200);
  });
});

describe('a device signed out from elsewhere', () => {
  it('is told so, and shown as not seen until it says the mail is removed', async () => {
    const { mine, other } = await two();
    later(3 * 60 * 60_000);
    await endOthers(mine);
    expect(await gone(mine)).toMatchObject([{ keeps: true, removed: null }]);

    const answer = await other.request('/api/me');
    expect(answer.status).toBe(401);
    expect(await answer.json()).toMatchObject({ ended: true });
    // Reaching the server is not yet having removed anything.
    expect(await gone(mine)).toMatchObject([{ removed: null }]);

    later(60_000);
    const said = await other.post('/api/sessions/forgotten');
    expect(said.status).toBe(204);
    expect(said.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(said.headers.get('clear-site-data')).toBe('"cache"');
    expect(await gone(mine)).toMatchObject([{ removed: h.clock.now.toISOString() }]);
  });

  it('is not listed once the same browser signs in again', async () => {
    const { mine, other, key } = await two();
    await endOthers(mine);
    await signIn(other, key);
    expect(await gone(other)).toEqual([]);
    expect(await devices(other)).toHaveLength(2);
  });

  it('lets nobody say it for a device that is signed in, or from another page', async () => {
    const { mine, other } = await two();
    expect((await mine.post('/api/sessions/forgotten')).status).toBe(204);
    expect((await h.browser().post('/api/sessions/forgotten')).status).toBe(204);
    expect((await mine.request('/api/me')).status).toBe(200);
    await endOthers(mine);
    const forged = await other.request('/api/sessions/forgotten', {
      method: 'POST',
      headers: { origin: 'https://evil.example' },
    });
    expect(forged.status).toBe(403);
    expect(await gone(mine)).toMatchObject([{ removed: null }]);
  });

  it('does not say it of a sign-in that only ran out', async () => {
    const { other } = await two();
    later(31 * DAY);
    const answer = await other.request('/api/me');
    expect(answer.status).toBe(401);
    expect(await answer.json()).not.toHaveProperty('ended');
  });

  it('is remembered after its cookie ran out, until no browser can still hold one', async () => {
    const { mine, key } = await two();
    await endOthers(mine);
    later(100 * DAY);
    await signIn(mine, key);
    expect(await gone(mine)).toHaveLength(1);
    later(100 * DAY);
    await signIn(mine, key);
    expect(await gone(mine)).toEqual([]);
  });

  it('is remembered after a recovery link, which signs every other device out', async () => {
    const { mine, other } = await two();
    const owner = await h.db.selectFrom('users').select('id').executeTakeFirstOrThrow();
    const link = new URL(await createRecoveryLink(h.db, owner.id, h.config.appUrl, h.clock.now));
    const fresh = h.browser();
    await fresh.post('/api/auth/recover', { token: link.hash.slice(1) });
    expect(await gone(fresh)).toHaveLength(2);
    expect((await mine.request('/api/me')).status).toBe(401);
    expect(await (await other.request('/api/me')).json()).toMatchObject({ ended: true });
  });
});
