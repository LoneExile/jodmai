/**
 * Single sign-on against a stand-in provider: only what the owner linked with his passkey gets
 * in, never by an e-mail address, and it can be switched off without locking him out.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRecoveryLink, endSingleSignOn } from '../../src/auth/sessions.ts';
import { type Browser, type Harness, harness, jsonOf, ORIGIN } from './app.ts';
import type { Authenticator } from './authenticator.ts';
import { CLIENT, signingKey, startIssuer } from './issuer.ts';

let issuer: Awaited<ReturnType<typeof startIssuer>>;
let h: Harness;
let owner: Browser;
let key: Authenticator;

beforeAll(async () => {
  issuer = await startIssuer();
});
afterAll(() => issuer.close());

const env = (more: Record<string, string> = {}) => ({
  OIDC_ISSUER: issuer.url,
  OIDC_CLIENT_ID: CLIENT.id,
  OIDC_CLIENT_SECRET: CLIENT.secret,
  ...more,
});

async function start(more: Record<string, string> = {}) {
  issuer.person = { sub: 'sub-owner', preferred_username: 'arin', email: 'me@example.org' };
  issuer.userinfo = {};
  issuer.forged = {};
  h = await harness(env(more));
  owner = h.browser();
  ({ key } = await owner.claim('Arin'));
}
afterEach(() => h.close());

const minutes = (count: number) => {
  h.clock.now = new Date(h.clock.now.getTime() + count * 60_000);
};

/** What the browser does at the provider: follows it, and comes back with the answer. */
async function atProvider(url: string): Promise<string> {
  const response = await fetch(url, { redirect: 'manual' });
  const back = new URL(response.headers.get('location') as string);
  expect(back.origin).toBe(ORIGIN);
  return back.pathname + back.search;
}

/** Leaves to sign in and returns where the app sends the browser in the end. */
async function throughProvider(browser: Browser): Promise<string> {
  const left = await browser.request('/api/auth/oidc/start');
  const back = await atProvider(left.headers.get('location') as string);
  return (await browser.request(back)).headers.get('location') as string;
}

async function link(browser = owner): Promise<string> {
  const { url } = await jsonOf<{ url: string }>(await browser.post('/api/sso/link'));
  const back = await atProvider(url);
  return (await browser.request(back)).headers.get('location') as string;
}

const signedIn = async (browser: Browser) => (await browser.request('/api/me')).status === 200;
const users = async () => (await h.db.selectFrom('users').select('id').execute()).length;
type Listed = { configured: boolean; linked: { id: string; label: string }[] };
const linked = async () => (await jsonOf<Listed>(await owner.request('/api/sso'))).linked;

describe('linking and signing in', () => {
  beforeEach(() => start());

  it('lets in the account he linked, and no other, making no user', async () => {
    const stranger = h.browser();
    expect(await throughProvider(stranger)).toBe('/?sso=refused');
    expect(await signedIn(stranger)).toBe(false);

    expect(await link()).toBe('/settings/devices?sso=linked');
    expect(await linked()).toMatchObject([{ label: 'arin' }]);
    const phone = h.browser();
    expect(await throughProvider(phone)).toBe('/');
    expect(await signedIn(phone)).toBe(true);
    expect(await users()).toBe(1);
  });

  it('never goes by the e-mail address: the same one under another subject is a stranger', async () => {
    await link();
    issuer.person = { sub: 'sub-other', preferred_username: 'arin', email: 'me@example.org' };
    const stranger = h.browser();
    expect(await throughProvider(stranger)).toBe('/?sso=refused');
    expect(await signedIn(stranger)).toBe(false);
    expect(await users()).toBe(1);
  });

  it('links only for a passkey sign-in of the last ten minutes', async () => {
    minutes(11);
    const stale = await owner.post('/api/sso/link');
    expect(stale.status).toBe(403);
    expect(await stale.json()).toMatchObject({ fresh: true });
    expect((await h.browser().post('/api/sso/link')).status).toBe(401);
  });

  it('links nothing for whoever only holds the provider’s answer', async () => {
    const { url } = await jsonOf<{ url: string }>(await owner.post('/api/sso/link'));
    const back = await atProvider(url);
    // The flow cookie without the sign-in that asked for it.
    const flow =
      owner
        .cookie()
        .split('; ')
        .find((pair) => pair.startsWith('__Host-oidc=')) ?? '';
    const thief = h.browser();
    thief.setCookie(flow);
    const sent = (await thief.request(back)).headers.get('location');
    expect(sent).toBe('/settings/devices?sso=failed');
    expect(await linked()).toEqual([]);
    expect(await signedIn(thief)).toBe(false);
  });
});

