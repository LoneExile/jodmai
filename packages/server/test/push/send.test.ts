/** What a device is told, and that a push goes only to the public address that was checked. */
import { createECDH, randomBytes } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import ipaddr from 'ipaddr.js';
import { describe, expect, it } from 'vitest';
import { generateVAPIDKeys } from 'web-push';
import { isPublicAddress, NotPublicError, resolvePublic } from '../../src/net/public-address.ts';
import { type About, pushPayload } from '../../src/push/payload.ts';
import { pushSender } from '../../src/push/send.ts';

const about = (subject: string, text = 'Hello.'): About => ({
  from: { name: 'Bo', address: 'bo@example.com', known: true },
  you: false,
  subject,
  text,
});
const FULL = { preview: 'full', showCodes: false } as const;
const SHOWN = { preview: 'full', showCodes: true } as const;
const MINIMAL = { preview: 'minimal', showCodes: true } as const;
const plain = { mark: null, signIn: false } as const;
const signIn = { mark: null, signIn: true } as const;

describe('a push', () => {
  it('says sender and subject, with the address beside a name he does not know', () => {
    expect(pushPayload(about('Lunch'), plain, FULL)).toEqual({ title: 'Bo', body: 'Lunch' });
    const stranger = { ...about('Lunch'), from: { name: 'Bo', address: 'x@example.net' } };
    expect(pushPayload(stranger, { mark: 'new', signIn: false }, FULL).title).toBe(
      'Bo <x@example.net> (new sender)',
    );
    expect(pushPayload({ ...about('Hi'), you: true }, plain, FULL).title).toBe('You');
    expect(pushPayload(about('Hi'), { mark: 'unverified', signIn: false }, FULL).title).toBe(
      'Bo (unverified sender)',
    );
  });

  it('hides a sign-in code and its subject unless codes are shown', () => {
    const mail = about('482913 is your code', 'Your code is 482913.');
    expect(pushPayload(mail, signIn, FULL)).toEqual({ title: 'Sign-in code from Bo' });
    expect(pushPayload(mail, signIn, SHOWN)).toEqual({
      title: 'Sign-in code from Bo: 482913',
      body: '482913 is your code',
    });
    const two = about('Codes', 'code 111111 or code 222222');
    expect(pushPayload(two, signIn, SHOWN).title).toBe('Sign-in code from Bo');
  });

  it('hides a code written in two groups, and counts two writings of one as one', () => {
    const mail = about('123 456 is your code', 'Your code is 123456.');
    expect(JSON.stringify(pushPayload(mail, signIn, FULL))).not.toMatch(/123.?456/);
    expect(JSON.stringify(pushPayload(mail, plain, FULL))).not.toMatch(/123.?456/);
    expect(pushPayload(mail, signIn, SHOWN).title).toMatch(/^Sign-in code from Bo: 123 ?456$/);
  });

  it('fits what a push service takes, however long the names and subject are', () => {
    const mail = {
      ...about('เรื่องยาวมาก'.repeat(400)),
      from: { name: '🙂'.repeat(500), address: 'x@example.net' },
    };
    const alert = pushPayload(mail, { mark: 'new', signIn: false }, FULL);
    expect(Buffer.byteLength(JSON.stringify(alert))).toBeLessThan(3000);
    expect(alert.title.isWellFormed()).toBe(true);
    expect(alert.title).toContain('(new sender)');
  });

  it('drops the subject of ordinary mail that has a code in it', () => {
    const door = about('Door code 4512', 'See you.');
    expect(pushPayload(door, plain, FULL)).toEqual({ title: 'New mail from Bo' });
    expect(pushPayload(door, plain, SHOWN)).toEqual({ title: 'Bo', body: 'Door code 4512' });
    const inBody = about('The door', 'The code is 4512.');
    expect(pushPayload(inBody, plain, FULL)).toEqual({ title: 'Bo', body: 'The door' });
  });

  it('keeps a code out of a name the sender chose', () => {
    const mail = {
      ...about('Hi', 'Your code is 4512.'),
      from: { name: 'Code 4512', address: 'x@example.net' },
    };
    expect(JSON.stringify(pushPayload(mail, signIn, FULL))).not.toContain('4512');
  });

  it('says only that mail came, where asked to', () => {
    const mail = about('482913 is your code', 'Your code is 482913.');
    expect(pushPayload(mail, signIn, MINIMAL)).toEqual({ title: 'New mail' });
    expect(pushPayload(mail, { mark: 'new', signIn: false }, MINIMAL)).toEqual({
      title: 'New mail from a new sender',
    });
  });
});

