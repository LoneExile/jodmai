/** What the server answers when the page reads mail. */
import type { ChatKind, Lane } from './chat.ts';
import type { OutboxState } from './outbox-state.ts';
import type { ReplyMode } from './reply.ts';
import type { Addr, Verdict } from './types.ts';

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
  | { messageIds: string[] }
  | { threadId: string; folder: Folder }
  | { chatId: string }
  | { lane: 'updates' };
export type ActionRequest = {
  target: Target;
  action: Action;
  /** For `label` and `unlabel`. */
  labelId?: string;
  /** The last change the page has seen: nothing that came after it is touched. */
  upTo: number;
  /** It takes back what the action before did, lesson and all. */
  undo?: true;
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
  /** Its domain is made to be taken for this one, which he knows. */
  looksLike?: string;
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
  /** Listed among Spam because he blocked who sent it. */
  blocked?: true;
};

/** Where a mail a search found lies, when not among the ordinary ones. */
export type Aside = 'spam' | 'bin' | null;

/** The newest mail of a conversation that answers a search; `id` is its thread's. */
export type Found = Listed & {
  messageId: string;
  /** The conversation of Talk it is in, and that conversation's tab. */
  chatId: string | null;
  lane: Lane | null;
  place: Aside;
};

/** A file whose name answers a search. */
export type FoundFile = {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  threadId: string;
  chatId: string | null;
  from: Person;
  at: string;
  place: Aside;
  /** It lies in Spam because he blocked who sent it. */
  blocked?: true;
};

/** Somebody whose name or address answers a search, and the conversation of Talk with them. */
export type FoundPerson = { personId: string; person: Person; chatId: string; lane: Lane };

export type SearchPage = {
  items: Found[];
  /** These two and `away` come with the first page only. */
  files: FoundFile[];
  people: FoundPerson[];
  /** How many mails in Spam and Bin match and were not looked at. */
  away: number;
  next: string | null;
};

/** Where the sending of a mail of his stands. */
export type SendState = {
  outboxId: string;
  /** The draft it was sent from; gone once it went. */
  draftId: string;
  state: Exclude<OutboxState, 'cancelled'>;
  /** Until then it can be undone. */
  sendAfter: string;
  /** Why it did not go, or waits; `code` names a refusal. */
  reason: string | null;
  code: string | null;
  recipients: { address: string; state: string }[];
};

export type DraftMode = 'new' | ReplyMode;

/** A draft that a new one takes the place of, at the version the change was made on. */
export type Replaced = { id: string; version: number };

export type DraftFile = {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  /** A picture the text shows where it stands. */
  inline: boolean;
};

/** A mail being written. Its version grows with every change. */
export type Draft = {
  id: string;
  version: number;
  mode: DraftMode;
  /** The conversation it answers in. */
  threadId: string | null;
  from: string;
  to: Addr[];
  cc: Addr[];
  bcc: Addr[];
  subject: string;
  text: string;
  html: string | null;
  /** What a forward sends along under his words; he reads it, and does not edit it. */
  quoted: string | null;
  files: DraftFile[];
  /** Set while a send of it stands: it cannot be changed then. */
  send: SendState | null;
  updatedAt: string;
};

/** A recipient, marked if the owner knows the address: only then may a name stand alone. */
export type Recipient = Addr & { known?: true };

/** A send that was queued: the seconds left to undo it, and which recipients he knows. */
export type QueuedSend = { outboxId: string; sendAfter: string; seconds: number; known: string[] };

export type DraftListed = Pick<Draft, 'id' | 'subject' | 'threadId' | 'updatedAt'> & {
  to: Recipient[];
  preview: string;
  state: SendState['state'] | null;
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
  /** For a mail sent from here: where its sending stands. */
  send?: SendState;
  /** The spam filter takes it for spam: why, in plain words. Gone once he says it is not. */
  spam?: string[];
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
/** Somebody whose mail goes to junk on the owner's word. */
export type Blocked = { id: string; name: string; addresses: string[] };
/** What this device is told of a mail. */
export type PushSettings = { preview: 'full' | 'minimal'; showCodes: boolean };

/** What leaving a list came to: asked of it, a mail to send it, or its page to open. */
export type Unsubscribed =
  { done: 'sent' } | { done: 'draft'; draftId: string } | { done: 'page'; url: string };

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
  /** Of a trick only by its looks, not by a failed check: whom he may say he knows. */
  acceptable: string | null;
  /** He does not know this address, and nothing came from it before. */
  firstContact: boolean;
  /** Where a reply goes when that is another domain than the sender's, and no list's. */
  repliesElsewhere: string | null;
  /** A list's mail that says how to leave the list, and is no trick. */
  unsubscribable: boolean;
  /** Its pictures from elsewhere may be shown unasked: his word on all, or on this sender. */
  picturesAllowed: boolean;
  /** Has HTML that is too much to lay out; the original can be downloaded. */
  tooComplex: boolean;
  attachments: Attachment[];
  auth: { spf: Verdict; dkim: Verdict; dmarc: Verdict; verified: boolean };
};

