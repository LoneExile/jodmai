/**
 * Guided setup in an account where real mail may run: it shows first, changes nothing that is
 * there, and undo takes only what setup has a record of making.
 */
import { describe, expect, it } from 'vitest';
import { cloudflareApi } from '../src/cloudflare/api.ts';
import {
  applySetup,
  beyondSending,
  knownToken,
  type Made,
  type Part,
  planSetup,
  type SetupOptions,
  SetupStopped,
} from '../src/cloudflare/setup.ts';
import { applyUndo, planUndo } from '../src/cloudflare/undo.ts';
import { fakeAccount, SEND_TOKEN, TOKEN } from './cloudflare-account.ts';

const worker = 'export default {}';

function start({ routed = true } = {}) {
  const account = fakeAccount('example.org');
  if (routed) account.routingOn('example.org');
  const api = cloudflareApi(TOKEN, { fetch: account.fetch });
  const made: Made[] = [];
  const key = (one: Made) => `${one.step} ${one.account} ${one.domain}`;
  const forget = async (one: Made) => {
    const at = made.findIndex((other) => key(other) === key(one));
    if (at >= 0) made.splice(at, 1);
  };
  const options = (
    part: Part = 'receiving',
    confirmed: string[] = [],
    domain = 'example.org',
  ): SetupOptions => ({
    domain,
    address: `me@${domain}`,
    part,
    worker,
    made,
    confirmed: new Set(confirmed),
    note: async (one) => {
      await forget(one);
      made.push(one);
    },
  });
  const apply = (...args: Parameters<typeof options>) => applySetup(api, options(...args));
  const plan = (...args: Parameters<typeof options>) => planSetup(api, options(...args));
  return { account, api, made, options, apply, plan, forget };
}

const ids = (list: { id: string }[]) => list.map((one) => one.id);

describe('what stays untouched', () => {
  it('names every bucket, however many pieces Cloudflare gives them in', async () => {
    const { account, plan } = start();
    account.bucketPage = 2;
    const theirs = ['one', 'two', 'three', 'four', 'five'];
    account.buckets.push(...theirs.map((name) => ({ name, creation_date: name })));
    expect((await plan()).untouched).toContain(`R2 buckets: ${theirs.join(', ')}`);
  });

  it('names the queues and sending domains that are there when it comes to sending', async () => {
    const { account, plan, apply } = start();
    await apply();
    account.queues.push({ queue_id: 'q', queue_name: 'orders', consumers: [] });
    account.sending.push({ tag: 't', name: 'shop.example.org', enabled: true });
    account.subscriptions.push({ id: 's', name: 'audit', source: { domain: 'example.org' } });
    expect((await plan('sending')).untouched).toEqual(
      expect.arrayContaining([
        'Email Sending domains: shop.example.org',
        'Queues: orders',
        'Event subscriptions: audit',
      ]),
    );
  });
});

