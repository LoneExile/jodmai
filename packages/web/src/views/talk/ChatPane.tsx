/** The open conversation: its mails, a line to answer them, and what stands beside them. */

import type { Action } from '@jodmai/core/api';
import type { ReplyMode } from '@jodmai/core/reply';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArrowLeft, Ellipsis, Paperclip } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { act } from '../../api/actions.ts';
import { fetchChat } from '../../api/chats.ts';
import { explain } from '../../api/errors.ts';
import { useOffline } from '../../api/kept.ts';
import { refresh } from '../../api/live.ts';
import { Alert } from '../../components/Alert.tsx';
import { useCompose } from '../../components/ComposeProvider.tsx';
import { useDismiss } from '../../components/surfaces.ts';
import { SOUGHT_PAGES } from '../desk/Desk.tsx';
import { hasThai } from '../desk/format.ts';
import { useKeys } from '../desk/keys.ts';
import type { Undoable } from '../desk/Undo.tsx';
import type { MessageActions } from './Bubble.tsx';
import { ChatAvatar } from './ChatAvatar.tsx';
import { LetterView } from './LetterView.tsx';
import { chatTitle } from './naming.ts';
import { type Panel, PersonPanel } from './PersonPanel.tsx';
import { type Picked, QuickReply } from './QuickReply.tsx';
import { Timeline } from './Timeline.tsx';

/** The actions that take a conversation out of sight, what is then said, and the way back. */
const LEAVES: Partial<Record<Action, { said: string; back: Action } | null>> = {
  archive: { said: 'Archived', back: 'inbox' },
  trash: { said: 'Moved to the bin', back: 'restore' },
  junk: { said: 'Marked as spam', back: 'unjunk' },
  unread: null,
};

const headButton =
  'flex h-9 min-w-9 items-center justify-center gap-2 rounded-md px-2 text-text-muted hover:bg-bg-hover hover:text-text pointer-coarse:h-11 pointer-coarse:min-w-11';

/** As far back as a mail named from outside is looked for. */

