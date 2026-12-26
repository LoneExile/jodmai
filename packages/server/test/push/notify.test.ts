/** Which arriving mail reaches the phone, what it is told, and that nothing is lost on the way. */

import { createECDH, randomBytes } from 'node:crypto';
import type { Chosen } from '@jodmai/core/api';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSession } from '../../src/auth/sessions.ts';
import { acceptImport, acceptInbound } from '../../src/ingest/accept.ts';
import { indexDelivery } from '../../src/ingest/index-message.ts';
import { resolvePublic } from '../../src/net/public-address.ts';
import { vapidKeys } from '../../src/push/keys.ts';
import { sendDue } from '../../src/push/queue.ts';
import { type Browser, type Harness, harness, jsonOf } from '../auth/app.ts';
import type { Authenticator } from '../auth/authenticator.ts';

const CHECKED = { spf: 'pass', dkim: 'pass', dmarc: 'pass' } as const;
const FAILED = { spf: 'fail', dkim: 'fail', dmarc: 'fail' } as const;

/** What the push service was handed, and what it answers for each device. */
let sent: { endpoint: string; alert: { title: string; body?: string; url: string } }[];
let answers: Record<string, number>;
let server: Harness;
let browser: Browser;
let key: Authenticator;
let owner: string;
let keys = 0;

beforeEach(async () => {
  sent = [];
  answers = {};
  server = await harness(
    {},
    {
      push: {
        publicKey: 'test-key',
        async send(device, payload) {
          sent.push({ endpoint: device.endpoint, alert: JSON.parse(payload) });
          return answers[device.endpoint] ?? 201;
        },
        async resolve(url, protocols) {
          if (url.hostname !== 'push.example' || !protocols.includes(url.protocol)) {
            return resolvePublic(url, protocols);
          }
          return { address: 'unused', family: 4 };
        },
      },
    },
  );
  browser = server.browser();
  ({ key } = await browser.claim('Arin Example'));
  owner = (await server.db.selectFrom('users').select('id').executeTakeFirstOrThrow()).id;
  await browser.post('/api/addresses', { address: 'me@example.org' });
});
afterEach(() => server.close());

const deviceKeys = () => {
  const pair = createECDH('prime256v1');
  return {
    p256dh: pair.generateKeys('base64url'),
    auth: randomBytes(16).toString('base64url'),
  };
};
const PHONE = 'https://push.example/phone';
const LAPTOP = 'https://push.example/laptop';
const subscribe = (endpoint = PHONE, more: object = {}, as = browser) =>
  as.post('/api/push/subscriptions', { endpoint, keys: deviceKeys(), ...more });
const subscriptions = async () =>
  (await server.db.selectFrom('push_subscriptions').select('endpoint').execute())
    .map((row) => row.endpoint)
    .sort();

const mail = (from: string, subject: string, more: string[] = [], body = 'Hello.') =>
  [
    `From: ${from}`,
    'To: me@example.org',
    `Subject: ${subject}`,
    `Message-ID: <${++keys}@example.com>`,
    'Content-Type: text/plain; charset=utf-8',
    ...more,
    '',
    body,
    '',
  ].join('\r\n');

async function arrive(text: string, auth: typeof CHECKED | typeof FAILED = CHECKED) {
  const { deliveryId } = await acceptInbound(server.deps, owner, {
    key: `${++keys}.eml`,
    from: 'bounce@example.com',
    to: 'me@example.org',
    receivedAt: server.clock.now,
    auth,
    raw: async () => new TextEncoder().encode(text),
  });
  return (await indexDelivery(server.deps, deliveryId)).messageId as string;
}

async function imported(text: string, folder: string) {
  const { deliveryId } = await acceptImport(
    server.deps,
    owner,
    new TextEncoder().encode(text),
    { folder, fromSent: folder === 'Sent' },
    server.clock.now,
  );
  await indexDelivery(server.deps, deliveryId);
}
/** He has written to them, so they are a person he knows. */
const wroteTo = (address: string) =>
  imported(
    mail('me@example.org', 'Hi', []).replace('To: me@example.org', `To: ${address}`),
    'Sent',
  );

