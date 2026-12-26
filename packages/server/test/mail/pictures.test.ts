/** Pictures from elsewhere: only the signed, only public addresses, only small raster ones. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { MessageView } from '@jodmai/core/api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { acceptInbound } from '../../src/ingest/accept.ts';
import { indexDelivery } from '../../src/ingest/index-message.ts';
import { isSigned, pictureLink } from '../../src/mail/picture-links.ts';
import { fetchPicture } from '../../src/net/picture.ts';
import { resolvePublic } from '../../src/net/public-address.ts';
import { type Browser, type Harness, harness, jsonOf } from '../auth/app.ts';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

let server: Harness;
let browser: Browser;
let owner: string;
let site: Server;
let port: number;
let keys = 0;
const asked: string[] = [];

beforeAll(async () => {
  site = createServer((request, response) => {
    asked.push(
      `${request.url} cookie=${request.headers.cookie ?? ''} from=${request.headers.referer ?? ''}`,
    );
    const path = new URL(request.url ?? '/', 'http://pictures.example').pathname;
    const to = new URL(request.url ?? '/', 'http://pictures.example').searchParams.get('to');
    if (to) return void response.writeHead(302, { location: to }).end();
    if (path === '/dot.png')
      return void response.writeHead(200, { 'content-type': 'text/html' }).end(PNG);
    if (path === '/a.svg') {
      return void response
        .writeHead(200, { 'content-type': 'image/png' })
        .end('<svg onload="x()"/>');
    }
    if (path === '/big')
      return void response.writeHead(200).end(Buffer.concat([PNG, Buffer.alloc(2000)]));
    if (path === '/slow') return void response.writeHead(200).write(PNG);
    if (path === '/loop') return void response.writeHead(302, { location: '/loop' }).end();
    response.writeHead(404).end();
  });
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
  port = (site.address() as AddressInfo).port;
  server = await harness(
    {},
    {
      pictures: {
        // The test's site stands for a public one; every other name is judged as ever.
        resolve: async (url, protocols) =>
          url.hostname === 'pictures.example'
            ? { address: '127.0.0.1', family: 4 }
            : resolvePublic(url, protocols),
        maxBytes: 1000,
        deadlineMs: 500,
      },
    },
  );
  browser = server.browser();
  await browser.claim();
  await browser.post('/api/addresses', { address: 'me@example.org' });
  owner = (await server.db.selectFrom('users').select('id').executeTakeFirstOrThrow()).id;
});
afterAll(async () => {
  site.closeAllConnections();
  site.close();
  await server.close();
});

async function arrive(sources: string[], auth: 'pass' | 'fail' = 'pass') {
  const text = [
    'From: Garden <news@garden.example>',
    'To: me@example.org',
    `Subject: Issue ${++keys}`,
    `Message-ID: <g${keys}@garden.example>`,
    'Content-Type: text/html; charset=utf-8',
    '',
    sources.map((source) => `<img src="${source}">`).join(''),
    '',
  ].join('\r\n');
  const { deliveryId } = await acceptInbound(server.deps, owner, {
    key: `${keys}.eml`,
    from: 'news@garden.example',
    to: 'me@example.org',
    receivedAt: new Date(Date.UTC(2026, 11, 1, 0, 0, keys)),
    auth: { spf: auth, dkim: auth, dmarc: auth },
    raw: async () => new TextEncoder().encode(text),
  });
  return (await indexDelivery(server.deps, deliveryId)).messageId as string;
}

const links = async (id: string) =>
  jsonOf<Record<string, string>>(await browser.request(`/api/messages/${id}/images`));
const at = (path: string) => `http://pictures.example:${port}${path}`;
const fetched = async (path: string) => {
  const found = await links(await arrive([at(path)]));
  return browser.request(found[at(path)] as string);
};

describe('a picture from elsewhere', () => {
  it('is served to the owner from the server, asked for with nothing of his', async () => {
    const id = await arrive([at('/dot.png?u=1'), 'cid:x', 'data:image/png;base64,AA==']);
    const found = await links(id);
    expect(Object.keys(found)).toEqual([at('/dot.png?u=1')]);
    asked.length = 0;
    const picture = await browser.request(found[at('/dot.png?u=1')] as string);
    expect(picture.status).toBe(200);
    expect(picture.headers.get('content-type')).toBe('image/png');
    expect(picture.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(Buffer.from(await picture.arrayBuffer())).toEqual(PNG);
    expect(asked).toEqual(['/dot.png?u=1 cookie= from=']);
  });

  it('is fetched only at an address the server signed, for its owner, for a day', async () => {
    const key = server.config.appKey;
    const made = pictureLink(key, owner, at('/dot.png'), server.clock.now);
    for (const path of [
      `/api/image?u=${encodeURIComponent(at('/dot.png'))}`,
      made.replace('dot.png', 'big'),
      made.replace(/e=\d+/, 'e=99999999999999'),
    ]) {
      expect((await browser.request(path)).status, path).toBe(403);
    }
    expect((await server.browser().request(made)).status).toBe(401);
    const given = Object.fromEntries(new URL(made, 'http://jodmai.example').searchParams) as never;
    const now = server.clock.now;
    expect(isSigned(key, owner, given, now)).toBe(true);
    expect(isSigned(key, 'somebody-else', given, now)).toBe(false);
    expect(isSigned(key, owner, given, new Date(now.getTime() + 25 * 3_600_000))).toBe(false);
  });

  it('is never had from inside, also after a redirect', async () => {
    for (const to of [
      'http://127.0.0.1:1/x',
      'http://169.254.169.254/latest/meta-data',
      'http://[::ffff:127.0.0.1]/x',
      'http://10.1.2.3/x',
      'file:///etc/passwd',
    ]) {
      const response = await fetched(`/r?to=${encodeURIComponent(to)}`);
      expect(response.status, to).toBe(403);
    }
    const direct = await links(await arrive(['http://127.0.0.1/x.png']));
    expect((await browser.request(direct['http://127.0.0.1/x.png'] as string)).status).toBe(403);
  });

  it('is cut off when it is too much or too slow, and is a raster picture or nothing', async () => {
    for (const path of ['/big', '/slow', '/a.svg', '/loop', '/missing']) {
      expect((await fetched(path)).status, path).toBe(502);
    }
  });

  it('keeps to its time while a name is still being looked up', async () => {
    const resolve = () => new Promise<never>(() => {});
    await expect(
      fetchPicture('http://pictures.example/a.png', { resolve, deadlineMs: 50 }),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
  });

  it('is not offered for a mail that may be a trick', async () => {
    expect(await links(await arrive([at('/dot.png')], 'fail'))).toEqual({});
  });

  it('may be shown unasked only on his word, for all or for the sender', async () => {
    const id = await arrive([at('/dot.png')]);
    const view = async (of = id) =>
      jsonOf<MessageView>(await browser.request(`/api/messages/${of}`));
    const { picturesAllowed, sender } = await view();
    expect(picturesAllowed).toBe(false);
    const person = `/api/people/${sender?.personId}`;
    const set = (imagesAllowed: unknown) =>
      browser.request(person, { method: 'PATCH', json: { imagesAllowed } });
    expect((await set('yes')).status).toBe(400);
    expect((await set(true)).status).toBe(204);
    expect((await view()).picturesAllowed).toBe(true);
    expect(await jsonOf(await browser.request('/api/people/pictures'))).toMatchObject([
      { addresses: ['news@garden.example'] },
    ]);
    const forged = await arrive([at('/dot.png')], 'fail');
    expect((await view(forged)).picturesAllowed).toBe(false);
    await set(false);
    expect((await view()).picturesAllowed).toBe(false);
    await browser.request('/api/settings', { method: 'PATCH', json: { blockImages: false } });
    expect((await view()).picturesAllowed).toBe(true);
    expect((await view(forged)).picturesAllowed).toBe(false);
    // What he put away as spam asks nothing of anybody until he says so.
    const put = await browser.post('/api/actions', {
      target: { messageIds: [id] },
      action: 'junk',
      upTo: 1_000_000_000,
    });
    expect(put.status).toBe(200);
    expect((await view()).picturesAllowed).toBe(false);
  });
});