export function ChatPane({
  id,
  letter,
  onBack,
  onLetter,
  onChat,
  onDone,
}: {
  id: string;
  /** The mail open on a page of its own. */
  letter: string | null;
  onBack(): void;
  onLetter(messageId: string | null): void;
  onChat(chatId: string): void;
  onDone(done: Undoable): void;
}) {
  const queries = useQueryClient();
  const compose = useCompose();
  const offline = useOffline();
  const chat = useInfiniteQuery({
    queryKey: ['chat', id],
    queryFn: ({ pageParam }) => fetchChat(id, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.earlier ?? undefined,
  });
  const view = chat.data?.pages[0];
  // Each page is oldest first, and each next page is older than the one before it.
  const messages = useMemo(
    () => chat.data?.pages.toReversed().flatMap((page) => page.messages) ?? [],
    [chat.data],
  );
  // The mail to open at, as the other layout had it; it may be some pages back.
  const [at] = useState(() => (window.history.state as { at?: string } | null)?.at ?? '');
  const missing = !!at && !messages.some((message) => message.id === at);
  const pages = chat.data?.pages.length ?? 0;
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = chat;
  // One failure ends the search: asked again it would cut short every later refresh.
  const gaveUp = useRef(false);
  if (chat.isFetchNextPageError) gaveUp.current = true;
  const seeking = !gaveUp.current && missing && pages > 0 && pages < SOUGHT_PAGES && hasNextPage;
  useEffect(() => {
    if (seeking && !isFetchingNextPage) void fetchNextPage({ cancelRefetch: false });
  }, [seeking, isFetchingNextPage, fetchNextPage]);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [menu, setMenu] = useState(false);
  const more = useRef<HTMLDivElement>(null);
  useDismiss(menu, more, () => setMenu(false));
  const [picked, setPicked] = useState<Picked | null>(null);
  const [failed, setFailed] = useState('');
  const line = useRef<HTMLTextAreaElement>(null);
  /** Set while the conversation is being put away, or made unread again. */
  const leaving = useRef(false);

  const upTo = view?.seq;
  // Opened at an older mail, what came after it has not been on the screen until he is at the end.
  const [above, setAbove] = useState(!!at);
  // Not found and no longer looked for, the view stands at the end.
  const there = messages.findIndex((message) => message.id === at);
  const behind =
    above &&
    (seeking || (there >= 0 && there < messages.findLastIndex((message) => !message.seen)));
  const unread = !behind && messages.some((message) => !message.seen);
  useEffect(() => {
    if (!unread || upTo === undefined) return;
    const read = () => {
      if (document.visibilityState !== 'visible' || leaving.current) return;
      document.removeEventListener('visibilitychange', read);
      // Not marked, it stays bold and is marked the next time it is opened.
      act({ action: 'read', target: { chatId: id }, upTo }).then(
        () => refresh(queries),
        () => {},
      );
    };
    document.addEventListener('visibilitychange', read);
    read();
    return () => document.removeEventListener('visibilitychange', read);
  }, [id, upTo, unread, queries]);

  async function doing(action: Action) {
    setMenu(false);
    // Pressed again while the conversation is on its way out, it is not asked twice.
    if (upTo === undefined || leaving.current) return;
    const after = LEAVES[action];
    leaving.current = after !== undefined;
    try {
      const done = await act({ action, target: { chatId: id }, upTo });
      setFailed('');
      refresh(queries);
      if (after === undefined) return;
      onBack();
      if (after && done.changed.length > 0) {
        const target = { messageIds: done.changed };
        const back = { action: after.back, target, upTo: done.seq, undo: true as const };
        onDone({ said: after.said, undo: () => act(back).then(() => refresh(queries)) });
      }
    } catch (error) {
      leaving.current = false;
      setFailed(explain(error));
    }
  }

  /** What a reply answers when none was picked: the newest from somebody else, else his own. */
  const target = messages.findLast((message) => !message.outgoing) ?? messages.at(-1);
  const write = (messageId: string | undefined, mode: ReplyMode) => {
    if (!messageId) return;
    if (mode === 'forward') return compose.reply(messageId, mode);
    setPicked({ messageId, mode });
    onLetter(null);
    requestAnimationFrame(() => line.current?.focus());
  };
  const actions: MessageActions = {
    reply: write,
    forward: (messageId) => compose.reply(messageId, 'forward'),
    letter: onLetter,
    chat: onChat,
    files: () => setPanel('files'),
  };
  const earlier = useCallback(() => {
    if (!chat.isFetchingNextPage) void chat.fetchNextPage();
  }, [chat.isFetchingNextPage, chat.fetchNextPage]);

  useKeys({
    r: () => write(target?.id, 'sender'),
    a: () => write(target?.id, 'all'),
    f: () => write(target?.id, 'forward'),
    e: () => void doing('archive'),
    '#': () => void doing('trash'),
    u: () => void doing('unread'),
    s: () => void doing(messages.some((m) => m.starred) ? 'unstar' : 'star'),
    Escape: () => (panel ? setPanel(null) : letter ? onLetter(null) : onBack()),
  });

  const title = view ? chatTitle(view) : '';
  const [only] = view?.members ?? [];
  const about = !view
    ? ''
    : view.members.length > 1
      ? `${view.members.length + 1} people · ${view.topics === 1 ? '1 topic' : `${view.topics} topics`}${view.files ? ` · ${view.files === 1 ? '1 file' : `${view.files} files`}` : ''}`
      : view.kind === 'list'
        ? 'Mailing list'
        : (only?.address ?? '');

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        {letter && view ? (
          <LetterView
            messageId={letter}
            messages={messages}
            earlier={!!chat.hasNextPage}
            onEarlier={earlier}
            onBack={() => onLetter(null)}
            onReply={(mode) => compose.reply(letter, mode)}
            onArchive={() => void doing('archive')}
          />
        ) : (
          <>
            <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-2 md:h-16 md:gap-3 md:px-5">
              <button
                type="button"
                aria-label="Back"
                onClick={onBack}
                className={`${headButton} md:hidden`}
              >
                <ArrowLeft className="size-5" aria-hidden="true" />
              </button>
              {view && (
                <>
                  <ChatAvatar chat={view} />
                  <div className="min-w-0 flex-1">
                    <h2 lang={hasThai(title) ? 'th' : undefined} className="truncate font-semibold">
                      {title}
                    </h2>
                    <p className="truncate text-caption text-text-muted">{about}</p>
                  </div>
                  {view.files > 0 && (
                    <button
                      type="button"
                      onClick={() => setPanel(panel === 'files' ? null : 'files')}
                      className="flex h-9 min-w-9 items-center justify-center gap-2 rounded-md px-2 font-semibold text-accent hover:bg-bg-hover pointer-coarse:h-11 pointer-coarse:min-w-11"
                    >
                      <Paperclip className="size-4" aria-hidden="true" />
                      <span className="max-md:sr-only">Files</span>
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label="Archive"
                    title="Archive"
                    onClick={() => void doing('archive')}
                    disabled={offline}
                    className={`${headButton} disabled:opacity-40 max-md:hidden`}
                  >
                    <Archive className="size-5" aria-hidden="true" />
                  </button>
                  <div ref={more} className="relative">
                    <button
                      type="button"
                      aria-label="More"
                      aria-haspopup="menu"
                      aria-expanded={menu}
                      onClick={() => setMenu(!menu)}
                      className={headButton}
                    >
                      <Ellipsis className="size-5" aria-hidden="true" />
                    </button>
                    {menu && (
                      <div
                        role="menu"
                        className="absolute top-full right-0 z-20 mt-1 flex w-60 flex-col rounded-lg border border-line bg-bg-raised p-2 shadow-xl"
                      >
                        {(
                          [
                            ['About this conversation', () => setPanel('about')],
                            ['Archive', () => void doing('archive')],
                            ['Mark as unread', () => void doing('unread')],
                            ['Report spam', () => void doing('junk')],
                            ['Move to bin', () => void doing('trash')],
                          ] as const
                        ).map(([label, pick]) => (
                          <button
                            key={label}
                            type="button"
                            role="menuitem"
                            disabled={offline && label !== 'About this conversation'}
                            onClick={() => {
                              setMenu(false);
                              pick();
                            }}
                            className="disabled:opacity-40 h-10 rounded-md px-3 text-left hover:bg-bg-hover pointer-coarse:h-11"
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </header>
            {failed && <Alert>{failed}</Alert>}
            {chat.isError && <Alert>{explain(chat.error)}</Alert>}
            {chat.isPending && <p className="p-5 text-text-muted">Loading…</p>}
            {view && (
              <>
                <Timeline
                  chat={view}
                  messages={messages}
                  earlier={!!chat.hasNextPage}
                  loading={chat.isFetchingNextPage}
                  onEarlier={earlier}
                  actions={actions}
                  at={at}
                  onEnd={() => setAbove(false)}
                />
                <QuickReply key={view.id} chat={view} picked={picked} input={line} />
              </>
            )}
          </>
        )}
      </div>
      {panel && view && (
        <PersonPanel
          chat={view}
          panel={panel}
          onShow={setPanel}
          onClose={() => setPanel(null)}
          onBlocked={onDone}
        />
      )}
    </div>
  );
}
