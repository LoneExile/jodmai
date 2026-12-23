import type { Config } from './config.ts';
import type { Db } from './db/client.ts';
import type { Log } from './log.ts';

export type Deps = {
  db: Db;
  config: Config;
  /** Claims a server without an owner; null once there is one. */
  setupCode: string | null;
  clock: () => Date;
  log: Log;
};
