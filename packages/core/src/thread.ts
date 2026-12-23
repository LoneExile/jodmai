/**
 * Which mails form one conversation, who takes part in it, and which of them came from
 * outside. All of it is a function of the set of mails alone, so the order they arrived in
 * changes nothing, and a wrong answer is put right by asking again.
 */
import { addressKey } from './address.ts';
import { isReplyOrForward, normalizeSubject } from './subject.ts';

export type ThreadMail = {
  /** Stands for this mail however it arrived: its fingerprint. */
  key: string;
  /** Its Message-ID, and the provider's id when Jodmai sent it. */
  ids: string[];
  /** The ids it cites, the one it answers first. */
  cites: string[];
  from: string | null;
  /** To, Cc and Bcc; of the owner's own mail, without the owner's addresses. */
  recipients: string[];
  /** Jodmai sent it, or it is from the Sent folder of an import. A From line is a claim. */
  own: boolean;
  /**
   * Its From is one of the owner's addresses. Without `own` that gives it no rights: it
   * brings nobody into a conversation.
   */
  mine: boolean;
  /** It failed the sender check: who it is from is not known. */
  failed: boolean;
  subject: string;
  /** When it was written. */
  at: Date;
};

export type Threaded = {
  /** The key of the mail that started the conversation. */
  thread: string;
  /** Here by its headers or its sender's claim alone: to be shown as new in it. */
  newcomer: boolean;
};

/** How long a subject alone still joins a conversation. */
const SUBJECT_WINDOW = 30 * 86_400_000;
/** Of the mails that claim one id, as many as are looked at. */
const MAX_PER_ID = 20;

/** A mail as it is worked on: addresses as keys, the subject without its marks. */
type Mail = Omit<ThreadMail, 'from'> & {
  from: string | null;
  reached: Set<string>;
  topic: string;
};

type Conversation = {
  starter: Mail;
  /** Who takes part. */
  members: Set<string>;
  sent: Map<string, Mail[]>;
  /** The latest mail of each subject, for replies that have no headers. */
  latest: Map<string, Mail>;
};

const written = (a: Mail, b: Mail) =>
  a.at.getTime() - b.at.getTime() || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/** Claims the owner's address, and nothing but the From line says so. */
const claimsOwner = (mail: Mail) => mail.mine && !mail.own;

/**
 * Whether a mail that cites another really answers it, as far as the two can tell: it was
 * written to the other's sender, or to nobody whom the other had not reached. So a mail
 * that claims an id others cite cannot gather their conversations under it. Every reply is
 * written to the owner, so a mail claiming the owner's address gets no such benefit, and
 * one that also failed the sender check is answered by the owner alone.
 */
const answers = (mail: Mail, cited: Mail) => {
  if (mail.own || cited.own) return true;
  if (claimsOwner(cited)) {
    // Genuine, it reached those it names and whoever wrote it.
    return (
      !cited.failed &&
      mail.recipients.every((address) => address === cited.from || cited.reached.has(address))
    );
  }
  return (
    (cited.from !== null && (cited.from === mail.from || mail.reached.has(cited.from))) ||
    mail.recipients.every((address) => cited.reached.has(address))
  );
};

/** A mail that failed the check, or only claims to be the owner's, brings nobody in. */
const bringsIn = (mail: Mail) => !mail.failed && !claimsOwner(mail);

/**
 * The mail each one hangs from: the first cited that `holds`, and one at most, so that no
 * mail draws two conversations into one.
 */
function link(
  mails: Mail[],
  byId: Map<string, Mail[]>,
  holds: (mail: Mail, cited: Mail) => boolean,
): Map<Mail, Mail> {
  const found = new Map<Mail, Mail>();
  for (const mail of mails) {
    for (const id of mail.cites) {
      const parent = byId.get(id)?.find((other) => other !== mail && holds(mail, other));
      if (parent) {
        found.set(mail, parent);
        break;
      }
    }
  }
  return found;
}

/** The mails that citations hold together, and who takes part in each. */
function threadByCitation(all: Mail[]): Map<Mail, Conversation> {
  const byId = new Map<string, Mail[]>();
  for (const mail of all) {
    for (const id of mail.ids) {
      const known = byId.get(id);
      if (known) known.push(mail);
      else byId.set(id, [mail]);
    }
  }
  // His own mail first, then the earliest.
  for (const [id, known] of byId) {
    if (known.length > 1) {
      const ordered = [...known.filter((m) => m.own), ...known.filter((m) => !m.own)];
      byId.set(id, ordered.slice(0, MAX_PER_ID));
    }
  }
  const parent = link(all, byId, answers);
  const of = conversations(all, parent);
  // Who already takes part may cite a mail there and write to anyone: a forward.
  const forwards = link(
    all.filter((mail) => !parent.has(mail) && !mail.failed && mail.from !== null),
    byId,
    (mail, cited) => (of.get(cited) as Conversation).members.has(mail.from as string),
  );
  return forwards.size === 0 ? of : conversations(all, new Map([...parent, ...forwards]));
}

/** Adds someone, and whom their mail in the conversation addressed, and so on. */
function admit(conversation: Conversation, address: string, admitted?: string[]): void {
  const waiting = [address];
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    if (conversation.members.has(next)) continue;
    conversation.members.add(next);
    admitted?.push(next);
    for (const mail of conversation.sent.get(next) ?? []) {
      if (bringsIn(mail)) for (const to of mail.recipients) waiting.push(to);
    }
  }
}

