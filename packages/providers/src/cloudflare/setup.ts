/**
 * Guided setup: what a domain needs at Cloudflare for its mail to arrive here and leave from
 * here. It runs in accounts where real mail may already flow, so:
 *
 * - it reads first and says what it will make and what stays untouched;
 * - it changes and removes nothing but what it has a record of making, told by the id the
 *   provider gave, never by a name;
 * - it never calls Email Routing's DNS endpoint. Removing that switches routing off for a whole
 *   zone, and switching it on needs a right that reaches far beyond mail: the owner does it in
 *   the dashboard, and setup waits and checks.
 */
import { createHash } from 'node:crypto';
import { type Api, CloudflareError } from './api.ts';
import { cleanUp } from './cleanup.ts';

export const NAMES = {
  bucket: 'jodmai-mail',
  worker: 'jodmai-door',
  queue: 'jodmai-events',
  deadQueue: 'jodmai-events-dead',
} as const;

/** Pages of Cloudflare's dashboard, for what is done there by hand. */
export const DASHBOARD = {
  routing: 'https://dash.cloudflare.com/?to=/:account/email-service/routing',
  dns: 'https://dash.cloudflare.com/?to=/:account/:zone/dns/records',
  buckets: 'https://dash.cloudflare.com/?to=/:account/r2/overview',
  tokens: 'https://dash.cloudflare.com/profile/api-tokens',
} as const;

/**
 * What Cloudflare's documentation says it adds when sending is switched on for a domain with no
 * DMARC record; an existing one is left. Read there, not yet seen on a domain.
 * https://developers.cloudflare.com/email-service/configuration/domains/
 */
const NEW_DMARC = 'v=DMARC1; p=reject;';
const COMPATIBILITY = '2026-08-01';
const CRON = '*/15 * * * *';
const OUR_MX = /\.mx\.cloudflare\.net\.?$/i;
const DOMAIN = /^(?=.{4,253}$)(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z][a-z\d-]{1,62}$/;
const EVENTS = ['delivered', 'deferred', 'bounced', 'failed', 'rejected', 'complained'];

/** Two parts: a setup that only receives is a finished one. */
export type Part = 'receiving' | 'sending';

export type StepId =
  'bucket' | 'worker' | 'route' | 'sending' | 'dead-queue' | 'queue' | 'consumer' | 'events';

/** One thing setup made: where, and the id the provider gave it. */
export type Made = {
  step: StepId;
  account: string;
  zone: string;
  domain: string;
  id: string;
  /** For the Worker: which code and settings are up, once all of them are. */
  print?: string;
};

/** A piece setup made, as a person would call it. */
export function madeName({ step, domain }: Made): string {
  const names: Record<StepId, string> = {
    bucket: `R2 bucket ${NAMES.bucket}`,
    worker: `Worker ${NAMES.worker}`,
    route: `Routing rule on ${domain}`,
    sending: `Email Sending on ${domain}`,
    'dead-queue': `Queue ${NAMES.deadQueue}`,
    queue: `Queue ${NAMES.queue}`,
    consumer: 'The Worker’s reading of the queue',
    events: `Delivery reports for ${domain}`,
  };
  return names[step];
}

export type Step = { id: StepId; title: string; action: 'create' | 'update' | 'keep' };
/** Why a part cannot be set up as things are, and what the owner can do instead. */
export type Stop = { id: string; title: string; choices: string[] };
/** What goes ahead only on a tick of its own. */
export type Confirm = { id: 'catch-all' | 'dmarc'; title: string; detail: string[] };
export type ByHand = { title: string; how: string[]; link: string };

export type SetupPlan = {
  part: Part;
  domain: string;
  zone: string;
  zoneId: string;
  accountId: string;
  steps: Step[];
  /** What is there already and stays as it is. */
  untouched: string[];
  stops: Stop[];
  confirms: Confirm[];
  /** To be done in the dashboard before anything is made here. */
  byHand: ByHand | null;
  /** Rights the token lacks, and rights it has that it must not. */
  rights: { missing: string[]; extra: string[] };
};

