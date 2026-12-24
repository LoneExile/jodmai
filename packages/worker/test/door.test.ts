import {
  createExecutionContext,
  createMessageBatch,
  createScheduledController,
  env,
  getQueueResult,
  reset,
  waitOnExecutionContext,
} from 'cloudflare:test';
import {
  POKE_HEADER,
  pokeSignature,
  readAddress,
  WORKER_VERSION,
} from '@jodmai/providers/cloudflare/wire';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import door, { type Env } from '../src/index.ts';

// The bindings the tests are given are the Worker's own.
declare global {
  namespace Cloudflare {
    interface Env extends WorkerEnv {}
  }
}
type WorkerEnv = Env;

/** A mail with bytes that are no text, which must be kept as they are. */
const RAW = new Uint8Array([
  ...new TextEncoder().encode('From: ann@example.com\r\nSubject: hi\r\n\r\nbytes stay: '),
  0xff,
  0x00,
  0x80,
  0x0d,
  0x0a,
]);
const MINUTE = 60_000;

beforeEach(async () => {
  await reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** What Cloudflare hands the Worker for one recipient of one mail. */
function arriving({
  from = 'ann@example.com',
  to = 'me@example.org',
  size = RAW.length,
  raw = new Response(RAW).body as ReadableStream<Uint8Array>,
}: {
  from?: string;
  to?: string;
  size?: number;
  raw?: ReadableStream<Uint8Array>;
} = {}) {
  const setReject = vi.fn();
  const message = {
    from,
    to,
    raw,
    rawSize: size,
    headers: new Headers(),
    setReject,
  } as unknown as ForwardableEmailMessage;
  return { message, setReject };
}

async function deliver(message: ForwardableEmailMessage, bindings: Env = env) {
  const ctx = createExecutionContext();
  await door.email(message, bindings, ctx);
  await waitOnExecutionContext(ctx);
}

const kept = async (prefix = 'inbound/') => (await env.BUCKET.list({ prefix })).objects;

/** A bucket that cannot be written to. */
const away = () => Promise.reject(new Error('the bucket is away'));
const unwritable = { ...env, BUCKET: { put: away, delete: away } } as unknown as Env;

/** The mail arriving a few bytes at a time. */
const PIECE = 7;
const inPieces = () =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < RAW.length; at += PIECE) controller.enqueue(RAW.slice(at, at + PIECE));
      controller.close();
    },
  });

describe('arriving mail', () => {
  it('is kept byte for byte, whoever it is for, with its envelope beside it', async () => {
    const { message, setReject } = arriving({ to: 'nobody-knows@example.net' });
    await deliver(message);
    const [object, ...others] = await kept();
    expect(others).toEqual([]);
    expect(object?.key).toMatch(/^inbound\/\d{13}-[0-9a-f-]{36}\.eml$/);
    const stored = await env.BUCKET.get(object?.key as string);
    expect(new Uint8Array(await (stored as R2ObjectBody).arrayBuffer())).toEqual(RAW);
    expect(stored?.customMetadata).toEqual({
      from: 'ann@example.com',
      to: 'nobody-knows@example.net',
      v: WORKER_VERSION,
    });
    expect(setReject).not.toHaveBeenCalled();
  });

  it.each([
    ['a name in another script', 'สมชาย@example.com'],
    ['a percent sign', '100%sure@example.com'],
    ['none, as for a bounce', ''],
  ])('keeps a sender with %s', async (_what, from) => {
    await deliver(arriving({ from }).message);
    const [object] = await kept();
    const stored = await env.BUCKET.head(object?.key as string);
    const written = stored?.customMetadata?.from as string;
    expect(written).toMatch(/^[ -~]*$/);
    expect(readAddress(written)).toBe(from);
  });

  it('asks the sender to try again, and refuses nothing, when it cannot be kept', async () => {
    const { message, setReject } = arriving();
    await expect(deliver(message, unwritable)).rejects.toThrow('the bucket is away');
    expect(setReject).not.toHaveBeenCalled();
  });

  // A stated size that falls between two pieces is the case that leaves a whole-looking object.
  it.each([
    ['ends short of', RAW.length + 1],
    ['runs past', 3 * PIECE],
  ])('keeps nothing of a mail that %s its stated size', async (_what, size) => {
    await expect(deliver(arriving({ size, raw: inPieces() }).message)).rejects.toThrow();
    expect(await kept()).toEqual([]);
  });
});

