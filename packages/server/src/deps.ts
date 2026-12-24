import type { BlobStore } from './blobs/index.ts';
import type { Config } from './config.ts';
import type { Db } from './db/client.ts';
import type { PullStatus } from './ingest/puller.ts';
import type { Log } from './log.ts';
import type { MailReader } from './mail/reader.ts';

export type Deps = {
  db: Db;
  config: Config;
  /** Claims a server without an owner; null once there is one. */
  setupCode: string | null;
  clock: () => Date;
  log: Log;
  /** Where raw messages are kept. */
  blobs: BlobStore;
  /** Reads mail off the request's thread. */
  reader: MailReader;
  /** How fetching arrived mail is going, where there is a place to fetch it from. */
  pull?: PullStatus;
  /** The server is going down: what would stay open ends. */
  stop?: AbortSignal;
  /** How often open event streams look and speak; tests make both short. */
  events?: { lookMs: number; heartbeatMs: number };
};