export type SetupOptions = {
  domain: string;
  /** The address that arrives here: it gets a routing rule of its own. */
  address: string;
  part: Part;
  /** The Worker's code, as one module. */
  worker: string;
  /** Where the Worker says that mail has come, and what it signs with. */
  poke?: { url: string; secret: string };
  made: readonly Made[];
  /** The ids of the confirmations the owner ticked. */
  confirmed: ReadonlySet<string>;
  /** Told as soon as something is made, so that a failure later loses none of it. */
  note(made: Made): Promise<void>;
};

/** Nothing was made: the plan says what stands in the way. */
export class SetupStopped extends Error {
  override name = 'SetupStopped';
  readonly plan: SetupPlan;
  constructor(plan: SetupPlan) {
    super('setup cannot go on as things are');
    this.plan = plan;
  }
}

/** A step that did not go through, and what to do about it. */
export class SetupFailed extends Error {
  override name = 'SetupFailed';
  readonly step: StepId | 'zone';
  constructor(step: StepId | 'zone', message: string) {
    super(message);
    this.step = step;
  }
}

type Zone = { id: string; name: string; account: { id: string } };
type DnsRecord = { id: string; type: string; name: string; content: string };
type Rule = {
  id: string;
  matchers?: { type?: string; field?: string; value?: string }[];
  actions?: { type: string; value?: string[] }[];
  enabled?: boolean;
};
export type Queue = {
  queue_id: string;
  queue_name: string;
};
export type Consumer = { consumer_id: string; script_name?: string; script?: string };
export type Script = { id: string; tag?: string };
export type Sending = { tag: string; name: string; enabled?: boolean };
export type Subscription = {
  id: string;
  name: string;
  source?: { type?: string; domain?: string };
};

export const scriptOf = (consumer: Consumer) => consumer.script_name ?? consumer.script;

/** Whether this very thing is one setup made: by the id it was given, not by its name. */
export const isOurs = (made: readonly Made[], step: StepId, account: string, id: string) =>
  made.some((one) => one.step === step && one.account === account && one.id === id);

const RIGHTS: Record<Part, { name: string; read: (zone: string, account: string) => string }[]> = {
  receiving: [
    { name: 'DNS: Read', read: (z) => `${z}/dns_records?per_page=5` },
    { name: 'Email Routing Rules: Edit', read: (z) => `${z}/email/routing/rules` },
    { name: 'Workers R2 Storage: Edit', read: (_, a) => `${a}/r2/buckets` },
    { name: 'Workers Scripts: Edit', read: (_, a) => `${a}/workers/scripts` },
  ],
  sending: [
    { name: 'DNS: Read', read: (z) => `${z}/dns_records?per_page=5` },
    { name: 'Email Routing Rules: Edit', read: (z) => `${z}/email/routing/rules` },
    { name: 'Workers Scripts: Edit', read: (_, a) => `${a}/workers/scripts` },
    { name: 'Email Sending: Edit', read: (z) => `${z}/email/sending/subdomains` },
    { name: 'Queues: Edit', read: (_, a) => `${a}/queues` },
  ],
};

/**
 * Things a setup token has no business reading. Each is only ever read: nothing is written to
 * see whether it would work. Cloudflare has no list of a token's own rights, so this cannot
 * find every right that is too much.
 */
const EXTRA = [
  { name: 'API Tokens', read: () => '/user/tokens' },
  { name: 'Account API Tokens', read: (a: string) => `${a}/tokens` },
  { name: 'User Details', read: () => '/user' },
  { name: 'Account members', read: (a: string) => `${a}/members` },
  { name: 'Workers KV Storage', read: (a: string) => `${a}/storage/kv/namespaces` },
  { name: 'D1', read: (a: string) => `${a}/d1/database` },
  { name: 'Cloudflare Tunnel', read: (a: string) => `${a}/cfd_tunnel` },
  { name: 'Access: Apps and Policies', read: (a: string) => `${a}/access/apps` },
  { name: 'Cloudflare Pages', read: (a: string) => `${a}/pages/projects` },
];