const notify = async () => {
  await sendDue({
    db: server.db,
    log: server.deps.log,
    clock: () => server.clock.now,
    send: async (device, payload) => {
      sent.push({ endpoint: device.endpoint, alert: JSON.parse(payload) });
      return answers[device.endpoint] ?? 201;
    },
  });
};
/** The titles that reach the phone for what `work` brings in. */
async function rings(work: () => Promise<unknown>) {
  sent = [];
  await work();
  await notify();
  return sent.map(({ alert }) => alert.title);
}

const personOf = async (address: string) =>
  (
    await server.db
      .selectFrom('person_addresses')
      .select('person_id')
      .where('address_key', '=', address)
      .executeTakeFirstOrThrow()
  ).person_id;

describe('what reaches the phone', () => {
  beforeEach(() => subscribe());

  it('a person, a first contact marked as one, and not a newsletter', async () => {
    await wroteTo('bo@example.com');
    expect(await rings(() => arrive(mail('Bo <bo@example.com>', 'Lunch')))).toEqual(['Bo']);
    expect(await rings(() => arrive(mail('Cy <cy@example.net>', 'Hello')))).toEqual([
      'Cy <cy@example.net> (new sender)',
    ]);
    const news = mail('news@example.net', 'Issue 4', ['List-Unsubscribe: <mailto:x@example.net>']);
    expect(await rings(() => arrive(news))).toEqual([]);
    expect(
      await rings(() => arrive(mail('Dee <dee@example.net>', 'Win', ['Precedence: junk']))),
    ).toEqual([]);
  });

  it('a known sender that fails the check, marked, and a stranger that does, not at all', async () => {
    await wroteTo('bo@example.com');
    expect(await rings(() => arrive(mail('bo@example.com', 'Lunch'), FAILED))).toEqual([
      'bo@example.com (unverified sender)',
    ]);
    expect(await rings(() => arrive(mail('cy@example.net', 'Lunch'), FAILED))).toEqual([]);
  });

  it('what he chose for the sender before what the mail is', async () => {
    await wroteTo('bo@example.com');
    const news = () =>
      arrive(mail('news@example.net', 'Issue', ['List-Unsubscribe: <mailto:x@example.net>']));
    await news();
    await notify();
    for (const [address, choice] of [
      ['bo@example.com', 'never'],
      ['news@example.net', 'always'],
    ] as const) {
      const id = await personOf(address);
      const answer = await browser.request(`/api/people/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ notify: choice }),
      });
      expect(answer.status).toBe(204);
    }
    expect(await rings(() => arrive(mail('bo@example.com', 'Lunch')))).toEqual([]);
    expect(await rings(news)).toHaveLength(1);
    expect(
      (await jsonOf<Chosen[]>(await browser.request('/api/people'))).map((p) => p.notify),
    ).toEqual(['never', 'always']);
  });

  it('what he chose for the conversation, where he chose nothing for the sender', async () => {
    await wroteTo('bo@example.com');
    const news = () =>
      arrive(mail('news@example.net', 'Issue', ['List-Unsubscribe: <mailto:x@example.net>']));
    const friend = () => arrive(mail('bo@example.com', 'Lunch'));
    await news();
    await friend();
    await notify();
    const choose = async (path: string, notify: string | null) => {
      const answer = await browser.request(path, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ notify }),
      });
      expect(answer.status).toBe(204);
    };
    const chats = await server.db.selectFrom('chats').select(['id', 'kind']).execute();
    const of = (kind: string) => `/api/chats/${chats.find((one) => one.kind === kind)?.id}`;
    await choose(of('update'), 'always');
    await choose(of('direct'), 'never');
    expect(await rings(news)).toHaveLength(1);
    expect(await rings(friend)).toEqual([]);
    await choose(`/api/people/${await personOf('bo@example.com')}`, 'always');
    expect(await rings(friend)).toHaveLength(1);
  });

  it('not history, his own copy, a blocked sender or mail days late', async () => {
    expect(await rings(() => imported(mail('cy@example.net', 'Old'), 'Inbox'))).toEqual([]);
    expect(await rings(() => wroteTo('bo@example.com'))).toEqual([]);
    await arrive(mail('cy@example.net', 'First'));
    await notify();
    await server.db.updateTable('people').set({ blocked: true }).execute();
    expect(await rings(() => arrive(mail('cy@example.net', 'Again')))).toEqual([]);
    await server.db.updateTable('people').set({ blocked: false }).execute();
    const late = async () => {
      const at = server.clock.now;
      const { deliveryId } = await acceptInbound(server.deps, owner, {
        key: `${++keys}.eml`,
        from: 'bounce@example.com',
        to: 'me@example.org',
        receivedAt: new Date(at.getTime() - 4 * 24 * 60 * 60_000),
        auth: CHECKED,
        raw: async () => new TextEncoder().encode(mail('cy@example.net', 'Late')),
      });
      await indexDelivery(server.deps, deliveryId);
    };
    expect(await rings(late)).toEqual([]);
  });

  it('a reply in a thread he wrote in, whatever sent it', async () => {
    await imported(
      mail('me@example.org', 'Order')
        .replace(/Message-ID: .*/, 'Message-ID: <order@example.org>')
        .replace('To: me@example.org', 'To: shop@example.net'),
      'Sent',
    );
    const reply = mail('no-reply@example.net', 'Re: Order', [
      'In-Reply-To: <order@example.org>',
      'Auto-Submitted: auto-replied',
    ]);
    expect(await rings(() => arrive(reply))).toHaveLength(1);
  });

  it('not for the answer to a mail that only asked a list to be left', async () => {
    await imported(
      mail('me@example.org', 'unsubscribe')
        .replace(/Message-ID: .*/, 'Message-ID: <leave@example.org>')
        .replace('To: me@example.org', 'To: off@example.net'),
      'Sent',
    );
    await server.db
      .updateTable('messages')
      .set({ leaving: 'off@example.net' })
      .where('owner_id', '=', owner)
      .execute();
    const reply = mail('no-reply@example.net', 'Re: unsubscribe', [
      'In-Reply-To: <leave@example.org>',
      'Auto-Submitted: auto-replied',
    ]);
    expect(await rings(() => arrive(reply))).toEqual([]);
  });

  it('a sender a forgery was junked under, imported or live', async () => {
    const alert = () =>
      arrive(
        mail('Bank <security@bank.example>', 'New sign-in to your account', [
          'Auto-Submitted: auto-generated',
        ]),
      );
    await imported(mail('security@bank.example', 'Forged, long ago'), 'Junk');
    expect(await rings(alert)).toHaveLength(1);
    const forged = await arrive(mail('security@bank.example', 'Forged, today'), FAILED);
    await browser.post('/api/actions', {
      action: 'junk',
      target: { messageIds: [forged] },
      upTo: 1_000_000,
    });
    expect(await rings(alert)).toHaveLength(1);
    // One that passed the check does speak for its sender.
    const real = await arrive(mail('security@bank.example', 'Real'));
    await browser.post('/api/actions', {
      action: 'junk',
      target: { messageIds: [real] },
      upTo: 1_000_000,
    });
    await notify();
    expect(await rings(alert)).toHaveLength(0);
  });

  it('mail that could not be applied, and is listed as it is', async () => {
    const { reader } = server.deps;
    server.deps.reader = {
      ...reader,
      parse: async (...given) => ({ ...(await reader.parse(...given)), to: null as never }),
    };
    expect(await rings(() => arrive(mail('cy@example.net', 'Odd one')))).toHaveLength(1);
  });

  it('mail that arrives after an import brought a copy of it', async () => {
    await wroteTo('bo@example.com');
    const moved = mail('bo@example.com', 'Sent to both');
    expect(await rings(() => imported(moved, 'Inbox'))).toEqual([]);
    expect(await rings(() => arrive(moved))).toHaveLength(1);
  });

  it('the same message once, however often it arrives', async () => {
    const twice = mail('cy@example.net', 'Hello');
    await arrive(twice);
    expect(await rings(() => arrive(twice))).toHaveLength(1);
    expect(await rings(async () => {})).toEqual([]);
  });
});

describe('what a device is told', () => {
  const codeMail = () =>
    mail(
      'Bank <no-reply@bank.example>',
      'Your code is 482913',
      ['Auto-Submitted: auto-generated'],
      'Enter 482913 to sign in.',
    );

  it('nothing but that mail came, where it asks for that', async () => {
    await subscribe(PHONE, { preview: 'minimal' });
    const id = await arrive(codeMail());
    await notify();
    const thread = await server.db
      .selectFrom('messages')
      .select('thread_id')
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(sent.map(({ alert }) => alert)).toEqual([
      { title: 'New mail', url: `/inbox/${thread.thread_id}`, tag: id },
    ]);
  });

  it('no code anywhere, unless it asks for codes', async () => {
    await subscribe(PHONE);
    await subscribe(LAPTOP, { showCodes: true });
    await arrive(codeMail());
    await notify();
    const to = (endpoint: string) => sent.find((one) => one.endpoint === endpoint)?.alert;
    expect(JSON.stringify(to(PHONE))).not.toContain('482913');
    expect(to(PHONE)?.title).toContain('Sign-in code from');
    expect(to(PHONE)?.body).toBeUndefined();
    expect(to(LAPTOP)?.title).toContain(': 482913');
    expect(to(LAPTOP)?.body).toBe('Your code is 482913');
  });
});

describe('not lost on the way', () => {
  it('is queued with the message and sent later, again until it is taken', async () => {
    await subscribe(PHONE);
    await subscribe(LAPTOP);
    answers[LAPTOP] = 500;
    await arrive(mail('cy@example.net', 'Hello'));
    await notify();
    expect(sent.map((one) => one.endpoint).sort()).toEqual([LAPTOP, PHONE]);
    sent = [];
    // Not before its pause is over, and then only to who has not had it.
    await notify();
    expect(sent).toEqual([]);
    server.clock.now = new Date(server.clock.now.getTime() + 61_000);
    answers[LAPTOP] = 201;
    await notify();
    expect(sent.map((one) => one.endpoint)).toEqual([LAPTOP]);
    server.clock.now = new Date(server.clock.now.getTime() + 24 * 60 * 60_000);
    expect(await rings(async () => {})).toEqual([]);
  });

  it('gives up after three days, and drops a subscription the service says is gone', async () => {
    await subscribe(PHONE);
    await subscribe(LAPTOP);
    answers[PHONE] = 410;
    answers[LAPTOP] = 503;
    await arrive(mail('cy@example.net', 'Hello'));
    await notify();
    expect(await subscriptions()).toEqual([LAPTOP]);
    server.clock.now = new Date(server.clock.now.getTime() + 4 * 24 * 60 * 60_000);
    sent = [];
    await notify();
    expect(sent).toEqual([]);
    expect(
      await server.db
        .selectFrom('notifications')
        .select('id')
        .where('sent_at', 'is', null)
        .execute(),
    ).toEqual([]);
  });
});

describe('a push service that hangs', () => {
  it('does not hold up new mail behind its retries', async () => {
    await subscribe(LAPTOP);
    answers[LAPTOP] = 500;
    await arrive(mail('cy@example.net', 'One'));
    await notify();
    // The retry is due before the new mail comes.
    server.clock.now = new Date(server.clock.now.getTime() + 61_000);
    await arrive(mail('cy@example.net', 'Two'));
    server.clock.now = new Date(server.clock.now.getTime() + 1_000);
    sent = [];
    await notify();
    expect(sent.map(({ alert }) => alert.body)).toEqual(['Two', 'One']);
  });
});

describe('a subscription', () => {
  it('needs an address a push can be sent to and the browser’s keys', async () => {
    for (const endpoint of [
      'http://push.example/x',
      'https://127.0.0.1/x',
      'https://[::1]/x',
      'https://localhost/x',
      'nonsense',
    ]) {
      expect((await subscribe(endpoint)).status, endpoint).toBe(400);
    }
    const bad = await browser.post('/api/push/subscriptions', {
      endpoint: PHONE,
      keys: { p256dh: 'short', auth: 'short' },
    });
    expect(bad.status).toBe(400);
    expect(await subscriptions()).toEqual([]);
  });

  it('keeps the device’s settings when it subscribes again, and changes them', async () => {
    await subscribe(PHONE, { preview: 'minimal' });
    expect(await jsonOf(await subscribe(PHONE))).toEqual({ preview: 'minimal', showCodes: false });
    const changed = await browser.request('/api/push/subscriptions', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint: PHONE, showCodes: true }),
    });
    expect(await jsonOf(changed)).toEqual({ preview: 'minimal', showCodes: true });
  });

  it('ends with its sign-in: signing out, or signing every other device out', async () => {
    await subscribe(PHONE);
    const other = server.browser();
    const token = await createSession(server.db, owner, 'laptop', server.clock.now, null);
    other.setCookie(`__Host-session=${token}`);
    await subscribe(LAPTOP, {}, other);
    expect(await subscriptions()).toEqual([LAPTOP, PHONE]);
    await browser.post('/api/sessions/end-others');
    expect(await subscriptions()).toEqual([PHONE]);
    await browser.post('/api/auth/logout');
    expect(await subscriptions()).toEqual([]);
  });

  it('keeps a browser subscribed when it signs in again after its sign-in ran out', async () => {
    await subscribe(PHONE);
    server.clock.now = new Date(server.clock.now.getTime() + 40 * 24 * 60 * 60_000);
    const options = await jsonOf(await browser.post('/api/auth/passkey/options'));
    // It still presents the cookie of the sign-in that ran out.
    const response = key.signIn(options.challenge);
    expect((await browser.post('/api/auth/passkey/verify', { response })).status).toBe(200);
    expect(await subscriptions()).toEqual([PHONE]);
  });

  it('tells nothing to a subscription left by a sign-in that was ended', async () => {
    await subscribe(PHONE);
    await server.db.updateTable('sessions').set({ ended_at: server.clock.now }).execute();
    await arrive(mail('cy@example.net', 'Still here'));
    await notify();
    expect(sent).toEqual([]);
  });

  it('outlives a sign-in that only runs out, until he ends sign-ins', async () => {
    await subscribe(PHONE);
    server.clock.now = new Date(server.clock.now.getTime() + 40 * 24 * 60 * 60_000);
    // Signing in again is when what ran out is cleared away.
    await createSession(server.db, owner, 'phone', server.clock.now, null);
    expect(await subscriptions()).toEqual([PHONE]);
    await arrive(mail('cy@example.net', 'Still here'));
    await notify();
    expect(sent).toHaveLength(1);
  });

  it('makes one key, and starts over only if the application key changed', async () => {
    const log = server.deps.log;
    const appKey = randomBytes(32);
    const first = await vapidKeys(server.db, appKey, log);
    expect(await vapidKeys(server.db, appKey, log)).toEqual(first);
    await subscribe(PHONE);
    const second = await vapidKeys(server.db, randomBytes(32), log);
    expect(second.publicKey).not.toBe(first.publicKey);
    expect(await subscriptions()).toEqual([]);
  });
});
