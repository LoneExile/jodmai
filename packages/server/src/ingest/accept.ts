/**
 * Takes a message in. Its bytes are stored first; then, in one transaction, the row that
 * says they are here, where they came from and what is to become of them. Whoever indexes
 * the row later does exactly that.
 */
import { fingerprint } from '@jodmai/core/fingerprint';
import { MailTooComplex, UnreadableMail } from '@jodmai/core/mime';
import type { Inbound } from '@jodmai/providers/types';
import type { Insertable } from 'kysely';
import { holdBlob } from '../blobs/hold.ts';
import { type BlobStore, hashOf } from '../blobs/index.ts';
import type { Db } from '../db/client.ts';
import type { DB } from '../db/schema.ts';
import type { MailReader } from '../mail/reader.ts';
import { folderLabel } from './sources.ts';
import { kept, type Restored } from './state.ts';

export type AcceptDeps = { db: Db; blobs: BlobStore; reader: MailReader };
export type Accepted = {
  deliveryId: string;
  /** The first of its owner's deliveries of this message: it is not already there. */
  isNew: boolean;
};

type NewDelivery = Omit<Insertable<DB['deliveries']>, 'blob' | 'mail_key' | 'claims'>;

/** Readings of a mail before its bytes themselves stand for it. */
const READINGS = 3;

/** Which message the bytes are a copy of: what they say, or themselves if that is unclear. */
async function mailKey(reader: MailReader, raw: Uint8Array, sha256: string): Promise<string> {
  for (let reading = 0; reading < READINGS; reading++) {
    try {
      return await fingerprint(await reader.parse(raw));
    } catch (error) {
      // The mail itself cannot be read. Anything else, a deadline too, may pass: copies of
      // a message must find each other, so it is read again.
      if (error instanceof UnreadableMail && !(error instanceof MailTooComplex)) break;
    }
  }
  return `raw:${sha256}`;
}

async function accept(
  { db, blobs, reader }: AcceptDeps,
  delivery: NewDelivery,
  read: () => Promise<Uint8Array>,
): Promise<Accepted> {
  const find = (from: Db) =>
    from
      .selectFrom('deliveries')
      .select(['id', 'blob'])
      // What another account holds is no copy of this.
      .where('owner_id', '=', delivery.owner_id)
      .where('source_key', '=', delivery.source_key)
      .executeTakeFirst();
  const known = await find(db);
  if (known) {
    // The files may be older than the database, after a restore.
    if (!(await blobs.has(known.blob))) await blobs.put(await read());
    return { deliveryId: known.id, isNew: false };
  }
  const raw = await read();
  // The bytes first: a row always has them.
  const { sha256, size } = await blobs.put(raw);
  const key = await mailKey(reader, raw, sha256);

  return db.transaction().execute(async (trx) => {
    await holdBlob(trx, blobs, { sha256, size }, raw);
    const insert = (claims: boolean) =>
      trx
        .insertInto('deliveries')
        .values({ ...delivery, blob: sha256, mail_key: key, claims })
        .onConflict((conflict) => conflict.doNothing())
        .returning('id')
        .executeTakeFirst();
    // The insert itself says whether the message is new: one delivery alone can claim it.
    const first = await insert(true);
    if (first) return { deliveryId: first.id, isNew: true };
    const copy = await insert(false);
    if (copy) return { deliveryId: copy.id, isNew: false };
    // The same bytes were offered twice at once, and the other offer was quicker.
    const other = (await find(trx)) as { id: string };
    return { deliveryId: other.id, isNew: false };
  });
}

const stored = (value: string) => value.replaceAll('\0', '');

/** For mail that arrived: unread, in the inbox. Acknowledged only after this returns. */
export function acceptInbound(deps: AcceptDeps, ownerId: string, m: Inbound): Promise<Accepted> {
  const delivery = {
    owner_id: ownerId,
    source_key: m.key,
    envelope_from: stored(m.from),
    envelope_to: stored(m.to),
    received_at: m.receivedAt,
    spf: m.auth?.spf ?? 'unknown',
    dkim: m.auth?.dkim ?? 'unknown',
    dmarc: m.auth?.dmarc ?? 'unknown',
    spam: m.spam ?? null,
    seen: false,
    label_system: 'inbox' as const,
    label_name: null,
  };
  return accept(deps, delivery, () => m.raw());
}

const [INBOX, JUNK, TRASH] = ['inbox', 'junk', 'trash'] as const;

/**
 * For imported mail, one delivery for each folder a message is found in: read, under the
 * folder's label. A mail of this app's own export has one delivery and what was said of it.
 */
export function acceptImport(
  deps: AcceptDeps,
  ownerId: string,
  raw: Uint8Array,
  source: { folder: string; fromSent: boolean; importId?: string; restored?: Restored },
  at: Date,
): Promise<Accepted> {
  const said = kept(source.restored);
  const label = said
    ? { system: said.bin ? TRASH : said.spam ? JUNK : said.inbox ? INBOX : null }
    : folderLabel(source.folder);
  const delivery = {
    owner_id: ownerId,
    source_key: said ? `import:${hashOf(raw)}` : `import:${hashOf(raw)}:${source.folder}`,
    envelope_from: null,
    envelope_to: null,
    received_at: said ? new Date(said.received) : at,
    spf: said?.spf ?? ('unknown' as const),
    dkim: said?.dkim ?? ('unknown' as const),
    dmarc: said?.dmarc ?? ('unknown' as const),
    spam: null,
    folder: source.folder,
    from_sent: said?.out ?? source.fromSent,
    import_id: source.importId ?? null,
    // Imported history has been read elsewhere, unless it is said not to have been.
    seen: said ? said.seen : !source.restored,
    restored: source.restored ? JSON.stringify(source.restored) : null,
    label_system: label && 'system' in label ? label.system : null,
    label_name: label && 'name' in label ? label.name : null,
  };
  return accept(deps, delivery, async () => raw);
}
