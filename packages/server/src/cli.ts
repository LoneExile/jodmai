/** Commands run on the server, next to the app: `jodmai <command>`. */
import { parseArgs } from 'node:util';
import { openBlobStore } from './blobs/open.ts';
import { addressAdd } from './cli/address.ts';
import { importUntilInterrupted } from './cli/import.ts';
import { passkeyList, passkeyRemove } from './cli/passkey.ts';
import { recover } from './cli/recover.ts';
import { sessionsEnd } from './cli/sessions.ts';
import { type Config, ConfigError, loadConfig } from './config.ts';
import { createDb, type Db } from './db/client.ts';
import { migrate } from './db/migrate.ts';
import { consoleLog as log } from './log.ts';
import { createMailReader } from './mail/reader.ts';

const USAGE = `usage:
  jodmai recover                            a one-time sign-in link for the owner
  jodmai sessions end                       sign out every device
  jodmai passkey list                       the passkeys that can sign in
  jodmai passkey remove <id>                forget a passkey and end what it signed in
  jodmai address add <address> [--external] add one of your addresses
  jodmai import <path> [--label <name>] [--sent]
                                            take in .eml and mbox files`;

type Command = {
  /** How many arguments follow the command's words. */
  args: number;
  run(db: Db, ownerId: string, config: Config, argument: string, flags: Flags): Promise<number>;
};

type Flags = { external: boolean; sent: boolean; label?: string | undefined };

async function runImport(db: Db, ownerId: string, config: Config, path: string, flags: Flags) {
  const reader = createMailReader();
  try {
    const deps = { db, blobs: openBlobStore(config.storage), reader, log };
    const { label, sent } = flags;
    return await importUntilInterrupted(deps, ownerId, path, { sent, ...(label && { label }) });
  } finally {
    await reader.close();
  }
}

const COMMANDS = new Map<string, Command>([
  ['recover', { args: 0, run: (db, owner, config) => recover(db, config, owner, log) }],
  ['sessions end', { args: 0, run: (db, owner) => sessionsEnd(db, owner, log) }],
  ['passkey list', { args: 0, run: (db, owner) => passkeyList(db, owner, log) }],
  ['passkey remove', { args: 1, run: (db, owner, _, id) => passkeyRemove(db, owner, id, log) }],
  [
    'address add',
    {
      args: 1,
      run: (db, owner, _, address, { external }) => addressAdd(db, owner, address, external, log),
    },
  ],
  ['import', { args: 1, run: runImport }],
]);

async function run(): Promise<number> {
  const argv = process.argv.slice(2);
  // A passkey id may begin with a dash: what follows these two words is never an option.
  if (argv[0] === 'passkey' && argv[1] === 'remove' && argv[2] !== '--') argv.splice(2, 0, '--');
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      external: { type: 'boolean', default: false },
      sent: { type: 'boolean', default: false },
      label: { type: 'string' },
    },
  });
  // A command is one or two words.
  const words = COMMANDS.has(positionals[0] ?? '') ? 1 : 2;
  const command = COMMANDS.get(positionals.slice(0, words).join(' '));
  const args = positionals.slice(words);
  if (!command || args.length !== command.args) {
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
    return await command.run(db, owner.id, config, args[0] ?? '', values);
  } finally {
    await db.destroy();
  }
}

try {
  process.exitCode = await run();
} catch (error) {
  if (!(error instanceof Error)) throw error;
  const code = 'code' in error ? String(error.code) : '';
  if (error instanceof ConfigError || code.startsWith('ERR_PARSE_ARGS')) {
    log.error(error.message);
    process.exitCode = 2;
  } else if (code && !code.startsWith('ERR_')) {
    // The database or the storage said no; where in our code we asked adds nothing.
    log.error(`jodmai: ${code}: ${error.message}. Nothing is lost: run the command again.`);
    process.exitCode = 1;
  } else {
    throw error;
  }
}
