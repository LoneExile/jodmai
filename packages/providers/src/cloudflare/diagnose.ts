/**
 * Whether a domain is set up: real lookups and a real use of the bucket. It needs no token, and
 * every check that fails says what to do.
 */
import type { Check, ObjectStore } from '../types.ts';
import { WORKER_VERSION } from './wire.ts';

export type Lookup = {
  /** The mail servers of a name. */
  mx(name: string): Promise<string[]>;
  /** The text records of a name, each in one piece. */
  txt(name: string): Promise<string[]>;
};

const OUR_MX = /\.mx\.cloudflare\.net\.?$/i;
const INCLUDE = 'include:_spf.mx.cloudflare.net';
/** What DNS says of a name that is not there, as against one it did not answer for. */
const ABSENT = ['ENOTFOUND', 'ENODATA'];

/**
 * Writes one object of our own, reads it and deletes it. False where the key may not do all
 * three, as one that can only read.
 */
export async function usable(store: ObjectStore): Promise<boolean> {
  const key = `state/probe-${crypto.randomUUID()}`;
  try {
    await store.put(key, new TextEncoder().encode('probe'));
    try {
      return (await store.get(key)) !== null;
    } finally {
      await store.delete(key);
    }
  } catch {
    return false;
  }
}

export async function diagnose({
  domain,
  lookup,
  selector = 'cf-bounce',
  store,
  workerVersion,
  sending = true,
}: {
  domain: string;
  /** Whether the domain sends too: what only sending needs is checked then. */
  sending?: boolean;
  lookup: Lookup;
  /** Under which the sending signature's key is published. */
  selector?: string;
  store: ObjectStore;
  /** As the last mail that arrived said it; null before one has. */
  workerVersion: string | null;
}): Promise<Check[]> {
  const check = (id: string, ok: boolean, fine: string, todo: string): Check => ({
    id,
    ok,
    detail: ok ? fine : todo,
  });
  async function looked(
    id: string,
    find: () => Promise<boolean>,
    fine: string,
    todo: string,
  ): Promise<Check> {
    try {
      return check(id, await find(), fine, todo);
    } catch (error) {
      if (ABSENT.includes((error as { code?: string }).code ?? '')) {
        return check(id, false, fine, todo);
      }
      return check(id, false, fine, 'DNS did not answer. It is asked again in a moment.');
    }
  }
  const dkim = `${selector}._domainkey.${domain}`;

  /** A DMARC record of a parent domain counts for a subdomain too. */
  async function dmarc() {
    const labels = domain.split('.');
    for (let at = 0; at < labels.length - 1; at++) {
      const found = await lookup.txt(`_dmarc.${labels.slice(at).join('.')}`).catch((error) => {
        if (ABSENT.includes(error.code)) return [];
        throw error;
      });
      if (found.some((text) => text.startsWith('v=DMARC1'))) return true;
    }
    return false;
  }

  const checks = [
    await looked(
      'mx',
      async () => (await lookup.mx(domain)).some((server) => OUR_MX.test(server)),
      'Point to Cloudflare',
      'No mail server record points to Cloudflare yet. Turn on Email Routing for the domain, ' +
        'or run setup again. DNS can take a few minutes.',
    ),
    await looked(
      'spf',
      async () =>
        (await lookup.txt(`cf-bounce.${domain}`)).some(
          (text) => text.startsWith('v=spf1') && text.includes(INCLUDE),
        ),
      'Allows Cloudflare to send for you',
      `Not visible yet: a TXT record at cf-bounce.${domain} with "v=spf1 ${INCLUDE} ~all". ` +
        'Turning on Email Sending for the domain adds it.',
    ),
    await looked(
      'dkim',
      async () => (await lookup.txt(dkim)).some((text) => /(^|;)\s*p=[^;\s]/.test(text)),
      'Signature key published',
      `No key at ${dkim} yet. Turning on Email Sending for the domain adds it.`,
    ),
    await looked(
      'dmarc',
      dmarc,
      'Published',
      `Add a TXT record at _dmarc.${domain}: "v=DMARC1; p=none" is enough to start.`,
    ),
    check(
      'bucket',
      await usable(store),
      'Can read and write',
      'The app cannot read and write the bucket. Check the storage key: an R2 token with ' +
        'Object Read and Write on the bucket.',
    ),
    check(
      'worker',
      workerVersion === null || Number(workerVersion) >= Number(WORKER_VERSION),
      workerVersion === null ? 'Shown by the first mail that arrives' : 'Up to date',
      'The Worker is older than the app. Run setup again to upload the new one.',
    ),
  ];
  return sending ? checks : checks.filter((one) => ['mx', 'bucket', 'worker'].includes(one.id));
}
