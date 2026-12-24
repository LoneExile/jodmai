import { existsSync } from 'node:fs';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { sql } from 'kysely';
import serverPackage from '../../package.json' with { type: 'json' };
import { isClaimed } from '../auth/setup.ts';
import type { Deps } from '../deps.ts';
import type { Env } from './env.ts';
import { requireUser } from './require-user.ts';
import { addressRoutes } from './routes/addresses.ts';
import { authRoutes } from './routes/auth.ts';
import { messageRoutes } from './routes/messages.ts';
import { settingsRoutes } from './routes/settings.ts';
import { threadRoutes } from './routes/threads.ts';
import { securityHeaders } from './security-headers.ts';

/** Paths under `/api` that answer without a session. Everything else needs one. */
const PUBLIC =
  /^\/api\/(setup\/(state|register\/(options|verify))|auth\/(passkey\/(options|verify)|recover))$/;
const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];
const MAX_BODY = 64 * 1024;

function api(deps: Deps): Hono<Env> {
  const routes = new Hono<Env>();
  const signedIn = requireUser(deps);

  routes.use(async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (c.req.url.includes('%00')) return c.json({ error: 'not an acceptable path' }, 400);
    // Browsers name the page a change comes from; only ours may make one.
    if (
      !SAFE_METHODS.includes(c.req.method) &&
      c.req.header('origin') !== deps.config.appUrl.origin
    ) {
      return c.json({ error: 'foreign origin' }, 403);
    }
    if (!c.req.path.startsWith('/api/setup/') && !(await isClaimed(deps.db))) {
      return c.json({ error: 'setup is not finished' }, 403);
    }
    return PUBLIC.test(c.req.path) ? next() : signedIn(c, next);
  });
  routes.use(bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.json({ error: 'too large' }, 413) }));

  routes.route('/', authRoutes(deps));
  routes.route('/addresses', addressRoutes(deps));
  routes.route('/', threadRoutes(deps));
  routes.route('/', messageRoutes(deps));
  routes.route('/', settingsRoutes(deps));
  routes.all('*', (c) => c.json({ error: 'not found' }, 404));
  return routes;
}

/** The built web page, and the page again for any path the page itself routes. */
function web(app: Hono<Env>, directory: string): void {
  const cached = (value: string) => (_path: string, c: { header(n: string, v: string): void }) =>
    c.header('Cache-Control', value);
  app.use(
    '/assets/*',
    serveStatic({ root: directory, onFound: cached('public, max-age=31536000, immutable') }),
  );
  app.get('/assets/*', (c) => c.notFound());
  app.use(serveStatic({ root: directory, onFound: cached('no-cache') }));
  app.get('*', serveStatic({ root: directory, path: 'index.html', onFound: cached('no-cache') }));
}

export function createApp(deps: Deps): Hono<Env> {
  const app = new Hono<Env>();
  app.use(securityHeaders(deps.config.appUrl));
  app.onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
    deps.log.error(`${c.req.method} ${c.req.path} failed: ${error.name}: ${error.message}`);
    return c.json({ error: 'internal error' }, 500);
  });

  app.get('/healthz', async (c) => {
    try {
      // Mail taken in that is not yet fully in the mailbox: not listed, or not done.
      const { rows } = await sql<{ waiting: number }>`
        select (select count(*) from deliveries where state <> 'indexed')
             + (select count(*) from messages m where m.derived <> 'done' and not exists (
                  select 1 from deliveries d where d.message_ref = m.id and d.state <> 'indexed'))
             as waiting
      `.execute(deps.db);
      return c.json({
        ok: true,
        version: serverPackage.version,
        waiting: Number(rows[0]?.waiting),
      });
    } catch {
      return c.json({ ok: false, version: serverPackage.version }, 503);
    }
  });
  app.route('/api', api(deps));
  if (existsSync(deps.config.webDir)) web(app, deps.config.webDir);
  return app;
}
