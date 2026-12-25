/**
 * What a device is told of a mail, as far as its own settings let it: what is hidden is not
 * sent to it at all.
 */
import type { Person } from '@jodmai/core/api';
import { findCodes } from '@jodmai/core/time-critical';

export type About = { from: Person; you: boolean; subject: string; text: string };
export type Decided = { mark: 'new' | 'unverified' | null; signIn: boolean };
export type Prefs = { preview: 'full' | 'minimal'; showCodes: boolean };
export type Alert = { title: string; body?: string };

const MARKS = { new: 'new sender', unverified: 'unverified sender' } as const;

/** A push service takes 4096 bytes in all, and a lock screen shows less than this. */
const MOST_SENDER = 100;
const MOST_SUBJECT = 200;

/** Cut at a whole character. */
function clip(text: string, most: number): string {
  if (text.length <= most) return text;
  const cut = text.slice(0, most - 1);
  return `${cut.isWellFormed() ? cut : cut.slice(0, -1)}…`;
}

/** A name stands alone only for an address he knows; else the address stands with it. */
function senderOf({ from, you }: About): string {
  if (you) return 'You';
  if (from.name && from.known) return from.name;
  if (from.name) return `${from.name} <${from.address}>`;
  return from.address ?? 'an unknown sender';
}

const PROBLEMS = {
  failed: 'A mail was not sent',
  unknown: 'A mail may not have been sent',
  bounced: 'A mail did not reach everyone',
} as const;

/** A mail of his that did not go, may not have, or did not reach everyone. */
export function problemPayload(
  subject: string,
  what: keyof typeof PROBLEMS,
  { preview }: Prefs,
): Alert {
  const title = PROBLEMS[what];
  return preview === 'minimal' ? { title } : { title, body: clip(subject, MOST_SUBJECT) };
}

export function pushPayload(
  mail: About,
  { mark, signIn }: Decided,
  { preview, showCodes }: Prefs,
): Alert {
  if (preview === 'minimal') {
    return { title: mark === 'new' ? 'New mail from a new sender' : 'New mail' };
  }
  const codes = findCodes(mail.subject, mail.text);
  const sender = senderOf(mail);
  // A sender may have put the code in their name. Masked first: a cut could leave half of it.
  const who = clip(
    showCodes ? sender : codes.reduce((name, code) => name.replaceAll(code, '•••'), sender),
    MOST_SENDER,
  );
  const titled = (title: string) => (mark ? `${title} (${MARKS[mark]})` : title);
  const body = clip(mail.subject, MOST_SUBJECT);
  if (signIn) {
    if (!showCodes) return { title: titled(`Sign-in code from ${who}`) };
    // Which of several it is cannot be told; one written in two ways is one.
    const one = new Set(codes.map((code) => code.replace(/[ \u00a0\u202f-]/g, ''))).size === 1;
    return { title: titled(`Sign-in code from ${who}${one ? `: ${codes[0]}` : ''}`), body };
  }
  if (!showCodes && codes.some((code) => mail.subject.includes(code))) {
    return { title: titled(`New mail from ${who}`) };
  }
  return { title: titled(who), body };
}