/** Whether the token may read this; null when the answer does not say. */
async function reads(api: Api, path: string): Promise<boolean | null> {
  try {
    await api.read(path);
    return true;
  } catch (error) {
    if (error instanceof CloudflareError && [401, 403].includes(error.status)) return false;
    // Busy or broken says nothing about the right: go no further on it.
    if (error instanceof CloudflareError && error.status !== 429 && error.status < 500) return null;
    throw error;
  }
}

async function rightsOf(api: Api, zone: Zone, part: Part) {
  const z = `/zones/${zone.id}`;
  const a = `/accounts/${zone.account.id}`;
  const missing: string[] = [];
  for (const right of RIGHTS[part]) {
    if ((await reads(api, right.read(z, a))) === false) missing.push(right.name);
  }
  const extra: string[] = [];
  for (const right of EXTRA) {
    if (await reads(api, right.read(a))) extra.push(right.name);
  }
  const zones = await api.read<Zone[]>('/zones?per_page=5');
  if (zones.length > 1) extra.push(`zones other than ${zone.name}`);
  return { missing, extra };
}

/**
 * What the token the app keeps for sending reaches beyond it, by reading only. Empty is right.
 */
export async function beyondSending(
  api: Api,
  accountId: string,
  domain: string,
): Promise<string[]> {
  const a = `/accounts/${accountId}`;
  const others = [
    { name: 'Workers R2 Storage', read: () => `${a}/r2/buckets` },
    { name: 'Workers Scripts', read: () => `${a}/workers/scripts` },
    { name: 'Queues', read: () => `${a}/queues` },
    ...EXTRA,
  ];
  const found: string[] = [];
  for (const right of others) {
    if (await reads(api, right.read(a))) found.push(right.name);
  }
  // Its own zone, when it can find it: what a sending token must not reach there.
  const labels = domain.split('.');
  for (let at = 0; at < labels.length - 1; at++) {
    const zones = `/zones?name=${labels.slice(at).join('.')}`;
    if (!(await reads(api, zones))) continue;
    const zone = (await api.read<Zone[]>(zones))[0];
    if (!zone) continue;
    if (await reads(api, `/zones/${zone.id}/dns_records?per_page=5`)) found.push('DNS');
    if (await reads(api, `/zones/${zone.id}/email/routing/rules`)) {
      found.push('Email Routing Rules');
    }
    break;
  }
  return found;
}

/**
 * Whether the provider knows the token at all, as a user's or as the account's own. That it may
 * send shows only when it sends: the test mail.
 */
export async function knownToken(api: Api, accountId: string): Promise<boolean> {
  return (
    !!(await reads(api, '/user/tokens/verify')) ||
    !!(await reads(api, `/accounts/${accountId}/tokens/verify`))
  );
}

/** The zone a domain is in: itself, or one it is a subdomain of. */
async function zoneOf(api: Api, domain: string): Promise<Zone> {
  const labels = domain.split('.');
  for (let at = 0; at < labels.length - 1; at++) {
    let found: Zone[];
    try {
      found = await api.list<Zone>(`/zones?name=${labels.slice(at).join('.')}`);
    } catch (error) {
      if (!(error instanceof CloudflareError) || error.status !== 403) throw error;
      const needs = `The token needs Zone: Read for the zone of ${domain}.`;
      throw new SetupFailed('zone', `Cloudflare says "${error.message}". ${needs}`);
    }
    if (found[0]) return found[0];
  }
  throw new SetupFailed(
    'zone',
    `${domain} is not in a zone this token can see. Check the name, and that the token has ` +
      `Zone: Read for it.`,
  );
}

const unquoted = (text: string) => text.replace(/^"(.*)"$/, '$1').replace(/" "/g, '');
const printOf = ({ worker, poke }: SetupOptions) =>
  createHash('sha256')
    .update(JSON.stringify([worker, poke?.url ?? null, poke?.secret ?? null]))
    .digest('hex');
