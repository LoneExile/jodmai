import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { DB } from './schema.ts';

export type Db = Kysely<DB>;

const INT8 = 20;
// Sizes, counters and change numbers stay far below 2^53.
const types: pg.CustomTypesConfig = {
  getTypeParser: (oid, format) => (oid === INT8 ? Number : pg.types.getTypeParser(oid, format)),
};

export function createDb(url: string, connectMs = 30_000): Db {
  // Without a limit, a database that does not answer would hold every request and connection.
  const pool = new pg.Pool({
    connectionString: url,
    max: 10,
    connectionTimeoutMillis: connectMs,
    types,
  });
  // Without a listener, a database restart would end the process.
  pool.on('error', (error) => console.error(`database connection lost: ${error.message}`));
  // One held by a transaction, between two statements, reports on itself: the next
  // statement on it fails, which says all there is to say.
  pool.on('connect', (client) => client.on('error', () => {}));
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}
