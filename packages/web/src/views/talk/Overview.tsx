/** What a tab shows before a conversation is chosen: updates as cards, and new senders to judge. */

import type { ChatListed } from '@jodmai/core/api';
import { useQueryClient } from '@tanstack/react-query';
import { Archive, Check, Newspaper, ShieldBan, TriangleAlert, User } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { act } from '../../api/actions.ts';
import { acceptPerson, changeChat } from '../../api/chats.ts';
import { refresh } from '../../api/live.ts';
import { Alert } from '../../components/Alert.tsx';
import { Button } from '../../components/Button.tsx';
import { NeedsServer } from '../../components/NeedsServer.tsx';
import { why } from '../../components/why.ts';
import { hasThai, shortTime } from '../desk/format.ts';
import type { Undoable } from '../desk/Undo.tsx';
import { block } from './block.ts';
import { ChatAvatar } from './ChatAvatar.tsx';
import { More, useChats } from './ChatList.tsx';
import { chatTitle } from './naming.ts';

/** Runs what a card asks, and says what did not happen. */
function useDoing() {
  const queries = useQueryClient();
  const [problem, setProblem] = useState('');
  const does = (what: () => Promise<unknown>) => {
    setProblem('');
    what()
      .catch((error) => setProblem(why(error)))
      .finally(() => refresh(queries));
  };
  return { does, problem };
}

function Page({
  title,
  aside,
  children,
}: {
  title: string;
  aside: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <div className="flex min-h-14 flex-wrap items-center gap-x-4 border-b border-line px-4 md:min-h-16 md:px-6">
        <h1 className="text-heading font-semibold max-md:sr-only">{title}</h1>
        <div className="ml-auto flex flex-wrap items-center gap-4">{aside}</div>
      </div>
      <div className="mx-auto flex max-w-180 flex-col gap-3 p-3 md:p-5">{children}</div>
    </>
  );
}

function Head({ chat, address }: { chat: ChatListed; address?: string | null }) {
  const title = chatTitle(chat);
  return (
    <span className="flex items-center gap-3">
      <ChatAvatar chat={chat} warn={chat.marks?.suspicious ?? false} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 font-semibold">
          {chat.unread > 0 && (
            <span
              role="img"
              aria-label="Unread"
              className="size-2 shrink-0 rounded-full bg-accent"
            />
          )}
          <span className="truncate">{title}</span>
        </span>
        {address && address !== title && (
          <span className="block text-caption break-all text-text-muted">{address}</span>
        )}
      </span>
      <span className="text-caption text-text-muted">{shortTime(chat.lastAt)}</span>
    </span>
  );
}

function Says({ chat }: { chat: ChatListed }) {
  return (
    <>
      <span
        lang={hasThai(chat.subject) ? 'th' : undefined}
        className="block text-heading font-semibold break-words"
      >
        {chat.subject || '(no subject)'}
      </span>
      <span
        lang={hasThai(chat.preview) ? 'th' : undefined}
        className="line-clamp-2 text-small text-text-muted"
      >
        {chat.preview}
      </span>
    </>
  );
}

export function Updates({ onOpen }: { onOpen(id: string): void }) {
  const list = useChats('updates');
  const chats = list.data?.pages.flatMap((page) => page.items) ?? [];
  const seq = list.data?.pages[0]?.seq ?? 0;
  const { does, problem } = useDoing();
  // All of them, not only the ones loaded, as far as the mail that was here when he pressed.
  const all = (action: 'read' | 'archive') =>
    does(async () => {
      let data = list.data;
      while (data?.pages.at(-1)?.next) {
        data = (await list.fetchNextPage({ throwOnError: true })).data;
      }
      for (const chat of data?.pages.flatMap((page) => page.items) ?? []) {
        await act({ action, target: { chatId: chat.id }, upTo: seq });
      }
    });
  return (
    <Page
      title="Updates"
      aside={
        chats.length > 0 && (
          <NeedsServer>
            <Button variant="link" onClick={() => all('read')}>
              <Check className="size-4" aria-hidden="true" />
              Mark all read
            </Button>
            <Button variant="link" onClick={() => all('archive')}>
              <Archive className="size-4" aria-hidden="true" />
              Archive all
            </Button>
          </NeedsServer>
        )
      }
    >
      {problem && <Alert>{problem}</Alert>}
      {list.data && chats.length === 0 && <p className="text-text-muted">No updates.</p>}
      <ul aria-label="Updates" className="flex flex-col gap-3">
        {chats.map((chat) => (
          <li key={chat.id}>
            <button
              type="button"
              onClick={() => onOpen(chat.id)}
              className="flex w-full flex-col gap-1 rounded-lg border border-line p-4 text-left hover:bg-bg-hover"
            >
              <Head chat={chat} />
              <Says chat={chat} />
            </button>
          </li>
        ))}
      </ul>
      <More list={list} />
    </Page>
  );
}

