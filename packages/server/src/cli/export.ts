/**
 * `jodmai export <directory>`: all of the owner's mail as mbox files (mboxrd), one for each
 * folder and label, which other mail programs read, and beside them what is said of each mail,
 * so that an import of it puts everything back where it was. Nothing is changed by it.
 */
import { type FileHandle, mkdir, open, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { sql } from 'kysely';
import type { BlobStore } from '../blobs/index.ts';
import type { Db } from '../db/client.ts';
import { DRAFTS_FILE, writeDrafts } from '../ingest/kept-drafts.ts';
import { folderLabel, isSentFolder, UNFINISHED } from '../ingest/sources.ts';
import { type MailState, STATE_FILE, STATE_HEADER, stateLine } from '../ingest/state.ts';
import type { Log } from '../log.ts';
import { acquaintances, columns, judge, type Row } from '../mail/queries.ts';

/** How many messages are looked up at once; their mail is read one at a time. */
const AT_ONCE = 500;

/** Said wherever an export is made: what it does not hold. */
export const NOT_CARRIED =
  'Not in the export: what you said of people (blocked, known, notifications), your settings, ' +
  'addresses, signatures and passkeys.';

export type Export = { db: Db; blobs: BlobStore; log: Log };

type Kept = Row & {
  blob: string;
  /** When it was received, to the last digit the database holds. */
  at: string;
  direction: 'in' | 'out';
  leaving: string | null;
  systems: string[];
  names: string[];
};

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The line an mbox file starts a message with: who sent it, and when it was received. */
function separator(sender: string | null, at: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const day = `${DAYS[at.getUTCDay()]} ${MONTHS[at.getUTCMonth()]}`;
  const time = `${two(at.getUTCHours())}:${two(at.getUTCMinutes())}:${two(at.getUTCSeconds())}`;
  const date = `${day} ${String(at.getUTCDate()).padStart(2)} ${time} +0000 ${at.getUTCFullYear()}`;
  return `From ${sender?.replace(/[\s\p{Cc}]+/gu, '') || 'unknown'} ${date}\n`;
}

const FROM = Buffer.from('From ');
const QUOTE = 62; // >

/**
 * The mail as an mbox holds it: a line that reads as the start of a message gets one `>`
 * more, and a blank line ends it. Else not a byte is changed.
 */
function quoted(raw: Uint8Array): Buffer[] {
  const bytes = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  const parts: Buffer[] = [];
  let kept = 0;
  for (let at = bytes.indexOf(FROM); at >= 0; at = bytes.indexOf(FROM, at + 1)) {
    let start = at;
    while (start > 0 && bytes[start - 1] === QUOTE) start--;
    if (start > 0 && bytes[start - 1] !== 10) continue;
    parts.push(bytes.subarray(kept, start), Buffer.from('>'));
    kept = start;
  }
  parts.push(bytes.subarray(kept));
  parts.push(Buffer.from(bytes.at(-1) === 10 ? '\n' : '\n\n'));
  return parts;
}

/** A label as the path of a file: a part for each part of it, none leading anywhere else. */
function path(label: string, sent: boolean): string {
  const parts = label.split('/').map((part) => {
    const name = part.replace(/[\\\p{Cc}]/gu, '_').replace(/^\./, '_');
    return name.slice(0, 80).toWellFormed() || '_';
  });
  // The export's own two files stand where a label's first part would make a folder.
  if (parts.length > 1 && /^(unfinished|jodmai-(state|drafts)\.jsonl)$/i.test(parts[0] as string)) {
    parts[0] = `${parts[0]}_`;
  }
  // A label that reads as one of the app's own folders would be taken for it; so would one
  // that ends as a Sent folder does, on mail that is not his.
  const whole = parts.join('/');
  const own = folderLabel(whole);
  const taken = !own || 'system' in own || (!sent && isSentFolder(whole));
  return join(...parts) + (taken ? ' (label)' : '');
}

/** Where a message is, as the files are named. */
function folders({ direction, systems, names }: Kept): string[] {
  const found = new Set(names.map((name) => path(name, direction === 'out')));
  const away = systems.includes('junk') ? 'Spam' : systems.includes('trash') ? 'Bin' : null;
  if (away) found.add(away);
  else if (systems.includes('inbox')) found.add('Inbox');
  if (direction === 'out') found.add('Sent');
  if (found.size === 0) found.add('Archive');
  return [...found];
}

/** The next messages in the order they came; one still waiting to go is not mail he has sent. */
async function messages(db: Db, ownerId: string, after: Kept | undefined): Promise<Kept[]> {
  const { rows } = await sql<Kept>`
    select ${columns}, m.blob, m.received_at::text as at, m.direction, m.leaving,
      (select coalesce(array_agg(l.system), '{}') from message_labels ml
        join labels l on l.id = ml.label_id
        where ml.message_id = m.id and l.system is not null) as systems,
      (select coalesce(array_agg(l.name order by l.name), '{}') from message_labels ml
        join labels l on l.id = ml.label_id
        where ml.message_id = m.id and l.system is null and l.name is not null) as names
    from messages m
    where m.owner_id = ${ownerId}
      and ${after ? sql`(m.received_at, m.id) > (${after.at}::timestamptz, ${after.id}::uuid)` : sql`true`}
      and not exists (select 1 from outbox o
        where o.message_id = m.id and (o.state in ('queued', 'sending')
          or (o.state = 'failed' and o.replaced_by is null)))
    order by m.received_at, m.id
    limit ${AT_ONCE}
  `.execute(db);
  return rows;
}

const stateOf = (row: Kept, suspicious: boolean): MailState => ({
  sha256: row.blob,
  received: row.received_at.toISOString(),
  out: row.direction === 'out',
  inbox: row.systems.includes('inbox'),
  spam: row.systems.includes('junk'),
  bin: row.systems.includes('trash'),
  labels: row.names,
  starred: row.starred,
  seen: row.seen,
  suspicious,
  imported: row.imported,
  verified: row.verified,
  spf: row.spf,
  dkim: row.dkim,
  dmarc: row.dmarc,
  spfDomain: row.spf_domain,
  dkimDomains: row.dkim_domains,
  leaving: row.leaving,
});

export async function exportMail(
  { db, blobs, log }: Export,
  ownerId: string,
  directory: string,
): Promise<number> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if ((await readdir(directory)).length > 0) {
    log.error(`${directory} is not empty. Name a directory that is, or one that does not exist.`);
    return 1;
  }
  // Stays until everything is written, however the export is stopped.
  await writeFile(
    join(directory, UNFINISHED),
    'This export did not finish: delete these files and export again.\n',
    { mode: 0o600 },
  );
  const files = new Map<string, FileHandle>();
  /** The names in use as a disk that takes no account of capitals sees them. */
  const taken = new Set<string>();
  const into = async (folder: string) => {
    let file = files.get(folder);
    if (!file) {
      let free = folder;
      // `Work` and `work` would be one file there, the one written over the other.
      for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${folder} (${n})`;
      taken.add(free.toLowerCase());
      const name = join(directory, `${free}.mbox`);
      await mkdir(dirname(name), { recursive: true, mode: 0o700 });
      file = await open(name, 'a', 0o600);
      files.set(folder, file);
    }
    return file;
  };
  let written = 0;
  let lost = 0;
  // Who he knows says which mails are shown as tricks.
  const owner = await acquaintances(db, ownerId);
  const states = await open(join(directory, STATE_FILE), 'wx', 0o600);
  try {
    await states.writeFile(`${STATE_HEADER}\n`);
    let after: Kept | undefined;
    for (;;) {
      const rows = await messages(db, ownerId, after);
      for (const row of rows) {
        after = row;
        let raw: Uint8Array;
        try {
          raw = await blobs.get(row.blob);
        } catch (error) {
          lost++;
          log.error(`message ${row.id} could not be read: ${(error as Error).message}`);
          continue;
        }
        const whole = Buffer.concat([
          Buffer.from(separator(row.from_addr, row.received_at)),
          ...quoted(raw),
        ]);
        for (const folder of folders(row)) await (await into(folder)).writeFile(whole);
        await states.writeFile(stateLine(stateOf(row, judge(row, owner).marks.suspicious)));
        written++;
      }
      if (rows.length < AT_ONCE) break;
    }
  } finally {
    for (const file of [states, ...files.values()]) await file.close();
  }
  const drafts = await writeDrafts({ db, blobs, log }, ownerId, directory);
  await rm(join(directory, UNFINISHED));
  log.info(`${written} messages written to ${files.size} files in ${directory}`);
  if (drafts.written > 0) {
    log.info(
      `${drafts.written} drafts, what was waiting to be sent or was refused among them, are in ` +
        `${DRAFTS_FILE}, which only Jodmai reads`,
    );
  }
  log.info(NOT_CARRIED);
  if (lost > 0) log.error(`${lost} could not be read and are not in the files`);
  if (drafts.lost > 0) log.error(`${drafts.lost} drafts could not be read and are not in it`);
  return lost + drafts.lost > 0 ? 1 : 0;
}