describe('receiving', () => {
  it('has the bucket drop what was read and what was sent long ago, and keeps its other rules', async () => {
    const { account, plan, apply } = start();
    await apply();
    const rules = () => account.buckets[0]?.rules ?? [];
    expect(rules().map((one) => one.id)).toEqual([
      'Default Multipart Abort Rule',
      'jodmai-done',
      'jodmai-outbox',
    ]);
    expect(rules().slice(1)).toMatchObject([
      {
        conditions: { prefix: 'done/' },
        deleteObjectsTransition: { condition: { maxAge: 2_592_000 } },
      },
      {
        conditions: { prefix: 'outbox/' },
        deleteObjectsTransition: { condition: { maxAge: 7_776_000 } },
      },
    ]);
    // One of them taken away: setup says so, and puts that one back.
    account.buckets[0]?.rules?.pop();
    expect((await plan()).steps[0]).toMatchObject({ id: 'bucket', action: 'update' });
    await apply();
    expect(rules()).toHaveLength(3);
    expect((await plan()).steps[0]).toMatchObject({ id: 'bucket', action: 'keep' });
  });

  it('waits for the owner to switch routing on, and writes nothing until then', async () => {
    const { account, plan, apply } = start({ routed: false });
    const first = await plan();
    expect(first.byHand?.link).toContain('dash.cloudflare.com');
    await expect(apply()).rejects.toBeInstanceOf(SetupStopped);
    expect(account.changes).toEqual([]);
    account.routingOn('example.org');
    expect((await plan()).byHand).toBeNull();
  });

  it('says what it will make, then makes that and records each id', async () => {
    const { account, made, plan, apply } = start();
    const shown = await plan();
    expect(account.changes).toEqual([]);
    expect(shown.steps.map((step) => `${step.id}:${step.action}`)).toEqual([
      'bucket:create',
      'worker:create',
      'route:create',
    ]);
    await apply();
    expect(account.buckets.map((one) => one.name)).toEqual(['jodmai-mail']);
    expect(account.workers.get('jodmai-door')?.metadata.bindings).toEqual([
      { name: 'BUCKET', type: 'r2_bucket', bucket_name: 'jodmai-mail' },
    ]);
    expect(account.schedules.get('jodmai-door')).toEqual(['*/15 * * * *']);
    expect(account.rules).toMatchObject([
      {
        matchers: [{ field: 'to', value: 'me@example.org' }],
        actions: [{ type: 'worker', value: ['jodmai-door'] }],
      },
    ]);
    expect(made.map((one) => one.step)).toEqual(['bucket', 'worker', 'route']);
    expect(made.every((one) => one.id.length > 0 && one.account === 'account-1')).toBe(true);
    account.changes.length = 0;
    await apply();
    expect(account.changes).toEqual([]);
  });

  it('tells the Worker where to say that mail has come, the secret as a secret', async () => {
    const { account, api, options } = start();
    const poke = { url: 'https://mail.example.org/api/poke', secret: 's'.repeat(32) };
    await applySetup(api, { ...options(), poke });
    expect(account.workers.get('jodmai-door')?.metadata.bindings.slice(1)).toEqual([
      { name: 'POKE_URL', type: 'plain_text', text: poke.url },
      { name: 'POKE_SECRET', type: 'secret_text', text: poke.secret },
    ]);
  });

  it('puts a newer Worker up in place of its own', async () => {
    const { account, api, options, apply } = start();
    await apply();
    account.changes.length = 0;
    await applySetup(api, { ...options(), worker: 'export default { newer: true }' });
    expect(account.changes).toEqual([
      'PUT /accounts/account-1/workers/scripts/jodmai-door',
      'PUT /accounts/account-1/workers/scripts/jodmai-door/schedules',
      'POST /accounts/account-1/workers/scripts/jodmai-door/subdomain',
    ]);
  });

  it('stops where mail already goes elsewhere, and offers a way', async () => {
    const { account, plan, apply } = start({ routed: false });
    account.records.push({ id: 'x', type: 'MX', name: 'example.org', content: 'mx.other.example' });
    const shown = await plan('receiving', ['catch-all']);
    expect(ids(shown.stops)).toEqual(['mail-elsewhere']);
    expect(shown.stops[0]?.choices.join(' ')).toContain('not been tried');
    expect(shown.untouched).toContain('MX example.org: mx.other.example');
    expect(shown.byHand).toBeNull();
    await expect(apply('receiving', ['catch-all'])).rejects.toBeInstanceOf(SetupStopped);
    expect(account.changes).toEqual([]);
  });

  it('adds one new address beside a catch-all only on a tick, and leaves the catch-all', async () => {
    const { account, plan, apply } = start();
    account.catchAll = {
      enabled: true,
      actions: [{ type: 'forward', value: ['me@other.example'] }],
    };
    const shown = await plan();
    expect(ids(shown.confirms)).toEqual(['catch-all']);
    expect(shown.confirms[0]?.title).toContain('me@other.example');
    await expect(apply()).rejects.toBeInstanceOf(SetupStopped);
    expect(account.changes).toEqual([]);
    await apply('receiving', ['catch-all']);
    expect(account.rules).toHaveLength(1);
    expect(account.changes.join(' ')).not.toContain('catch_all');
  });

  it('takes nothing it has no record of, whatever its name, ticks or not', async () => {
    const { account, plan, apply } = start();
    account.buckets.push({ name: 'jodmai-mail', creation_date: 'long ago' });
    account.workers.set('jodmai-door', {
      tag: 'theirs',
      metadata: { main_module: 'worker.js', bindings: [] },
      source: 'somebody else',
    });
    account.rules.push({
      id: 'r',
      matchers: [{ field: 'to', value: 'me@example.org' }],
      actions: [{ type: 'forward', value: ['me@other.example'] }],
    });
    expect(ids((await plan()).stops)).toEqual(['bucket-taken', 'worker-taken', 'rule-taken']);
    await expect(apply('receiving', ['catch-all', 'dmarc'])).rejects.toBeInstanceOf(SetupStopped);
    expect(account.changes).toEqual([]);
    expect(account.workers.get('jodmai-door')?.source).toBe('somebody else');
  });

  it('cannot add a subdomain where the zone’s own mail is elsewhere', async () => {
    const { account, plan } = start({ routed: false });
    account.records.push({ id: 'x', type: 'MX', name: 'example.org', content: 'mx.other.example' });
    const shown = await plan('receiving', [], 'post.example.org');
    expect(ids(shown.stops)).toEqual(['zone-elsewhere']);
    expect(shown.stops[0]?.title).toContain('not been tried');
  });

  it('asks for a subdomain to be added by hand, and calls that untried', async () => {
    const { account, plan, apply } = start();
    const shown = await plan('receiving', [], 'post.example.org');
    expect(shown.byHand?.how.join(' ')).toContain('Untried');
    account.routingOn('post.example.org');
    await apply('receiving', [], 'post.example.org');
    expect(account.rules[0]?.matchers[0]?.value).toBe('me@post.example.org');
  });
});

