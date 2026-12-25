/** Folders, the conversations of one, and the one being read. A phone shows one at a time. */
import type { Action, Folder } from '@jodmai/core/api';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Ellipsis, Inbox, Newspaper } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { act } from '../../api/actions.ts';
import type { Me } from '../../api/auth.ts';
import { explain } from '../../api/errors.ts';
import { refresh, useLive } from '../../api/live.ts';
import { fetchThread, fetchUnread } from '../../api/mail.ts';
import { Alert } from '../../components/Alert.tsx';
import { Button } from '../../components/Button.tsx';
import { Wordmark } from '../../components/Logo.tsx';
import { hasThai } from './format.ts';
import { useKeys } from './keys.ts';
import { Message } from './Message.tsx';
import { Account, Folders, NAMES } from './Rail.tsx';
import { useRoute } from './route.ts';
import { ThreadList, useThreads } from './ThreadList.tsx';
import { Toolbar } from './Toolbar.tsx';
import { Undo, type Undoable } from './Undo.tsx';

/** The actions that take a conversation out of sight, what is then said, and the way back. */
const LEAVES: Partial<Record<Action, { said: string; back: Action } | null>> = {
  archive: { said: 'Archived', back: 'inbox' },
  inbox: { said: 'Moved to the inbox', back: 'archive' },
  trash: { said: 'Moved to the bin', back: 'restore' },
  restore: { said: 'Restored', back: 'trash' },
  junk: { said: 'Marked as spam', back: 'unjunk' },
  notJunk: { said: 'Moved to the inbox', back: 'junk' },
  unread: null,
  purge: null,
};

/** Marks the open conversation read once it is in front of the reader. */
function useRead(
  id: string,
  folder: Folder,
  upTo: number | undefined,
  unread: boolean,
  held: () => boolean,
) {
  const queries = useQueryClient();
  const holding = useRef(held);
  holding.current = held;
  useEffect(() => {
    if (!unread || upTo === undefined) return;
    const read = () => {
      if (document.visibilityState !== 'visible' || holding.current()) return;
      document.removeEventListener('visibilitychange', read);
      // Not marked, it stays bold and is marked the next time it is opened.
      act({ action: 'read', target: { threadId: id, folder }, upTo }).then(
        () => refresh(queries),
        () => {},
      );
    };
    document.addEventListener('visibilitychange', read);
    read();
    return () => document.removeEventListener('visibilitychange', read);
  }, [id, folder, upTo, unread, queries]);
}

function Conversation({
  id,
  folder,
  onBack,
  onDone,
}: {
  id: string;
  folder: Folder;
  onBack: () => void;
  onDone: (done: Undoable) => void;
}) {
  const queries = useQueryClient();
  const thread = useInfiniteQuery({
    queryKey: ['thread', id, folder],
    queryFn: ({ pageParam }) => fetchThread(id, folder, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.earlier ?? undefined,
  });
  const newest = thread.data?.pages[0];
  const subject = newest?.subject ?? '';
  // Each page is oldest first, and each next page is older than the one before it.
  const messages = thread.data?.pages.toReversed().flatMap((page) => page.messages) ?? [];
  const incoming = messages.findLast((message) => !message.marks.you);
  const [failed, setFailed] = useState('');
  /** Set while the conversation is being put away, or made unread again. */
  const leaving = useRef(false);
  useRead(
    id,
    folder,
    newest?.seq,
    messages.some((message) => !message.seen),
    () => leaving.current,
  );

  async function doing(action: Action, labelId?: string) {
    // Pressed again while the conversation is on its way out, it is not asked twice.
    if (!newest || leaving.current) return;
    const after = LEAVES[action];
    leaving.current = after !== undefined;
    try {
      const target = { threadId: id, folder };
      const done = await act({ action, target, upTo: newest.seq, ...(labelId && { labelId }) });
      setFailed('');
      refresh(queries);
      if (after === undefined) return;
      onBack();
      if (after && done.changed.length > 0) {
        const back = { action: after.back, target: { messageIds: done.changed }, upTo: done.seq };
        onDone({
          said: after.said,
          undo: () => act(back).then(() => refresh(queries)),
        });
      }
    } catch (error) {
      leaving.current = false;
      setFailed(explain(error));
    }
  }

  useKeys({
    e: () => {
      if (folder !== 'trash' && folder !== 'junk' && folder !== 'archive') void doing('archive');
    },
    '#': () => {
      if (folder !== 'trash') void doing('trash');
    },
    u: () => void doing('unread'),
    s: () => void doing(newest?.starred ? 'unstar' : 'star'),
  });

  return (
    <>
      <div className="sticky top-0 z-10 flex h-14 items-center border-b border-line bg-bg px-2 md:px-5">
        <button
          type="button"
          onClick={onBack}
          className="flex h-11 items-center gap-3 px-2 md:hidden"
        >
          <ArrowLeft className="size-5" aria-hidden="true" />
          <span className="text-heading font-semibold">{NAMES[folder]}</span>
        </button>
        {newest && (
          <Toolbar
            folder={folder}
            starred={newest.starred}
            labels={newest.labels}
            latest={incoming ? { id: incoming.id, suspicious: incoming.marks.suspicious } : null}
            onDoing={(action, labelId) => void doing(action, labelId)}
          />
        )}
      </div>
      <div className="max-w-4xl p-4 md:p-8">
        {failed && <Alert>{failed}</Alert>}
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
  const [done, setDone] = useState<Undoable | null>(null);
  const forget = useCallback(() => setDone(null), []);
  /** Takes back what was last done; a way back that fails is said, and stays to be tried. */
  const undo = () => {
    if (!done) return;
    forget();
    done.undo().catch((error) => setDone({ ...done, said: `Not undone. ${explain(error)}` }));
  };
  useLive();
  const counts = useQuery({ queryKey: ['unread'], queryFn: fetchUnread });
  const show = (folder: Folder) => {
    setMore(false);
    go({ folder, thread: null });
  };
  const { folder, thread } = route;
  const list = useThreads(folder);
  /** Opens the conversation below or above the open one; with none open, the first. */
  const step = (by: number) => {
    const items = list.data?.pages.flatMap((page) => page.items) ?? [];
    const at = items.findIndex((item) => item.id === thread);
    const next = items[at < 0 ? 0 : at + by];
    if (next) go({ folder, thread: next.id });
  };
  useKeys({
    j: () => step(1),
    k: () => step(-1),
    'g i': () => show('inbox'),
    z: undo,
  });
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
            onDone={setDone}
          />
        ) : (
          <p className="p-8 text-text-muted">Choose a conversation to read it.</p>
        )}
      </main>

      {done && <Undo done={done} onUndo={undo} onDone={forget} />}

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
