/** What guided setup reaches out with. Tests stand in for each. */

import { Resolver } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Lookup } from '@jodmai/providers/cloudflare/diagnose';
import { reachesOtherBuckets, s3Client, s3ObjectStore } from '@jodmai/providers/object-store';
import type { ObjectStore } from '@jodmai/providers/types';
import type { Config } from '../config.ts';

export type SetupTools = {
  /** How the provider's API is called. */
  fetch?: typeof fetch;
  lookup: Lookup;
  /** The Worker's code, as built beside the server. */
  worker(): Promise<string>;
  store(mail: NonNullable<Config['mail']>): ObjectStore;
  /** Whether the storage key reaches further than the mail bucket. */
  tooWide(mail: NonNullable<Config['mail']>): Promise<boolean>;
};

/** The image has it beside the server; from the sources it is where the build leaves it. */
async function worker(): Promise<string> {
  const here = dirname(fileURLToPath(import.meta.url));
  return readFile(join(here, 'worker.js'), 'utf8').catch(() =>
    readFile(join(here, '../../../../dist/worker.js'), 'utf8'),
  );
}

function lookup(): Lookup {
  const resolver = new Resolver({ timeout: 5000, tries: 2 });
  return {
    mx: async (name) => (await resolver.resolveMx(name)).map((record) => record.exchange),
    txt: async (name) => (await resolver.resolveTxt(name)).map((parts) => parts.join('')),
  };
}

export const setupTools = (): SetupTools => ({
  lookup: lookup(),
  worker,
  store: (mail) => s3ObjectStore(s3Client(mail), mail.bucket),
  tooWide: (mail) => reachesOtherBuckets(s3Client(mail)),
});
