import { createServer, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client.ts';
import { testDatabase } from '../database.ts';

describe('a connection the database drops', () => {
  it('between two statements of a transaction fails that transaction, not the process', async () => {
    const database = await testDatabase();
    const db = createDb(database.url);
    const other = createDb(database.url);
    try {
      const attempt = db.transaction().execute(async (trx) => {
        const { rows } = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(trx);
        await sql`select pg_terminate_backend(${rows[0]?.pid ?? 0})`.execute(other);
        // The connection reports the loss with nothing waiting on it.
        await sleep(200);
        await sql`select 1`.execute(trx);
      });
      await expect(attempt).rejects.toThrow();
      // And the pool goes on with a new one.
      expect((await sql<{ one: number }>`select 1 as one`.execute(db)).rows).toEqual([{ one: 1 }]);
    } finally {
      await db.destroy();
      await other.destroy();
      await database.drop();
    }
  });
});

describe('a database that does not answer', () => {
  it('fails the query after a while instead of holding it for ever', async () => {
    // Takes the connection and then says nothing, unlike a port that refuses it.
    const held: Socket[] = [];
    const silent = createServer((socket) => held.push(socket));
    await new Promise<void>((listening) => silent.listen(0, '127.0.0.1', listening));
    const address = silent.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const db = createDb(`postgres://nobody@127.0.0.1:${port}/none`, 200);
    try {
      await expect(sql`select 1`.execute(db)).rejects.toThrow(/timeout/i);
    } finally {
      await db.destroy();
      for (const socket of held) socket.destroy();
      silent.close();
    }
  });
});
