/** Stopping the server: not held up by an open page, and no answer cut off. */
import { Agent, createServer, get, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { closeServer } from '../src/http/close.ts';

const agent = new Agent({ keepAlive: true, maxSockets: 1 });
let server: Server;

/** A listening server, and a client that asks it on the one connection it keeps. */
async function serving(answer: RequestListener) {
  server = createServer(answer);
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  const { port } = server.address() as AddressInfo;
  return () =>
    new Promise<string>((said, failed) => {
      get({ host: '127.0.0.1', port, agent }, (response) => {
        let body = '';
        response.on('data', (chunk) => (body += chunk)).on('end', () => said(body));
      }).on('error', failed);
    });
}

afterEach(() => {
  server.closeAllConnections();
  agent.destroy();
});

describe('closing the server', () => {
  // As an open page does: its event stream ends with the server, and it asks again soon after.
  it('does not wait for a page that keeps asking on one connection', async () => {
    const ask = await serving((_request, response) => {
      setTimeout(() => response.end('ok'), 200);
    });
    let gone = false;
    const page = (async () => {
      while (!gone) {
        await ask().catch(() => {});
        await sleep(300);
      }
    })();
    await sleep(100);
    try {
      await closeServer(server);
    } finally {
      gone = true;
      await page;
    }
  }, 4_000);

  it('finishes the answer in hand first', async () => {
    const ask = await serving((_request, response) => {
      setTimeout(() => response.end('the whole answer'), 400);
    });
    const answer = ask();
    await sleep(100);
    await closeServer(server);
    expect(await answer).toBe('the whole answer');
  });
});
