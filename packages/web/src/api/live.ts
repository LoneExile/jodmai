/** Keeps what is on screen current: the server says what changed, and it is asked for again. */
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

/** Asks again for what may have changed; of single messages, those named, or else all. */
export function refresh(queries: QueryClient, messages?: string[]) {
  for (const key of ['threads', 'thread', 'unread', 'labels']) {
    void queries.invalidateQueries({ queryKey: [key] });
  }
  if (!messages) void queries.invalidateQueries({ queryKey: ['message'] });
  else {
    for (const id of messages) void queries.invalidateQueries({ queryKey: ['message', id] });
  }
}

export function useLive() {
  const queries = useQueryClient();
  useEffect(() => {
    const events = new EventSource('/api/events');
    // What happened while it was closed is not told otherwise, so each opening asks again.
    events.onopen = () => refresh(queries);
    events.addEventListener('change', (event: MessageEvent<string>) => {
      const changes = JSON.parse(event.data) as { ref: string }[];
      refresh(
        queries,
        changes.map((change) => change.ref),
      );
    });
    events.addEventListener('reload', () => refresh(queries));
    // Closed for good means the server refused: the session has ended.
    events.onerror = () => {
      if (events.readyState === EventSource.CLOSED) {
        void queries.invalidateQueries({ queryKey: ['me'] });
      }
    };
    return () => events.close();
  }, [queries]);
}
