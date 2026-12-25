/** What a conversation is called, by the rule a sender's name is shown by. */
import type { ChatListed, ChatMember, Person } from '@jodmai/core/api';
import { personName } from '../desk/Sender.tsx';

/** For a line of several: the first name of somebody known, else the address. */
export const shortName = (person: Person) =>
  person.known && person.name
    ? (person.name.trim().split(/[\s,]+/)[0] as string)
    : (person.address ?? personName(person));

export function chatTitle(
  chat: Pick<ChatListed, 'kind' | 'members' | 'list'>,
  short = false,
  /** What stands before the last of several. */
  last = ', ',
): string {
  if (chat.kind === 'self') return 'Notes to self';
  if (chat.kind === 'list') return chat.list ?? 'A list';
  const [first, second] = chat.members as [ChatMember?, ChatMember?];
  if (!first) return 'Unknown sender';
  // A claimed address that failed the check goes by no name.
  if (chat.kind === 'unverified') return first.address ?? 'Unknown sender';
  if (!second) return personName(first);
  const names = chat.members.map(short ? shortName : personName);
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} others`] : names;
  const end = shown.pop() as string;
  const joined = `${shown.join(', ')}${last}${end}`;
  return chat.kind === 'blind' ? `Blind copy: ${joined}` : joined;
}
