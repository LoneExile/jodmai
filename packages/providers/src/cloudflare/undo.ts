/**
 * Undo setup: removes what setup has a record of making, told by the id the provider gave, and
 * nothing else. What it leaves is said beforehand, with why.
 */
import { type Api, CloudflareError } from './api.ts';
import {
  type Consumer,
  DASHBOARD,
  type Made,
  NAMES,
  type Queue,
  type Script,
  type Sending,
  SetupFailed,
  type StepId,
  type Subscription,
} from './setup.ts';

export type Removal = {
  made: Made;
  title: string;
  /** False: it stays, and `why` says so. */
  remove: boolean;
  why?: string;
  link?: string;
};
export type Stays = { title: string; why: string; link: string };
export type UndoPlan = { removals: Removal[]; stays: Stays[] };

/** What uses a thing goes before the thing. */
const ORDER: StepId[] = [
  'events',
  'consumer',
  'route',
  'sending',
  'queue',
  'dead-queue',
  'worker',
  'bucket',
];

type Routed = {
  id: string;
  matchers?: { value?: string }[];
  actions?: { type: string; value?: string[] }[];
  enabled?: boolean;
};

const toOurWorker = (rule: { actions?: Routed['actions'] }) =>
  !!rule.actions?.some((one) => one.type === 'worker' && one.value?.[0] === NAMES.worker);

/**
 * Who still sends mail to the Worker once the rules in `going` are gone: rules and catch-alls
 * setup did not make, in the domains setup knows. Without the Worker that mail would be lost.
 */
async function stillUsing(api: Api, made: readonly Made[], going: Set<string>): Promise<string[]> {
  const using: string[] = [];
  for (const zone of new Set(made.map((one) => one.zone))) {
    for (const rule of await api.list<Routed>(`/zones/${zone}/email/routing/rules`)) {
      if (toOurWorker(rule) && !going.has(rule.id)) {
        using.push(rule.matchers?.[0]?.value ?? 'a rule');
      }
    }
    const all = await api.find<Routed>(`/zones/${zone}/email/routing/rules/catch_all`);
    if (all?.enabled && toOurWorker(all)) using.push('the catch-all');
  }
  return using;
}

/**
 * The call that removes a recorded thing, or null when what carries that id is gone. It is
 * looked for by the id alone.
 */
async function found(
  api: Api,
  made: Made,
): Promise<{ path: string; title: string; changed?: string } | null> {
  const a = `/accounts/${made.account}`;
  const z = `/zones/${made.zone}`;
  const one = <T>(all: T[], is: (item: T) => boolean) => all.find(is);
  switch (made.step) {
    case 'events': {
      const sub = one(
        await api.list<Subscription>(`${a}/event_subscriptions/subscriptions`),
        (item) => item.id === made.id,
      );
      return sub
        ? {
            path: `${a}/event_subscriptions/subscriptions/${sub.id}`,
            title: `Event subscription ${sub.name}`,
          }
        : null;
    }
    case 'consumer': {
      for (const queue of await api.list<Queue>(`${a}/queues`)) {
        const consumers = await api.list<Consumer>(`${a}/queues/${queue.queue_id}/consumers`);
        if (consumers.some((item) => item.consumer_id === made.id)) {
          return {
            path: `${a}/queues/${queue.queue_id}/consumers/${made.id}`,
            title: `The Worker’s reading of the queue ${queue.queue_name}`,
          };
        }
      }
      return null;
    }
    case 'route': {
      const rules = await api.list<Routed>(`${z}/email/routing/rules`);
      const rule = one(rules, (item) => item.id === made.id);
      return rule
        ? {
            path: `${z}/email/routing/rules/${rule.id}`,
            title: `Routing rule for ${rule.matchers?.[0]?.value}`,
            ...(!toOurWorker(rule) && {
              changed: 'It was changed since setup made it and sends elsewhere now, so it stays.',
            }),
          }
        : null;
    }
    case 'sending': {
      const sending = one(
        await api.list<Sending>(`${z}/email/sending/subdomains`),
        (item) => item.tag === made.id,
      );
      return sending
        ? {
            path: `${z}/email/sending/subdomains/${sending.tag}`,
            title: `Email Sending for ${sending.name}, with the records Cloudflare made for it`,
          }
        : null;
    }
    case 'queue':
    case 'dead-queue': {
      const queue = one(await api.list<Queue>(`${a}/queues`), (item) => item.queue_id === made.id);
      return queue
        ? { path: `${a}/queues/${queue.queue_id}`, title: `Queue ${queue.queue_name}` }
        : null;
    }
    case 'worker': {
      const script = one(
        await api.list<Script>(`${a}/workers/scripts`),
        (item) => item.id === NAMES.worker && item.tag === made.id,
      );
      return script
        ? { path: `${a}/workers/scripts/${NAMES.worker}`, title: `Worker ${NAMES.worker}` }
        : null;
    }
    case 'bucket': {
      const bucket = await api.find<{ creation_date?: string }>(`${a}/r2/buckets/${NAMES.bucket}`);
      return bucket?.creation_date === made.id
        ? { path: `${a}/r2/buckets/${NAMES.bucket}`, title: `R2 bucket ${NAMES.bucket}` }
        : null;
    }
  }
}

