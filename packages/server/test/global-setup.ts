import { PostgreSqlContainer } from '@testcontainers/postgresql';

/** One PostgreSQL for the whole run; each test makes its own database in it. */
export default async function setup() {
  if (process.env.TEST_DATABASE_URL) return;
  const container = await new PostgreSqlContainer('postgres:18').start();
  process.env.TEST_DATABASE_URL = container.getConnectionUri();
  return async () => {
    await container.stop();
  };
}
