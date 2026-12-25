import { cloudflareOutbound } from '@jodmai/providers/cloudflare/outbound';
import { outboundContract } from '@jodmai/providers/contract';
import { describe, expect, it } from 'vitest';

const account = { accountId: 'acc', sendToken: 'tok' };
const mime = new TextEncoder().encode('Subject: x\r\n\r\nสวัสดี\r\n');
const mail = { from: 'me@example.org', recipients: ['a@example.net', 'b@example.net'], mime };

type Answer = { status: number; body?: unknown; headers?: Record<string, string> } | Error;

function stub(answer: Answer) {
  const asked: { url: string; init: RequestInit }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    asked.push({ url, init });
    if (answer instanceof Error) throw answer;
    const body = typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body);
    return new Response(body, {
      status: answer.status,
      ...(answer.headers && { headers: answer.headers }),
    });
  }) as typeof fetch;
  return { asked, sender: cloudflareOutbound(account, fetcher) };
}

const ok = (result: object = {}) => ({
  status: 200,
  body: {
    success: true,
    errors: [],
    result: {
      message_id: '<abc@example.org>',
      delivered: [],
      queued: [],
      permanent_bounces: [],
      suppressed_recipients: [],
      ...result,
    },
  },
});
const failed = (status: number, code: number) => ({
  status,
  body: { success: false, errors: [{ code, message: 'email.sending.error' }], result: null },
});

const network = (code: string, syscall?: string) =>
  new TypeError('fetch failed', {
    cause: Object.assign(new Error(code), { code, ...(syscall && { syscall }) }),
  });

describe('cloudflare outbound', () => {
  it('posts the message and envelope with the token, following no redirect', async () => {
    const { asked, sender } = stub(ok());
    await sender.send(mail);
    expect(asked[0]?.url).toBe(
      'https://api.cloudflare.com/client/v4/accounts/acc/email/sending/send_raw',
    );
    expect(asked[0]?.init).toMatchObject({
      method: 'POST',
      redirect: 'error',
      headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
    });
    expect(JSON.parse(asked[0]?.init.body as string)).toEqual({
      from: 'me@example.org',
      recipients: ['a@example.net', 'b@example.net'],
      mime_message: 'Subject: x\r\n\r\nสวัสดี\r\n',
    });
    expect(asked[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('accepted, with what became of each recipient', async () => {
    const answer = ok({
      delivered: ['A@Example.net'],
      permanent_bounces: ['b@example.net'],
    });
    expect(await stub(answer).sender.send(mail)).toEqual({
      kind: 'accepted',
      providerMessageId: '<abc@example.org>',
      recipients: [
        { address: 'a@example.net', state: 'delivered' },
        { address: 'b@example.net', state: 'bounced' },
      ],
    });
    const held = await stub(ok({ suppressed_recipients: ['a@example.net'] })).sender.send(mail);
    expect(held.kind === 'accepted' && held.recipients.map((r) => r.state)).toEqual([
      'suppressed',
      'queued',
    ]);
  });

  it.each([
    [400, 10001],
    [400, 10200],
    [400, 10201],
    [400, 10202],
    [400, 10205],
    [401, 10000],
    [401, 10101],
    [403, 10102],
    [403, 10203],
    [403, 10204],
    [403, 10207],
    [403, 10208],
    [404, 10000],
  ])('refused: %i with %i', async (status, code) => {
    const result = await stub(failed(status, code)).sender.send(mail);
    expect(result).toMatchObject({ kind: 'refused', code: String(code) });
    expect(result.kind === 'refused' && result.reason.length).toBeGreaterThan(10);
  });

  it.each([
    [409, 10206],
    [429, 10004],
    [503, 10100],
  ])('tried again later: %i with %i', async (status, code) => {
    expect((await stub(failed(status, code)).sender.send(mail)).kind).toBe('retry');
  });

  it('waits as long as it is asked to', async () => {
    const answer = { ...failed(429, 10004), headers: { 'retry-after': '120' } };
    expect(await stub(answer).sender.send(mail)).toMatchObject({ kind: 'retry', afterMs: 120_000 });
  });

  it.each([
    ['the name did not resolve', network('ENOTFOUND', 'getaddrinfo')],
    ['the connection was refused', network('ECONNREFUSED', 'connect')],
    ['the connection took too long', network('UND_ERR_CONNECT_TIMEOUT')],
    ['the certificate is not theirs', network('ERR_TLS_CERT_ALTNAME_INVALID')],
    [
      'no address could be reached',
      new TypeError('fetch failed', {
        cause: new AggregateError([
          Object.assign(new Error(), { code: 'ENETUNREACH', syscall: 'connect' }),
          Object.assign(new Error(), { code: 'ECONNREFUSED', syscall: 'connect' }),
        ]),
      }),
    ],
  ])('not sent for certain when %s', async (_, error) => {
    expect((await stub(error).sender.send(mail)).kind).toBe('retry');
  });

  it.each([
    ['the connection was reset', network('ECONNRESET', 'read')],
    ['the connection closed', network('UND_ERR_SOCKET')],
    ['the answer did not come', new DOMException('timed out', 'TimeoutError')],
    ['a read timed out', network('ETIMEDOUT', 'read')],
    ['a host became unreachable while reading', network('EHOSTUNREACH', 'read')],
    ['the record layer broke', network('ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC')],
    [
      'one address was reached',
      new TypeError('fetch failed', {
        cause: new AggregateError([
          Object.assign(new Error(), { code: 'ECONNREFUSED', syscall: 'connect' }),
          Object.assign(new Error(), { code: 'ECONNRESET', syscall: 'read' }),
        ]),
      }),
    ],
    ['the server failed', failed(500, 10002)],
    ['a gateway answered', { status: 502, body: '<html>bad gateway</html>' }],
    ['a limit came without its code', { status: 429, body: {} }],
    ['the answer cannot be read', { status: 200, body: 'not json' }],
    ['the answer says nothing', { status: 200, body: { success: true } }],
    ['a refusal has an unknown code', failed(400, 99999)],
    ['a token is turned down by the gate before the API', failed(403, 9109)],
  ] as [string, Answer][])('unknown when %s', async (_, answer) => {
    expect((await stub(answer).sender.send(mail)).kind).toBe('unknown');
  });

  it('names the code of an answer it cannot place', async () => {
    const result = await stub(failed(403, 9109)).sender.send(mail);
    expect(result).toMatchObject({ reason: expect.stringContaining('(9109)') });
  });

  it('refuses bytes it cannot carry unchanged, and asks nothing', async () => {
    const { asked, sender } = stub(ok());
    const result = await sender.send({ ...mail, mime: new Uint8Array([0x53, 0xff, 0x0a]) });
    expect(result).toMatchObject({ kind: 'refused', code: 'encoding' });
    expect(asked).toEqual([]);
  });

  it('never says the token', async () => {
    const results = await Promise.all(
      [failed(401, 10101), network('ECONNRESET'), { status: 500, body: 'tok' }].map((answer) =>
        stub(answer as Answer).sender.send(mail),
      ),
    );
    expect(JSON.stringify(results)).not.toContain('tok"');
  });
});

outboundContract('cloudflare', async () => {
  const seen: Uint8Array[] = [];
  const fetcher = (async (_: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as { mime_message: string };
    seen.push(new TextEncoder().encode(body.mime_message));
    return new Response(JSON.stringify(ok().body), { status: 200 });
  }) as typeof fetch;
  return { sender: cloudflareOutbound(account, fetcher), accepted: async () => seen };
});
