/** What the server answers when the page reads mail. */
import type { Verdict } from './types.ts';

/** Pictures a reader sees in place; anything else is a file whatever refers to it. */
export const PICTURE_TYPES = /^image\/(png|jpeg|gif|webp|avif)$/;

/**
 * Which part an `<img src="cid:…">` shows: one for each reference, chosen the same way where
 * files are counted and where the page shows the picture.
 */
export function pictureLookup<T extends { contentId: string | null; contentType: string }>(
  parts: readonly T[],
): (source: string) => T | undefined {
  const byId = new Map<string, T>();
  for (const part of parts) {
    const { contentId: id, contentType: type } = part;
    if (id !== null && PICTURE_TYPES.test(type) && !byId.has(id)) byId.set(id, part);
  }
  return (source) => {
    const written = /^\s*cid:/i.test(source) ? source.trim().slice(4) : '';
    const found = byId.get(written);
    if (found || !written.includes('%')) return found;
    try {
      return byId.get(decodeURIComponent(written));
    } catch {
      // Not percent encoding after all: the reference stays as written.
      return undefined;
    }
  };
}

export const FOLDERS = ['inbox', 'starred', 'sent', 'archive', 'updates', 'junk', 'trash'] as const;
export type Folder = (typeof FOLDERS)[number];

/** What the owner can do to mail. */
export const ACTIONS = [
  'read',
  'unread',
  'star',
  'unstar',
  'archive',
  'inbox',
  'trash',
  'restore',
  'junk',
  // Takes the junk mark off and no more: the way back from `junk`, which moves nothing.
  'unjunk',
  'notJunk',
  'label',
  'unlabel',
  'purge',
] as const;
export type Action = (typeof ACTIONS)[number];
/** A conversation is named with the folder it is seen in: only what is on screen there is meant. */
export type Target =
  { messageIds: string[] } | { threadId: string; folder: Folder } | { lane: 'updates' };
export type ActionRequest = {
  target: Target;
  action: Action;
  /** For `label` and `unlabel`. */
  labelId?: string;
  /** The last change the page has seen: nothing that came after it is touched. */
  upTo: number;
};
export type Done = { changed: string[]; seq: number };
export type Label = { id: string; name: string; color: string | null };

export type Person = {
  /** Never a name that passes its bearer off as somebody else: then it is null. */
  name: string | null;
  address: string | null;
  /** The owner knows this address, so the name may stand alone; else both are shown. */
  known?: true;
  /** A name that passes itself off: for the warning only, never shown as the sender. */
  claimed?: string;
  /** It wrote under the name of this person, whom the owner knows at another address. */
  notTheirs?: string;
};

/** What a reader is told about a message besides what is in it. */
export type Marks = {
  /** From an address of the owner's, and it passed the sender check. */
  you: boolean;
  /** It failed the sender check: who it is from could not be verified. */
  unverified: boolean;
  /** Its sender looks made to be taken for somebody else. */
  suspicious: boolean;
  /** The domain has letters that pass for others. */
  unusualAddress: boolean;
  /** Its sender takes no part in the conversation it is in. */
  newInThread: boolean;
  /** It could not be taken in completely; the original is there. */
  attention: boolean;
};

export type Listed = {
  id: string;
  subject: string;
  /** Who wrote, latest first. */
  people: (Person & { you: boolean })[];
  preview: string;
  at: string;
  unread: boolean;
  starred: boolean;
  count: number;
  attachments: number;
  marks: Marks;
};

export type Summary = {
  id: string;
  from: Person;
  to: Person[];
  cc: Person[];
  /** Recipients there are besides those listed. */
  unlisted: number;
  at: string;
  preview: string;
  seen: boolean;
  starred: boolean;
  attachments: number;
  marks: Marks;
};

export type ThreadView = {
  id: string;
  subject: string;
  /** A page of the conversation, oldest first; the first page holds the newest. */
  messages: Summary[];
  /** Where the page before these starts, if there is one. */
  earlier: string | null;
  /** The last change when this was read: what an action on it may touch goes no further. */
  seq: number;
  /** The owner's labels that any of these messages carries. */
  labels: string[];
  starred: boolean;
};

export type Attachment = {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  contentId: string | null;
  /** The body shows it as a picture: listed apart, and not counted in a list row. */
  inBody: boolean;
};

export type NotifyChoice = 'always' | 'never';
/** A sender he has made a choice about. */
export type Chosen = { id: string; name: string; address: string; notify: NotifyChoice };
/** What this device is told of a mail. */
export type PushSettings = { preview: 'full' | 'minimal'; showCodes: boolean };

export type MessageView = Omit<Summary, 'attachments'> & {
  threadId: string;
  subject: string;
  bcc: Person[];
  replyTo: Person[];
  sentAt: string | null;
  /** What its Date header said, when that cannot be so. */
  sentText: string | null;
  text: string;
  /** Where the quoted original and the signature begin in `text`. */
  quoteStart: number | null;
  signatureStart: number | null;
  /**
   * As the sender wrote it, the page cleans it before showing it; of a mail that may be a
   * trick, with every target already taken out.
   */
  html: string | null;
  /** Where the links of such a mail went. */
  linksOff: { links: { text: string; target: string }[]; more: number } | null;
  /** It carries more pictures than are shown here; the original can be downloaded. */
  picturesTooLarge: boolean;
  /** Whom a choice about notifications is for; null for his own mail. */
  sender: { personId: string; notify: NotifyChoice | null } | null;
  /** Has HTML that is too much to lay out; the original can be downloaded. */
  tooComplex: boolean;
  attachments: Attachment[];
  auth: { spf: Verdict; dkim: Verdict; dmarc: Verdict; verified: boolean };
};

export type Settings = { layout: 'desk' | 'talk'; theme: 'system' | 'light' | 'dark' };
