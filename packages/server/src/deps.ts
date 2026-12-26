import type { BlobStore } from './blobs/index.ts';
import type { Config } from './config.ts';
import type { Db } from './db/client.ts';
import type { PullStatus } from './ingest/puller.ts';
import type { Log } from './log.ts';
import type { MailReader } from './mail/reader.ts';
import type { OneClick } from './mail/unsubscribe.ts';
import type { Fetching } from './net/picture.ts';
import type { Resolve } from './net/public-address.ts';
import type { SendMarkers } from './outbox/markers.ts';
import type { PushSend } from './push/send.ts';
import type { SetupTools } from './setup/tools.ts';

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
  /** Connects to mail anew, after the keys kept for it changed. */
  mailChanged?: () => Promise<void>;
  /** What guided setup reaches out with; the real things unless a test says. */
  setup?: SetupTools;
  /** The server is going down: what would stay open ends. */
  stop?: AbortSignal;
  /** Sending, where the server is set up for it: what it takes, and the bucket's notes. */
  send?: { markers: SendMarkers; limits: { bytes: number; recipients: number } };
  /** Web Push, where the server is set up for it: its public key and how it sends. */
  push?: { publicKey: string; send: PushSend; resolve: Resolve };
  /** How a mailing list is asked to stop; public addresses only, unless a test says. */
  oneClick?: OneClick;
  /** How pictures from elsewhere are fetched, where a test says otherwise. */
  pictures?: Fetching;
  /** How often open event streams look and speak; tests make both short. */
  events?: { lookMs: number; heartbeatMs: number };
};
