import { existsSync } from 'node:fs';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { isClaimed } from '../auth/setup.ts';
import type { Deps } from '../deps.ts';
import type { Env } from './env.ts';
import { requireUser } from './require-user.ts';
import { actionRoutes } from './routes/actions.ts';
import { addressRoutes } from './routes/addresses.ts';
import { authRoutes } from './routes/auth.ts';
import { chatRoutes } from './routes/chats.ts';
import { draftRoutes } from './routes/drafts.ts';
import { eventRoutes } from './routes/events.ts';
import { health } from './routes/health.ts';
import { imageRoutes } from './routes/image-proxy.ts';
import { labelRoutes } from './routes/labels.ts';
import { mailSetupRoutes } from './routes/mail-setup.ts';
import { messageRoutes } from './routes/messages.ts';
import { outboxRoutes } from './routes/outbox.ts';
import { peopleRoutes } from './routes/people.ts';
import { poked } from './routes/poke.ts';
import { pushRoutes } from './routes/push.ts';
import { replyRoutes } from './routes/replies.ts';
import { settingsRoutes } from './routes/settings.ts';
import { ssoRoutes } from './routes/sso.ts';
import { threadRoutes } from './routes/threads.ts';
import { securityHeaders } from './security-headers.ts';

/** Paths under `/api` that answer without a session. Everything else needs one. */
const PUBLIC =
  /^\/api\/(setup\/(state|register\/(options|verify))|auth\/(passkey\/(options|verify)|recover|oidc\/(start|callback))|sessions\/forgotten)$/;
const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];
const MAX_BODY = 64 * 1024;
/** A draft holds the mail quoted under it; a file, what a mail can carry. */
const MAX_DRAFT_BODY = 3 * 1024 * 1024;
const MAX_FILE_BODY = 19 * 1024 * 1024;
const DRAFT = /^\/api\/drafts(\/|$)/;
const DRAFT_FILE = /^\/api\/drafts\/[^/]+\/files$/;

const upTo = (maxSize: number) =>
  bodyLimit({ maxSize, onError: (c) => c.json({ error: 'too large' }, 413) });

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
  const [small, draft, file] = [upTo(MAX_BODY), upTo(MAX_DRAFT_BODY), upTo(MAX_FILE_BODY)];
  routes.use((c, next) => {
    const { path } = c.req;
    if (DRAFT_FILE.test(path)) return file(c, next);
    return (DRAFT.test(path) ? draft : small)(c, next);
  });

  routes.route('/', authRoutes(deps));
  routes.route('/', ssoRoutes(deps));
  routes.route('/addresses', addressRoutes(deps));
  routes.route('/', threadRoutes(deps));
  routes.route('/', imageRoutes(deps));
  routes.route('/', chatRoutes(deps));
  routes.route('/', messageRoutes(deps));
  routes.route('/', settingsRoutes(deps));
  routes.route('/', mailSetupRoutes(deps));
  routes.route('/', actionRoutes(deps));
  routes.route('/', labelRoutes(deps));
  routes.route('/', eventRoutes(deps));
  routes.route('/', peopleRoutes(deps));
  routes.route('/', draftRoutes(deps));
  routes.route('/', outboxRoutes(deps));
  routes.route('/', replyRoutes(deps));
  routes.get('/health', health(deps));
  routes.route('/', pushRoutes(deps));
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

  app.get('/healthz', health(deps));
  // Ahead of the API's own guards: the Worker is no browser and has no session.
  if (deps.pull && deps.config.pokeSecret) {
    const small = bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: 'too large' }, 413) });
    app.post('/api/poke', small, poked(deps.config.pokeSecret, deps.pull));
  }
  app.route('/api', api(deps));
  if (existsSync(deps.config.webDir)) web(app, deps.config.webDir);
  return app;
}
