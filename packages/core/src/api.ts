/** What the server answers when the page reads mail. */
import type { Verdict } from './types.ts';

/** Pictures a reader sees in place; anything else is a file whatever refers to it. */
export const PICTURE_TYPES = /^image\/(png|jpeg|gif|webp|avif)$/;

export const FOLDERS = ['inbox', 'starred', 'sent', 'archive', 'updates', 'junk', 'trash'] as const;
export type Folder = (typeof FOLDERS)[number];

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
};

export type Attachment = {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  contentId: string | null;
  inline: boolean;
};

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
  /** Has HTML that is too much to lay out; the original can be downloaded. */
  tooComplex: boolean;
  attachments: Attachment[];
  auth: { spf: Verdict; dkim: Verdict; dmarc: Verdict; verified: boolean };
};

export type Settings = { layout: 'desk' | 'talk'; theme: 'system' | 'light' | 'dark' };
