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

/** A name stands alone only for an address he knows; else the address stands with it. */
function senderOf({ from, you }: About): string {
  if (you) return 'You';
  if (from.name && from.known) return from.name;
  if (from.name) return `${from.name} <${from.address}>`;
  return from.address ?? 'an unknown sender';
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
  // A sender may have put the code in their name.
  const who = showCodes
    ? sender
    : codes.reduce((name, code) => name.replaceAll(code, '•••'), sender);
  const titled = (title: string) => (mark ? `${title} (${MARKS[mark]})` : title);
  if (signIn) {
    if (!showCodes) return { title: titled(`Sign-in code from ${who}`) };
    // Which of several it is cannot be told.
    const code = codes.length === 1 ? `: ${codes[0]}` : '';
    return { title: titled(`Sign-in code from ${who}${code}`), body: mail.subject };
  }
  if (!showCodes && codes.some((code) => mail.subject.includes(code))) {
    return { title: titled(`New mail from ${who}`) };
  }
  return { title: titled(who), body: mail.subject };
}
