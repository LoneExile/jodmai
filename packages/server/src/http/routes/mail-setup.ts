/**
 * Guided setup of mail: the owner alone. The one-time token is used for the call it came with
 * and is stored and logged nowhere. The keys the app keeps are sealed with APP_KEY, and are
 * turned down where they reach further than the mail bucket and sending.
 */
import { randomBytes } from 'node:crypto';
import { addressKey, parseAddress } from '@jodmai/core/address';
import { CloudflareError, cloudflareApi } from '@jodmai/providers/cloudflare/api';
import { diagnose, usable } from '@jodmai/providers/cloudflare/diagnose';
import {
  applySetup,
  beyondSending,
  knownToken,
  madeName,
  NAMES,
  type Part,
  planSetup,
  SetupFailed,
  type SetupOptions,
  SetupStopped,
} from '@jodmai/providers/cloudflare/setup';
import { applyUndo, planUndo } from '@jodmai/providers/cloudflare/undo';
import { PREFIX } from '@jodmai/providers/cloudflare/wire';
import { type Context, Hono } from 'hono';
import type { Deps } from '../../deps.ts';
import { addAddress } from '../../mail/addresses.ts';
import { createDraft } from '../../outbox/drafts.ts';
import { enqueueSend } from '../../outbox/enqueue.ts';
import {
  connectionOf,
  forgetKeys,
  forgetMade,
  mailConnection,
  noteMade,
  noteSetup,
  readSetup,
  saveKeys,
} from '../../setup/mail.ts';
import { setupTools } from '../../setup/tools.ts';
import { jsonBody } from '../body.ts';
import type { Env } from '../env.ts';

/** Changing where mail goes needs a sign-in this recent: an old stolen session cannot. */
const FRESH = 10 * 60_000;
const DOMAIN = /^(?=.{4,253}$)(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z][a-z\d-]{1,62}$/;
/** Printable ASCII without spaces, as tokens and keys are. */
const SECRET = /^[!-~]{1,512}$/;
const ACCOUNT = /^[a-z\d-]{1,63}$/i;
const BUCKET = /^[a-z\d][a-z\d-]{1,61}[a-z\d]$/;

