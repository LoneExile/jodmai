/**
 * Talk: conversations with people, in three tabs, with the folders beside them. A phone shows
 * one thing at a time.
 */
import type { Folder } from '@jodmai/core/api';
import type { Lane } from '@jodmai/core/chat';
import { useQuery } from '@tanstack/react-query';
import {
  Archive,
  ArrowLeft,
  Ellipsis,
  type LucideIcon,
  Newspaper,
  PenLine,
  Search,
  Send,
  Settings as SettingsIcon,
  ShieldAlert,
  Trash2,
  Users,
} from 'lucide-react';
import { useCallback, useState } from 'react';
import type { Me } from '../../api/auth.ts';
import { explain } from '../../api/errors.ts';
import { useLive } from '../../api/live.ts';
import { fetchUnread } from '../../api/mail.ts';
import { searchFor, useSearch } from '../../api/search.ts';
import { Button } from '../../components/Button.tsx';
import { useCompose } from '../../components/ComposeProvider.tsx';
import { LayoutButton } from '../../components/LayoutButton.tsx';
import { Wordmark } from '../../components/Logo.tsx';
import { OfflineNotice } from '../../components/OfflineNotice.tsx';
import { focusSearch, SearchField } from '../../components/SearchField.tsx';
import { useDrafts } from '../../components/SendState.tsx';
import { navigate } from '../../navigate.ts';
import { Conversation } from '../desk/Desk.tsx';
import { DraftList } from '../desk/DraftList.tsx';
import { useKeys } from '../desk/keys.ts';
import { Account, NAMES } from '../desk/Rail.tsx';
import { type Opened, SearchResults } from '../desk/SearchResults.tsx';
import { ThreadList, useThreads } from '../desk/ThreadList.tsx';
import { Undo, type Undoable } from '../desk/Undo.tsx';
import { ChatList, useChats } from './ChatList.tsx';
import { ChatPane } from './ChatPane.tsx';
import { Lanes } from './Lanes.tsx';
import { NewSenders, Updates } from './Overview.tsx';
import { isLane, type TalkView, useTalkRoute } from './route.ts';

const FOLDER_VIEWS: [Exclude<TalkView, Lane>, string, LucideIcon][] = [
  ['drafts', 'Drafts', PenLine],
  ['sent', 'Sent', Send],
  ['archive', 'Archive', Archive],
  ['junk', 'Spam', ShieldAlert],
  ['trash', 'Bin', Trash2],
];
const LANE_NAMES = { people: 'People', updates: 'Updates', new: 'New' } as const;

