/**
 * `jodmai export <directory>`: all of the owner's mail as mbox files (mboxrd), one for each
 * folder and label, named so that an import puts it back where it was. Nothing is changed by it.
 */
import { type FileHandle, mkdir, open, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { sql } from 'kysely';
import type { BlobStore } from '../blobs/index.ts';
import type { Db } from '../db/client.ts';
import { folderLabel, isSentFolder } from '../ingest/sources.ts';
import type { Log } from '../log.ts';

/** How many messages are looked up at once; their mail is read one at a time. */
const AT_ONCE = 500;

export type Export = { db: Db; blobs: BlobStore; log: Log };

type Row = {
  id: string;
  blob: string;
  received_at: Date;
  direction: 'in' | 'out';
  from_addr: string | null;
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
  // A label that reads as one of the app's own folders would be taken for it; so would one
  // that ends as a Sent folder does, on mail that is not his.
  const whole = parts.join('/');
  const own = folderLabel(whole);
  const taken = !own || 'system' in own || (!sent && isSentFolder(whole));
  return join(...parts) + (taken ? ' (label)' : '');
}

/** Where a message is, as the files are named. */
function folders({ direction, systems, names }: Row): string[] {
  const found = new Set(names.map((name) => path(name, direction === 'out')));
  const away = systems.includes('junk') ? 'Spam' : systems.includes('trash') ? 'Bin' : null;
  if (away) found.add(away);
  else if (systems.includes('inbox')) found.add('Inbox');
  if (direction === 'out') found.add('Sent');
  if (found.size === 0) found.add('Archive');
  return [...found];
}

/** The next messages after `after`; one still waiting to go is not mail he has sent. */
async function messages(db: Db, ownerId: string, after: string): Promise<Row[]> {
  const { rows } = await sql<Row>`
    select m.id, m.blob, m.received_at, m.direction, m.from_addr,
      coalesce(array_agg(l.system) filter (where l.system is not null), '{}') as systems,
      coalesce(array_agg(l.name) filter (where l.system is null and l.name is not null), '{}')
        as names
    from messages m
    left join message_labels ml on ml.message_id = m.id
    left join labels l on l.id = ml.label_id
    where m.owner_id = ${ownerId} and m.id > ${after}
      and not exists (select 1 from outbox o
        where o.message_id = m.id and o.state in ('queued', 'sending'))
    group by m.id
    order by m.id
    limit ${AT_ONCE}
  `.execute(db);
  return rows;
}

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
  const files = new Map<string, FileHandle>();
  const into = async (folder: string) => {
    let file = files.get(folder);
    if (!file) {
      const name = join(directory, `${folder}.mbox`);
      await mkdir(dirname(name), { recursive: true, mode: 0o700 });
      file = await open(name, 'a', 0o600);
      files.set(folder, file);
    }
    return file;
  };
  let written = 0;
  let lost = 0;
  try {
    let after = '00000000-0000-0000-0000-000000000000';
    for (;;) {
      const rows = await messages(db, ownerId, after);
      for (const row of rows) {
        after = row.id;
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
        written++;
      }
      if (rows.length < AT_ONCE) break;
    }
  } finally {
    for (const file of files.values()) await file.close();
  }
  log.info(`${written} messages written to ${files.size} files in ${directory}`);
  if (lost > 0) log.error(`${lost} could not be read and are not in the files`);
  return lost > 0 ? 1 : 0;
}