describe('what comes back from the provider', () => {
  beforeEach(async () => {
    await start();
    await link();
  });

  const refused = async (browser = h.browser()) => {
    expect(await throughProvider(browser)).toBe('/?sso=failed');
    expect(await signedIn(browser)).toBe(false);
  };

  it.each([
    ['another nonce', { nonce: 'not-the-one-asked' }],
    ['another audience', { aud: 'another-app' }],
    ['another issuer', { iss: 'https://elsewhere.example' }],
    ['an expiry long past', { exp: 1_000_000 }],
    ['another key’s signature', { key: signingKey().privateKey }],
  ])('is turned down with %s', async (_name, forged) => {
    issuer.forged = forged;
    await refused();
  });

  it('is turned down without the flow that left, with another’s, or a second time', async () => {
    const one = h.browser();
    const two = h.browser();
    const first = await one.request('/api/auth/oidc/start');
    await two.request('/api/auth/oidc/start');
    const back = await atProvider(first.headers.get('location') as string);
    const to = async (browser: Browser) => (await browser.request(back)).headers.get('location');
    expect(await to(h.browser())).toBe('/?sso=failed');
    // Another flow's state: refused before the provider is asked for anything.
    const granted = issuer.granted;
    expect(await to(two)).toBe('/?sso=failed');
    expect(issuer.granted).toBe(granted);
    expect(await to(one)).toBe('/');
    expect(await to(one)).toBe('/?sso=failed');
  });

  it('is turned down once the flow is older than ten minutes', async () => {
    const browser = h.browser();
    const left = await browser.request('/api/auth/oidc/start');
    const back = await atProvider(left.headers.get('location') as string);
    minutes(11);
    expect((await browser.request(back)).headers.get('location')).toBe('/?sso=failed');
  });

  it('asks the provider with PKCE, state and nonce', async () => {
    const left = await h.browser().request('/api/auth/oidc/start');
    const asked = new URL(left.headers.get('location') as string).searchParams;
    expect(asked.get('code_challenge_method')).toBe('S256');
    for (const name of ['code_challenge', 'state', 'nonce']) {
      expect(asked.get(name)?.length).toBeGreaterThan(20);
    }
    expect(asked.get('scope')).toContain('openid');
  });
});

describe('required claims', () => {
  beforeEach(() => start({ OIDC_REQUIRED_CLAIMS: '{"groups": "mail"}' }));

  it('refuses linking and signing in without them, and takes them from userinfo too', async () => {
    expect(await link()).toBe('/settings/devices?sso=refused');
    expect(await linked()).toEqual([]);
    issuer.person = { ...issuer.person, groups: ['staff', 'mail'] };
    expect(await link()).toBe('/settings/devices?sso=linked');
    expect(await throughProvider(h.browser())).toBe('/');

    // Taken out of the group since: not let in any more.
    issuer.person = { ...issuer.person, groups: ['staff'] };
    expect(await throughProvider(h.browser())).toBe('/?sso=lacks');

    issuer.person = { sub: 'sub-owner' };
    issuer.userinfo = { groups: 'mail' };
    expect(await throughProvider(h.browser())).toBe('/');
  });
});

