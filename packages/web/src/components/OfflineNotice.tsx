import { useQueryClient } from '@tanstack/react-query';
import { WifiOff } from 'lucide-react';
import { useOfflineSince } from '../api/kept.ts';
import { refresh } from '../api/live.ts';
import { Button } from './Button.tsx';

/** Said over the list while the server does not answer. */
export function OfflineNotice({ onDrafts }: { onDrafts(): void }) {
  const queries = useQueryClient();
  const since = useOfflineSince();
  if (since === null) return null;
  return (
    <div role="status" className="m-2 flex gap-3 rounded-lg bg-bg-subtle p-4 text-small">
      <WifiOff className="size-5 shrink-0 text-text-muted" aria-hidden="true" />
      <div className="flex flex-col gap-1">
        <p className="font-semibold">You are offline</p>
        <p className="text-text-muted">
          Showing mail saved on this device. Drafts are kept; press Send again once you are online.
        </p>
        <div className="flex items-center gap-4 pt-2">
          <Button variant="secondary" onClick={() => refresh(queries)}>
            Try again
          </Button>
          <Button variant="link" onClick={onDrafts}>
            See drafts
          </Button>
        </div>
      </div>
    </div>
  );
}