describe('sending', () => {
  const dmarc = {
    id: 'd',
    type: 'TXT',
    name: '_dmarc.example.org',
    content: '"v=DMARC1; p=none"',
  };

  it('comes after receiving, which is finished without it', async () => {
    const { account, plan } = start();
    expect(ids((await plan('sending')).stops)).toContain('receiving-first');
    expect(account.changes).toEqual([]);
  });

  it('takes a DMARC record that is a CNAME for one, and lists it as staying', async () => {
    const { account, plan, apply } = start();
    const content = 'dmarc.vendor.example';
    account.records.push({ id: 'd', type: 'CNAME', name: '_dmarc.example.org', content });
    await apply();
    const shown = await plan('sending');
    expect(shown.confirms).toEqual([]);
    expect(shown.untouched.join(' ')).toContain(content);
  });

  it('says before it is switched on what a new DMARC record would hit', async () => {
    const { account, plan, apply } = start();
    account.records.push(
      {
        id: 's',
        type: 'TXT',
        name: 'example.org',
        content: '"v=spf1 include:_spf.shop.example ~all"',
      },
      {
        id: 'k',
        type: 'CNAME',
        name: 'news._domainkey.example.org',
        content: 'news.letters.example',
      },
    );
    await apply();
    const shown = await plan('sending');
    expect(ids(shown.confirms)).toEqual(['dmarc']);
    const said = shown.confirms[0]?.detail.join(' ') ?? '';
    expect(said).toContain('refuse mail from this domain');
    expect(said).toContain('SPF: include:_spf.shop.example');
    expect(said).toContain('DKIM key news (news.letters.example)');
    expect(said).toContain('documentation');
    account.changes.length = 0;
    await expect(apply('sending')).rejects.toBeInstanceOf(SetupStopped);
    expect(account.changes).toEqual([]);
    await apply('sending', ['dmarc']);
    expect(account.sending.map((one) => one.name)).toEqual(['example.org']);
    expect(account.queues.map((one) => one.queue_name)).toEqual([
      'jodmai-events-dead',
      'jodmai-events',
    ]);
    expect(account.queues[1]?.consumers.map((one) => one.script_name)).toEqual(['jodmai-door']);
    expect(account.subscriptions.map((one) => one.source.domain)).toEqual(['example.org']);
  });

  it('asks nothing where a DMARC record is, and leaves it', async () => {
    const { account, plan, apply } = start();
    account.records.push(dmarc);
    await apply();
    const shown = await plan('sending');
    expect(shown.confirms).toEqual([]);
    expect(shown.untouched).toContain('TXT _dmarc.example.org: v=DMARC1; p=none');
  });

  it('does not write where records already stand', async () => {
    const { account, plan, apply } = start();
    account.records.push({
      id: 'b',
      type: 'MX',
      name: 'cf-bounce.example.org',
      content: 'mx.x.example',
    });
    await apply();
    expect(ids((await plan('sending')).stops)).toEqual(['sending-records']);
  });
});

