/**
 * Which conversation of Talk a mail is in, and which tab a conversation is in. A conversation
 * is the set of other participants of a thread's first mail, so it does not move when
 * somebody is added later. The first rule that fits decides.
 */
import { addressKey, untagged } from './address.ts';
import { postAddress } from './reply.ts';
import { isAutomated } from './sender.ts';
import type { Addr, ParsedMail } from './types.ts';

export type Lane = 'people' | 'updates' | 'new';
export type ChatKind =
  | 'direct'
  | 'group'
  | 'list'
  | 'update'
  | 'self'
  | 'blind'
  | 'unverified'
  /** Somebody writing into a thread they take no part in. */
  | 'newcomer';
export type ChatRef = {
  key: string;
  kind: ChatKind;
  memberIds: string[];
  /** Of a list: the addresses it takes posts at, so that his answer to the list stays in it. */
  posts?: string[];
};

export type ChatMail = Pick<
  ParsedMail,
  | 'from'
  | 'to'
  | 'cc'
  | 'bcc'
  | 'listId'
  | 'listPost'
  | 'listUnsubscribe'
  | 'autoSubmitted'
  | 'precedence'
>;

export type ChatInput = {
  direction: 'in' | 'out';
  mail: ChatMail;
  /** The sender check did not fail: imported and sent mail count as passing it. */
  authentic: boolean;
  /** It came into a thread its sender takes no part in. */
  newcomer: boolean;
  /** The owner's addresses, as comparison keys. */
  me: ReadonlySet<string>;
  personFor(addressKey: string): { id: string; known: boolean };
  /** The conversation of the thread's first mail, once there is one. */
  threadChat: ChatRef | null;
  /** He has written in this thread. */
  inThreadHeWrote: boolean;
  /** On a mail of his that asks a list to be left: the list's address. */
  leaving?: string | null;
};

export function chatFor(input: ChatInput): ChatRef & { blindCopied: boolean } {
  const { direction, mail, me, personFor, threadChat } = input;
  const mine = (key: string) => me.has(key) || me.has(untagged(key));
  const keys = (list: Addr[]) => list.map((one) => addressKey(one.address));
  /** The people behind these addresses, each once, his own left out. */
  const people = (list: string[]) =>
    [...new Set(list.filter((key) => !mine(key)).map((key) => personFor(key).id))].sort();

  const from = mail.from ? addressKey(mail.from.address) : null;
  const shown = keys([...mail.to, ...mail.cc]);
  const blind = keys(mail.bcc);
  const incoming = direction === 'in';
  const blindCopied =
    incoming && mail.listId === null && !(from !== null && mine(from)) && !shown.some(mine);
  const chat = (kind: ChatKind, key: string, memberIds: string[]) => ({
    key,
    kind,
    memberIds,
    blindCopied,
  });
  const between = (ids: string[]) =>
    chat(ids.length > 1 ? 'group' : 'direct', `talk:${ids.join(',')}`, ids);
  /** The one person the mail passes between him and, if it is nobody else's. */
  const privateWith = (): string | null => {
    if (!incoming) {
      const to = people([...shown, ...blind]);
      return to.length === 1 ? (to[0] as string) : null;
    }
    const sender = from === null ? undefined : people([from])[0];
    // Everybody it shows is him or its sender: so also a blind copy, or one they copied to
    // themselves. A list shows whom it pleases.
    if (sender === undefined || mail.listId !== null) return null;
    return people(shown).every((id) => id === sender) ? sender : null;
  };

  // A request to leave a list is the list's business, not a conversation with anybody.
  if (!incoming && input.leaving && shown.every((key) => key === input.leaving)) {
    const [id] = people(shown);
    if (id) return chat('update', `upd:${id}`, [id]);
  }

  if (incoming) {
    // Who it is from is all a conversation goes by: a mail that names nobody is nobody's.
    if (from === null) return chat('unverified', 'unverified:', []);
    if (!input.authentic && (mine(from) || personFor(from).known)) {
      return chat('unverified', `unverified:${from}`, []);
    }
    // A list's thread is the list's whoever posts; in anybody else's thread a stranger stays apart.
    const posted =
      mail.listId !== null && (threadChat === null || threadChat.key === `list:${mail.listId}`);
    if (input.newcomer && !mine(from) && !posted) {
      const { id } = personFor(from);
      return chat('newcomer', `new:${id}`, [id]);
    }
  }

  if (threadChat) {
    // What passes between him and one person only is never shown as if anybody else saw it,
    // whoever the thread's conversation is with.
    const other = privateWith();
    const toList =
      !incoming &&
      [...shown, ...blind].every((key) => mine(key) || threadChat.posts?.includes(key));
    if (
      other !== null &&
      // His own words to the list's address go to the list; nothing that comes in alone does.
      !toList &&
      !(threadChat.memberIds.length === 1 && threadChat.memberIds[0] === other)
    ) {
      return between([other]);
    }
    return { ...threadChat, blindCopied };
  }

  if (incoming) {
    // Who posts to a list changes from mail to mail: it is nobody's in particular.
    if (mail.listId !== null) {
      const post = mail.listPost ? postAddress(mail.listPost) : null;
      return {
        ...chat('list', `list:${mail.listId}`, []),
        // An address, not a person: the list's need not be on the mail.
        posts: post ? keys([post]) : shown,
      };
    }
    if (isAutomated(mail) && !input.inThreadHeWrote && !mine(from as string)) {
      const { id } = personFor(from as string);
      return chat('update', `upd:${id}`, [id]);
    }
    // He was not named: whoever else was is none of this conversation.
    if (blindCopied) return between(people([from as string]));
  } else if (people(shown).length === 0) {
    const hidden = people(blind);
    if (hidden.length > 1) return chat('blind', `bcc:${hidden.join(',')}`, hidden);
  }

  const all = people([...(from === null ? [] : [from]), ...shown, ...blind]);
  return all.length === 0 ? chat('self', 'self', []) : between(all);
}

/** `override` is where the owner moved it; what failed a check or crashed in stays under New. */
export function laneFor(chat: { kind: ChatKind; anyKnown: boolean; override: Lane | null }): Lane {
  if (chat.kind === 'unverified' || chat.kind === 'newcomer') return 'new';
  if (chat.override) return chat.override;
  if (chat.kind === 'list' || chat.kind === 'update') return 'updates';
  if (chat.kind === 'self' || chat.kind === 'blind') return 'people';
  return chat.anyKnown ? 'people' : 'new';
}
