/** An application on a fresh database, and a client that behaves like its web page. */
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { fsBlobStore } from '../../src/blobs/fs.ts';
import { type Config, loadConfig } from '../../src/config.ts';
import { createDb, type Db } from '../../src/db/client.ts';
import { migrate } from '../../src/db/migrate.ts';
import type { Deps } from '../../src/deps.ts';
import { createApp } from '../../src/http/app.ts';
import type { Env } from '../../src/http/env.ts';
import type { IndexDeps } from '../../src/ingest/index-message.ts';
import { createMailReader } from '../../src/mail/reader.ts';
import { testDatabase } from '../database.ts';
import { type Authenticator, authenticator } from './authenticator.ts';

export const ORIGIN = 'http://localhost:3000';
export const CODE = 'TEST-CODE-0001';

export type Browser = {
  request(path: string, init?: RequestInit & { json?: unknown }): Promise<Response>;
  post(path: string, json?: unknown): Promise<Response>;
  cookie(): string;
  setCookie(value: string): void;
  /** Claims the fresh server with a new software passkey. */
  claim(name?: string): Promise<{ response: Response; key: Authenticator }>;
};

export type Harness = {
  app: Hono<Env>;
  db: Db;
  /** What the indexer of this server works with. */
  deps: IndexDeps;
  clock: { now: Date };
  config: Config;
  logged: string[];
  /** `peer` is the address the connection comes from. */
  browser(headers?: Record<string, string>, peer?: string): Browser;
  close(): Promise<void>;
};

export const jsonOf = async <T = { challenge: string }>(response: Response): Promise<T> =>
  (await response.json()) as T;

export async function harness(
  env: Record<string, string> = {},
  more: Partial<Deps> = {},
): Promise<Harness> {
  const database = await testDatabase();
  const db: Db = createDb(database.url);
  await migrate(db);
  const clock = { now: new Date('2026-12-01T00:00:00Z') };
  const logged: string[] = [];
  const config = loadConfig({
    APP_URL: ORIGIN,
    APP_KEY: randomBytes(32).toString('base64'),
    DATABASE_URL: database.url,
    ...env,
  });
  const directory = await mkdtemp(join(tmpdir(), 'app-'));
  const deps = {
    db,
    blobs: fsBlobStore(directory),
    reader: createMailReader(),
    log: {
      info: (message: string) => void logged.push(message),
      error: (message: string) => void logged.push(message),
    },
    trustedAuthServId: 'mx.example',
    clock: () => clock.now,
  };
  const app = createApp({ ...deps, config, setupCode: CODE, ...more });

  /** A browser: keeps the cookies it is given and sends the page's origin. */
  function browser(headers: Record<string, string> = {}, peer?: string): Browser {
    const env = peer ? { incoming: { socket: { remoteAddress: peer } } } : undefined;
    const jar = new Map<string, string>();
    const keep = (pair: string) => jar.set(pair.slice(0, pair.indexOf('=')), pair);
    const cookies = () => [...jar.values()].join('; ');
    const request = async (path: string, init: RequestInit & { json?: unknown } = {}) => {
      const method = init.method ?? (init.json === undefined ? 'GET' : 'POST');
      const response = await app.request(
        `${ORIGIN}${path}`,
        {
          ...init,
          method,
          headers: {
            ...(method !== 'GET' && { origin: ORIGIN }),
            ...(init.json !== undefined && { 'content-type': 'application/json' }),
            ...(jar.size > 0 && { cookie: cookies() }),
            ...headers,
            ...init.headers,
          },
          ...(init.json !== undefined && { body: JSON.stringify(init.json) }),
        },
        env,
      );
      for (const set of response.headers.getSetCookie()) {
        const [pair = ''] = set.split(';');
        if (set.includes('Max-Age=0')) jar.delete(pair.slice(0, pair.indexOf('=')));
        else keep(pair);
      }
      return response;
    };
    const post = (path: string, json: unknown = {}) => request(path, { json });
    return {
      request,
      post,
      cookie: cookies,
      setCookie: (value: string) => {
        if (value) for (const pair of value.split('; ')) keep(pair);
        else jar.clear();
      },
      async claim(name = 'Ann') {
        const key = authenticator(ORIGIN);
        const options = await jsonOf(
          await post('/api/setup/register/options', { code: CODE, name }),
        );
        const response = await post('/api/setup/register/verify', {
          code: CODE,
          name,
          response: key.register(options.challenge),
        });
        return { response, key };
      },
    };
  }

  let closed = false;
  return {
    app,
    db,
    /** What the indexer of this server works with. */
    deps,
    clock,
    config,
    logged,
    browser,
    async close() {
      if (closed) return;
      closed = true;
      await deps.reader.close();
      await db.destroy();
      await database.drop();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
