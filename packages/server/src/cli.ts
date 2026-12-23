/** Commands run on the server, next to the app: `jodmai <command>`. */
import { parseArgs } from 'node:util';
import { addressAdd } from './cli/address.ts';
import { recover } from './cli/recover.ts';
import { ConfigError, loadConfig } from './config.ts';
import { createDb } from './db/client.ts';
import { migrate } from './db/migrate.ts';
import { consoleLog as log } from './log.ts';

const USAGE = `usage:
  jodmai recover                            a one-time sign-in link for the owner
  jodmai address add <address> [--external] add one of your addresses`;

async function run(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { external: { type: 'boolean', default: false } },
  });
  const [command, ...rest] = positionals;
  const adding = command === 'address' && rest[0] === 'add' && rest[1] !== undefined;
  if (!(command === 'recover' && rest.length === 0) && !(adding && rest.length === 2)) {
    log.error(USAGE);
    return 2;
  }
  const config = loadConfig(process.env);
  const db = createDb(config.databaseUrl);
  try {
    await migrate(db);
    const owner = await db
      .selectFrom('users')
      .select('id')
      .where('role', '=', 'owner')
      .executeTakeFirst();
    if (!owner) {
      log.error(`no account yet: open ${config.appUrl.origin} and finish setup first`);
      return 1;
    }
    return adding
      ? await addressAdd(db, owner.id, rest[1] as string, values.external, log)
      : await recover(db, config, owner.id, log);
  } finally {
    await db.destroy();
  }
}

try {
  process.exitCode = await run();
} catch (error) {
  if (
    !(error instanceof ConfigError) &&
    !(error as { code?: string }).code?.startsWith('ERR_PARSE_ARGS')
  ) {
    throw error;
  }
  log.error((error as Error).message);
  process.exitCode = 2;
}