const said = (actions: Rule['actions']) =>
  (actions ?? []).map((one) => [one.type, ...(one.value ?? [])].join(' ')).join(', ');

/** What the SPF and DKIM records say sends mail as this domain already. */
function senders(records: DnsRecord[], domain: string): string[] {
  const found: string[] = [];
  for (const record of records) {
    const name = record.name.toLowerCase();
    const content = unquoted(record.content);
    if (record.type === 'TXT' && name === domain && content.startsWith('v=spf1')) {
      for (const part of content.split(/\s+/).slice(1)) {
        if (/^[+?~]?(include:|a\b|mx\b|ip4:|ip6:)/.test(part)) found.push(`SPF: ${part}`);
      }
    }
    if (name.endsWith(`._domainkey.${domain}`)) {
      const selector = name.slice(0, -`._domainkey.${domain}`.length);
      if (selector === 'cf2024-1' || selector === 'cf-bounce') continue;
      found.push(`DKIM key ${selector}${record.type === 'CNAME' ? ` (${content})` : ''}`);
    }
  }
  return found;
}

/** What is there already, in words: none of it is touched. */
function standing(records: DnsRecord[], rules: Rule[], scripts: Script[], buckets: string[]) {
  const lines: string[] = [];
  for (const record of records) {
    const content = unquoted(record.content);
    const mail =
      record.type === 'MX' ||
      (record.type === 'TXT' && /^v=(spf1|DMARC1)/.test(content)) ||
      record.name.toLowerCase().startsWith('_dmarc.') ||
      record.name.includes('._domainkey.');
    if (!mail) continue;
    const what = record.name.includes('._domainkey.') ? 'DKIM key' : content.slice(0, 120);
    lines.push(`${record.type} ${record.name}: ${what}`);
  }
  for (const rule of rules) {
    const to = rule.matchers?.find((one) => one.field === 'to')?.value ?? 'catch-all';
    lines.push(`Routing rule for ${to}: ${said(rule.actions)}`);
  }
  lines.push(
    ...named(
      'Workers',
      scripts.map((one) => one.id),
    ),
    ...named('R2 buckets', buckets),
  );
  return lines;
}

/** One line naming all there is of a kind, or none. */
const named = (kind: string, names: string[]) =>
  names.length > 0 ? [`${kind}: ${names.join(', ')}`] : [];

