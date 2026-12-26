/**
 * What an export says of each mail, in a file beside its mbox files: where it lies, its labels,
 * star and read state, and what was made of its sender. It is never written into a mail, where
 * the sender could write it too. A mail is named by the hash of its bytes.
 */
import { createReadStream } from 'node:fs';
import type { Verdict } from '@jodmai/core/types';
import { hashOf } from '../blobs/index.ts';

export const STATE_FILE = 'jodmai-state.jsonl';
export const STATE_HEADER = '{"jodmai":"export","version":1}';

export type MailState = {
  sha256: string;
  received: string;
  /** The owner sent it. */
  out: boolean;
  inbox: boolean;
  spam: boolean;
  bin: boolean;
  labels: string[];
  starred: boolean;
  seen: boolean;
  /** It was shown as a mail that may be a trick. */
  suspicious: boolean;
  imported: boolean;
  verified: boolean;
  spf: Verdict;
  dkim: Verdict;
  dmarc: Verdict;
  spfDomain: string | null;
  dkimDomains: string[];
  /** The address this mail asked a list to be left at. */
  leaving: string | null;
};

/**
 * What a delivery from an export of this app brings with it: what was said of its mail, or
 * that this could not be read.
 */
export type Restored = MailState | { lost: true };

/** What was said, where it was read. */
export const kept = (restored: Restored | null | undefined): MailState | null =>
  restored && !('lost' in restored) ? restored : null;

const FLAGS = ['out', 'inbox', 'spam', 'bin', 'starred', 'seen'] as const;
const PROOF = ['suspicious', 'imported', 'verified'] as const;
const VERDICTS: readonly unknown[] = ['pass', 'fail', 'none', 'unknown'];

const texts = (value: unknown) =>
  Array.isArray(value) && value.every((one) => typeof one === 'string' && !one.includes('\0'));
const optionalText = (value: unknown) => value === null || typeof value === 'string';

/** The state a line says, or null when it cannot be relied on. */
function parse(line: string): MailState | null {
  let said: Record<string, unknown>;
  try {
    said = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  const sound =
    typeof said?.sha256 === 'string' &&
    typeof said.received === 'string' &&
    !Number.isNaN(Date.parse(said.received)) &&
    [...FLAGS, ...PROOF].every((key) => typeof said[key] === 'boolean') &&
    [said.spf, said.dkim, said.dmarc].every((verdict) => VERDICTS.includes(verdict)) &&
    texts(said.labels) &&
    texts(said.dkimDomains) &&
    optionalText(said.spfDomain) &&
    optionalText(said.leaving);
  return sound ? (said as MailState) : null;
}

export function stateLine(state: MailState): string {
  // JSON leaves these two as they are, and some programs end a line at them.
  return `${JSON.stringify(state).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')}\n`;
}

export async function* lines(file: string): AsyncGenerator<string> {
  // The pieces of a line not yet ended, joined once: a draft's line may hold megabytes.
  let pieces: string[] = [];
  for await (const chunk of createReadStream(file, { encoding: 'utf8' })) {
    const parts = (chunk as string).split('\n');
    const last = parts.pop() as string;
    if (parts.length > 0) {
      parts[0] = pieces.join('') + parts[0];
      pieces = [];
      yield* parts;
    }
    pieces.push(last);
  }
  const rest = pieces.join('');
  if (rest) yield rest;
}

export type ExportState = {
  /**
   * The state of the mail that lies in a file as these bytes, and the bytes it was exported
   * from: an mbox ends every mail with a line break, also one that had none.
   */
  of(raw: Uint8Array): { state: MailState; raw: Uint8Array } | null;
  /** Lines of the file that cannot be read: all of it, when its first line is not ours. */
  damaged: number;
  /** How many of the mails it names were never asked for. */
  unseen(): number;
};

export async function readState(file: string): Promise<ExportState> {
  // The lines themselves: a large mailbox has many, and each is read again only when used.
  const states = new Map<string, string>();
  const asked = new Set<string>();
  let damaged = 0;
  let ours: boolean | undefined;
  for await (const line of lines(file)) {
    if (ours === undefined) {
      ours = line === STATE_HEADER;
      if (ours) continue;
    }
    const state = ours ? parse(line) : null;
    if (state) states.set(state.sha256, line);
    else damaged++;
  }
  const found = (raw: Uint8Array) => {
    const hash = hashOf(raw);
    const line = states.get(hash);
    if (line === undefined) return null;
    asked.add(hash);
    return { state: parse(line) as MailState, raw };
  };
  return {
    of: (raw) => found(raw) ?? (raw.at(-1) === 10 ? found(raw.subarray(0, -1)) : null),
    damaged,
    unseen: () => states.size - asked.size,
  };
}