/** Written from bytes: these are the addresses a push must never reach, or may. */
const v4 = (...bytes: number[]) => ipaddr.fromByteArray(bytes).toString();

describe('where the server may be sent', () => {
  it('only to public addresses', () => {
    for (const address of [
      v4(9, 9, 9, 9),
      ipaddr.fromByteArray([0x26, 0x20, 0, 0xfe, ...Array(11).fill(0), 9]).toString(),
    ]) {
      expect(isPublicAddress(address), address).toBe(true);
    }
    for (const address of [
      v4(127, 0, 0, 1),
      v4(10, 1, 2, 3),
      v4(192, 168, 0, 1),
      v4(172, 16, 5, 4),
      v4(169, 254, 169, 254),
      v4(100, 64, 0, 1),
      v4(0, 0, 0, 0),
      v4(224, 0, 0, 1),
      '::1',
      'fe80::1',
      ipaddr.fromByteArray([0xfc, 0, ...Array(13).fill(0), 1]).toString(),
      ipaddr.fromByteArray([...Array(10).fill(0), 0xff, 0xff, 127, 0, 0, 1]).toString(),
      ipaddr.fromByteArray([0, 0x64, 0xff, 0x9b, ...Array(8).fill(0), 10, 0, 0, 1]).toString(),
      ipaddr.fromByteArray([0x20, 0x02, 10, 0, 0, 1, ...Array(10).fill(0)]).toString(),
      'push.example',
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
  });

  it('only if every answer for a name is public, over the protocol asked for', async () => {
    const answers =
      (...addresses: string[]) =>
      async () =>
        addresses.map((address) => ({ address, family: 4 }));
    const url = new URL('https://push.example/x');
    expect(await resolvePublic(url, ['https:'], answers(v4(9, 9, 9, 9)))).toEqual({
      address: v4(9, 9, 9, 9),
      family: 4,
    });
    for (const found of [
      answers(v4(10, 0, 0, 1)),
      answers(v4(9, 9, 9, 9), v4(127, 0, 0, 1)),
      answers(),
    ]) {
      await expect(resolvePublic(url, ['https:'], found)).rejects.toBeInstanceOf(NotPublicError);
    }
    for (const bad of ['http://push.example/x', 'https://user@push.example/x']) {
      await expect(
        resolvePublic(new URL(bad), ['https:'], answers(v4(9, 9, 9, 9))),
      ).rejects.toBeInstanceOf(NotPublicError);
    }
  });
});

describe('sending', () => {
  it('connects to the address that was checked, whatever the name says, encrypted and signed', async () => {
    const got: { url: string; headers: IncomingHttpHeaders; body: Buffer }[] = [];
    const server = createServer((incoming, response) => {
      const chunks: Buffer[] = [];
      incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
      incoming.on('end', () => {
        got.push({
          url: incoming.url ?? '',
          headers: incoming.headers,
          body: Buffer.concat(chunks),
        });
        response.writeHead(201).end();
      });
    });
    await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
    const { port } = server.address() as AddressInfo;
    const pair = createECDH('prime256v1');
    const device = {
      endpoint: `http://push.example:${port}/device`,
      p256dh: pair.generateKeys('base64url'),
      auth: randomBytes(16).toString('base64url'),
    };
    const send = pushSender(generateVAPIDKeys(), new URL('https://mail.example'), {
      resolve: async () => ({ address: '127.0.0.1', family: 4 }),
      request,
      protocols: ['http:'],
    });
    try {
      expect(await send(device, JSON.stringify({ title: 'secret words' }))).toBe(201);
    } finally {
      server.close();
    }
    expect(got).toHaveLength(1);
    expect(got[0]?.url).toBe('/device');
    expect(got[0]?.headers).toMatchObject({
      ttl: String(3 * 24 * 60 * 60),
      urgency: 'high',
      'content-encoding': 'aes128gcm',
    });
    expect(got[0]?.headers.authorization).toMatch(/^vapid t=.+, k=.+/);
    expect(got[0]?.body.toString('latin1')).not.toContain('secret');
  });
});