/** What is there, and what each step would do about it. Reads only. */
async function survey(api: Api, options: SetupOptions) {
  const domain = options.domain.toLowerCase();
  const address = options.address.toLowerCase();
  const { part, made } = options;
  if (!DOMAIN.test(domain)) throw new SetupFailed('zone', 'That is not a domain name.');
  const zone = await zoneOf(api, domain);
  const z = `/zones/${zone.id}`;
  const a = `/accounts/${zone.account.id}`;
  const account = zone.account.id;
  const plan: SetupPlan = {
    part,
    domain,
    zone: zone.name,
    zoneId: zone.id,
    accountId: account,
    steps: [],
    untouched: [],
    stops: [],
    confirms: [],
    byHand: null,
    rights: await rightsOf(api, zone, part),
  };
  const nothing = { plan, address, z, a, queueId: undefined as string | undefined };
  // Without the right to look, there is nothing to say about what is there.
  if (plan.rights.missing.length > 0) return nothing;

  const step = (id: StepId, title: string, action: Step['action']) =>
    plan.steps.push({ id, title, action });
  const stop = (id: string, title: string, ...choices: string[]) =>
    plan.stops.push({ id, title, choices });

  const records = await api.list<DnsRecord>(`${z}/dns_records`);
  const at = (name: string) => records.filter((record) => record.name.toLowerCase() === name);
  const rules = await api.list<Rule>(`${z}/email/routing/rules`);
  const scripts = await api.list<Script>(`${a}/workers/scripts`);
  const script = scripts.find((one) => one.id === NAMES.worker);
  const ourScript = !!script?.tag && isOurs(made, 'worker', account, script.tag);

  if (part === 'receiving') {
    const bucket = await api.find<{ creation_date?: string }>(`${a}/r2/buckets/${NAMES.bucket}`);
    const buckets = await api.walk<{ buckets: { name: string }[] }, { name: string }>(
      `${a}/r2/buckets`,
      (result) => result.buckets,
    );
    plan.untouched = standing(
      records,
      rules,
      scripts.filter((one) => !(ourScript && one.id === NAMES.worker)),
      buckets.map((one) => one.name).filter((name) => name !== NAMES.bucket),
    );

    const apex = domain === zone.name;
    const mx = at(domain).filter((record) => record.type === 'MX');
    const elsewhere = mx.filter((record) => !OUR_MX.test(record.content));
    const zoneMx = at(zone.name).filter((record) => record.type === 'MX');
    const zoneRouted = zoneMx.some((record) => OUR_MX.test(record.content));
    const zoneElsewhere = zoneMx.some((record) => !OUR_MX.test(record.content));
    const forward =
      'Keep mail where it is, and have that server forward an address to a domain set up here.';
    const another = 'Use another domain, one that receives no mail yet.';
    const untried = 'This is from Cloudflare’s forum and has not been tried.';

    if (elsewhere.length > 0) {
      stop(
        'mail-elsewhere',
        `Mail for ${domain} goes to ${elsewhere.map((record) => record.content).join(', ')} ` +
          `today. Setup changes none of it.`,
        zoneRouted
          ? `Use another subdomain of ${zone.name}, such as post.${zone.name}.`
          : `A subdomain of ${zone.name} works only where Email Routing is already on for ` +
              `${zone.name}, and switching it on there replaces its MX records. ${untried}`,
        another,
        forward,
      );
    } else if (mx.length === 0 && !apex && zoneElsewhere) {
      stop(
        'zone-elsewhere',
        `${zone.name} receives its mail elsewhere, and ${domain} cannot be added without ` +
          `moving that. ${untried}`,
        another,
        forward,
      );
    } else if (mx.length === 0) {
      const spf = at(domain).find(
        (record) =>
          record.type === 'TXT' &&
          unquoted(record.content).startsWith('v=spf1') &&
          !record.content.includes('_spf.mx.cloudflare.net'),
      );
      plan.byHand = {
        title: apex
          ? `Switch Email Routing on for ${domain}`
          : `Add ${domain} to Email Routing’s subdomains`,
        how: [
          apex
            ? 'In Cloudflare’s dashboard: Email Routing, Onboard Domain. Cloudflare adds MX, SPF and DKIM records for the domain.'
            : `In Cloudflare’s dashboard: Email Routing, ${zone.name}, Settings, Subdomains, add ${domain}. ` +
              `Untried: Cloudflare’s forum says ${zone.name} itself must have routing on first.`,
          'Then come back: setup waits and checks.',
          ...(spf
            ? [
                `${domain} has an SPF record already (${unquoted(spf.content)}). It needs one record that ` +
                  'names both senders: two SPF records break mail from both.',
              ]
            : []),
        ],
        link: DASHBOARD.routing,
      };
    }

    const rule = rules.find((one) =>
      one.matchers?.some((match) => match.field === 'to' && match.value?.toLowerCase() === address),
    );
    const toWorker =
      rule?.actions?.[0]?.type === 'worker' && rule.actions[0].value?.[0] === NAMES.worker;

    if (apex && !rule && elsewhere.length === 0) {
      const all = await api.find<Rule>(`${z}/email/routing/rules/catch_all`);
      const action = all?.actions?.[0];
      // A catch-all that drops takes nothing anywhere; one to our own Worker is our own.
      if (all?.enabled && action && action.type !== 'drop' && action.value?.[0] !== NAMES.worker) {
        plan.confirms.push({
          id: 'catch-all',
          title: `Mail at ${domain} with no rule of its own goes to ${said(all.actions)} today`,
          detail: [
            `One new address: a rule for ${address} alone is added. The catch-all stays as it is and keeps the rest.`,
            `Tick this only if nobody writes to ${address} today: what is sent there will come here instead.`,
            'Or use a subdomain, which the catch-all does not cover.',
          ],
        });
      }
    }

    if (
      bucket &&
      !(bucket.creation_date && isOurs(made, 'bucket', account, bucket.creation_date))
    ) {
      stop(
        'bucket-taken',
        `An R2 bucket named ${NAMES.bucket} is there, and this app has no record of making it.`,
        'Set up by hand, and give the app a key for it.',
        'Or remove or rename it yourself, then run setup again.',
      );
    } else {
      const lacking = bucket && (await cleanUp(api, a, NAMES.bucket)).lacking;
      step(
        'bucket',
        `R2 bucket ${NAMES.bucket}, for arriving mail; a mail that has been read leaves it after 30 days, a note of one sent after 90`,
        !bucket ? 'create' : lacking ? 'update' : 'keep',
      );
    }

    if (script && !ourScript) {
      stop(
        'worker-taken',
        `A Worker named ${NAMES.worker} is there, and this app has no record of making it.`,
        'Set up by hand, and give the app a key for its bucket.',
        'Or remove or rename it yourself, then run setup again.',
      );
    } else {
      const up = made.find((one) => one.step === 'worker' && one.id === script?.tag)?.print;
      step(
        'worker',
        `Worker ${NAMES.worker}, which files mail into the bucket, with a clock of 15 minutes and no address on the web`,
        !script ? 'create' : up === printOf(options) ? 'keep' : 'update',
      );
    }

    if (rule && !toWorker) {
      stop(
        'rule-taken',
        `A routing rule already sends ${address} to ${said(rule.actions)}. Setup does not change it.`,
        'Use another address.',
        'Or remove that rule yourself, then run setup again.',
      );
    } else if (rule) {
      // It does the job already; whose it is decides only whether undo may remove it.
      step('route', `Routing rule: mail to ${address} goes to the Worker`, 'keep');
    } else step('route', `Routing rule: mail to ${address} goes to the Worker`, 'create');
    return nothing;
  }

  // Sending.
  const subdomains = await api.list<Sending>(`${z}/email/sending/subdomains`);
  const sending = subdomains.find((one) => one.name.toLowerCase() === domain);
  const queues = await api.list<Queue>(`${a}/queues`);
  const queue = queues.find((one) => one.queue_name === NAMES.queue);
  const name = `${NAMES.queue}-${domain.replaceAll('.', '-')}`;
  const subscriptions = await api.list<Subscription>(`${a}/event_subscriptions/subscriptions`);
  const ourQueues: string[] = [NAMES.queue, NAMES.deadQueue];
  plan.untouched = [
    ...standing(records, rules, [], []),
    ...named(
      'Email Sending domains',
      subdomains.map((one) => one.name).filter((other) => other.toLowerCase() !== domain),
    ),
    ...named(
      'Queues',
      queues.map((one) => one.queue_name).filter((other) => !ourQueues.includes(other)),
    ),
    ...named(
      'Event subscriptions',
      subscriptions.map((one) => one.name).filter((other) => other !== name),
    ),
  ];
  if (!script) {
    stop('receiving-first', 'Set up receiving first: delivery reports come in through its Worker.');
  }
  if (sending && sending.enabled === false) {
    stop(
      'sending-off',
      `Email Sending for ${domain} is there but switched off.`,
      'Switch it on in the dashboard yourself, then run setup again.',
    );
  } else if (sending) {
    step('sending', `Email Sending for ${domain}, on already`, 'keep');
  } else {
    const taken = [`cf-bounce.${domain}`, `cf-bounce._domainkey.${domain}`].filter(
      (name) => at(name).length > 0,
    );
    if (taken.length > 0) {
      stop(
        'sending-records',
        `There are DNS records at ${taken.join(' and ')}, where Email Sending writes its own.`,
        'Look at them; remove them yourself only if nothing uses them, then run setup again.',
      );
    } else {
      step(
        'sending',
        `Email Sending for ${domain}: Cloudflare adds MX and SPF records at cf-bounce.${domain} and a DKIM key at cf-bounce._domainkey.${domain}`,
        'create',
      );
      if (
        !at(`_dmarc.${domain}`).some(
          (r) => r.type === 'CNAME' || unquoted(r.content).startsWith('v=DMARC1'),
        )
      ) {
        const already = senders(records, domain);
        plan.confirms.push({
          id: 'dmarc',
          title: `${domain} has no DMARC record, and Cloudflare adds one: "${NEW_DMARC}"`,
          detail: [
            'It tells others to refuse mail from this domain that is not signed for it.',
            'That hits every other service that sends as the domain, such as a newsletter, a shop or a printer.',
            already.length > 0
              ? `Its records say these send as it already: ${already.join('; ')}.`
              : 'Its SPF and DKIM records name no other sender.',
            'Source: Cloudflare’s documentation of Email Service domains. Not yet seen on a domain by this project.',
          ],
        });
      }
    }
  }
  for (const [id, name] of [
    ['dead-queue', NAMES.deadQueue],
    ['queue', NAMES.queue],
  ] as const) {
    const found = queues.find((one) => one.queue_name === name);
    if (found && !isOurs(made, id, account, found.queue_id)) {
      stop(
        `${id}-taken`,
        `A queue named ${name} is there, and this app has no record of making it.`,
        'Remove or rename it yourself, then run setup again. Mail is received either way.',
      );
    } else step(id, `Queue ${name}, for delivery reports`, found ? 'keep' : 'create');
  }
  const consumers = queue
    ? await api.list<Consumer>(`${a}/queues/${queue.queue_id}/consumers`)
    : [];
  if (consumers.some((one) => scriptOf(one) !== NAMES.worker)) {
    stop(
      'consumer-taken',
      `Another Worker takes the messages of the queue ${NAMES.queue}.`,
      'Remove that consumer yourself, then run setup again.',
    );
  } else {
    step(
      'consumer',
      `The Worker ${NAMES.worker} reads that queue`,
      consumers.length ? 'keep' : 'create',
    );
  }
  const subscription = subscriptions.find((one) => one.name === name);
  if (subscription && !isOurs(made, 'events', account, subscription.id)) {
    stop(
      'events-taken',
      `An event subscription named ${name} is there, and this app has no record of making it.`,
      'Remove it yourself, then run setup again.',
    );
  } else {
    step(
      'events',
      'A subscription that puts delivery reports into the queue',
      subscription ? 'keep' : 'create',
    );
  }
  return { ...nothing, queueId: queue?.queue_id };
}