describe('the token', () => {
  it.each([429, 500])('goes no further when a probe is answered %s', async (status) => {
    const { account, plan } = start();
    account.refuse.set('GET /user/tokens', { status, code: 10000, message: 'try later' });
    await expect(plan()).rejects.toMatchObject({ status });
  });

  it('knows a sending token from one nobody has, and sees what it reads in its zone', async () => {
    const { account } = start();
    const api = (token: string) => cloudflareApi(token, { fetch: account.fetch });
    expect(await knownToken(api(SEND_TOKEN), 'account-1')).toBe(true);
    expect(await knownToken(api('mistyped'), 'account-1')).toBe(false);
    const beyond = () => beyondSending(api(SEND_TOKEN), 'account-1', 'mail.example.org');
    expect(await beyond()).toEqual([]);
    account.extra.add('/zones').add('/zones/zone-1/dns_records');
    expect(await beyond()).toEqual(['DNS']);
  });

  it('is told what it lacks, with nothing else looked at', async () => {
    const { account, plan } = start();
    account.refuse.set('GET /zones/zone-1/email/routing/rules', {
      status: 403,
      code: 10000,
      message: 'Authentication error',
    });
    const shown = await plan();
    expect(shown.rights.missing).toEqual(['Email Routing Rules: Edit']);
    expect(shown.steps).toEqual([]);
  });

  it('is turned down when it reaches further than mail, having only read', async () => {
    const { account, plan, apply } = start();
    account.extra.add('/user/tokens').add('/accounts/account-1/d1/database');
    account.otherZones.push('other.example');
    const shown = await plan();
    expect(shown.rights.extra).toEqual(['API Tokens', 'D1', 'zones other than example.org']);
    await expect(apply()).rejects.toBeInstanceOf(SetupStopped);
    expect(account.changes).toEqual([]);
  });
});

describe('an interrupted run', () => {
  it('keeps what was made, says where it stopped, and goes on from there', async () => {
    const { account, made, plan, apply } = start();
    account.refuse.set('PUT /accounts/account-1/workers/scripts/jodmai-door/schedules', {
      status: 500,
      code: 10013,
      message: 'try later',
    });
    const error = await apply().catch((thrown: Error) => thrown);
    expect(error).toMatchObject({ step: 'worker' });
    expect((error as Error).message).not.toContain(TOKEN);
    expect(made.map((one) => one.step)).toEqual(['bucket', 'worker']);
    account.refuse.clear();
    expect((await plan()).steps.map((step) => step.action)).toEqual(['keep', 'update', 'create']);
    await apply();
    expect(account.schedules.get('jodmai-door')).toEqual(['*/15 * * * *']);
    expect(account.rules).toHaveLength(1);
  });
});

