/** Starts the server. */
import { serve } from '@hono/node-server';
import { AUTH_SERV_ID } from '@jodmai/providers/cloudflare/inbound';
import { generateSetupCode, isClaimed } from './auth/setup.ts';
import { openBlobStore } from './blobs/open.ts';
import { ConfigError, loadConfig } from './config.ts';
import { createDb } from './db/client.ts';
import { migrate } from './db/migrate.ts';
import { createApp } from './http/app.ts';
import { createPullStatus, openMailSource, runPuller } from './ingest/puller.ts';
import { runIndexer } from './ingest/runner.ts';
import { consoleLog as log } from './log.ts';
import { createMailReader } from './mail/reader.ts';
import { runSweep } from './mail/sweep.ts';
import { resolvePublic } from './net/public-address.ts';
import { runEvents } from './outbox/events.ts';
import { openSending } from './outbox/open.ts';
import { runSender } from './outbox/sender.ts';
import { vapidKeys } from './push/keys.ts';
import { runNotifier } from './push/queue.ts';
import { pushSender } from './push/send.ts';

try {
  const config = loadConfig(process.env);
  const db = createDb(config.databaseUrl);
  await migrate(db);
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
  const source = config.mail && openMailSource(config.mail);
  const pull = source && createPullStatus(clock);
  const stop = new AbortController();
  const keys = await vapidKeys(db, config.appKey, log);
  const send = pushSender(keys, config.appUrl);
  const sending = config.mail?.send && openSending(config.mail, config.mail.send);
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
  });
  const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, ({ port }) =>
    log.info(`listening on ${config.host}:${port}`),
  );
  const sweep = runSweep({ db, blobs, log, clock }, stop.signal);
  const indexer = runIndexer(
    { db, blobs, reader, log, trustedAuthServId: AUTH_SERV_ID },
    stop.signal,
  );
  const notifier = runNotifier({ db, log, clock, send }, stop.signal);
  const puller =
    source && pull && runPuller({ db, blobs, reader, log, source, status: pull }, stop.signal);
  const sender =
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
      stop.signal,
    );
  const events =
    sending?.provider.events &&
    runEvents({ db, log, clock, events: sending.provider.events }, stop.signal);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      stop.abort();
      server.close(async () => {
        // The message in hand is finished; being killed first loses nothing either.
        await puller;
        await sender;
        await events;
        await indexer;
        await sweep;
        await notifier;
        await reader.close();
        await db.destroy();
      });
    });
  }
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  log.error(error.message);
  process.exitCode = 1;
}
