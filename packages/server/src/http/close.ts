import type { Server } from 'node:http';

/**
 * Stops listening and waits for what is being answered. A page left open asks again on the
 * connection it has, sooner than an idle one is dropped, and would hold the server up for good:
 * so each connection is closed as soon as it has nothing in hand.
 */
export function closeServer(server: Server): Promise<void> {
  return new Promise((done) => {
    const idle = setInterval(() => server.closeIdleConnections(), 100);
    server.close(() => {
      clearInterval(idle);
      done();
    });
  });
}
