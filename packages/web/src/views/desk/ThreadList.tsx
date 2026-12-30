import type { Folder, Listed } from '@jodmai/core/api';
import { useInfiniteQuery } from '@tanstack/react-query';
import { CircleAlert, Paperclip, Star, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { explain } from '../../api/errors.ts';
import { useOfflineSince } from '../../api/kept.ts';
import { listThreads } from '../../api/mail.ts';
import { Alert } from '../../components/Alert.tsx';
import { Button } from '../../components/Button.tsx';
import { SetupPending } from '../../components/SetupPending.tsx';
import { Avatar } from './Avatar.tsx';
import { clock, hasThai, shortTime } from './format.ts';
import { NAMES } from './Rail.tsx';
import { Address, besideName, NotTheirs, personName } from './Sender.tsx';

const EMPTY: Record<Folder, string> = {
  inbox: 'No mail yet.',
  starred: 'Nothing is starred.',
  sent: 'Nothing sent yet.',
  archive: 'The archive is empty.',
  updates: 'No updates.',
  junk: 'No spam.',
  trash: 'The bin is empty.',
};

export function Row({
  item,
  open,
  onOpen,
  tag,
}: {
  item: Listed;
  open: boolean;
  onOpen: () => void;
  /** Where it lies, when that needs saying. */
  tag?: string | undefined;
}) {
  const people = item.people.map((p) => (p.you ? 'You' : personName(p)));
  const first = people[0] ?? 'Unknown sender';
  const { marks } = item;
  // Shown by address alone, one sender's line is that address; with several in the line, or
  // beside a name the owner cannot vouch for, each address has a line of its own.
  const alone = item.people.length === 1 && !item.people[0]?.you && !item.people[0]?.name;
  const addresses = item.people.flatMap((p) => {
    const address = besideName(p) ?? (!alone && !p.name ? p.address : null);
    return !p.you && address ? [address] : [];
  });
  const subject = item.subject || (marks.attention ? '(needs attention)' : '(no subject)');
  return (
    <li>
      <button
        type="button"
        aria-current={open ? 'true' : undefined}
        onClick={onOpen}
        className={`flex w-full gap-3 rounded-lg p-3 text-left ${open ? 'bg-bg-selected' : 'hover:bg-bg-hover'}`}
      >
        <Avatar name={first} warn={marks.suspicious} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className={`flex min-w-0 flex-1 gap-1 ${item.unread ? 'font-semibold' : ''}`}>
              {alone && item.people[0]?.address ? (
                <Address address={item.people[0].address} className="min-w-0" />
              ) : (
                <span className="truncate">{people.join(', ')}</span>
              )}
              {item.count > 1 && <span className="shrink-0 text-text-muted">{item.count}</span>}
            </span>
            {item.starred && (
              <Star className="size-3.5 shrink-0 fill-current text-warn" aria-label="Starred" />
            )}
            <span
              className={`shrink-0 text-caption ${item.unread ? 'font-semibold text-accent' : 'text-text-muted'}`}
            >
              {shortTime(item.at)}
            </span>
          </span>
          {addresses.map((address) => (
            <Address key={address} address={address} className="text-caption text-text-muted" />
          ))}
          {item.people.map((p) => (
            <NotTheirs key={p.address} person={p} />
          ))}
          <span
            lang={hasThai(subject) ? 'th' : undefined}
            className={`flex items-center gap-1 ${item.unread ? 'font-semibold' : ''}`}
          >
            {(marks.suspicious || marks.unverified) && (
              <TriangleAlert className="size-4 shrink-0 text-warn" aria-label="Unverified sender" />
            )}
            {marks.attention && (
              <CircleAlert className="size-4 shrink-0 text-danger" aria-label="Needs attention" />
            )}
            <span className="truncate">{subject}</span>
            {tag && (
              <span className="shrink-0 rounded-sm bg-bg-subtle px-1 text-caption text-text-muted">
                {tag}
              </span>
            )}
            {marks.newInThread && (
              <span className="shrink-0 rounded-sm bg-warn-soft px-1 text-caption text-warn">
                new here
              </span>
            )}
          </span>
          <span className="flex items-center gap-2 text-small text-text-muted">
            <span lang={hasThai(item.preview) ? 'th' : undefined} className="truncate">
              {item.preview}
            </span>
            {item.attachments > 0 && (
              <span className="ml-auto flex shrink-0 items-center gap-1">
                <Paperclip className="size-3.5" aria-label="Files" />
                {item.attachments}
              </span>
            )}
          </span>
        </span>
      </button>
    </li>
  );
}

export const useThreads = (folder: Folder) =>
  useInfiniteQuery({
    queryKey: ['threads', folder],
    queryFn: ({ pageParam }) => listThreads(folder, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next ?? undefined,
  });

export function ThreadList({
  folder,
  open,
  unread,
  onOpen,
  notice,
}: {
  folder: Folder;
  open: string | null;
  unread: number | undefined;
  onOpen: (thread: string) => void;
  /** Said under the heading, about the whole list. */
  notice?: ReactNode;
}) {
  const list = useThreads(folder);
  const since = useOfflineSince();
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <>
      <header className="flex items-baseline justify-between px-4 pt-4 pb-2">
        <h1 className="text-heading font-semibold">{NAMES[folder]}</h1>
        {since ? (
          <span className="text-caption text-text-muted">Saved {clock(since)}</span>
        ) : (
          !!unread && <span className="text-caption text-text-muted">{unread} unread</span>
        )}
      </header>
      {notice}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {list.isError && <Alert>{explain(list.error)}</Alert>}
        {list.isPending && <p className="p-3 text-text-muted">Loading…</p>}
        {list.isSuccess && items.length === 0 && (
          <>
            <p className="p-3 text-text-muted">{EMPTY[folder]}</p>
            {folder === 'inbox' && <SetupPending className="mx-1" />}
          </>
        )}
        <ul aria-label="Conversations" className="flex flex-col gap-0.5">
          {items.map((item) => (
            <Row
              key={item.id}
              item={item}
              tag={item.blocked ? 'Blocked' : undefined}
              open={item.id === open}
              onOpen={() => onOpen(item.id)}
            />
          ))}
        </ul>
        {list.hasNextPage && (
          <div className="flex justify-center p-2">
            <Button
              variant="link"
              disabled={list.isFetchingNextPage}
              onClick={() => list.fetchNextPage()}
            >
              Load more
            </Button>
          </div>
        )}
      </div>
    </>
  );
}
