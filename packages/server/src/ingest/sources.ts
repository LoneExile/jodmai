/** The mail under a path: `.eml` files and mbox files, folder by folder. */
import { createReadStream } from 'node:fs';
import { lstat, open, readdir, readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { splitMbox } from '@jodmai/core/mbox';
import type { SystemLabel } from '../db/schema.ts';

export type MailSource = { raw: Uint8Array; folder: string; sent: boolean; receivedAt: Date };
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

/**
 * When whoever held the mail before received it: its top `Received` header, else the date
 * of its mbox line. A `Date` header is the sender's to write and is not asked.
 */
function receivedTime(raw: Uint8Array, mboxLine: string): number {
  const head = new TextDecoder('latin1').decode(raw.subarray(0, HEADERS)).split(/\r?\n/);
  const end = head.indexOf('');
  const lines = end < 0 ? head : head.slice(0, end);
  const first = lines.findIndex((line) => /^received:/i.test(line));
  if (first >= 0) {
    let header = lines[first] as string;
    for (let i = first + 1; /^[ \t]/.test(lines[i] ?? ''); i++) header += lines[i];
    const time = Date.parse(header.slice(header.lastIndexOf(';') + 1));
    if (!Number.isNaN(time)) return time;
  }
  // `From sender Tue Dec  1 09:00:00 2026`: what follows the sender.
  return Date.parse(mboxLine.slice(mboxLine.indexOf(' ', 'From '.length) + 1));
}

async function isMbox(file: string): Promise<boolean> {
  const handle = await open(file, 'r');
  try {
    const head = Buffer.alloc(5);
    await handle.read(head, 0, head.length, 0);
    return head.toString('latin1') === 'From ';
  } finally {
    await handle.close();
  }
}

/**
 * @param options.label the folder to put everything in, whatever it is found under
 * @param options.sent everything here was sent by the owner
 * @param skip is told of each file that is not mail; symbolic links are not followed
 */
export async function* mailUnder(
  path: string,
  options: { label?: string; sent?: boolean },
  skip: (file: string) => void,
): AsyncGenerator<MailSource> {
  const started = Date.now();
  /** For a mail that says nothing: just after the one before it, so file order holds. */
  let previous = started;

  async function* from(file: string, folder: string, mbox: boolean): AsyncGenerator<MailSource> {
    const name = options.label ?? folder;
    const sent = options.sent === true || SENT.has(basename(name).toLowerCase());
    const source = (raw: Uint8Array, mboxLine: string): MailSource => {
      const said = receivedTime(raw, mboxLine);
      previous = Number.isNaN(said) ? previous + 1 : Math.min(said, started);
      return { raw, folder: name, sent, receivedAt: new Date(previous) };
    };
    if (!mbox) {
      yield source(await readFile(file), '');
      return;
    }
    let line = '';
    const messages = splitMbox(createReadStream(file), (from) => {
      line = from;
    });
    for await (const raw of messages) yield source(raw, line);
  }

  async function* walk(directory: string, names: string[]): AsyncGenerator<MailSource> {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const file = join(directory, entry.name);
      if (entry.isDirectory()) {
        yield* walk(file, [...names, entry.name]);
      } else if (!(await lstat(file)).isFile()) {
        skip(file);
      } else if (await isMbox(file)) {
        // Some mail programs keep a folder as `Name.mbox/mbox`.
        const bundle = entry.name === 'mbox' && /\.mbox$/i.test(names.at(-1) ?? '');
        yield* from(file, folderOf(bundle ? names : [...names, entry.name]), true);
      } else if (/\.eml$/i.test(entry.name)) {
        yield* from(file, folderOf(names), false);
      } else {
        skip(file);
      }
    }
  }

  if ((await stat(path)).isDirectory()) {
    yield* walk(path, []);
  } else {
    const mbox = await isMbox(path);
    yield* from(path, mbox ? folderOf([basename(path)]) : '', mbox);
  }
}
