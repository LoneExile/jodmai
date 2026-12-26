/**
 * What a search found, in place of the list of mail: a line for each conversation, newest first,
 * and the files of that name. Talk has the people first. What lies in Spam or Bin is looked at
 * when asked for, and says so.
 */
import type { Found, FoundFile, FoundPerson } from '@jodmai/core/api';
import { asks, parseQuery } from '@jodmai/core/search';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { ApiError } from '../../api/client.ts';
import { explain } from '../../api/errors.ts';
import { searchFor, searchMail, useSearch } from '../../api/search.ts';
import { Alert } from '../../components/Alert.tsx';
import { Button } from '../../components/Button.tsx';
import { focusSearch } from '../../components/SearchField.tsx';
import { FileCard } from '../talk/FileCard.tsx';
import { Avatar } from './Avatar.tsx';
import { shortTime } from './format.ts';
import { Address, personName } from './Sender.tsx';
import { Row } from './ThreadList.tsx';

/** How long typing pauses before the server is asked. */
const PAUSE_MS = 200;
const FILTERS = /\b(?:from|after|before):(?:"[^"]*"?|\S*)|\bhas:attachment\b/gi;
const PLACES = { spam: 'Spam', bin: 'Bin' } as const;
/** Where it lies; in Spam because he blocked the sender, it says that: clear beats short. */
const lies = ({ place, blocked }: Pick<Found, 'place' | 'blocked'>) =>
  place ? (blocked ? 'Blocked' : PLACES[place]) : undefined;

/** What a result opens: its thread, or in Talk its conversation at that mail. */
export type Opened = Pick<Found, 'chatId' | 'lane' | 'place'> & {
  threadId: string;
  messageId?: string;
};

const without = (q: string, part: RegExp) => q.replace(part, '').replace(/\s+/g, ' ').trim();
const adding = (q: string, part: string) => `${q.trim()} ${part}`.trim();

function Chip({
  on,
  children,
  ...button
}: {
  on: boolean;
  children: ReactNode;
  onClick?: () => void;
  popoverTarget?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      className="h-8 rounded-full px-3 text-small text-text-muted hover:bg-bg-hover aria-pressed:border aria-pressed:border-line aria-pressed:bg-bg aria-pressed:font-semibold aria-pressed:text-text pointer-coarse:h-11"
      {...button}
    >
      {children}
    </button>
  );
}

