/** Commands run on the server, next to the app: `jodmai <command>`. */
import { parseArgs } from 'node:util';
import { AUTH_SERV_ID, cloudflareChecks } from '@jodmai/providers/cloudflare/inbound';
import { openBlobStore } from './blobs/open.ts';
import { addressAdd } from './cli/address.ts';
import { exportMail } from './cli/export.ts';
import { importUntilInterrupted } from './cli/import.ts';
import { passkeyList, passkeyRemove } from './cli/passkey.ts';
import { recover } from './cli/recover.ts';
import { reindexMail } from './cli/reindex.ts';
import { resyncCommand } from './cli/resync.ts';
import { sessionsEnd } from './cli/sessions.ts';
import { setup } from './cli/setup.ts';
import { type Config, ConfigError, loadConfig } from './config.ts';
import { createDb, type Db } from './db/client.ts';
import { migrate } from './db/migrate.ts';
import type { IndexDeps } from './ingest/index-message.ts';
import { openMailSource } from './ingest/puller.ts';
import { consoleLog as log } from './log.ts';
import { createMailReader } from './mail/reader.ts';
import { halfRestored } from './restore-state.ts';
import { mailConnection } from './setup/mail.ts';

const USAGE = `usage:
  jodmai setup [address] [--https | --proxy]
                                            write .env (docker compose run --rm setup)
  jodmai recover                            a one-time sign-in link for the owner
  jodmai sessions end                       sign out every device
  jodmai passkey list                       the passkeys that can sign in
  jodmai passkey remove <id>                forget a passkey and end what it signed in
  jodmai address add <address> [--external] add one of your addresses
  jodmai import <path> [--label <name>] [--sent]
                                            take in .eml and mbox files
  jodmai export <directory>                 write your mail and drafts; not what you said of
                                            people, your settings or passkeys
  jodmai reindex [<message id>]             make anew what is read out of the stored mail
  jodmai resync                             bring back what the mail bucket still holds`;

type Command = {
  /** How many arguments follow the command's words; the last may be left out if optional. */
  args: number;
  optional?: boolean;
  run(db: Db, ownerId: string, config: Config, argument: string, flags: Flags): Promise<number>;
};

type Flags = { external: boolean; sent: boolean; label?: string | undefined };

/** Runs what needs the stored mail read. */
async function reading(db: Db, config: Config, work: (deps: IndexDeps) => Promise<number>) {
  const reader = createMailReader();
  try {
    const blobs = openBlobStore(config.storage);
    const trusted = { trustedAuthServId: AUTH_SERV_ID, receivingChecks: cloudflareChecks };
    return await work({ db, blobs, reader, log, ...trusted });
  } finally {
    await reader.close();
  }
}

const runImport: Command['run'] = (db, ownerId, config, path, { label, sent }) =>
  reading(db, config, (deps) =>
    importUntilInterrupted(deps, ownerId, path, { sent, ...(label && { label }) }),
  );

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
  [
    'export',
    {
      args: 1,
      run: (db, owner, config, path) =>
        exportMail({ db, blobs: openBlobStore(config.storage), log }, owner, path),
    },
  ],
  [
    'resync',
    {
      args: 0,
      run: async (db, owner, config) => {
        const mail = await mailConnection(db, config);
        if (!mail) {
          log.error('no mail bucket is set: there is nothing to bring back');
          return 1;
        }
        return reading(db, config, (deps) =>
          resyncCommand({ ...deps, source: openMailSource(mail) }, owner),
        );
      },
    },
  ],
  [
    'reindex',
    {
      args: 1,
      optional: true,
      run: (db, owner, config, id) =>
        reading(db, config, (deps) => reindexMail(deps, owner, id || null)),
    },
  ],
]);

async function run(): Promise<number> {
  const argv = process.argv.slice(2);
  // Before there are any settings to load: it writes them, into the folder mounted for it.
  if (argv[0] === 'setup')
    return setup('/here', argv.slice(1), { input: process.stdin, output: process.stdout });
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
  const fewest = command ? command.args - (command.optional ? 1 : 0) : 0;
  if (!command || args.length < fewest || args.length > command.args) {
    log.error(USAGE);
    return 2;
  }
  const config = loadConfig(process.env);
  const cutOff = config.storage.kind === 'fs' && (await halfRestored(config.storage.dataDir));
  if (cutOff) throw new ConfigError(cutOff);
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
  // A storage error has a name and no code; printed whole, it can carry the token it refused.
  const code = 'code' in error ? String(error.code) : '$metadata' in error ? error.name : '';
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
