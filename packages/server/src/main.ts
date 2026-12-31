/** Starts the server. */
import type { Server } from 'node:http';
import { serve } from '@hono/node-server';
import { AUTH_SERV_ID, cloudflareChecks } from '@jodmai/providers/cloudflare/inbound';
import { endSingleSignOn } from './auth/sessions.ts';
import { generateSetupCode, isClaimed } from './auth/setup.ts';
import { openBlobStore } from './blobs/open.ts';
import { ConfigError, loadConfig } from './config.ts';
import { createDb } from './db/client.ts';
import { migrate } from './db/migrate.ts';
import { createApp } from './http/app.ts';
import { closeServer } from './http/close.ts';
import { createPullStatus, openMailSource, runPuller } from './ingest/puller.ts';
import { runIndexer } from './ingest/runner.ts';
import { consoleLog as log } from './log.ts';
import { createMailReader } from './mail/reader.ts';
import { runSeeding } from './mail/spam.ts';
import { runSweep } from './mail/sweep.ts';
import { resolvePublic } from './net/public-address.ts';
import { runEvents } from './outbox/events.ts';
import { openSending } from './outbox/open.ts';
import { runSender } from './outbox/sender.ts';
import { vapidKeys } from './push/keys.ts';
import { runNotifier } from './push/queue.ts';
import { pushSender } from './push/send.ts';
import { halfRestored } from './restore-state.ts';
import { mailConnection } from './setup/mail.ts';
import { oneAfterAnother } from './turns.ts';

try {
  const config = loadConfig(process.env);
  const cutOff = config.storage.kind === 'fs' && (await halfRestored(config.storage.dataDir));
  if (cutOff) throw new ConfigError(cutOff);
  const db = createDb(config.databaseUrl);
  await migrate(db);
  // Single sign-on switched off or moved: what it had let in is signed out.
  await endSingleSignOn(db, new Date(), config.oidc?.issuer.href);
  const setupCode = (await isClaimed(db)) ? null : (config.setupCode ?? generateSetupCode());
  if (setupCode) {
    log.info(
      config.setupCode
        ? `first run: open ${config.appUrl.origin} and enter the value of SETUP_CODE`
        : `first run: open ${config.appUrl.origin} and enter this setup code: ${setupCode}`,
    );
  }
  const blobs = openBlobStore(config.storage);
  const reader = createMailReader();
  const clock = () => new Date();
  const stop = new AbortController();
  const keys = await vapidKeys(db, config.appKey, log);
  const send = pushSender(keys, config.appUrl);

  /** What depends on where mail comes from and goes through: made anew when the keys change. */
  async function connect() {
    const mail = await mailConnection(db, config);
    if (mail === null) {
      log.error('the mail keys were sealed with another APP_KEY: set mail up again');
    }
    const own = new AbortController();
    const signal = AbortSignal.any([stop.signal, own.signal]);
    const source = mail ? openMailSource(mail) : undefined;
    const pull = source && createPullStatus(clock);
    const sending = mail?.send ? openSending(mail, mail.send) : undefined;
    const capabilities = sending && (await sending.provider.capabilities());
    const outgoing =
      sending && capabilities
        ? {
            markers: sending.markers,
            limits: {
              bytes: capabilities.maxOutboundBytes,
              recipients: capabilities.maxRecipients,
            },
          }
        : undefined;
    const app = createApp({
      ...(outgoing && { send: outgoing }),
      db,
      config,
      setupCode,
      clock,
      log,
      blobs,
      reader,
      stop: stop.signal,
      push: { publicKey: keys.publicKey, send, resolve: resolvePublic },
      ...(pull && { pull }),
      mailChanged: reconnect,
    });
    const loops = [
      source && pull && runPuller({ db, blobs, reader, log, source, status: pull }, signal),
      sending &&
        runSender(
          {
            db,
            blobs,
            outbound: sending.provider.outbound,
            markers: sending.markers,
            log,
            clock,
            dailyLimit: config.sendDailyLimit,
          },
          signal,
        ),
      sending?.provider.events &&
        runEvents({ db, log, clock, events: sending.provider.events }, signal),
    ];
    return {
      app,
      /** The message in hand is finished first. */
      async close() {
        own.abort();
        await Promise.all(loops);
      },
    };
  }

  /** The old loops end before the new ones start: two senders never run at once. */
  const reconnect = oneAfterAnother(
    async () => {
      await live.close();
      live = await connect();
    },
    (error) => log.error(`mail could not be connected anew (${error.name}): restart the server`),
  );

  let live = await connect();
  const server = serve(
    {
      fetch: (request, env) => live.app.fetch(request, env),
      hostname: config.host,
      port: config.port,
    },
    ({ port }) => log.info(`listening on ${config.host}:${port}`),
  );
  const sweep = runSweep({ db, blobs, log, clock }, stop.signal);
  const indexer = runIndexer(
    { db, blobs, reader, log, trustedAuthServId: AUTH_SERV_ID, receivingChecks: cloudflareChecks },
    stop.signal,
  );
  const notifier = runNotifier({ db, log, clock, send }, stop.signal);
  const seeding = runSeeding({ db, log }, stop.signal);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, async () => {
      stop.abort();
      await closeServer(server as Server);
      // The message in hand is finished; being killed first loses nothing either.
      await reconnect.idle();
      await live.close();
      await indexer;
      await sweep;
      await notifier;
      await seeding;
      await reader.close();
      await db.destroy();
    });
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  log.error(error.message);
  process.exitCode = 1;
}