export async function planSetup(api: Api, options: SetupOptions): Promise<SetupPlan> {
  return (await survey(api, options)).plan;
}

/**
 * Makes what the plan says. The plan is drawn up anew here: what stands in the way is judged by
 * what is there now, never by what a page showed earlier.
 */
export async function applySetup(api: Api, options: SetupOptions): Promise<SetupPlan> {
  const found = await survey(api, options);
  const { plan, address, z, a } = found;
  let { queueId } = found;
  const { rights, stops, confirms, byHand } = plan;
  const blocked =
    rights.missing.length > 0 ||
    rights.extra.length > 0 ||
    stops.length > 0 ||
    byHand !== null ||
    confirms.some((one) => !options.confirmed.has(one.id));
  if (blocked) throw new SetupStopped(plan);

  const note = (step: StepId, id: string, print?: string) =>
    options.note({
      step,
      account: plan.accountId,
      zone: plan.zoneId,
      domain: plan.domain,
      id,
      ...(print !== undefined && { print }),
    });
  const run: Record<StepId, (action: Step['action']) => Promise<void>> = {
    bucket: async (action) => {
      if (action === 'create') {
        const made = await api.send<{ creation_date: string }>('POST', `${a}/r2/buckets`, {
          name: NAMES.bucket,
        });
        await note('bucket', made.creation_date);
      }
      await (await cleanUp(api, a, NAMES.bucket)).add();
    },
    worker: () => upload(api, a, options, (tag, print) => note('worker', tag, print)),
    route: async () => {
      const made = await api.send<{ id: string }>('POST', `${z}/email/routing/rules`, {
        name: `jodmai: ${address}`,
        enabled: true,
        matchers: [{ type: 'literal', field: 'to', value: address }],
        actions: [{ type: 'worker', value: [NAMES.worker] }],
      });
      await note('route', made.id);
    },
    sending: async () => {
      const made = await api.send<Sending>('POST', `${z}/email/sending/subdomains`, {
        name: plan.domain,
      });
      await note('sending', made.tag);
    },
    'dead-queue': async () => {
      const made = await api.send<Queue>('POST', `${a}/queues`, { queue_name: NAMES.deadQueue });
      await note('dead-queue', made.queue_id);
    },
    queue: async () => {
      const made = await api.send<Queue>('POST', `${a}/queues`, { queue_name: NAMES.queue });
      queueId = made.queue_id;
      await note('queue', made.queue_id);
    },
    consumer: async () => {
      const made = await api.send<Consumer>('POST', `${a}/queues/${queueId}/consumers`, {
        type: 'worker',
        script_name: NAMES.worker,
        dead_letter_queue: NAMES.deadQueue,
        settings: { max_retries: 100 },
      });
      await note('consumer', made.consumer_id);
    },
    events: async () => {
      const made = await api.send<Subscription>('POST', `${a}/event_subscriptions/subscriptions`, {
        name: `${NAMES.queue}-${plan.domain.replaceAll('.', '-')}`,
        enabled: true,
        events: EVENTS.map((event) => `message.${event}`),
        source: { type: 'email.sending', zone_id: plan.zoneId, domain: plan.domain },
        destination: { type: 'queues.queue', queue_id: queueId },
      });
      await note('events', made.id);
    },
  };
  for (const step of plan.steps) {
    if (step.action === 'keep') continue;
    try {
      await run[step.id](step.action);
    } catch (error) {
      if (!(error instanceof CloudflareError)) throw error;
      const todo = [401, 403].includes(error.status)
        ? 'Check the rights of the token, and run setup again.'
        : 'Set that right, and run setup again: what is made already stays.';
      throw new SetupFailed(step.id, `${step.title}: Cloudflare says "${error.message}". ${todo}`);
    }
  }
  return plan;
}

