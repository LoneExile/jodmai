/**
 * A Cloudflare account in memory, answering the calls setup and undo make. It keeps every change
 * asked of it, so that a test can say what was changed and what was not.
 */
export const TOKEN = 'one-time-token';
/** A token that may send, and read nothing here. */
export const SEND_TOKEN = 'send-only-token';

export type DnsRecord = { id: string; type: string; name: string; content: string };
type Rule = {
  id: string;
  matchers: { type?: string; field: string; value: string }[];
  actions: { type: string; value: string[] }[];
};
export type Upload = {
  metadata: { main_module: string; bindings: Record<string, string>[] };
  source: string;
};
type Refusal = { status: number; code: number; message: string };

const CLOUDFLARE_MX = 'route1.mx.cloudflare.net';

export function fakeAccount(zone = 'example.org') {
  let ids = 0;
  const id = (kind: string) => `${kind}-${++ids}`;
  const account = {
    zone,
    /** Other zones the token can see, which it should not. */
    otherZones: [] as string[],
    records: [] as DnsRecord[],
    rules: [] as Rule[],
    catchAll: null as null | { enabled: boolean; actions: { type: string; value?: string[] }[] },
    buckets: [] as {
      name: string;
      creation_date: string;
      objects?: number;
      rules?: { id: string; [more: string]: unknown }[];
    }[],
    /** How many buckets one answer holds; R2 names the next piece by a cursor. */
    bucketPage: 1000,
    workers: new Map<string, Upload & { tag: string }>(),
    schedules: new Map<string, string[]>(),
    queues: [] as {
      queue_id: string;
      queue_name: string;
      consumers: { consumer_id: string; script_name: string }[];
    }[],
    subscriptions: [] as { id: string; name: string; source: { domain: string } }[],
    sending: [] as { tag: string; name: string; enabled: boolean }[],
    /** Every call that changes something, as `METHOD path`. */
    changes: [] as string[],
    /** Calls that must never be made: they can switch mail off for a whole zone. */
    forbidden: [] as string[],
    /** Reads outside mail that the token is allowed all the same. */
    extra: new Set<string>(),
    /** `METHOD path` prefixes that are refused, with what Cloudflare says. */
    refuse: new Map<string, Refusal>(),
    /** The next call waits for this, so that a test can act while one is under way. */
    hold: undefined as undefined | (() => Promise<void>),
    /** What the owner does by hand in the dashboard. */
    routingOn(domain: string) {
      account.records.push({ id: id('mx'), type: 'MX', name: domain, content: CLOUDFLARE_MX });
    },
    fetch: answer,
  };

  const ok = (result: unknown) => Response.json({ success: true, errors: [], result });
  const no = (status: number, code: number, message: string) =>
    Response.json({ success: false, errors: [{ code, message }], result: null }, { status });

  async function answer(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const { hold } = account;
    account.hold = undefined;
    await hold?.();
    const request = new Request(input, init);
    const { pathname, searchParams } = new URL(request.url);
    const path = pathname.replace('/client/v4', '');
    const call = `${request.method} ${path}`;
    const bearer = request.headers.get('authorization');
    const verified = path.endsWith('/tokens/verify');
    if (bearer === `Bearer ${SEND_TOKEN}`) {
      if (verified) return ok({ status: 'active' });
      if (!account.extra.has(path)) return no(403, 9109, 'Unauthorized');
      return path === '/zones' ? route(call, path, searchParams, undefined, request) : ok([]);
    }
    if (bearer !== `Bearer ${TOKEN}`) return no(401, 10000, 'Authentication error');
    for (const [prefix, refusal] of account.refuse) {
      if (call.startsWith(prefix)) return no(refusal.status, refusal.code, refusal.message);
    }
    if (request.method !== 'GET') account.changes.push(call);
    if (/email\/routing\/(dns|disable|enable)/.test(path) && request.method !== 'GET') {
      account.forbidden.push(call);
    }
    const body =
      request.headers.get('content-type')?.includes('json') === true
        ? ((await request.json()) as Record<string, never>)
        : undefined;
    return route(call, path, searchParams, body, request);
  }

  const outside = [
    '/user/tokens',
    '/accounts/account-1/tokens',
    '/user',
    '/accounts/account-1/members',
    '/accounts/account-1/storage/kv/namespaces',
    '/accounts/account-1/d1/database',
    '/accounts/account-1/cfd_tunnel',
    '/accounts/account-1/access/apps',
    '/accounts/account-1/pages/projects',
  ];

  /** Removes the first that `is` says it is; says whether there was one. */
  const drop = <T>(list: T[], is: (item: T) => boolean) => {
    const at = list.findIndex(is);
    if (at >= 0) list.splice(at, 1);
    return at >= 0 ? ok({}) : no(404, 1000, 'not found');
  };

  async function route(
    call: string,
    path: string,
    query: URLSearchParams,
    body: Record<string, never> | undefined,
    request: Request,
  ): Promise<Response> {
    const method = request.method;
    // The bounds of Cloudflare's published schema for these two lists.
    const perPage = Number(query.get('per_page') ?? 20);
    if (path === '/zones' || path.endsWith('/email/routing/rules')) {
      if (perPage < 5 || perPage > 50) return no(400, 1004, 'per_page must be between 5 and 50');
    }
    if (outside.includes(path)) {
      return account.extra.has(path) ? ok([]) : no(403, 9109, 'Unauthorized');
    }
    if (call === 'GET /zones') {
      const name = query.get('name');
      const all = [account.zone, ...account.otherZones].map((one, at) => ({
        id: `zone-${at + 1}`,
        name: one,
        account: { id: 'account-1' },
      }));
      return ok(name ? all.filter((one) => one.name === name) : all);
    }
    const inZone = path.startsWith('/zones/zone-1/');
    const rest = path.replace(/^\/(zones\/zone-1|accounts\/account-1)\//, '');
    if (inZone && rest === 'dns_records' && method === 'GET') return ok(account.records);
    if (inZone && rest === 'email/routing/rules/catch_all') {
      return account.catchAll ? ok(account.catchAll) : ok({ enabled: false, actions: [] });
    }
    if (inZone && rest === 'email/routing/rules') {
      if (method === 'GET') return ok(account.rules);
      account.rules.push({ ...(body as unknown as Rule), id: id('rule') });
      return ok(account.rules.at(-1));
    }
    if (inZone && rest.startsWith('email/routing/rules/') && method === 'DELETE') {
      return drop(account.rules, (one) => one.id === rest.slice(20));
    }
    if (inZone && rest === 'email/sending/subdomains') {
      if (method === 'GET') return ok(account.sending);
      const { name } = body as unknown as { name: string };
      account.sending.push({ tag: id('send'), name, enabled: true });
      return ok(account.sending.at(-1));
    }
    if (inZone && rest.startsWith('email/sending/subdomains/') && method === 'DELETE') {
      return drop(account.sending, (one) => one.tag === rest.slice(25));
    }
    if (rest === 'r2/buckets') {
      if (method === 'GET') {
        const from = Number(query.get('cursor') ?? 0);
        const size = Math.min(account.bucketPage, Number(query.get('per_page') ?? 20));
        const next = from + size;
        return Response.json({
          success: true,
          errors: [],
          result: { buckets: account.buckets.slice(from, next) },
          result_info: next < account.buckets.length ? { cursor: String(next) } : {},
        });
      }
      const { name } = body as unknown as { name: string };
      // R2 gives a new bucket one rule of its own.
      const rules = [{ id: 'Default Multipart Abort Rule', enabled: true }];
      account.buckets.push({ name, creation_date: id('born'), rules });
      return ok(account.buckets.at(-1));
    }
    const lifecycle = /^r2\/buckets\/([^/]+)\/lifecycle$/.exec(rest);
    if (lifecycle) {
      const bucket = account.buckets.find((one) => one.name === lifecycle[1]);
      if (!bucket) return no(404, 10006, 'The specified bucket does not exist');
      if (method === 'PUT') bucket.rules = (body as unknown as { rules: [] }).rules;
      return ok({ rules: bucket.rules ?? [] });
    }
    if (rest.startsWith('r2/buckets/')) {
      const bucket = account.buckets.find((one) => one.name === rest.slice(11));
      if (!bucket) return no(404, 10006, 'The specified bucket does not exist');
      if (method !== 'DELETE') return ok(bucket);
      if (bucket.objects) return no(409, 10008, 'The bucket you tried to delete is not empty');
      return drop(account.buckets, (one) => one === bucket);
    }
    if (rest === 'workers/scripts') {
      return ok([...account.workers].map(([name, one]) => ({ id: name, tag: one.tag })));
    }
    const script = /^workers\/scripts\/([^/]+)(\/.+)?$/.exec(rest);
    if (script) {
      const [, name = '', part] = script;
      if (!part && method === 'PUT') {
        const form = await request.formData();
        const metadata = JSON.parse(await (form.get('metadata') as Blob).text());
        const source = await (form.get(metadata.main_module) as Blob).text();
        const tag = account.workers.get(name)?.tag ?? id('tag');
        account.workers.set(name, { metadata, source, tag });
        return ok({ id: name, tag });
      }
      if (!part && method === 'DELETE') {
        account.workers.delete(name);
        return ok({});
      }
      if (part === '/schedules') {
        const crons = (body as unknown as { cron: string }[]).map((one) => one.cron);
        account.schedules.set(name, crons);
        return ok({});
      }
      if (part === '/subdomain') return ok({ enabled: false });
    }
    if (rest === 'queues') {
      if (method === 'GET') return ok(account.queues);
      const { queue_name } = body as unknown as { queue_name: string };
      account.queues.push({ queue_id: id('queue'), queue_name, consumers: [] });
      return ok(account.queues.at(-1));
    }
    const queued = /^queues\/([^/]+)(\/consumers(?:\/([^/]+))?)?$/.exec(rest);
    if (queued) {
      const [, queueId, consumers, consumerId] = queued;
      const queue = account.queues.find((one) => one.queue_id === queueId);
      if (!queue) return no(404, 11000, 'Queue not found');
      if (!consumers) return drop(account.queues, (one) => one === queue);
      if (consumerId) return drop(queue.consumers, (one) => one.consumer_id === consumerId);
      if (method === 'GET') return ok(queue.consumers);
      const { script_name } = body as unknown as { script_name: string };
      queue.consumers.push({ consumer_id: id('consumer'), script_name });
      return ok(queue.consumers.at(-1));
    }
    if (rest === 'event_subscriptions/subscriptions') {
      if (method === 'GET') return ok(account.subscriptions);
      const made = body as unknown as { name: string; source: { domain: string } };
      account.subscriptions.push({ ...made, id: id('sub') });
      return ok(account.subscriptions.at(-1));
    }
    if (rest.startsWith('event_subscriptions/subscriptions/') && method === 'DELETE') {
      return drop(account.subscriptions, (one) => one.id === rest.slice(34));
    }
    return no(404, 7003, `no such route: ${call}`);
  }

  return account;
}
