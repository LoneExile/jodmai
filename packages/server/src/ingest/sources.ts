/**
 * The mail under a path: `.eml` files and mbox files. Sent folders come first, so that the
 * owner's own mail is known to be his; Bin and Spam last, so that a copy elsewhere wins.
 */
import { createReadStream } from 'node:fs';
import { lstat, open, readdir, readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { splitMbox } from '@jodmai/core/mbox';
import type { SystemLabel } from '../db/schema.ts';
import { DRAFTS_FILE } from './kept-drafts.ts';
import { STATE_FILE } from './state.ts';

export type MailSource = {
  raw: Uint8Array;
  folder: string;
  sent: boolean;
  receivedAt: Date;
};
export type Found =
  | ({ kind: 'mail'; file: string } & MailSource)
  /** A place in an mbox where another message may start inside the one before. */
  | { kind: 'doubt'; file: string; message: number; line: number }
  /** A file no mail was taken from, or not all of it. */
  | { kind: 'problem'; file: string; reason: string };
export type Folder = { system: SystemLabel } | { name: string };

const MAX_FOLDER = 200;
const SYSTEM = new Map<string, SystemLabel>([
  ['inbox', 'inbox'],
  ['junk', 'junk'],
  ['spam', 'junk'],
  ['trash', 'trash'],
  ['bin', 'trash'],
  ['deleted', 'trash'],
  ['deleted items', 'trash'],
  ['deleted messages', 'trash'],
]);
const SENT = new Set(['sent', 'sent items', 'sent mail', 'sent messages', 'ส่งแล้ว']);
/** Folders the app has as views of its own, which need no label. */
const VIEWS = new Set([...SENT, '', 'archive', 'all mail']);

/** Lies in one until it is whole. */
export const UNFINISHED = 'UNFINISHED';

/** Whether mail in a folder of this name is taken for mail the owner sent. */
export const isSentFolder = (name: string) => SENT.has(basename(name).toLowerCase());

/** The label a folder's mail gets, if any. */
export function folderLabel(folder: string): Folder | null {
  const key = folder.toLowerCase();
  if (VIEWS.has(key)) return null;
  const system = SYSTEM.get(key);
  return system ? { system } : { name: folder.slice(0, MAX_FOLDER).toWellFormed() };
}

/** Mail programs suffix the directories and files that stand for folders. */
const folderOf = (names: string[]) =>
  names
    .map((name) => name.replace(/\.(sbd|mbox|mbx)$/i, ''))
    .join('/')
    .replaceAll('\0', '')
    .slice(0, MAX_FOLDER)
    .toWellFormed();

/** As much of a message as its top `Received` header is looked for in. */
const HEADERS = 64 * 1024;
/** As much of a file as says whether it is an mbox. */
const OPENING = 4096;
const DAY = 86_400_000;
const HEADER = /^[!-9;-~]{1,100}:/;

/**
 * When whoever held the mail before received it: its top `Received` header, else the date
 * of its mbox line. A `Date` header is the sender's to write and is not asked. NaN when
 * neither says a time a mail can have been received at.
 */
function receivedTime(raw: Uint8Array, mboxLine: string, now: number): number {
  const head = new TextDecoder('latin1').decode(raw.subarray(0, HEADERS)).split(/\r?\n/);
  const end = head.indexOf('');
  const lines = end < 0 ? head : head.slice(0, end);
  const first = lines.findIndex((line) => /^received:/i.test(line));
  const possible = (time: number) => (time >= 0 && time <= now + DAY ? Math.min(time, now) : NaN);
  if (first >= 0) {
    let header = lines[first] as string;
    for (let i = first + 1; /^[ \t]/.test(lines[i] ?? ''); i++) header += lines[i];
    const time = possible(Date.parse(header.slice(header.lastIndexOf(';') + 1)));
    if (!Number.isNaN(time)) return time;
  }
  // `From sender Tue Dec  1 09:00:00 2026`: what follows the sender.
  return possible(Date.parse(mboxLine.slice(mboxLine.indexOf(' ', 'From '.length) + 1)));
}

/** Where a file's text begins: after a byte order mark and blank lines. */
function opening(bytes: Uint8Array): number {
  let at = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (bytes[at] === 10 || bytes[at] === 13) at++;
  return at;
}

const lineFrom = (bytes: Uint8Array, at: number) => {
  const end = bytes.indexOf(10, at);
  return new TextDecoder('latin1').decode(bytes.subarray(at, end < 0 ? at + 998 : end + 1));
};

/** One message in a file of its own, without an mbox line saved along with it. */
function single(bytes: Uint8Array): { raw: Uint8Array; mboxLine: string } | null {
  let at = opening(bytes);
  let mboxLine = '';
  const first = lineFrom(bytes, at);
  if (first.startsWith('From ')) {
    mboxLine = first.trimEnd();
    at += first.length;
  }
  return HEADER.test(lineFrom(bytes, at)) ? { raw: bytes.subarray(at), mboxLine } : null;
}

async function head(file: string): Promise<Uint8Array> {
  const handle = await open(file, 'r');
  try {
    const bytes = Buffer.alloc(OPENING);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    return bytes.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

const startsAsMbox = (bytes: Uint8Array) => lineFrom(bytes, opening(bytes)).startsWith('From ');

const reasonOf = (error: unknown) =>
  `could not be read (${(error as NodeJS.ErrnoException).code ?? (error as Error).message})`;

export type MailFile = {
  path: string;
  folder: string;
  mbox: boolean;
  /** When it is read: Sent folders before the others, Bin and Spam after them. */
  rank: number;
  sent: boolean;
};

/**
 * The files under a path that hold mail, in the order they are read, and those that do not.
 *
 * @param options.label the folder to put everything in, whatever it is found under
 * @param options.sent everything here was sent by the owner
 */
export async function listMail(
  path: string,
  options: { label?: string; sent?: boolean },
): Promise<{ files: MailFile[]; problems: Found[]; stateFile: string | null }> {
  const files: MailFile[] = [];
  const problems: Found[] = [];
  const problem = (file: string, reason: string) => {
    problems.push({ kind: 'problem', file, reason });
  };

  const has = (name: string) =>
    stat(join(path, name)).then(
      () => true,
      () => false,
    );
  if (await has(UNFINISHED)) {
    problem(
      path,
      `an export that did not finish. Export again, or delete ${UNFINISHED} to take what is here`,
    );
    return { files, problems, stateFile: null };
  }
  // An export of this app says of each mail where it lies; with a place named for it all,
  // it is read as any other mail. Where what it says is lost, a mail in Spam or Bin is in
  // its labels' files too and lies in Spam or Bin; in another program's, a copy elsewhere wins.
  const own = !options.label && !options.sent && (await has(STATE_FILE));

  const note = (file: string, folder: string, mbox: boolean) => {
    const name = options.label ?? folder;
    const sent = options.sent === true || isSentFolder(name);
    const label = folderLabel(name);
    const away =
      label !== null && 'system' in label && (label.system === 'junk' || label.system === 'trash');
    const rank = away ? (own ? -1 : 2) : sent ? 0 : 1;
    files.push({ path: file, folder: name, mbox, sent, rank });
  };

  /** A file in a folder: mbox by how it starts, else one message if it says so by name. */
  async function look(file: string, name: string, names: string[]): Promise<void> {
    if (/\.eml$/i.test(name)) return note(file, folderOf(names), false);
    if (!startsAsMbox(await head(file))) return problem(file, 'no mail found in it');
    // Some mail programs keep a folder as `Name.mbox/mbox`.
    const bundle = name === 'mbox' && /\.mbox$/i.test(names.at(-1) ?? '');
    note(file, folderOf(bundle ? names : [...names, name]), true);
  }

  const isExport = async (directory: string) => {
    for (const name of [STATE_FILE, UNFINISHED]) {
      if ((await stat(join(directory, name)).catch(() => null))?.isFile()) return true;
    }
    return false;
  };

  async function walk(directory: string, names: string[]): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const entry of entries) {
      // The files of an export that are about its mail are no mail.
      const about = entry.name === STATE_FILE || entry.name === DRAFTS_FILE;
      if (entry.name.startsWith('.') || (about && names.length === 0)) continue;
      const file = join(directory, entry.name);
      try {
        if (entry.isDirectory()) {
          // Read as any folder it would lose what its state file says: Spam, tricks, unread.
          if (!options.label && !options.sent && (await isExport(file))) {
            problem(file, 'an export of this app: import that folder by itself');
          } else await walk(file, [...names, entry.name]);
        } else if (!(await lstat(file)).isFile())
          problem(file, 'not a file; links are not followed');
        else await look(file, entry.name, names);
      } catch (error) {
        problem(file, reasonOf(error));
      }
    }
  }

  try {
    if ((await stat(path)).isDirectory()) {
      await walk(path, []);
    } else if (/\.eml$/i.test(path)) {
      note(path, '', false);
    } else {
      const bytes = await head(path);
      if (startsAsMbox(bytes)) note(path, folderOf([basename(path)]), true);
      else if (single(bytes)) note(path, '', false);
      else problem(path, 'no mail found in it');
    }
  } catch (error) {
    problem(path, reasonOf(error));
  }
  files.sort((a, b) => a.rank - b.rank || (a.path < b.path ? -1 : 1));
  return { files, problems, stateFile: own ? join(path, STATE_FILE) : null };
}

/**
 * The messages in these files, one at a time.
 *
 * @param started when the import began: a mail that says no time is given one just after
 * the one before it, so that file order holds, and the same files give the same times
 */
export async function* readMail(files: MailFile[], started: number): AsyncGenerator<Found> {
  let previous = started;
  for (const file of files) {
    const mail = (raw: Uint8Array, mboxLine: string): Found => {
      const said = receivedTime(raw, mboxLine, started);
      previous = Number.isNaN(said) ? previous + 1 : said;
      const receivedAt = new Date(previous);
      return {
        kind: 'mail',
        file: file.path,
        raw,
        folder: file.folder,
        sent: file.sent,
        receivedAt,
      };
    };
    let found = 0;
    try {
      if (!file.mbox) {
        const one = single(await readFile(file.path));
        if (one) {
          found++;
          yield mail(one.raw, one.mboxLine);
        }
      } else {
        let line = '';
        const doubts: Found[] = [];
        const messages = splitMbox(createReadStream(file.path), {
          from: (from) => {
            line = from;
          },
          doubt: (at) => doubts.push({ kind: 'doubt', file: file.path, ...at }),
        });
        for await (const raw of messages) {
          found++;
          yield mail(raw, line);
          yield* doubts.splice(0);
        }
        yield* doubts;
      }
      if (found === 0) yield { kind: 'problem', file: file.path, reason: 'no mail found in it' };
    } catch (error) {
      yield { kind: 'problem', file: file.path, reason: reasonOf(error) };
    }
  }
}

export async function* mailUnder(
  path: string,
  options: { label?: string; sent?: boolean },
): AsyncGenerator<Found> {
  const started = Date.now();
  const { files, problems } = await listMail(path, options);
  yield* problems;
  yield* readMail(files, started);
}
