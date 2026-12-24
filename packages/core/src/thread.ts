/**
 * Which mail hangs under which, and who takes part in a conversation. Pure rules: the
 * server finds a bounded number of candidates and stores what these say.
 *
 * Message-ID and Date are claims of the sender. Mails are ordered by when we received them,
 * and an id that several senders claim belongs to nobody until the citing mail shows which
 * one it answers.
 */

export type ThreadMail = {
  /** Its fingerprint: orders mails received at the same moment. */
  key: string;
  /** When we received it. */
  receivedAt: Date;
  /** Its Message-ID, and the provider's id when Jodmai sent it. */
  ids: string[];
  /** The ids it cites, the one it answers first. */
  cites: string[];
  /** Addresses here are as `addressKey` writes them. */
  from: string | null;
  /** To, Cc and Bcc; of the owner's own mail, without the owner's addresses. */
  recipients: string[];
  /** Jodmai sent it, or it is from the Sent folder of an import. A From line is a claim. */
  own: boolean;
  /** Its From is one of the owner's addresses. */
  mine: boolean;
  /** It failed the sender check: who it is from is not known. */
  failed: boolean;
};

/** How much is looked at to place one mail, whatever has been sent here. */
export const THREAD_LIMITS = {
  /** Cited ids looked up. */
  cites: 20,
  /**
   * Senders of claims or citations looked at besides whom the mail has to do with, and
   * mails of each: one sender can only use up his own places.
   */
  senders: 20,
  perSender: 5,
  /** Mails and threads of a subject that a reply without headers may join. */
  subjectMails: 20,
  subjectThreads: 5,
  /** Subjects of one thread looked under for replies that came later. */
  topics: 5,
  subjectDays: 30,
  /** Mails looked at again because of one that arrived. */
  reconsidered: 50,
  /** Mails in one thread; a further one starts its own. */
  thread: 200,
};

export const receivedBefore = (a: ThreadMail, b: ThreadMail): boolean =>
  (a.receivedAt.getTime() - b.receivedAt.getTime() || (a.key < b.key ? -1 : 1)) < 0;

/** Claims the owner's address, and nothing but the From line says so. */
const claimsOwner = (mail: ThreadMail) => mail.mine && !mail.own;

/** A mail that failed the check, or only claims to be the owner's, brings nobody in. */
const bringsIn = (mail: ThreadMail) => !mail.failed && !claimsOwner(mail);

const oneSender = (mails: ThreadMail[]) => new Set(mails.map((mail) => mail.from)).size === 1;

/** What the owner's address book says. */
export type Acquaintance = {
  isOwner: (address: string) => boolean;
  /** The owner has written to them, or accepted them. */
  isKnown: (address: string) => boolean;
};

/**
 * Which of the mails claiming one cited id, all received before `mail`, it answers.
 *
 * A claim that failed the sender check never wins over one that passed, and a stranger's
 * never over that of someone the mail has to do with: its author, whom it writes to, or
 * whom the owner knows. Among what is left, one sender's claim is taken as it stands; of
 * several senders it is the author's own earlier mail, else whom `mail` writes to, else
 * whoever wrote to its author or to others it writes to.
 *
 * @param claimants in the order received
 * @returns 'ambiguous' when that does not settle it: then nothing is joined
 */
export function answeredAmong<T extends ThreadMail>(
  mail: ThreadMail,
  claimants: T[],
  { isOwner, isKnown }: Acquaintance,
): T | 'ambiguous' | null {
  // A forged claim of the owner's address is answered by the owner alone.
  const usable = mail.own ? claimants : claimants.filter((c) => !(c.failed && claimsOwner(c)));
  if (usable.length === 0) return null;

  const addressed = new Set(mail.recipients);
  const known = (c: T) => c.from !== null && isKnown(c.from);
  const member = (c: T) => {
    if (c.own) return true;
    if (c.mine) return !c.failed;
    return c.from !== null && (c.from === mail.from || addressed.has(c.from) || known(c));
  };
  const passed = usable.some((c) => !c.failed);
  const members = usable.some(member);
  const eligible = usable.filter((c) => !(passed && c.failed) && !(members && !member(c)));
  const [first] = eligible;
  if (!first) return 'ambiguous';
  if (oneSender(eligible)) return first;

  // A follow-up.
  const earlier = eligible.find((c) => c.from !== null && c.from === mail.from && !claimsOwner(c));
  if (earlier) return earlier;

  const settle = (set: T[]) => {
    const acquainted = set.filter(known);
    const from = acquainted.length > 0 ? acquainted : set;
    return from[0] && oneSender(from) ? from[0] : 'ambiguous';
  };
  // Every reply is written to the owner, so a claim of the owner's address proves nothing.
  const written = eligible.filter(
    (c) => !claimsOwner(c) && c.from !== null && addressed.has(c.from),
  );
  if (written.length > 0) return settle(written);
  const { from } = mail;
  if (mail.mine || from === null) return 'ambiguous';
  return settle(
    eligible.filter(
      (c) =>
        c.recipients.includes(from) || c.recipients.some((to) => !isOwner(to) && addressed.has(to)),
    ),
  );
}

/**
 * Whether a claimant received after `mail` may take it under itself: only one that `mail`
 * was written to, so that a stranger claiming a cited id gathers nothing, or one from the
 * sender of `mail` itself, who gathers only his own. Between two of the owner's own mails
 * there is nothing to prove. The caller still has to ask what would come along with it, and
 * whether the claimant is itself new where it hangs.
 */
