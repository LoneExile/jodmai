import type { Folder, Listed } from '@jodmai/core/api';
import { useInfiniteQuery } from '@tanstack/react-query';
import { CircleAlert, Paperclip, TriangleAlert } from 'lucide-react';
import { explain } from '../../api/errors.ts';
import { listThreads } from '../../api/mail.ts';
import { Alert } from '../../components/Alert.tsx';
import { Button } from '../../components/Button.tsx';
import { Avatar } from './Avatar.tsx';
import { hasThai, shortTime } from './format.ts';
import { NAMES } from './Rail.tsx';

const EMPTY: Record<Folder, string> = {
  inbox: 'No mail yet.',
  starred: 'Nothing is starred.',
  sent: 'Nothing sent yet.',
  archive: 'The archive is empty.',
  updates: 'No updates.',
  junk: 'No spam.',
  trash: 'The bin is empty.',
};

export const personName = (person: { name: string | null; address: string | null }) =>
  person.name || person.address || 'Unknown sender';

function Row({ item, open, onOpen }: { item: Listed; open: boolean; onOpen: () => void }) {
  const people = item.people.map((p) => (p.you ? 'You' : personName(p)));
  const first = people[0] ?? 'Unknown sender';
  const { marks } = item;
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
            {/* A sender that may be a trick is never cut short: the telling end would go. */}
            <span
              className={`min-w-0 flex-1 ${marks.suspicious ? 'break-all' : 'truncate'} ${item.unread ? 'font-semibold' : ''}`}
            >
              {people.join(', ')}
              {item.count > 1 && <span className="text-text-muted"> {item.count}</span>}
            </span>
            <span
              className={`shrink-0 text-caption ${item.unread ? 'font-semibold text-accent' : 'text-text-muted'}`}
            >
              {shortTime(item.at)}
            </span>
          </span>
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

export function ThreadList({
  folder,
  open,
  unread,
  onOpen,
}: {
  folder: Folder;
  open: string | null;
  unread: number | undefined;
  onOpen: (thread: string) => void;
}) {
  const list = useInfiniteQuery({
    queryKey: ['threads', folder],
    queryFn: ({ pageParam }) => listThreads(folder, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next ?? undefined,
  });
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <>
      <header className="flex items-baseline justify-between px-4 pt-4 pb-2">
        <h1 className="text-heading font-semibold">{NAMES[folder]}</h1>
        {!!unread && <span className="text-caption text-text-muted">{unread} unread</span>}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {list.isError && <Alert>{explain(list.error)}</Alert>}
        {list.isPending && <p className="p-3 text-text-muted">Loading…</p>}
        {list.isSuccess && items.length === 0 && (
          <p className="p-3 text-text-muted">{EMPTY[folder]}</p>
        )}
        <ul aria-label="Conversations" className="flex flex-col gap-0.5">
          {items.map((item) => (
            <Row key={item.id} item={item} open={item.id === open} onOpen={() => onOpen(item.id)} />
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
