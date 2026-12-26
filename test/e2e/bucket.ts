/**
 * A stand-in for the bucket the mail Worker fills, and for the provider that sends: as much
 * of each API as the app asks for, spoken over HTTP, so that the app's own clients are what
 * talk to it. What was handed over to be sent is listed at `/sent`; `PUT /outcome` says how
 * the next ones are answered.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

type Stored = { body: Buffer; meta: Record<string, string> };
export type Handed = { from: string; recipients: string[]; mime_message: string };

const escaped = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function answer(response: ServerResponse, status: number, xml = '', headers = {}) {
  response.writeHead(status, { 'content-type': 'application/xml', ...headers });
  response.end(xml);
}

/** Answers a send in the provider's place, instead of the listing kept at `/sent`. */
export type Sending = (
  mail: Handed,
  authorization: string,
) => Promise<{ status: number; body: unknown }>;

export function startBucket(
  port: number,
  sending?: Sending,
  /** Answers the calls that set Cloudflare up. */
  cloudflare?: (request: Request) => Promise<Response>,
): Promise<void> {
  const objects = new Map<string, Stored>();
  const sent: Handed[] = [];
  let outcome = 'accept';

  /**
   * `bounce`: every address refuses it. `lose`: the answer never says what happened.
   * `unverified`: the plan sends only to verified addresses.
   */
  function send(response: ServerResponse, mail: Handed) {
    sent.push(mail);
    const reply = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (outcome === 'lose') return reply(500, { success: false, errors: [] });
    if (outcome === 'unverified') return reply(403, { success: false, errors: [{ code: 10208 }] });
    const none: string[] = [];
    const [bounced, queued] =
      outcome === 'bounce' ? [mail.recipients, none] : [none, mail.recipients];
    reply(200, {
      success: true,
      result: {
        message_id: `e2e-${sent.length}@example.org`,
        delivered: [],
        queued,
        permanent_bounces: bounced,
        suppressed_recipients: [],
      },
    });
  }

  async function serve(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? '/', 'http://localhost');
    // Addressed by path: the bucket's name, then the key.
    const key = url.pathname.split('/').slice(2).map(decodeURIComponent).join('/');
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    if (url.pathname.endsWith('/email/sending/send_raw')) {
      const mail = JSON.parse(Buffer.concat(chunks).toString()) as Handed;
      if (!sending) return send(response, mail);
      const answered = await sending(mail, request.headers.authorization ?? '');
      response.writeHead(answered.status, { 'content-type': 'application/json' });
      return response.end(JSON.stringify(answered.body));
    }
    if (cloudflare && /^\/(zones|accounts)(\/|$)/.test(url.pathname)) {
      const body = Buffer.concat(chunks);
      const answered = await cloudflare(
        new Request(url, {
          method: request.method ?? 'GET',
          headers: request.headers as Record<string, string>,
          ...(body.length > 0 && { body }),
        }),
      );
      response.writeHead(answered.status, { 'content-type': 'application/json' });
      return response.end(await answered.text());
    }
    if (url.pathname === '/outcome') {
      outcome = Buffer.concat(chunks).toString();
      return answer(response, 204);
    }
    // A key limited to one bucket may neither list buckets nor look into another.
    if (url.pathname === '/' || url.pathname.startsWith('/jodmai-probe-')) {
      return answer(response, 403, '<Error><Code>AccessDenied</Code></Error>');
    }
    if (url.pathname === '/sent') {
      response.writeHead(200, { 'content-type': 'application/json' });
      return response.end(JSON.stringify(sent));
    }
    const found = objects.get(key);
    const beside = Object.fromEntries(
      Object.entries(found?.meta ?? {}).map(([name, value]) => [`x-amz-meta-${name}`, value]),
    );
    if (url.searchParams.get('list-type') === '2') {
      const prefix = url.searchParams.get('prefix') ?? '';
      const listed = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const entries = listed
        .map(
          (k) =>
            `<Contents><Key>${escaped(k)}</Key><Size>${objects.get(k)?.body.length}</Size></Contents>`,
        )
        .join('');
      return answer(
        response,
        200,
        `<ListBucketResult>${entries}<IsTruncated>false</IsTruncated></ListBucketResult>`,
      );
    }
    const source = request.headers['x-amz-copy-source'];
    if (request.method === 'PUT' && typeof source === 'string') {
      const from = objects.get(source.split('/').slice(1).map(decodeURIComponent).join('/'));
      if (!from) return answer(response, 404, '<Error><Code>NoSuchKey</Code></Error>');
      objects.set(key, from);
      return answer(response, 200, '<CopyObjectResult><ETag>"1"</ETag></CopyObjectResult>');
    }
    if (request.method === 'PUT') {
      const meta: Record<string, string> = {};
      for (const [name, value] of Object.entries(request.headers)) {
        if (name.startsWith('x-amz-meta-')) meta[name.slice('x-amz-meta-'.length)] = String(value);
      }
      objects.set(key, { body: Buffer.concat(chunks), meta });
      return answer(response, 200);
    }
    if (request.method === 'DELETE') {
      objects.delete(key);
      return answer(response, 204);
    }
    if (!found) return answer(response, 404, '<Error><Code>NoSuchKey</Code></Error>');
    response.writeHead(200, { ...beside, 'content-length': found.body.length });
    response.end(request.method === 'HEAD' ? undefined : found.body);
  }

  const server = createServer((request, response) => void serve(request, response));
  return new Promise((listening) => server.listen(port, '127.0.0.1', listening));
}