/** One apply or undo at a time: two tabs would make two rules, and record only one. */
let working = false;
async function alone(c: Context<Env>, work: () => Promise<Response>): Promise<Response> {
  if (working) return c.json({ error: 'setup is already running: wait for it to end' }, 409);
  working = true;
  try {
    return await work();
  } finally {
    working = false;
  }
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** The domain and an address of it, or what is wrong with them. */
function place(body: Record<string, unknown>): { domain: string; address: string } | string {
  const domain = text(body.domain).toLowerCase();
  if (!DOMAIN.test(domain)) return 'That is not a domain name.';
  const address = parseAddress(text(body.address))?.address;
  if (!address || !addressKey(address).endsWith(`@${domain}`)) {
    return `The address must be at ${domain}.`;
  }
  return { domain, address: addressKey(address) };
}

export function mailSetupRoutes(deps: Deps): Hono<Env> {
  const { db, blobs, reader, config, clock, log, send } = deps;
  const tools = deps.setup ?? setupTools();
  const routes = new Hono<Env>();
  /** How long the sign-in still serves for changing where mail goes, in milliseconds. */
  const signInLeft = (c: Context<Env>) =>
    // Single sign-on never does: whoever is at the provider could send the mail elsewhere.
    c.var.session.by === 'oidc'
      ? 0
      : FRESH - (clock().getTime() - c.var.session.createdAt.getTime());

  routes.use('/mail-setup/*', async (c, next) => {
    if (c.var.user.role !== 'owner') return c.json({ error: 'only the owner sets up mail' }, 403);
    await next();
  });
  /** For what changes where mail goes: not where the environment says, and not on an old sign-in. */
  const guarded = (c: Context<Env>) => {
    if (config.mail) return c.json({ error: 'mail is set up by the environment' }, 409);
    if (signInLeft(c) <= 0) {
      return c.json({ error: 'sign in again to change where mail goes', fresh: true }, 403);
    }
    return null;
  };

  /** What a call to the provider came to, in words for the owner. */
  async function asked(c: Context<Env>, call: () => Promise<Response>): Promise<Response> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof SetupStopped) {
        return c.json({ error: 'setup cannot go on as things are', plan: error.plan }, 409);
      }
      if (error instanceof SetupFailed) {
        return c.json({ error: error.message, step: error.step }, 400);
      }
      if (error instanceof CloudflareError) {
        const what = 'Check the token and what it may do.';
        return c.json({ error: `Cloudflare says "${error.message}". ${what}` }, 400);
      }
      const { name, message } = error as Error;
      if (name === 'TimeoutError' || (name === 'TypeError' && message === 'fetch failed')) {
        return c.json({ error: 'Cloudflare could not be reached. Try again.' }, 502);
      }
      throw error;
    }
  }

  const api = (token: string) =>
    cloudflareApi(token, {
      ...(config.cloudflareApiUrl && { apiUrl: config.cloudflareApiUrl }),
      ...(tools.fetch && { fetch: tools.fetch }),
    });

  async function options(
    body: Record<string, unknown>,
    where: { domain: string; address: string },
  ): Promise<SetupOptions> {
    const setup = await readSetup(db);
    const { appUrl, pokeSecret } = config;
    const part: Part = body.part === 'sending' ? 'sending' : 'receiving';
    const ticked = Array.isArray(body.confirmed) ? body.confirmed : [];
    return {
      ...where,
      part,
      worker: await tools.worker(),
      // Where the Worker can reach the app; without it the app looks every half minute.
      ...(pokeSecret &&
        appUrl.protocol === 'https:' && {
          poke: { url: new URL('/api/poke', appUrl).href, secret: pokeSecret },
        }),
      made: setup?.made ?? [],
      confirmed: new Set(ticked.filter((id) => typeof id === 'string')),
      // The domain kept changes only once something was made for it.
      note: async (made) => {
        await noteSetup(db, where.domain, where.address);
        await noteMade(db, made);
      },
    };
  }

  routes.get('/mail-setup/state', async (c) => {
    const setup = await readSetup(db);
    const mail = await mailConnection(db, config);
    return c.json({
      by: config.mail ? 'environment' : setup?.keys ? 'app' : null,
      domain: setup?.domain ?? null,
      address: setup?.address ?? null,
      bucket: NAMES.bucket,
      sending: !!mail?.send,
      /** What setup has made so far, so that a setup left in the middle is said to be. */
      made: [...new Set(setup?.made.map(madeName) ?? [])],
    });
  });

  /** Seconds the sign-in still has for changing where mail goes: asked before a secret is. */
  routes.get('/mail-setup/sign-in', (c) =>
    c.json({ left: Math.max(0, Math.floor(signInLeft(c) / 1000)) }),
  );

  /** What the domain receives mail at today, looked up before any token is asked for. */
  routes.get('/mail-setup/domain', async (c) => {
    const domain = text(c.req.query('domain')).toLowerCase();
    if (!DOMAIN.test(domain)) return c.json({ error: 'That is not a domain name.' }, 400);
    try {
      const mx = await tools.lookup.mx(domain).catch((error: { code?: string }) => {
        if (error.code === 'ENOTFOUND' || error.code === 'ENODATA') return [];
        throw error;
      });
      return c.json({
        mx,
        elsewhere: mx.some((server) => !/\.mx\.cloudflare\.net\.?$/i.test(server)),
      });
    } catch {
      return c.json({ error: 'DNS did not answer. Try again.' }, 502);
    }
  });

  routes.post('/mail-setup/plan', async (c) => {
    const refused = guarded(c);
    if (refused) return refused;
    const body = await jsonBody(c);
    const where = place(body);
    const token = text(body.token);
    if (typeof where === 'string') return c.json({ error: where }, 400);
    if (!SECRET.test(token)) return c.json({ error: 'Paste the API token.' }, 400);
    return asked(c, async () => c.json(await planSetup(api(token), await options(body, where))));
  });

  routes.post('/mail-setup/apply', async (c) => {
    const refused = guarded(c);
    if (refused) return refused;
    const body = await jsonBody(c);
    const where = place(body);
    const token = text(body.token);
    if (typeof where === 'string') return c.json({ error: where }, 400);
    if (!SECRET.test(token)) return c.json({ error: 'Paste the API token.' }, 400);
    return alone(c, () =>
      asked(c, async () => {
        const plan = await applySetup(api(token), await options(body, where));
        await noteSetup(db, where.domain, where.address);
        await addAddress(db, c.var.user.id, where.address, false);
        return c.json(plan);
      }),
    );
  });

  /** Null when the app has no key that could tell. */
  async function bucketEmpty(): Promise<boolean | null> {
    const mail = await mailConnection(db, config);
    // Only the bucket setup makes can be judged: a key for another says nothing about it.
    if (!mail || mail.bucket !== NAMES.bucket) return null;
    try {
      return (await tools.store(mail).list('', 1)).length === 0;
    } catch {
      return null;
    }
  }

  routes.post('/mail-setup/undo/plan', async (c) => {
    const refused = guarded(c);
    if (refused) return refused;
    const token = text((await jsonBody(c)).token);
    if (!SECRET.test(token)) return c.json({ error: 'Paste the API token.' }, 400);
    const made = (await readSetup(db))?.made ?? [];
    return asked(c, async () => c.json(await planUndo(api(token), made, await bucketEmpty())));
  });

  routes.post('/mail-setup/undo', async (c) => {
    const refused = guarded(c);
    if (refused) return refused;
    const token = text((await jsonBody(c)).token);
    if (!SECRET.test(token)) return c.json({ error: 'Paste the API token.' }, 400);
    return alone(c, () =>
      asked(c, async () => {
        const made = (await readSetup(db))?.made ?? [];
        const done = await applyUndo(api(token), made, await bucketEmpty(), (one) =>
          forgetMade(db, one),
        );
        // With its bucket gone there is nothing left the keys are for.
        if (done.removals.some((one) => one.made.step === 'bucket' && one.remove)) {
          await forgetKeys(db);
          await deps.mailChanged?.();
        }
        return c.json(done);
      }),
    );
  });

  routes.put('/mail-setup/keys', async (c) => {
    const refused = guarded(c);
    if (refused) return refused;
    const body = await jsonBody(c);
    const where = place(body);
    if (typeof where === 'string') return c.json({ error: where }, 400);
    const accountId = text(body.accountId);
    const bucket = text(body.bucket) || NAMES.bucket;
    const sendToken = text(body.sendToken);
    const keys = {
      ...(sendToken && { sendToken }),
      accessKeyId: text(body.accessKeyId),
      secretAccessKey: text(body.secretAccessKey),
    };
    if (!ACCOUNT.test(accountId)) return c.json({ error: 'That is not an account ID.' }, 400);
    if (!BUCKET.test(bucket)) return c.json({ error: 'That is not a bucket name.' }, 400);
    if (!Object.values(keys).every((key) => SECRET.test(key)) || !keys.accessKeyId) {
      return c.json({ error: 'Paste the two storage keys.' }, 400);
    }
    const connection = connectionOf(config, accountId, bucket, keys);
    let wide: boolean;
    try {
      await tools.store(connection).list(PREFIX.inbound, 1);
      wide = await tools.tooWide(connection);
    } catch (error) {
      log.error(`the storage key could not read the bucket: ${(error as Error).name}`);
      const what = 'Check the key and the name.';
      return c.json({ error: `The storage key cannot read the bucket ${bucket}. ${what}` }, 400);
    }
    if (wide) {
      const error = `That storage key reaches more than the bucket ${bucket}. Make an R2 token with Object Read and Write on that bucket alone.`;
      return c.json({ error }, 400);
    }
    if (!(await usable(tools.store(connection)))) {
      const what = `Make an R2 token with Object Read and Write on the bucket ${bucket} alone.`;
      const error = `The storage key reads the bucket, but could not write an object there and delete it again. ${what}`;
      return c.json({ error }, 400);
    }
    if (sendToken) {
      return asked(c, async () => {
        if (!(await knownToken(api(sendToken), accountId))) {
          const error = 'Cloudflare does not know that sending token for this account. Check it.';
          return c.json({ error }, 400);
        }
        const beyond = await beyondSending(api(sendToken), accountId, where.domain);
        if (beyond.length > 0) {
          const error = `That sending token can do more than send: it reads ${beyond.join(', ')}. Make a token with Email Sending: Edit alone.`;
          return c.json({ error }, 400);
        }
        return keep(c, where, { accountId, bucket, ...keys });
      });
    }
    return keep(c, where, { accountId, bucket, ...keys });
  });

  async function keep(
    c: Context<Env>,
    where: { domain: string; address: string },
    keys: Parameters<typeof saveKeys>[2],
  ) {
    await noteSetup(db, where.domain, where.address);
    await saveKeys(db, config.appKey, keys);
    await addAddress(db, c.var.user.id, where.address, false);
    await deps.mailChanged?.();
    return c.body(null, 204);
  }

  /** The address being set up, else the owner's first one. */
  async function mailAddress(ownerId: string): Promise<string | null> {
    const setup = await readSetup(db);
    if (setup) return setup.address;
    const primary = await db
      .selectFrom('addresses')
      .select('address')
      .where('owner_id', '=', ownerId)
      .where('kind', '=', 'primary')
      .executeTakeFirst();
    return primary?.address ?? null;
  }

  routes.get('/mail-setup/checks', async (c) => {
    const address = await mailAddress(c.var.user.id);
    const mail = await mailConnection(db, config);
    if (!address || !mail) return c.json({ error: 'mail is not set up yet' }, 409);
    return c.json(
      await diagnose({
        domain: address.slice(address.lastIndexOf('@') + 1),
        lookup: tools.lookup,
        store: tools.store(mail),
        sending: !!mail.send,
        workerVersion: deps.pull?.workerVersion ?? null,
      }),
    );
  });

  /** Starts the wait for test mail; where the app sends, one goes out to itself. */
  routes.post('/mail-setup/test', async (c) => {
    const ownerId = c.var.user.id;
    const address = await mailAddress(ownerId);
    if (!address || !deps.pull) return c.json({ error: 'mail is not set up yet' }, 409);
    let subject: string | null = null;
    if (send) {
      subject = `Jodmai test ${randomBytes(4).toString('hex')}`;
      const id = await createDraft(db, ownerId, {
        from: address,
        to: [{ address }],
        subject,
        text: 'This mail tests sending and receiving. You can delete it.',
      });
      await enqueueSend({ db, blobs, reader, clock, limits: send.limits }, ownerId, id, 1);
    }
    await noteSetup(db, address.slice(address.lastIndexOf('@') + 1), address);
    await db.updateTable('mail_setup').set({ test_subject: subject, test_at: clock() }).execute();
    return c.body(null, 204);
  });

  routes.get('/mail-setup/test', async (c) => {
    const ownerId = c.var.user.id;
    const setup = await readSetup(db);
    const { test_subject: subject, test_at: since, address } = setup ?? {};
    const nothing = {
      sent: null,
      arrived: null,
      elsewhere: null,
      problem: null,
      /** Cloudflare's free plan refused a recipient the owner has not verified with it. */
      onlyVerified: false,
    };
    if (!since || !address) return c.json({ since: null, ...nothing });
    /** What came through the door: a delivery that names whom it was for. */
    const door = () =>
      db
        .selectFrom('deliveries')
        .innerJoin('messages', 'messages.id', 'deliveries.message_ref')
        .select('deliveries.received_at')
        .where('deliveries.owner_id', '=', ownerId)
        .where('deliveries.envelope_to', 'is not', null)
        .orderBy('deliveries.received_at');
    const elsewhere = await door()
      .where('messages.from_key', '!=', address)
      .where('deliveries.received_at', '>=', since)
      .executeTakeFirst();
    const said = { since, ...nothing, elsewhere: elsewhere?.received_at ?? null };
    if (!subject) return c.json(said);
    const sent = await db
      .selectFrom('outbox')
      .innerJoin('messages', 'messages.id', 'outbox.message_id')
      .select(['outbox.state', 'outbox.sent_at', 'outbox.reason', 'outbox.code'])
      .where('outbox.owner_id', '=', ownerId)
      .where('messages.subject', '=', subject)
      .executeTakeFirst();
    const arrived = await door().where('messages.subject', '=', subject).executeTakeFirst();
    return c.json({
      ...said,
      sent: sent?.sent_at ?? null,
      arrived: arrived?.received_at ?? null,
      problem: sent?.state === 'failed' || sent?.state === 'unknown' ? sent.reason : null,
      onlyVerified: sent?.state === 'failed' && sent.code === '10208',
    });
  });

  return routes;
}
