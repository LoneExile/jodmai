/** Where a mail of his stands once Send was pressed. */

import type { SendState } from '@jodmai/core/api';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleAlert } from 'lucide-react';
import { useState } from 'react';
import { fetchDraft, sendDraft } from '../api/drafts.ts';
import { type Listed, listDrafts } from '../drafts/open.ts';
import { Button } from './Button.tsx';
import { useCompose } from './ComposeProvider.tsx';
import { NeedsServer } from './NeedsServer.tsx';
import { inWords } from './Recipients.tsx';
import { TOAST } from './UndoToast.tsx';

/** The server's reason as a sentence of its own. */
const sentence = (words: string) =>
  words && `${words[0]?.toUpperCase()}${words.slice(1).replace(/[.!?]?$/, '.')}`;

const NOT_DELIVERED = new Set(['bounced', 'suppressed', 'failed']);
const bounced = (send: SendState) =>
  send.recipients.filter((one) => NOT_DELIVERED.has(one.state)).map((one) => one.address);
/** Those the provider is still trying. */
const waiting = (send: SendState) =>
  send.recipients.filter((one) => one.state === 'deferred').map((one) => one.address);

export const useDrafts = () =>
  useQuery({ queryKey: ['drafts'], queryFn: listDrafts, networkMode: 'always' });

type PanelProps = {
  send: SendState;
  busy: boolean;
  onRetry(): void;
  onArrived(): void;
  onDiscard(): void;
};

/** Under the words in the composer, while a send of them needs him. */
export function SendPanel({ send, busy, onRetry, onArrived, onDiscard }: PanelProps) {
  if (send.state === 'queued' || send.state === 'sending' || send.state === 'sent') return null;
  const unknown = send.state === 'unknown';
  const not = bounced(send);
  return (
    <div role="alert" className="mx-4 mb-3 rounded-lg bg-danger-soft p-4 text-small">
      <p className="flex items-center gap-2 font-semibold text-danger">
        <CircleAlert className="size-4" aria-hidden="true" />
        {unknown ? 'This may already have been sent' : 'Not sent'}
      </p>
      {/* However many it names, the buttons below stay in reach. */}
      <p className="mt-1 max-h-32 overflow-y-auto break-words">
        {sentence(send.reason ?? 'the mail provider did not take it')}
        {not.length > 0 && ` Not delivered to ${not.join(', ')}.`}{' '}
        {unknown
          ? 'Ask them before sending it again.'
          : 'Your message is safe in Drafts: change it and send, or try again.'}
      </p>
      <NeedsServer>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button variant="secondary" disabled={busy} onClick={onRetry}>
            {unknown ? 'Send again' : 'Retry'}
          </Button>
          {unknown ? (
            <Button variant="link" disabled={busy} onClick={onArrived}>
              It arrived
            </Button>
          ) : (
            <Button variant="link" disabled={busy} onClick={onDiscard}>
              Discard this send
            </Button>
          )}
        </div>
      </NeedsServer>
    </div>
  );
}

/** Beside a mail of his in its conversation. */
export function SendLine({ send }: { send: SendState }) {
  const compose = useCompose();
  const not = bounced(send);
  if (send.state === 'sent') {
    const yet = waiting(send);
    return (
      <>
        {yet.length > 0 && (
          <p className="mb-3 text-small text-warn">
            Not delivered yet to {yet.join(', ')}. It is being tried again.
          </p>
        )}
        {not.length > 0 && (
          <p className="mb-3 text-small text-danger">Not delivered to {not.join(', ')}.</p>
        )}
      </>
    );
  }
  const words = {
    queued: 'Waiting to be sent.',
    sending: 'Being sent…',
    failed: `Not sent. ${sentence(send.reason ?? '')}`,
    unknown: 'This may or may not have been sent.',
  }[send.state];
  return (
    <p className="mb-3 flex flex-wrap items-center gap-x-3 text-small">
      <span className={send.state === 'failed' || send.state === 'unknown' ? 'text-danger' : ''}>
        {words}
      </span>
      <NeedsServer>
        {send.state === 'queued' && (
          <Button variant="link" onClick={() => compose.undo(send.outboxId, send.draftId)}>
            Undo
          </Button>
        )}
      </NeedsServer>
      {(send.state === 'failed' || send.state === 'unknown') && (
        <Button variant="link" onClick={() => compose.open(send.draftId)}>
          Open draft
        </Button>
      )}
    </p>
  );
}

const SEEN = 'jodmai.failures-seen';
const seen = (): string[] => JSON.parse(sessionStorage.getItem(SEEN) ?? '[]') as string[];
// A few words, however many it is for: the buttons beside them stay within reach.
const name = (draft: Listed) => inWords(draft.to) || 'no one';

/** A mail that did not go is never left for him to find out. */
export function Failures() {
  const compose = useCompose();
  const queries = useQueryClient();
  const drafts = useDrafts();
  const [dismissed, setDismissed] = useState(seen);
  const draft = drafts.data?.find(
    (one) =>
      (one.state === 'failed' || one.state === 'unknown') &&
      one.key !== compose.writing &&
      !dismissed.includes(one.key),
  );
  if (!draft) return null;
  const close = () => {
    const all = [...dismissed, draft.key];
    sessionStorage.setItem(SEEN, JSON.stringify(all));
    setDismissed(all);
  };
  /** The failed send left the draft open: it goes again as it stands, with time to undo. */
  const retry = async () => {
    // Words only this browser has would be left out: they are looked at first.
    if (draft.here) return compose.open(draft.key);
    try {
      const { version } = await fetchDraft(draft.key);
      const queued = await sendDraft(draft.key, version);
      compose.sent({
        outboxId: queued.outboxId,
        draftId: draft.key,
        to: name(draft),
        until: Date.now() + queued.seconds * 1000,
      });
    } catch {
      compose.open(draft.key);
    }
    void queries.invalidateQueries({ queryKey: ['drafts'] });
  };
  return (
    <div role="alert" className={`${TOAST} bottom-48 md:bottom-20`}>
      <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
      <button
        type="button"
        onClick={() => compose.open(draft.key)}
        className="min-w-0 flex-1 text-left break-words"
      >
        {draft.state === 'failed' ? 'Could not send to ' : 'May not have been sent to '}
        {name(draft)}
      </button>
      <NeedsServer>
        {draft.state === 'failed' && (
          <button type="button" onClick={retry} className="h-9 font-semibold underline">
            Retry
          </button>
        )}
      </NeedsServer>
      <button type="button" onClick={close} className="h-9 underline">
        Close
      </button>
    </div>
  );
}
