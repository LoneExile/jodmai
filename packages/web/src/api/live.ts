/** Keeps what is on screen current: the server says what changed, and it is asked for again. */
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { keepSoon } from '../pwa/offline.ts';

/** Asks again for what may have changed; of single messages, those named, or else all. */
export function refresh(queries: QueryClient, messages?: string[]) {
  const lists = ['threads', 'thread', 'unread', 'labels', 'drafts', 'search'];
  for (const key of [...lists, 'chats', 'chat', 'chatFiles', 'replyAddress']) {
    void queries.invalidateQueries({ queryKey: [key] });
  }
  if (!messages) void queries.invalidateQueries({ queryKey: ['message'] });
  else {
    for (const id of messages) void queries.invalidateQueries({ queryKey: ['message', id] });
  }
}

/** How long before a stream the browser has given up on is opened again. */
const AGAIN_MS = 5_000;

export function useLive() {
  const queries = useQueryClient();
  useEffect(() => {
    let events: EventSource;
    let again: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      events = new EventSource('/api/events');
      // What happened while it was closed is not told otherwise, so each opening asks again.
      events.onopen = () => {
        refresh(queries);
        keepSoon();
      };
      events.addEventListener('change', (event: MessageEvent<string>) => {
        const changes = JSON.parse(event.data) as { ref: string }[];
        refresh(
          queries,
          changes.map((change) => change.ref),
        );
        keepSoon();
      });
      events.addEventListener('reload', () => refresh(queries));
      // The browser gives up for good on any answer but the stream: an ended session, or a
      // proxy's 502 while the server restarts. Asking who we are tells which, and ends this
      // where it is the session.
      events.onerror = () => {
        if (events.readyState !== EventSource.CLOSED) return;
        void queries.invalidateQueries({ queryKey: ['me'] });
        clearTimeout(again);
        again = setTimeout(open, AGAIN_MS);
      };
    };
    open();
    return () => {
      clearTimeout(again);
      events.close();
    };
  }, [queries]);
}