describe('what a single sign-on may do', () => {
  let device: Browser;
  beforeEach(async () => {
    await start();
    await link();
    device = h.browser();
    await throughProvider(device);
  });

  it('signs out only its own kind of device, until the passkey is used', async () => {
    const sibling = h.browser();
    await throughProvider(sibling);
    const here = await jsonOf<{ id: string; current: boolean }[]>(
      await device.request('/api/sessions'),
    );
    const mine = here.find((one) => one.current)?.id;
    const standing = await h.db
      .selectFrom('sessions')
      .select(['id', 'via_oidc'])
      .where('ended_at', 'is', null)
      .execute();
    const passkey = standing.find((one) => !one.via_oidc)?.id;
    const other = standing.find((one) => one.via_oidc && one.id !== mine)?.id;

    for (const path of [`/api/sessions/${passkey}/end`, '/api/sessions/end-others']) {
      const response = await device.post(path);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ fresh: true });
    }
    expect([await signedIn(owner), await signedIn(sibling)]).toEqual([true, true]);
    expect((await device.post(`/api/sessions/${other}/end`)).status).toBe(204);
    expect([await signedIn(owner), await signedIn(sibling)]).toEqual([true, false]);

    // With no passkey device left standing, all the others are its to sign out.
    await owner.post('/api/auth/logout');
    const third = h.browser();
    await throughProvider(third);
    expect((await device.post('/api/sessions/end-others')).status).toBe(204);
    expect([await signedIn(third), await signedIn(device)]).toEqual([false, true]);

    // The passkey on this device makes it his own sign-in.
    const phone = h.browser();
    for (const browser of [phone, device]) {
      const options = await jsonOf(await browser.post('/api/auth/passkey/options'));
      await browser.post('/api/auth/passkey/verify', { response: key.signIn(options.challenge) });
    }
    expect((await device.post('/api/sessions/end-others')).status).toBe(204);
    expect(await signedIn(phone)).toBe(false);
  });

  it('reads, but adds no passkey, links nothing and moves no mail, however new it is', async () => {
    expect((await device.request('/api/threads')).status).toBe(200);
    for (const path of ['/api/passkeys/register/options', '/api/sso/link']) {
      const response = await device.post(path);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ fresh: true });
    }
    const left = await jsonOf<{ left: number }>(await device.request('/api/mail-setup/sign-in'));
    expect(left.left).toBe(0);
    const plan = await device.post('/api/mail-setup/plan', {});
    expect(plan.status).toBe(403);
    const [one] = await linked();
    const unlink = await device.request(`/api/sso/${one?.id}`, { method: 'DELETE' });
    expect(unlink.status).toBe(403);
  });

  it('is signed out, and told to remove its mail, when the account is unlinked', async () => {
    const [one] = await linked();
    expect((await owner.request(`/api/sso/${one?.id}`, { method: 'DELETE' })).status).toBe(204);
    const next = await device.request('/api/me');
    expect(next.status).toBe(401);
    expect(await next.json()).toMatchObject({ ended: true });
    expect(await signedIn(owner)).toBe(true);
    expect(await throughProvider(h.browser())).toBe('/?sso=refused');
  });

  it('goes with single sign-on when that is switched off; the passkey signs in as before', async () => {
    await endSingleSignOn(h.db, h.clock.now);
    expect(await signedIn(device)).toBe(false);
    expect(await signedIn(owner)).toBe(true);
    const again = h.browser();
    const { challenge } = await jsonOf<{ challenge: string }>(
      await again.post('/api/auth/passkey/options'),
    );
    const response = key.signIn(challenge);
    expect((await again.post('/api/auth/passkey/verify', { response })).status).toBe(200);
  });

  it('stays while the same provider is configured, and goes when another is', async () => {
    await endSingleSignOn(h.db, h.clock.now, new URL(issuer.url).href);
    expect(await signedIn(device)).toBe(true);
    await endSingleSignOn(h.db, h.clock.now, 'https://elsewhere.example/');
    expect(await signedIn(device)).toBe(false);
  });
});

describe('without it set up', () => {
  beforeEach(async () => {
    h = await harness();
    owner = h.browser();
    ({ key } = await owner.claim('Arin'));
  });

  it('offers nothing and answers nothing', async () => {
    const state = await jsonOf<object>(await h.browser().request('/api/setup/state'));
    expect(state).toMatchObject({ sso: false });
    expect((await h.browser().request('/api/auth/oidc/start')).status).toBe(404);
    expect((await h.browser().request('/api/auth/oidc/callback?code=x&state=y')).status).toBe(404);
    expect((await owner.post('/api/sso/link')).status).toBe(409);
  });
});

