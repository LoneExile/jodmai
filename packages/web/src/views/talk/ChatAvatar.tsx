import type { ChatListed } from '@jodmai/core/api';
import { Avatar } from '../desk/Avatar.tsx';
import { personName } from '../desk/Sender.tsx';
import { chatTitle } from './naming.ts';

/** One letter for one person; of several, the first two, overlapping. */
export function ChatAvatar({
  chat,
  warn = false,
}: {
  chat: Pick<ChatListed, 'kind' | 'members' | 'list'>;
  warn?: boolean;
}) {
  const [first, second] = chat.members;
  if (warn || !first || !second || chat.kind === 'unverified') {
    return <Avatar name={chatTitle(chat)} warn={warn || chat.kind === 'unverified'} />;
  }
  return (
    <span aria-hidden="true" className="relative size-10 shrink-0">
      <span className="absolute top-0 left-0 origin-top-left scale-65">
        <Avatar name={personName(first)} />
      </span>
      <span className="absolute right-0 bottom-0 origin-bottom-right scale-65">
        <Avatar name={personName(second)} />
      </span>
    </span>
  );
}