async function surveyed(api: Api, made: readonly Made[], bucketEmpty: boolean | null) {
  const removals: (Removal & { path?: string })[] = [];
  const ordered = [...made].sort((x, y) => ORDER.indexOf(x.step) - ORDER.indexOf(y.step));
  /** Set when the Worker stays: what it writes into stays with it. */
  let workerStays = false;
  for (const one of ordered) {
    const there = await found(api, one);
    if (one.step === 'worker' && there) {
      const going = new Set(
        removals.flatMap((done) => (done.made.step === 'route' && done.remove ? done.made.id : [])),
      );
      const using = await stillUsing(api, made, going);
      if (using.length > 0) {
        workerStays = true;
        const why =
          `Mail still goes to it from ${using.join(', ')}, which setup has no record of making. ` +
          'Removing it would lose that mail. Send it elsewhere first, then run undo again.';
        removals.push({ made: one, title: there.title, remove: false, why });
        continue;
      }
    }
    if (there?.changed) {
      removals.push({ made: one, title: there.title, remove: false, why: there.changed });
    } else if (one.step === 'bucket' && there && workerStays) {
      const why = 'The Worker that stays writes arriving mail into it.';
      removals.push({ made: one, title: there.title, remove: false, why });
    } else if (!there) {
      const why = 'What this app made is gone already.';
      removals.push({ made: one, title: `${one.step} of ${one.domain}`, remove: false, why });
    } else if (one.step === 'bucket' && bucketEmpty !== true) {
      removals.push({
        made: one,
        title: there.title,
        remove: false,
        why:
          bucketEmpty === false
            ? `It holds mail, so it stays. Empty and delete it yourself when you no longer need it.`
            : 'Whether it holds mail cannot be seen without its key, so it stays.',
        link: DASHBOARD.buckets,
      });
    } else removals.push({ made: one, title: there.title, remove: true, path: there.path });
  }
  const stays: Stays[] = [];
  if (made.length > 0) {
    stays.push({
      title: 'Email Routing and its MX, SPF and DKIM records',
      why: 'You switched it on, and only you switch it off. Mail to the address is refused once its rule is gone.',
      link: DASHBOARD.routing,
    });
  }
  if (made.some((one) => one.step === 'sending')) {
    stays.push({
      title: 'A DMARC record, if Cloudflare added one for sending',
      why: 'Setup has no record of it. Look at the domain’s DNS and remove it if you do not want it.',
      link: DASHBOARD.dns,
    });
  }
  return { removals, stays };
}

const shown = ({ path: _, ...removal }: Removal & { path?: string }): Removal => removal;

export async function planUndo(
  api: Api,
  made: readonly Made[],
  /** Null when the app has no key that could tell. */
  bucketEmpty: boolean | null,
): Promise<UndoPlan> {
  const { removals, stays } = await surveyed(api, made, bucketEmpty);
  return { removals: removals.map(shown), stays };
}

export async function applyUndo(
  api: Api,
  made: readonly Made[],
  bucketEmpty: boolean | null,
  forget: (made: Made) => Promise<void>,
): Promise<UndoPlan> {
  const { removals, stays } = await surveyed(api, made, bucketEmpty);
  for (const removal of removals) {
    if (removal.path) {
      try {
        await api.send('DELETE', removal.path);
      } catch (error) {
        if (!(error instanceof CloudflareError)) throw error;
        throw new SetupFailed(
          removal.made.step,
          `${removal.title} could not be removed: Cloudflare says "${error.message}". ` +
            'What was removed before it is gone; run undo again for the rest.',
        );
      }
    }
    // What is left on purpose stays on record, so that a later undo can take it.
    if (removal.path || removal.why === 'What this app made is gone already.') {
      await forget(removal.made);
    }
  }
  return { removals: removals.map(shown), stays };
}
