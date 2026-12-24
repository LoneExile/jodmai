/** An address as written; compare with `addressKey()`. */
export type Addr = { address: string; name?: string };

export type Verdict = 'pass' | 'fail' | 'none' | 'unknown';

export type AuthVerdicts = {
  spf: Verdict;
  dkim: Verdict;
  dmarc: Verdict;
  spfDomain?: string;
  dkimDomains?: string[];
};

export type AttachmentPart = {
  partId: string;
  filename: string;
  contentType: string;
  size: number;
  contentId: string | null;
  /** The picture an `<img>` of the message's HTML shows: listed apart from the other files. */
  placed: boolean;
  /** Hash of the decoded bytes, for telling copies of a message apart. */
  sha256: string;
};

export type ParsedMail = {
  messageId: string | null;
  inReplyTo: string[];
  references: string[];
  from: Addr | null;
  replyTo: Addr[];
  to: Addr[];
  cc: Addr[];
  bcc: Addr[];
  subject: string;
  date: Date | null;
  /** The `Date` header as written. */
  dateText: string | null;
  text: string;
  html: string | null;
  /** Opening the HTML as sent would hold up a page. */
  tooComplex: boolean;
  parts: AttachmentPart[];
  listId: string | null;
  listPost: string | null;
  listUnsubscribe: boolean;
  precedence: string | null;
  autoSubmitted: string | null;
  authResults: AuthVerdicts;
};
