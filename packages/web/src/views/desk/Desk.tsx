/** Folders, the conversations of one, and the one being read. A phone shows one at a time. */
import type { Folder } from '@jodmai/core/api';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ArrowLeft, Ellipsis, Inbox, Newspaper } from 'lucide-react';
import { useState } from 'react';
import type { Me } from '../../api/auth.ts';
import { explain } from '../../api/errors.ts';
import { fetchThread, fetchUnread } from '../../api/mail.ts';
import { Alert } from '../../components/Alert.tsx';
import { Button } from '../../components/Button.tsx';
import { Wordmark } from '../../components/Logo.tsx';
import { hasThai } from './format.ts';
import { Message } from './Message.tsx';
import { Account, Folders, NAMES } from './Rail.tsx';
import { useRoute } from './route.ts';
import { ThreadList } from './ThreadList.tsx';

function Conversation({ id, folder, onBack }: { id: string; folder: Folder; onBack: () => void }) {
  const thread = useInfiniteQuery({
    queryKey: ['thread', id, folder],
    queryFn: ({ pageParam }) => fetchThread(id, folder, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.earlier ?? undefined,
  });
  const subject = thread.data?.pages[0]?.subject ?? '';
  // Each page is oldest first, and each next page is older than the one before it.
  const messages = thread.data?.pages.toReversed().flatMap((page) => page.messages) ?? [];
  return (
    <>
      <div className="sticky top-0 z-10 flex h-14 items-center border-b border-line bg-bg px-2 md:hidden">
        <button type="button" onClick={onBack} className="flex h-11 items-center gap-3 px-2">
          <ArrowLeft className="size-5" aria-hidden="true" />
          <span className="text-heading font-semibold">{NAMES[folder]}</span>
        </button>
      </div>
      <div className="max-w-4xl p-4 md:p-8">
        {thread.isError && <Alert>{explain(thread.error)}</Alert>}
        {thread.isPending && <p className="text-text-muted">Loading…</p>}
        {thread.data && (
          <>
            <h2 lang={hasThai(subject) ? 'th' : undefined} className="mb-4 text-title font-bold">
              {subject || '(no subject)'}
            </h2>
            {thread.hasNextPage && (
              <div className="flex justify-center border-b border-line pb-2">
                <Button
                  variant="link"
                  disabled={thread.isFetchingNextPage}
                  onClick={() => thread.fetchNextPage()}
                >
                  Show earlier
                </Button>
              </div>
            )}
            {messages.map((message, i) => (
              <Message key={message.id} summary={message} first={i === messages.length - 1} />
            ))}
          </>
        )}
      </div>
    </>
  );
}

export function Desk({ me }: { me: Me }) {
  const [route, go] = useRoute();
  const [more, setMore] = useState(false);
  const counts = useQuery({ queryKey: ['unread'], queryFn: fetchUnread });
  const show = (folder: Folder) => {
    setMore(false);
    go({ folder, thread: null });
  };
  const { folder, thread } = route;
  const unread = folder === 'inbox' || folder === 'updates' ? counts.data?.[folder] : undefined;

  const tab = (label: string, Icon: typeof Inbox, on: boolean, pick: () => void) => (
    <button
      type="button"
      aria-current={on ? 'page' : undefined}
      onClick={pick}
      className={`flex h-14 flex-1 flex-col items-center justify-center text-caption ${on ? 'font-semibold text-accent' : 'text-text-muted'}`}
    >
      <Icon className="size-5" aria-hidden="true" />
      {label}
    </button>
  );

  return (
    <div className="flex h-full flex-col md:flex-row">
      <aside className="hidden w-55 shrink-0 flex-col gap-4 overflow-y-auto border-r border-line bg-bg-subtle p-3 md:flex">
        <Wordmark className="px-2 py-1" />
        <Folders current={folder} counts={counts.data ?? {}} onSelect={show} />
        <div className="mt-auto">
          <Account me={me} />
        </div>
      </aside>

      {more ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-4 md:hidden">
          <Wordmark className="mb-4 px-2" />
          <Folders current={folder} counts={counts.data ?? {}} onSelect={show} />
          <div className="mt-4">
            <Account me={me} />
          </div>
        </div>
      ) : null}
      <section
        className={`min-h-0 flex-col border-line md:flex md:w-[390px] md:shrink-0 md:border-r ${thread || more ? 'hidden' : 'flex flex-1 md:flex-none'}`}
      >
        <ThreadList
          folder={folder}
          open={thread}
          unread={unread}
          onOpen={(id) => go({ folder, thread: id })}
        />
      </section>
      <main
        className={`min-h-0 min-w-0 flex-1 overflow-y-auto ${thread ? 'block' : 'hidden md:block'}`}
      >
        {thread ? (
          <Conversation
            key={thread}
            id={thread}
            folder={folder}
            onBack={() => go({ folder, thread: null })}
          />
        ) : (
          <p className="p-8 text-text-muted">Choose a conversation to read it.</p>
        )}
      </main>

      {!thread && (
        <nav aria-label="Sections" className="flex border-t border-line md:hidden">
          {tab('Inbox', Inbox, !more && folder === 'inbox', () => show('inbox'))}
          {tab('Updates', Newspaper, !more && folder === 'updates', () => show('updates'))}
          {tab('More', Ellipsis, more, () => setMore(true))}
        </nav>
      )}
    </div>
  );
}
