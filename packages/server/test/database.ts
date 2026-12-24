import { randomBytes } from 'node:crypto';
import pg from 'pg';

/**
 * A new database, dropped again by `drop()`: empty, or a copy of `template`, which must
 * have nothing connected to it.
 */
export async function testDatabase(
  server = process.env.TEST_DATABASE_URL,
  template?: string,
): Promise<{ url: string; name: string; drop(): Promise<void> }> {
  if (!server) throw new Error('TEST_DATABASE_URL is not set');
  const name = `test_${randomBytes(8).toString('hex')}`;
  const admin = async (statement: string) => {
    const client = new pg.Client({ connectionString: server });
    await client.connect();
    try {
      await client.query(statement);
    } finally {
      await client.end();
    }
  };
  await admin(`create database ${name}${template ? ` template ${template}` : ''}`);
  const url = new URL(server);
  url.pathname = `/${name}`;
  return { url: url.href, name, drop: () => admin(`drop database ${name} with (force)`) };
}