describe('undo', () => {
  async function whole() {
    const t = start();
    t.account.rules.push({
      id: 'theirs',
      matchers: [{ field: 'to', value: 'shop@example.org' }],
      actions: [{ type: 'forward', value: ['me@other.example'] }],
    });
    await t.apply();
    await t.apply('sending', ['dmarc']);
    t.account.changes.length = 0;
    return t;
  }

  it('says first what goes and what stays, changing nothing', async () => {
    const { account, api, made } = await whole();
    const shown = await planUndo(api, made, false);
    expect(account.changes).toEqual([]);
    expect(shown.removals.filter((one) => one.remove).map((one) => one.made.step)).toEqual([
      'events',
      'consumer',
      'route',
      'sending',
      'queue',
      'dead-queue',
      'worker',
    ]);
    expect(shown.removals.at(-1)).toMatchObject({ remove: false, title: 'R2 bucket jodmai-mail' });
    expect(shown.removals.at(-1)?.why).toContain('holds mail');
    expect(shown.stays.map((one) => one.link)).toEqual([
      expect.stringContaining('email-service/routing'),
      expect.stringContaining('dns/records'),
    ]);
  });

  it('removes what setup made and nothing else, keeping the bucket with mail', async () => {
    const { account, api, made, forget } = await whole();
    await applyUndo(api, made, false, forget);
    expect(account.rules.map((one) => one.id)).toEqual(['theirs']);
    expect(account.workers.size).toBe(0);
    expect(account.queues).toEqual([]);
    expect(account.sending).toEqual([]);
    expect(account.subscriptions).toEqual([]);
    expect(account.buckets.map((one) => one.name)).toEqual(['jodmai-mail']);
    expect(made.map((one) => one.step)).toEqual(['bucket']);
    await applyUndo(api, made, true, forget);
    expect(account.buckets).toEqual([]);
    expect(made).toEqual([]);
  });

  it('keeps the Worker and bucket while the owner’s own rules send to it, saying which', async () => {
    const { account, api, made, forget } = await whole();
    const actions = [{ type: 'worker', value: ['jodmai-door'] }];
    const matchers = [{ field: 'to', value: 'sales@example.org' }];
    account.rules.push({ id: 'sales', matchers, actions });
    account.catchAll = { enabled: true, actions };
    const done = await applyUndo(api, made, true, forget);
    expect(account.workers.has('jodmai-door')).toBe(true);
    expect(account.buckets.map((one) => one.name)).toEqual(['jodmai-mail']);
    const kept = done.removals.find((one) => one.made.step === 'worker');
    expect(kept?.why).toContain('sales@example.org, the catch-all');
    expect(made.map((one) => one.step).sort()).toEqual(['bucket', 'worker']);

    account.rules.splice(
      account.rules.findIndex((one) => one.id === 'sales'),
      1,
    );
    account.catchAll = null;
    await applyUndo(api, made, true, forget);
    expect(account.workers.size).toBe(0);
    expect(account.buckets).toEqual([]);
  });

  it('leaves a rule the owner has pointed elsewhere since', async () => {
    const { account, api, made, forget } = await whole();
    const ours = account.rules.find((one) => one.id !== 'theirs');
    if (ours) ours.actions = [{ type: 'forward', value: ['me@other.example'] }];
    const done = await applyUndo(api, made, true, forget);
    expect(account.rules).toContain(ours);
    const kept = done.removals.find((one) => one.made.step === 'route');
    expect(kept).toMatchObject({ remove: false, why: expect.stringContaining('changed') });
  });

  it('leaves what carries the name but not the id', async () => {
    const { account, api, made, forget } = await whole();
    const theirs = account.workers.get('jodmai-door');
    if (theirs) account.workers.set('jodmai-door', { ...theirs, tag: 'made again' });
    await applyUndo(api, made, true, forget);
    expect(account.workers.has('jodmai-door')).toBe(true);
  });

  it('never calls what could switch routing off, from start to finish', async () => {
    const { account, api, made, forget } = await whole();
    await applyUndo(api, made, true, forget);
    expect(account.forbidden).toEqual([]);
    expect(account.records.filter((one) => one.type === 'MX')).toHaveLength(1);
  });
});