function Judge({
  chat,
  seq,
  does,
  onOpen,
  onBlocked,
}: {
  chat: ChatListed;
  seq: number;
  does(what: () => Promise<unknown>): void;
  onOpen(): void;
  onBlocked(done: Undoable): void;
}) {
  const queries = useQueryClient();
  const people = chat.members.flatMap((member) => (member.personId ? [member.personId] : []));
  const only = chat.members.length === 1 ? chat.members[0] : undefined;
  const failed = chat.kind === 'unverified';
  const trick = failed || (chat.marks?.suspicious ?? false);
  const accept = () =>
    does(async () => {
      for (const id of people) await acceptPerson(id);
    });
  const spam = () => does(() => act({ action: 'junk', target: { chatId: chat.id }, upTo: seq }));
  return (
    <li className="flex flex-col gap-3 rounded-lg border border-line p-4">
      <Head chat={chat} address={only?.address} />
      <button type="button" onClick={onOpen} className="flex flex-col gap-1 text-left">
        <Says chat={chat} />
      </button>
      <NeedsServer>
        {trick ? (
          <div className="flex flex-col gap-2 rounded-md bg-warn-soft p-4 text-small">
            <p className="flex items-center gap-2 font-semibold text-warn">
              <TriangleAlert className="size-4" aria-hidden="true" />
              This message may be a trick.
            </p>
            <p>
              {failed
                ? 'It claims to be from somebody it did not come from.'
                : 'Look at the address before you believe what it says.'}
            </p>
            <div className="flex flex-wrap gap-3">
              <Button onClick={spam}>Move to spam</Button>
              {!failed && people.length > 0 && (
                <Button variant="link" onClick={accept}>
                  I know this sender
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {chat.kind === 'newcomer' ? (
              <p className="w-full text-small text-text-muted">
                Writes into a conversation they take no part in.
              </p>
            ) : (
              <>
                {people.length > 0 && (
                  <Button onClick={accept}>
                    <User className="size-4" aria-hidden="true" />
                    Add to People
                  </Button>
                )}
                <Button
                  variant="secondary"
                  onClick={() => does(() => changeChat(chat.id, { lane: 'updates' }))}
                >
                  <Newspaper className="size-4" aria-hidden="true" />
                  Send to Updates
                </Button>
              </>
            )}
            {only?.personId && (
              <Button
                variant="link"
                onClick={() => {
                  const sure = `Block ${chatTitle(chat)}? Their mail then goes to spam.`;
                  if (window.confirm(sure)) {
                    const id = only.personId as string;
                    does(() => block(queries, id, chatTitle(chat)).then(onBlocked));
                  }
                }}
              >
                <ShieldBan className="size-4" aria-hidden="true" />
                Block
              </Button>
            )}
          </div>
        )}
      </NeedsServer>
    </li>
  );
}

export function NewSenders({
  onOpen,
  onBlocked,
}: {
  onOpen(id: string): void;
  onBlocked(done: Undoable): void;
}) {
  const list = useChats('new');
  const chats = list.data?.pages.flatMap((page) => page.items) ?? [];
  const seq = list.data?.pages[0]?.seq ?? 0;
  const { does, problem } = useDoing();
  return (
    <Page
      title="New senders"
      aside={
        <p className="text-small text-text-muted">Nobody here can reach People until you say so.</p>
      }
    >
      {problem && <Alert>{problem}</Alert>}
      {list.data && chats.length === 0 && <p className="text-text-muted">Nobody new.</p>}
      <ul aria-label="New senders" className="flex flex-col gap-3">
        {chats.map((chat) => (
          <Judge
            key={chat.id}
            chat={chat}
            seq={seq}
            does={does}
            onOpen={() => onOpen(chat.id)}
            onBlocked={onBlocked}
          />
        ))}
      </ul>
      <More list={list} />
    </Page>
  );
}
