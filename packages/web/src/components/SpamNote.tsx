/** Why the spam filter takes a mail for spam, and what the owner can say to it. */
import type { ActionRequest } from '@jodmai/core/api';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { act } from '../api/actions.ts';
import { explain } from '../api/errors.ts';
import { refresh } from '../api/live.ts';
import { Alert } from './Alert.tsx';
import { Button } from './Button.tsx';
import { NeedsServer } from './NeedsServer.tsx';

export function SpamNote({
  id,
  reasons,
  onSpam,
}: {
  id: string;
  /** Null once he has said it is not spam, or when the filter does not take it for spam. */
  reasons: string[] | undefined;
  /** Takes the conversation to Spam, where that can be done from here. */
  onSpam?: (() => void) | undefined;
}) {
  const queries = useQueryClient();
  const [undo, setUndo] = useState<ActionRequest | null>(null);
  const clear = useMutation({
    // One mail by name: whatever came since changes nothing about which one is meant.
    mutationFn: () =>
      act({ action: 'notJunk', target: { messageIds: [id] }, upTo: Number.MAX_SAFE_INTEGER }),
    onSuccess: (done) => {
      const target = { messageIds: done.changed };
      setUndo({ action: 'junk', target, upTo: done.seq, undo: true });
      return refresh(queries);
    },
  });
  const restore = useMutation({
    mutationFn: act,
    onSuccess: () => {
      setUndo(null);
      return refresh(queries);
    },
  });
  const failed = clear.error ?? restore.error;

  if (!reasons && !undo) return null;
  return (
    <NeedsServer>
      {undo ? (
        <p role="status" className="mb-4 flex items-center gap-2 text-small text-text-muted">
          Marked as not spam.
          <Button variant="link" disabled={restore.isPending} onClick={() => restore.mutate(undo)}>
            Undo
          </Button>
        </p>
      ) : (
        <div role="note" aria-label="Likely spam" className="mb-4 rounded-md bg-warn-soft p-4">
          <p className="text-small font-semibold text-warn">This looks like spam.</p>
          <ul className="list-disc pl-5 text-small break-words">
            {reasons?.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
          <div className="mt-2 flex flex-wrap gap-2">
            {onSpam && (
              <Button variant="warn" onClick={onSpam}>
                Move to spam
              </Button>
            )}
            <Button variant="secondary" disabled={clear.isPending} onClick={() => clear.mutate()}>
              Not spam
            </Button>
          </div>
        </div>
      )}
      {failed && <Alert>{explain(failed)}</Alert>}
    </NeedsServer>
  );
}