async function upload(
  api: Api,
  account: string,
  options: SetupOptions,
  note: (tag: string, print: string) => Promise<void>,
): Promise<void> {
  const script = `${account}/workers/scripts/${NAMES.worker}`;
  const form = new FormData();
  const bindings = [
    { name: 'BUCKET', type: 'r2_bucket', bucket_name: NAMES.bucket },
    ...(options.poke
      ? [
          { name: 'POKE_URL', type: 'plain_text', text: options.poke.url },
          { name: 'POKE_SECRET', type: 'secret_text', text: options.poke.secret },
        ]
      : []),
  ];
  const metadata = { main_module: 'worker.js', compatibility_date: COMPATIBILITY, bindings };
  form.set('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.set(
    'worker.js',
    new Blob([options.worker], { type: 'application/javascript+module' }),
    'worker.js',
  );
  const sent = await api.send<Script>('PUT', script, form);
  const tag =
    sent.tag ??
    (await api.list<Script>(`${account}/workers/scripts`)).find((one) => one.id === NAMES.worker)
      ?.tag;
  if (!tag) throw new CloudflareError(502, 'it gave no id for the Worker it took');
  // Noted as ours at once, and as up to date only when its settings are on it too.
  await note(tag, '');
  await api.send('PUT', `${script}/schedules`, [{ cron: CRON }]);
  // Nothing reaches it over the web: it takes mail, queued notices and its own clock.
  await api.send('POST', `${script}/subdomain`, { enabled: false, previews_enabled: false });
  await note(tag, printOf(options));
}