export function adopts(claimant: ThreadMail, mail: ThreadMail): boolean {
  return (
    bringsIn(claimant) &&
    ((claimant.own && mail.own) ||
      (claimant.from !== null &&
        (mail.recipients.includes(claimant.from) ||
          // A forgery in a sender's name is not gathered under what he really wrote.
          (claimant.from === mail.from && !mail.failed)))) &&
    // What answers a mail is not what that mail answers.
    !claimant.cites.some((id) => mail.ids.includes(id))
  );
}

/**
 * Who takes part: the starter, whom the owner wrote to, and whom a member's mail addressed.
 * `first` stands in for the starter where he does not count (see `newcomers`).
 */
export function membersOf(
  mails: ThreadMail[],
  starter: ThreadMail,
  first: (string | null)[] = [starter.from],
): Set<string> {
  const sent = new Map<string, ThreadMail[]>();
  const waiting = first.filter((address) => address !== null);
  for (const mail of mails) {
    if (mail.own) for (const to of mail.recipients) waiting.push(to);
    if (mail.from === null) continue;
    const list = sent.get(mail.from);
    if (list) list.push(mail);
    else sent.set(mail.from, [mail]);
  }
  const members = new Set<string>();
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    if (members.has(next)) continue;
    members.add(next);
    for (const mail of sent.get(next) ?? []) {
      if (bringsIn(mail)) for (const to of mail.recipients) waiting.push(to);
    }
  }
  return members;
}

/** Whether adding a mail to a thread with these members would add to them. */
export const addsMembers = (mail: ThreadMail, members: Set<string>): boolean =>
  (mail.own || (bringsIn(mail) && mail.from !== null && members.has(mail.from))) &&
  mail.recipients.some((to) => !members.has(to));

/**
 * Who takes part as the marks have it, and whether the starter does by starting. He does,
 * unless he is a stranger and somebody the owner knows is heard in what he started without a
 * word of it being for him. Then only the word of the owner, or of somebody he knows who
 * takes part, brings the starter in; of those he addressed himself, only the ones the owner
 * knows stay.
 *
 * `kept` are those who took part when mail was last removed for good: they stand in for the
 * starter, so that whoever is left at the top does not come to take part by that.
 */
function standing<T extends ThreadMail>(
  mails: T[],
  starter: T,
  knows: (address: string) => boolean,
  kept: string[] | undefined,
): { starts: boolean; members: Set<string> } {
  if (kept) return { starts: false, members: membersOf(mails, starter, kept) };
  const byStarting = membersOf(mails, starter);
  const from = starter.from;
  const stranger = !starter.own && !starter.mine && from !== null && !knows(from);
  const starts =
    !stranger ||
    !mails.some((m) => bringsIn(m) && m.from !== null && m.from !== from && knows(m.from)) ||
    mails.some(
      (m) =>
        m.recipients.includes(from) &&
        (m.own || (bringsIn(m) && m.from !== null && knows(m.from) && byStarting.has(m.from))),
    );
  const members = starts
    ? byStarting
    : membersOf(
        mails,
        starter,
        [...byStarting].filter((address) => address !== from && knows(address)),
      );
  return { starts, members };
}

/** The mails of a conversation that are shown as new in it: those of whoever takes no part. */
function outsiders<T extends ThreadMail>(
  mails: T[],
  starter: T,
  knows: (address: string) => boolean,
  kept: string[] | undefined,
): T[] {
  const { starts, members } = standing(mails, starter, knows, kept);
  return mails.filter((mail) => {
    if (mail.own || (starts && mail.key === starter.key)) return false;
    return mail.failed || !(mail.mine || (mail.from !== null && members.has(mail.from)));
  });
}

/**
 * The keys of the mails shown as new. `sides` are the parts of the conversation that a mail
 * received late has joined, each with the mail at its top first: who was new on either side
 * stays new until the owner has written to him here.
 */
export function newcomers<T extends ThreadMail>(
  mails: T[],
  starter: T,
  sides: T[][],
  knows: (address: string) => boolean,
  kept?: string[],
): Set<string> {
  const marked = new Set(outsiders(mails, starter, knows, kept).map((mail) => mail.key));
  if (sides.length < 2) return marked;
  const written = new Set(mails.filter((mail) => mail.own).flatMap((mail) => mail.recipients));
  const stays = new Set(
    sides
      .flatMap((side) => outsiders(side, side[0] as T, knows, kept))
      .flatMap((mail) => (mail.from !== null && !written.has(mail.from) ? [mail.from] : [])),
  );
  for (const mail of mails) {
    const theirs = !mail.own && !mail.mine && mail.from !== null && stays.has(mail.from);
    if (theirs) marked.add(mail.key);
  }
  return marked;
}

/**
 * Who takes part now: what to keep before mail of the conversation is removed for good.
 * Whoever is shown as new is not among them, though a member's mail addressed him.
 */
export function takingPart<T extends ThreadMail>(
  mails: T[],
  starter: T,
  sides: T[][],
  knows: (address: string) => boolean,
  kept?: string[],
): string[] {
  const { members } = standing(mails, starter, knows, kept);
  const marked = newcomers(mails, starter, sides, knows, kept);
  // A mail that failed the sender check, or claims to be the owner's, says nothing of its From.
  for (const mail of mails) {
    if (mail.from !== null && !mail.failed && !mail.mine && marked.has(mail.key)) {
      members.delete(mail.from);
    }
  }
  return [...members];
}