describe('the poke', () => {
  const poked = { ...env, POKE_URL: 'https://mail.example.org/api/poke', POKE_SECRET: 's3cret' };

  it('goes once the mail is kept, signed and carrying none of it', async () => {
    const sent: { url: string; init: RequestInit; kept: number }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      sent.push({ url, init, kept: (await kept()).length });
      return new Response(null, { status: 204 });
    });
    await deliver(arriving().message, poked);
    expect(sent).toHaveLength(1);
    const [{ url, init, kept: already }] = sent as [(typeof sent)[number]];
    expect([url, init.method, init.body, already]).toEqual([poked.POKE_URL, 'POST', undefined, 1]);
    const header = new Headers(init.headers).get(POKE_HEADER) as string;
    const [, t, n, v1] = /^t=(\d+),n=([0-9a-f-]{36}),v1=([0-9a-f]{64})$/.exec(header) ?? [];
    expect(Math.abs(Number(t) - Date.now() / 1000)).toBeLessThan(60);
    expect(v1).toBe(await pokeSignature('s3cret', Number(t), n as string, ''));
  });

  it('may fail without the mail being asked for again', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new Error('the app is away')));
    await deliver(arriving().message, poked);
    expect(await kept()).toHaveLength(1);
  });
});

describe('notices of sent mail', () => {
  const batch = () =>
    createMessageBatch('jodmai-events', [
      { id: 'one', timestamp: new Date(), attempts: 1, body: { type: 'delivered' } },
      { id: 'two', timestamp: new Date(), attempts: 1, body: { type: 'bounced' } },
    ]);

  it('are kept for the app, and only then taken off the queue', async () => {
    const messages = batch();
    const ctx = createExecutionContext();
    await door.queue(messages, env);
    const result = await getQueueResult(messages, ctx);
    expect(result.explicitAcks.toSorted()).toEqual(['one', 'two']);
    const stored = await env.BUCKET.get('events/two.json');
    expect(await stored?.json()).toEqual({ type: 'bounced' });
  });

  it('stay on the queue when they cannot be kept', async () => {
    const messages = batch();
    const ctx = createExecutionContext();
    await door.queue(messages, unwritable);
    const result = await getQueueResult(messages, ctx);
    expect(result.explicitAcks).toEqual([]);
    expect(result.retryMessages.map((message) => message.msgId).toSorted()).toEqual(['one', 'two']);
  });
});

describe('the alert', () => {
  const mail = { ALERT_FROM: 'jodmai@example.org', ALERT_TO: 'me@example.net' };

  /** The bindings with the alert wired up, and what went through it. */
  function alerting() {
    // The real binding stands behind the record, so a message it would not take fails here too.
    const send = vi.fn((message: EmailMessage) => (env.ALERT as SendEmail).send(message));
    return { bindings: { ...env, ...mail, ALERT: { send } } as unknown as Env, send };
  }

  const look = (bindings: Env, minutesFromNow: number) =>
    door.scheduled(
      createScheduledController({ scheduledTime: Date.now() + minutesFromNow * MINUTE }),
      bindings,
    );

  it('goes once mail has waited half an hour, and not again for six hours', async () => {
    const { bindings, send } = alerting();
    await deliver(arriving().message);
    await look(bindings, 29);
    expect(send).not.toHaveBeenCalled();
    await look(bindings, 31);
    await look(bindings, 46);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatchObject({ from: mail.ALERT_FROM, to: mail.ALERT_TO });
    await look(bindings, 6 * 60 + 1);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('tells of a new wait at once, when the app had taken what waited before', async () => {
    const { bindings, send } = alerting();
    await deliver(arriving().message);
    await look(bindings, 31);
    await env.BUCKET.delete((await kept()).map((object) => object.key));
    await look(bindings, 46);
    await deliver(arriving().message);
    await look(bindings, 90);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('stays quiet when nothing waits', async () => {
    const { bindings, send } = alerting();
    await env.BUCKET.put('events/old.json', '{}');
    await look(bindings, 60);
    expect(send).not.toHaveBeenCalled();
  });

  it('is off unless there is somebody to write to', async () => {
    const { bindings, send } = alerting();
    await deliver(arriving().message);
    await look({ ...bindings, ALERT_TO: undefined }, 60);
    expect(send).not.toHaveBeenCalled();
  });
});