export function Talk({ me }: { me: Me }) {
  const compose = useCompose();
  const [route, go] = useTalkRoute();
  const { view, id, letter } = route;
  const lane = isLane(view) ? view : null;
  const [more, setMore] = useState(false);
  const [done, setDone] = useState<Undoable | null>(null);
  const forget = useCallback(() => setDone(null), []);
  const q = useSearch();
  /** Counts the results opened, so that a conversation already open goes to the mail again. */
  const [sought, setSought] = useState(0);
  const openFound = ({ threadId, chatId, lane: tab, messageId, place }: Opened) => {
    if (place) return go({ view: place === 'spam' ? 'junk' : 'trash', id: threadId });
    if (!chatId) return go({ view: 'archive', id: threadId });
    navigate(`/talk/${tab ?? 'people'}/${chatId}`, { at: messageId ?? '' });
    setSought((n) => n + 1);
  };
  const undo = () => {
    if (!done) return;
    forget();
    done.undo().catch((error) => setDone({ ...done, said: `Not undone. ${explain(error)}` }));
  };
  useLive();
  const drafts = useDrafts();
  const spam = useQuery({ queryKey: ['unread'], queryFn: fetchUnread }).data?.junk;
  const chats = useChats(lane ?? 'people');
  const unread = chats.data?.pages[0]?.unread;
  /** The folder of mail on screen; none in a tab, or among the drafts. */
  const folder = !lane && view !== 'drafts' ? (view as Folder) : null;
  const threads = useThreads(folder ?? 'inbox');
  const show = (to: TalkView) => {
    setMore(false);
    searchFor('');
    go({ view: to });
  };
  /** The tab of a phone: the list, with the field ready. */
  const toSearch = () => {
    setMore(false);
    go({ view: 'people' });
    requestAnimationFrame(focusSearch);
  };

  /** Opens the conversation below or above the open one; with none open, the first. */
  const step = (by: number) => {
    const items = lane
      ? (chats.data?.pages.flatMap((page) => page.items) ?? [])
      : (threads.data?.pages.flatMap((page) => page.items) ?? []);
    const at = items.findIndex((item) => item.id === id);
    const next = items[at < 0 ? 0 : at + by];
    if (next) go({ view, id: next.id });
  };
  useKeys({
    j: () => step(1),
    k: () => step(-1),
    // Opens what is chosen; with nothing chosen, the first.
    Enter: () => step(0),
    'g i': () => show('people'),
    z: undo,
    c: () => compose.write(),
    '/': focusSearch,
  });

  const settings = (
    <button
      type="button"
      aria-label="Settings"
      title="Settings"
      onClick={() => navigate('/settings/notifications')}
      className="flex size-9 items-center justify-center rounded-md text-text-muted hover:bg-bg-hover hover:text-text pointer-coarse:size-11"
    >
      <SettingsIcon className="size-5" aria-hidden="true" />
    </button>
  );
  const tab = (label: string, Icon: LucideIcon, on: boolean, pick: () => void) => (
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
  const drafted = drafts.data?.length;
  /** On a phone, an open thing or the menu takes the whole screen. */
  const full = !!id || more;
  /** Tabs whose cards are beside their names, on a phone below them; not while searching. */
  const carded = !q && (lane === 'updates' || lane === 'new');

  return (
    <div className="flex h-full flex-col md:flex-row">
      <section
        aria-label={lane ? 'Conversations' : view === 'drafts' ? 'Drafts' : NAMES[folder as Folder]}
        // On a phone the tabs of updates and new senders are only its top: their cards are below.
        className={`min-h-0 flex-col border-line bg-bg-subtle md:flex md:w-85 md:shrink-0 md:flex-none md:border-r ${full ? 'hidden' : 'flex'} ${carded ? '' : 'flex-1'}`}
      >
        <header className="flex h-14 shrink-0 items-center gap-1 px-3">
          <Wordmark className="mr-auto max-md:hidden" />
          <h1 className="mr-auto px-1 text-title font-bold md:hidden">
            {lane ? LANE_NAMES[lane] : view === 'drafts' ? 'Drafts' : NAMES[folder as Folder]}
          </h1>
          <LayoutButton compact place="top-14 bottom-auto left-16 right-auto" />
          {settings}
          <Button onClick={compose.write} className="max-md:hidden">
            <PenLine className="size-4" aria-hidden="true" />
            New
          </Button>
        </header>
        <SearchField label="Search people and mail" />
        <OfflineNotice onDrafts={() => show('drafts')} />
        {q ? (
          <div className="flex min-h-0 flex-1 flex-col bg-bg">
            <SearchResults
              open={id}
              onOpen={openFound}
              onPerson={({ lane: tab, chatId }) => go({ view: tab, id: chatId })}
            />
          </div>
        ) : lane ? (
          <>
            <Lanes current={lane} unread={unread} onPick={show} />
            <div
              className={`min-h-0 flex-1 flex-col ${lane === 'people' ? 'flex' : 'hidden md:flex'}`}
            >
              <ChatList lane={lane} open={id} onOpen={(chat) => go({ view, id: chat })} />
            </div>
          </>
        ) : (
          <>
            <Button variant="link" onClick={() => show('people')} className="self-start">
              <ArrowLeft className="size-4" aria-hidden="true" />
              People
            </Button>
            <div className="flex min-h-0 flex-1 flex-col bg-bg">
              {folder ? (
                <ThreadList
                  folder={folder}
                  open={id}
                  unread={undefined}
                  onOpen={(open) => go({ view, id: open })}
                />
              ) : (
                <DraftList />
              )}
            </div>
          </>
        )}
        <nav aria-label="Folders" className="flex border-t border-line max-md:hidden">
          {FOLDER_VIEWS.map(([to, name, Icon]) => (
            <button
              key={to}
              type="button"
              aria-current={view === to ? 'page' : undefined}
              onClick={() => show(to)}
              className="flex h-14 flex-1 flex-col items-center justify-center gap-0.5 text-caption text-text-muted hover:bg-bg-hover aria-[current=page]:font-semibold aria-[current=page]:text-accent"
            >
              <Icon className="size-4" aria-hidden="true" />
              {name}
              {to === 'drafts' && drafted ? ` ${drafted}` : ''}
              {to === 'junk' && spam ? ` ${spam}` : ''}
            </button>
          ))}
        </nav>
      </section>

      {more && (
        <div className="min-h-0 flex-1 overflow-y-auto p-4 md:hidden">
          <Wordmark className="mb-4 px-2" />
          <nav aria-label="Folders" className="flex flex-col">
            {FOLDER_VIEWS.map(([to, name, Icon]) => (
              <Button key={to} variant="quiet" className="justify-start" onClick={() => show(to)}>
                <Icon className="size-4" aria-hidden="true" />
                {name}
                {to === 'junk' && spam ? (
                  <span className="ml-auto text-caption">{spam}</span>
                ) : null}
              </Button>
            ))}
          </nav>
          <div className="mt-4">
            <Account me={me} />
          </div>
        </div>
      )}

      <main
        className={`min-h-0 min-w-0 flex-1 overflow-y-auto ${more ? 'hidden md:block' : id || carded ? 'block' : 'hidden md:block'}`}
      >
        {lane && id ? (
          <ChatPane
            key={`${id} ${sought}`}
            id={id}
            letter={letter}
            onBack={() => go({ view })}
            onLetter={(message) => go({ view, id, letter: message })}
            onChat={(chat) => go({ view, id: chat })}
            onDone={setDone}
          />
        ) : folder && id ? (
          <Conversation
            key={id}
            id={id}
            folder={folder}
            onBack={() => go({ view })}
            onDone={setDone}
          />
        ) : lane === 'updates' ? (
          <Updates onOpen={(chat) => go({ view: 'updates', id: chat })} />
        ) : lane === 'new' ? (
          <NewSenders onOpen={(chat) => go({ view: 'new', id: chat })} onBlocked={setDone} />
        ) : (
          <p className="p-8 text-text-muted">
            {view === 'drafts'
              ? 'Choose a draft to go on writing it.'
              : 'Choose a conversation to read it.'}
          </p>
        )}
      </main>

      {done && <Undo done={done} onUndo={undo} onDone={forget} />}

      {!id && (
        <nav aria-label="Sections" className="flex border-t border-line md:hidden">
          {tab('People', Users, !more && view === 'people', () => show('people'))}
          {tab('Updates', Newspaper, !more && view === 'updates', () => show('updates'))}
          {tab('Search', Search, false, toSearch)}
          {tab('Write', PenLine, false, compose.write)}
          {tab('More', Ellipsis, more, () => setMore(true))}
        </nav>
      )}
    </div>
  );
}