/** Who takes part in each set of mails that hang together. */
function conversations(all: Mail[], parent: Map<Mail, Mail>): Map<Mail, Conversation> {
  const up = new Map<Mail, Mail>();
  const top = (mail: Mail): Mail => {
    let at = mail;
    for (let next = up.get(at); next; next = up.get(at)) {
      const further = up.get(next);
      if (further) up.set(at, further);
      at = further ?? next;
    }
    return at;
  };
  for (const [mail, cited] of parent) {
    const a = top(mail);
    const b = top(cited);
    if (a !== b) up.set(a, b);
  }

  // The starter answers nothing; where mails cite each other in a ring, the earliest is it.
  const starters = new Map<Mail, Mail>();
  for (const mail of all) if (!parent.has(mail)) starters.set(top(mail), mail);
  const byTop = new Map<Mail, Conversation>();
  const of = new Map<Mail, Conversation>();
  for (const mail of all) {
    const root = top(mail);
    let conversation = byTop.get(root);
    if (!conversation) {
      conversation = {
        starter: starters.get(root) ?? mail,
        members: new Set(),
        sent: new Map(),
        latest: new Map(),
      };
      byTop.set(root, conversation);
    }
    of.set(mail, conversation);
    if (mail.from === null) continue;
    const sent = conversation.sent.get(mail.from);
    if (sent) sent.push(mail);
    else conversation.sent.set(mail.from, [mail]);
  }
  for (const conversation of byTop.values()) {
    if (conversation.starter.from !== null) admit(conversation, conversation.starter.from);
  }
  for (const [mail, conversation] of of) {
    if (mail.own) for (const to of mail.recipients) admit(conversation, to);
  }
  return of;
}

/**
 * Joins each reply that cites nothing known to the conversation its subject points at: one
 * its sender takes part in (for the owner's mail, one the owner writes into), with a mail
 * of that subject in the 30 days before.
 */
function joinBySubject(all: Mail[], of: Map<Mail, Conversation>): (mail: Mail) => Conversation {
  const joined = new Map<Conversation, Conversation>();
  const now = (mail: Mail): Conversation => {
    let conversation = of.get(mail) as Conversation;
    for (let next = joined.get(conversation); next; next = joined.get(conversation)) {
      conversation = next;
    }
    return conversation;
  };
  const replies = new Set(
    all.filter((mail) => !mail.failed && mail.topic && isReplyOrForward(mail.subject)),
  );
  const wanted = new Set([...replies].map((mail) => mail.topic));
  if (wanted.size === 0) return now;
  // Where each address takes part, by the subject a reply asks about. Maps within maps: a
  // long subject joined to many addresses would be copied once for each of them.
  const found = new Map<string, Map<string, Set<Conversation>>>();
  const note = (conversation: Conversation, topic: string, addresses: Iterable<string>) => {
    let places = found.get(topic);
    if (!places) {
      places = new Map();
      found.set(topic, places);
    }
    for (const address of addresses) {
      const held = places.get(address);
      if (held) held.add(conversation);
      else places.set(address, new Set([conversation]));
    }
  };

  for (const mail of all) {
    let conversation = now(mail);
    if (replies.has(mail) && conversation.starter === mail) {
      const others = mail.own ? mail.recipients : mail.from === null ? [] : [mail.from];
      let best: Mail | undefined;
      let target: Conversation | undefined;
      for (const address of others) {
        for (let held of found.get(mail.topic)?.get(address) ?? []) {
          for (let next = joined.get(held); next; next = joined.get(held)) held = next;
          const last = held.latest.get(mail.topic);
          if (
            held !== conversation &&
            last &&
            mail.at.getTime() - last.at.getTime() <= SUBJECT_WINDOW &&
            (!best || written(last, best) > 0)
          ) {
            best = last;
            target = held;
          }
        }
      }
      if (target) {
        const admitted = absorb(target, conversation);
        for (const topic of target.latest.keys()) note(target, topic, admitted);
        for (const [topic, last] of conversation.latest) {
          const held = target.latest.get(topic);
          if (!held) note(target, topic, target.members);
          if (!held || written(last, held) > 0) target.latest.set(topic, last);
        }
        joined.set(conversation, target);
        conversation = target;
      }
    }
    if (!wanted.has(mail.topic)) continue;
    // Each member is noted once for each subject, however long the conversation grows.
    if (!conversation.latest.has(mail.topic)) note(conversation, mail.topic, conversation.members);
    conversation.latest.set(mail.topic, mail);
  }
  return now;
}

/** Moves the mails and members of one conversation into another; returns who is new in it. */
function absorb(into: Conversation, from: Conversation): string[] {
  const admitted: string[] = [];
  for (const [address, mails] of from.sent) {
    const sent = into.sent.get(address) ?? [];
    into.sent.set(address, sent);
    for (const mail of mails) {
      sent.push(mail);
      if (into.members.has(address) && bringsIn(mail)) {
        for (const to of mail.recipients) admit(into, to, admitted);
      }
    }
  }
  for (const address of from.members) admit(into, address, admitted);
  return admitted;
}

/** @returns for each mail's key, its conversation and whether it is a newcomer in it. */
export function threadMail(mail: ThreadMail[]): Map<string, Threaded> {
  const all: Mail[] = mail
    .map((one) => {
      const recipients = one.recipients.map(addressKey);
      return {
        ...one,
        from: one.from === null ? null : addressKey(one.from),
        recipients,
        reached: new Set(recipients),
        topic: normalizeSubject(one.subject),
      };
    })
    .sort(written);
  const of = joinBySubject(all, threadByCitation(all));
  return new Map(
    all.map((one) => {
      const { starter, members } = of(one);
      // A genuine mail from one of the owner's addresses is the owner's, never a newcomer's.
      const takesPart = !one.failed && (one.mine || (one.from !== null && members.has(one.from)));
      return [
        one.key,
        { thread: starter.key, newcomer: !one.own && one !== starter && !takesPart },
      ];
    }),
  );
}
