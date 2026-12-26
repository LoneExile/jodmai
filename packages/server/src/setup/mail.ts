/** Mail set up from the app: what is remembered of it, and the connection it gives. */
import type { Made } from '@jodmai/providers/cloudflare/setup';
import type { Config } from '../config.ts';
import type { Db } from '../db/client.ts';
import { seal, unseal } from '../secrets.ts';

const CONTEXT = 'jodmai mail keys';

/** Without a sending token the app only receives. */
export type MailKeys = { sendToken?: string; accessKeyId: string; secretAccessKey: string };

export const readSetup = (db: Db) => db.selectFrom('mail_setup').selectAll().executeTakeFirst();

/** The domain and the address being set up. */
export async function noteSetup(db: Db, domain: string, address: string): Promise<void> {
  await db
    .insertInto('mail_setup')
    .values({ domain, address })
    .onConflict((oc) => oc.column('id').doUpdateSet({ domain, address }))
    .execute();
}

const sameThing = (one: Made, other: Made) =>
  one.step === other.step && one.account === other.account && one.domain === other.domain;

/** Writes down what was made, or what is known of it now. */
export async function noteMade(db: Db, made: Made): Promise<void> {
  const setup = await db.selectFrom('mail_setup').select('made').executeTakeFirstOrThrow();
  const others = setup.made.filter((one) => !sameThing(one, made));
  await db
    .updateTable('mail_setup')
    .set({ made: JSON.stringify([...others, made]) })
    .execute();
}

export async function forgetMade(db: Db, made: Made): Promise<void> {
  const setup = await db.selectFrom('mail_setup').select('made').executeTakeFirstOrThrow();
  const others = setup.made.filter((one) => !sameThing(one, made));
  await db
    .updateTable('mail_setup')
    .set({ made: JSON.stringify(others) })
    .execute();
}

export async function saveKeys(
  db: Db,
  appKey: Uint8Array,
  { accountId, bucket, ...keys }: MailKeys & { accountId: string; bucket: string },
): Promise<void> {
  await db
    .updateTable('mail_setup')
    .set({ account_id: accountId, bucket, keys: seal(appKey, CONTEXT, JSON.stringify(keys)) })
    .execute();
}

/** The connection to the mail provider these keys give. */
export function connectionOf(
  config: Config,
  accountId: string,
  bucket: string,
  keys: MailKeys,
): NonNullable<Config['mail']> {
  return {
    bucket,
    region: 'auto',
    endpoint: config.mailEndpoint ?? `https://${accountId}.r2.cloudflarestorage.com`,
    accessKeyId: keys.accessKeyId,
    secretAccessKey: keys.secretAccessKey,
    ...(keys.sendToken && {
      send: {
        accountId,
        sendToken: keys.sendToken,
        ...(config.cloudflareApiUrl && { apiUrl: config.cloudflareApiUrl }),
      },
    }),
  };
}

/**
 * Where mail comes from and goes through: the environment's word where it has one, else what was
 * set up in the app. Null when the keys were sealed with another APP_KEY.
 */
export async function mailConnection(db: Db, config: Config) {
  if (config.mail) return config.mail;
  const setup = await readSetup(db);
  if (!setup?.keys || !setup.account_id || !setup.bucket) return undefined;
  const opened = unseal(config.appKey, CONTEXT, setup.keys);
  if (!opened) return null;
  const keys = JSON.parse(opened) as MailKeys;
  return connectionOf(config, setup.account_id, setup.bucket, keys);
}

/** Stops using the keys; they stay good at the provider until the owner deletes them there. */
export async function forgetKeys(db: Db): Promise<void> {
  await db.updateTable('mail_setup').set({ keys: null }).execute();
}