export type Settings = {
  layout: 'desk' | 'talk';
  theme: 'system' | 'light' | 'dark';
  /** The signature goes on replies too; else only on new and forwarded mail. */
  signOnReplies: boolean;
  /** Pictures from elsewhere wait to be asked for. */
  blockImages: boolean;
  /** What the spam filter does with a mail it takes for spam: nothing, say so, or file it. */
  spam: 'off' | 'mark' | 'file';
};

/** What the filter said of the mail of the last `days`, and what the owner made of it. */
export type SpamTally = {
  days: number;
  /** Arriving mails it looked at. */
  looked: number;
  marked: number;
  /** Marked ones he called spam too, or said are not. */
  agreed: number;
  disagreed: number;
  /** Marked ones he read and left where they were. */
  kept: number;
  /** Mail he called spam that it had not marked. */
  missed: number;
};
/** One of the owner's addresses, as Settings lists and changes it. */
export type OwnAddress = {
  address: string;
  kind: 'primary' | 'alias' | 'external';
  canSend: boolean;
  enabled: boolean;
  displayName: string;
  signature: string;
};

/** Somebody a conversation is with, and what was chosen about them. */
export type ChatMember = Person & {
  /** Null of an address that is only claimed. */
  personId: string | null;
  notify: NotifyChoice | null;
  blocked: boolean;
};

/** A conversation of Talk in its tab's list. */
export type ChatListed = {
  id: string;
  kind: ChatKind;
  lane: Lane;
  /** Whom it is with; a list has nobody in particular. */
  members: ChatMember[];
  /** The list's id, of a list. */
  list?: string;
  /** Of the latest mail in it, which may be long enough to read on a page of its own. */
  letter: boolean;
  subject: string;
  preview: string;
  outgoing: boolean;
  /** Of the latest mail somebody sent him here; null where there is none. */
  marks: Marks | null;
  lastAt: string;
  unread: number;
  notify: NotifyChoice | null;
};

export type ChatMessage = Summary & {
  subject: string;
  files: Attachment[];
  /** He wrote it. */
  outgoing: boolean;
  /** What it says, without what it quotes and its signature. */
  text: string;
  /** All of it, where `text` left some out. */
  full?: string;
  /** Long, or laid out by its sender: read on a page of its own. */
  letter: boolean;
  blindCopied: boolean;
  /** Whom a choice about notifications is for; null for his own mail. */
  sender: { personId: string; notify: NotifyChoice | null } | null;
  /** Of a conversation of several: who else it went to, and who of them it left out. */
  added?: Person[];
  missing?: Person[];
  /** It was answered between the two, by `who` or to them, in that conversation. */
  privately?: { chatId: string; who: Person; outgoing: boolean };
};

/** Where a thread of Desk stands in Talk: its conversation, and its newest mail there. */
export type TalkPlace = { chatId: string; lane: Lane; messageId: string };
/** Where a conversation of Talk stands in Desk: the thread to open, in a folder that lists it. */
export type DeskPlace = { folder: Folder; threadId: string };
export type ChatView = Pick<ChatListed, 'id' | 'kind' | 'lane' | 'members' | 'list' | 'notify'> & {
  /** A page, oldest first; the first page holds the newest. */
  messages: ChatMessage[];
  earlier: string | null;
  /** Nobody reads what is sent back. */
  noReply: boolean;
  /** How many subjects and files there are in all of it. */
  topics: number;
  files: number;
  /** What he has begun to answer in it; formatted words are written in the composer. */
  draft: { id: string; formatted: boolean } | null;
  seq: number;
};

/** A page of a tab's conversations, and in how many of each tab something is unread. */
export type ChatList = {
  items: ChatListed[];
  next: string | null;
  seq: number;
  unread: Record<Lane, number>;
};

/** Whom an answer to a message goes to, shown before it is written. */
export type ReplyAddress = {
  messageId: string;
  from: string;
  to: { name?: string; address: string }[];
  cc: { name?: string; address: string }[];
  bcc: { name?: string; address: string }[];
  subject: string;
};

export type ChatFile = {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  messageId: string;
  at: string;
};

/** What is so of every device signed out from elsewhere, said where it is done. */
export const STILL_HELD =
  'What was written on a signed-out device and has not reached this server is deleted there, ' +
  'with its copy of your mail. Saved drafts stay, and mail already on its way still goes. A ' +
  'device that is offline keeps its copy until it next reaches this server.';

/** A device that is signed in, or was until it was signed out from elsewhere. */
export type Device = {
  id: string;
  current: boolean;
  /** What its browser calls itself. */
  agent: string;
  /** When it last reached the server, to within an hour. */
  lastSeen: string;
  /** When it was signed out from elsewhere. */
  ended: string | null;
  /** When it then said that it holds none of the mail any more. */
  removed: string | null;
  /** Whether it keeps mail to be read with no network; null when it has not said. */
  keeps: boolean | null;
};