function Filters({ q }: { q: string }) {
  const query = parseQuery(q);
  const day = (name: 'after' | 'before', value: string) => {
    const rest = without(q, new RegExp(`\\b${name}:\\S*`, 'gi'));
    searchFor(value ? adding(rest, `${name}:${value}`) : rest);
  };
  const narrowed =
    query.from.length > 0 || query.attachment || query.after !== null || query.before !== null;
  return (
    <fieldset aria-label="Narrow the search" className="flex gap-1 px-1 pb-2">
      <Chip on={!narrowed} onClick={() => searchFor(without(q, FILTERS))}>
        Everything
      </Chip>
      <Chip
        on={query.from.length > 0}
        onClick={() => {
          searchFor(`${q.trim()} from:`);
          focusSearch();
        }}
      >
        From
      </Chip>
      <Chip on={query.after !== null || query.before !== null} popoverTarget="search-days">
        Date
      </Chip>
      <Chip
        on={query.attachment}
        onClick={() =>
          searchFor(
            query.attachment ? without(q, /\bhas:attachment\b/gi) : adding(q, 'has:attachment'),
          )
        }
      >
        Has files
      </Chip>
      <div
        id="search-days"
        popover="auto"
        className="m-auto flex-col gap-3 rounded-lg border border-line bg-bg p-4 text-text shadow-lg open:flex"
      >
        {(
          [
            ['after', 'From day'],
            ['before', 'Before day'],
          ] as const
        ).map(([name, label]) => (
          <label key={name} className="flex items-center justify-between gap-3 text-small">
            {label}
            <input
              type="date"
              value={query[name] ?? ''}
              onChange={(event) => day(name, event.target.value)}
              className="h-9 rounded-md border border-line-strong bg-bg px-2 pointer-coarse:h-11"
            />
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const Heading = ({ children }: { children: ReactNode }) => (
  <h2 className="px-3 pt-3 pb-1 text-caption font-semibold text-text-muted">{children}</h2>
);

function People({
  people,
  onOpen,
}: {
  people: FoundPerson[];
  onOpen: (person: FoundPerson) => void;
}) {
  return (
    <ul aria-label="People found" className="flex flex-col gap-0.5">
      {people.map((found) => (
        <li key={found.personId}>
          <button
            type="button"
            onClick={() => onOpen(found)}
            className="flex w-full items-center gap-3 rounded-lg p-3 text-left hover:bg-bg-hover"
          >
            <Avatar name={personName(found.person)} />
            <span className="min-w-0 flex-1">
              {found.person.name && <span className="block truncate">{found.person.name}</span>}
              {found.person.address && (
                <Address address={found.person.address} className="text-small text-text-muted" />
              )}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Files({ files }: { files: FoundFile[] }) {
  return (
    <ul aria-label="Files found" className="flex flex-col gap-2 px-3">
      {files.map((file) => (
        <li key={file.id}>
          <FileCard
            file={file}
            note={[
              `from ${personName(file.from)}`,
              shortTime(file.at),
              ...(file.place ? [file.blocked ? 'Blocked' : `in ${PLACES[file.place]}`] : []),
            ].join(', ')}
          />
        </li>
      ))}
    </ul>
  );
}

/** A search that was not run says why in the server's own words. */
const told = (error: unknown) =>
  error instanceof ApiError && (error.status === 422 || error.status === 503)
    ? error.message
    : explain(error);

export function SearchResults({
  open,
  onOpen,
  onPerson,
}: {
  open: string | null;
  onOpen: (opened: Opened) => void;
  /** Talk lists the people found. */
  onPerson?: (person: FoundPerson) => void;
}) {
  const q = useSearch();
  const [asked, setAsked] = useState(q);
  useEffect(() => {
    const wait = setTimeout(() => setAsked(q), PAUSE_MS);
    return () => clearTimeout(wait);
  }, [q]);
  const list = useInfiniteQuery({
    queryKey: ['search', asked],
    queryFn: ({ pageParam, signal }) => searchMail(asked, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next ?? undefined,
    placeholderData: keepPreviousData,
  });
  const query = parseQuery(q);
  if (!asks(query)) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        <p className="p-3 text-text-muted">Type what to look for.</p>
      </div>
    );
  }
  const first = list.data?.pages[0];
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  const people = onPerson ? (first?.people ?? []) : [];
  const files = first?.files ?? [];
  const nothing = list.isSuccess && items.length + people.length + files.length === 0;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
      <header className="flex items-baseline justify-between px-2 pt-3 pb-2">
        <h1 className="text-ui font-semibold" aria-live="polite">
          {list.isSuccess
            ? `${items.length}${list.hasNextPage ? '+' : ''} ${items.length === 1 ? 'conversation' : 'conversations'}`
            : 'Searching…'}
        </h1>
        <span className="text-caption text-text-muted">Newest first</span>
      </header>
      <Filters q={q} />
      {query.in !== 'mail' && (
        <p className="px-3 pb-2 text-small text-text-muted">
          {query.in === 'anywhere'
            ? 'Spam and Bin are included.'
            : `Looking in ${PLACES[query.in]} only.`}{' '}
          <Button variant="link" onClick={() => searchFor(without(q, /\bin:\S*/gi))}>
            Leave them out
          </Button>
        </p>
      )}
      {list.isError && <Alert>{told(list.error)}</Alert>}
      {nothing && <p className="p-3 text-text-muted">No mail matches. Try fewer words.</p>}
      {people.length > 0 && onPerson && (
        <>
          <Heading>People</Heading>
          <People people={people} onOpen={onPerson} />
          <Heading>Messages</Heading>
        </>
      )}
      <ul aria-label="Search results" className="flex flex-col gap-0.5">
        {items.map((item) => (
          <Row
            key={item.messageId}
            item={item}
            tag={lies(item)}
            open={item.id === open || item.chatId === open}
            onOpen={() =>
              onOpen({
                threadId: item.id,
                chatId: item.chatId,
                lane: item.lane,
                messageId: item.messageId,
                place: item.place,
              })
            }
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
      {files.length > 0 && (
        <>
          <Heading>
            {onPerson ? 'Files' : `Files named “${parseQuery(asked).words.join(' ')}”`}
          </Heading>
          <Files files={files} />
        </>
      )}
      {!!first?.away && (
        <p className="px-3 pt-3 text-small text-text-muted">
          {first.away === 1 ? '1 mail' : `${first.away} mails`} in Spam or Bin{' '}
          {first.away === 1 ? 'matches' : 'match'} too.{' '}
          <Button variant="link" onClick={() => searchFor(adding(q, 'in:anywhere'))}>
            Show
          </Button>
        </p>
      )}
    </div>
  );
}