describe('a device signed out', () => {
  let device: Browser;
  const now = () => Math.floor(h.clock.now.getTime() / 1000);
  /** When the provider last asked him who he is, as it says in the ID token. */
  const asked = (at: number | undefined) => {
    issuer.person = { ...issuer.person, auth_time: at };
  };
  const leaving = async (browser: Browser) => {
    const left = await browser.request('/api/auth/oidc/start');
    return new URL(left.headers.get('location') as string);
  };

  beforeEach(async () => {
    await start();
    await link();
    // Its browser has been signed in at the provider for an hour.
    asked(now() - 3600);
    device = h.browser();
    await throughProvider(device);
  });

  it('is let back only by an answer the provider gave after asking again', async () => {
    expect((await leaving(h.browser())).searchParams.has('max_age')).toBe(false);
    minutes(5);
    await owner.post('/api/sessions/end-others');
    minutes(2);
    expect((await leaving(device)).searchParams.get('max_age')).toBe('120');
    expect(await throughProvider(device)).toBe('/?sso=stale');
    expect(await signedIn(device)).toBe(false);

    asked(now());
    expect(await throughProvider(device)).toBe('/');
    expect(await signedIn(device)).toBe(true);
  });

  it('stays out after a recovery link, and when the answer does not say when', async () => {
    minutes(5);
    const { id } = await h.db.selectFrom('users').select('id').executeTakeFirstOrThrow();
    const recovery = await createRecoveryLink(h.db, id, h.config.appUrl, h.clock.now);
    await h.browser().post('/api/auth/recover', { token: new URL(recovery).hash.slice(1) });
    expect(await signedIn(device)).toBe(false);

    asked(undefined);
    expect(await throughProvider(device)).toBe('/?sso=stale');
    expect(await signedIn(device)).toBe(false);
  });
});

describe('the sign-on routes', () => {
  beforeEach(async () => {
    await start();
    await link();
  });

  it('leave a standing sign-in as it is when another site sends the browser out', async () => {
    const left = await owner.request('/api/auth/oidc/start');
    expect(left.headers.get('location')).toBe('/');
    expect((await owner.post('/api/passkeys/register/options')).status).toBe(200);
  });

  it('have the provider ask who is there when linking, not when signing in', async () => {
    const linking = await jsonOf<{ url: string }>(await owner.post('/api/sso/link'));
    expect(new URL(linking.url).searchParams.get('prompt')).toBe('login');
    const signing = await h.browser().request('/api/auth/oidc/start');
    const url = new URL(signing.headers.get('location') as string);
    expect(url.searchParams.has('prompt')).toBe(false);
  });

  it('stop asking the provider for one address after ten answers that failed', async () => {
    const stranger = h.browser({}, '203.0.113.7');
    for (let attempt = 0; attempt < 10; attempt++) {
      const left = await stranger.request('/api/auth/oidc/start');
      const state = new URL(left.headers.get('location') as string).searchParams.get('state');
      const back = await stranger.request(`/api/auth/oidc/callback?code=made-up&state=${state}`);
      expect(back.headers.get('location')).toBe('/?sso=failed');
    }
    // Even a good answer is not taken to the provider now, from there.
    expect(await throughProvider(stranger)).toBe('/?sso=failed');
    expect(await throughProvider(h.browser())).toBe('/');
    minutes(16);
    expect(await throughProvider(stranger)).toBe('/');
  });

  it('count a good answer for an account nobody linked, and never one that gets in', async () => {
    const own = issuer.person;
    const browser = () => h.browser({}, '203.0.113.8');
    for (let time = 0; time < 12; time++) {
      expect(await throughProvider(browser())).toBe('/');
    }
    issuer.person = { sub: 'sub-stranger' };
    for (let attempt = 0; attempt < 10; attempt++) {
      expect(await throughProvider(browser())).toBe('/?sso=refused');
    }
    issuer.person = own;
    expect(await throughProvider(browser())).toBe('/?sso=failed');
  });
});
