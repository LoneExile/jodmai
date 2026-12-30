import type { ChatListed } from '@jodmai/core/api';
import type { Lane } from '@jodmai/core/chat';
import { useInfiniteQuery } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { listChats } from '../../api/chats.ts';
import { explain } from '../../api/errors.ts';
import { Alert } from '../../components/Alert.tsx';
import { Button } from '../../components/Button.tsx';
import { SetupPending } from '../../components/SetupPending.tsx';
import { hasThai, shortTime } from '../desk/format.ts';
import { Address, besideName } from '../desk/Sender.tsx';
import { ChatAvatar } from './ChatAvatar.tsx';
import { chatTitle } from './naming.ts';

const EMPTY: Record<Lane, string> = {
  people: 'No conversations yet.',
  updates: 'No updates.',
  new: 'Nobody new.',
};

export function useChats(lane: Lane) {
  return useInfiniteQuery({
    queryKey: ['chats', lane],
    queryFn: ({ pageParam }) => listChats(lane, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next ?? undefined,
  });
}

function Row({ chat, open, onOpen }: { chat: ChatListed; open: boolean; onOpen(): void }) {
  const title = chatTitle(chat, true);
  const unread = chat.unread > 0;
  const trick = chat.marks?.suspicious ?? false;
  const stranger = chat.members.length === 1 && chat.members[0] && besideName(chat.members[0]);
  const preview = `${chat.outgoing ? 'You: ' : ''}${chat.letter ? `Letter: ${chat.subject}` : chat.preview}`;
  return (
    <button
      type="button"
      aria-current={open ? 'true' : undefined}
      onClick={onOpen}
      className="flex w-full items-center gap-3 rounded-lg border border-transparent px-3 py-2.5 text-left hover:bg-bg-hover aria-[current=true]:border-line aria-[current=true]:bg-bg-raised"
    >
      <ChatAvatar chat={chat} warn={trick} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span
            lang={hasThai(title) ? 'th' : undefined}
            className={`min-w-0 flex-1 truncate ${unread ? 'font-bold' : 'font-medium'}`}
          >
            {title}
          </span>
          <span className="shrink-0 text-caption text-text-muted">{shortTime(chat.lastAt)}</span>
        </span>
        {stranger && <Address address={stranger} className="text-caption text-text-muted" />}
        <span className="flex items-center gap-2">
          <span
            lang={hasThai(preview) ? 'th' : undefined}
            className={`min-w-0 flex-1 truncate text-small ${unread ? 'font-semibold' : 'text-text-muted'}`}
          >
            {trick ? (
              <span className="inline-flex items-center gap-1 text-warn">
                <TriangleAlert className="size-3.5" aria-hidden="true" />
                Possible trick
              </span>
            ) : (
              preview
            )}
          </span>
          {unread && (
            <span role="img" aria-label="Unread" className="size-2.5 rounded-full bg-accent" />
          )}
        </span>
      </span>
    </button>
  );
}

/** The next page of a tab's conversations, while there is one. */
export function More({ list }: { list: ReturnType<typeof useChats> }) {
  if (!list.hasNextPage) return null;
  return (
    <div className="flex justify-center py-2">
      <Button
        variant="link"
        disabled={list.isFetchingNextPage}
        onClick={() => list.fetchNextPage()}
      >
        Show more
      </Button>
    </div>
  );
}

export function ChatList({
  lane,
  open,
  onOpen,
}: {
  lane: Lane;
  open: string | null;
  onOpen(id: string): void;
}) {
  const list = useChats(lane);
  const chats = list.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2">
      {list.isError && <Alert>{explain(list.error)}</Alert>}
      {list.isPending && <p className="p-3 text-text-muted">Loading…</p>}
      {list.data && chats.length === 0 && (
        <>
          <p className="p-3 text-text-muted">{EMPTY[lane]}</p>
          {lane === 'people' && <SetupPending className="mx-1" />}
        </>
      )}
      <ul aria-label="Conversations" className="flex flex-col gap-0.5">
        {chats.map((chat) => (
          <li key={chat.id}>
            <Row chat={chat} open={chat.id === open} onOpen={() => onOpen(chat.id)} />
          </li>
        ))}
      </ul>
      <More list={list} />
    </div>
  );
}
