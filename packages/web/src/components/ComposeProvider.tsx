/**
 * Writing, wherever he is: the composer, the time to undo, and word of a mail that did not
 * go. A reload opens what was open.
 */
import type { ReplyMode } from '@jodmai/core/reply';
import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { ApiError } from '../api/client.ts';
import { actOnSend, fetchDraft, startReply } from '../api/drafts.ts';
import { startDraft, syncDrafts } from '../drafts/open.ts';
import { Composer } from './Composer.tsx';
import { Failures } from './SendState.tsx';
import { type Pending, UndoToast } from './UndoToast.tsx';
import { why } from './why.ts';

export type Compose = {
  write(): void;
  /** A send was queued from outside the composer: its time to undo is shown. */
  sent(pending: Pending): void;
  reply(messageId: string, mode: ReplyMode): void;
  open(key: string): void;
  undo(outboxId: string, draftId: string): void;
  /** Says which draft is being written in place, outside the composer: nothing else saves it. */
  hold(key: string | null): void;
  /** The draft in the composer, if one is open. */
  writing: string | null;
};

const Context = createContext<Compose | null>(null);

export function useCompose(): Compose {
  const compose = use(Context);
  if (!compose) throw new Error('no composer here');
  return compose;
}

const WRITING = 'jodmai.writing';
const SENDING = 'jodmai.sending';

function kept<T>(name: string): T | null {
  try {
    return JSON.parse(sessionStorage.getItem(name) ?? 'null') as T | null;
  } catch {
    return null;
  }
}
function keep(name: string, value: unknown) {
  if (value === null) sessionStorage.removeItem(name);
  else sessionStorage.setItem(name, JSON.stringify(value));
}

type Writing = { instance: number; key: string; fresh: boolean };

export function ComposeProvider({ children }: { children: ReactNode }) {
  const queries = useQueryClient();
  const [writing, setWriting] = useState<Writing | null>(() => {
    const key = kept<string>(WRITING);
    return key ? { instance: 0, key, fresh: false } : null;
  });
  const [pending, setPending] = useState<Pending | null>(() => kept<Pending>(SENDING));
  const [failed, setFailed] = useState('');
  const count = useRef(0);
  const busy = useRef(false);
  /** Saves and closes what is open, before something else takes its place. */
  const closer = useRef<(() => Promise<boolean>) | null>(null);
  const current = useRef(writing);
  current.current = writing;
  const held = useRef<string | null>(null);

  useEffect(() => keep(WRITING, writing?.key ?? null), [writing]);
  useEffect(() => keep(SENDING, pending), [pending]);

  const lists = useCallback(() => {
    void queries.invalidateQueries({ queryKey: ['drafts'] });
  }, [queries]);

  useEffect(() => {
    const sync = () => {
      void syncDrafts(new Set([current.current?.key ?? null, held.current]))
        .catch(() => {})
        .finally(lists);
    };
    sync();
    window.addEventListener('online', sync);
    return () => window.removeEventListener('online', sync);
  }, [lists]);

  const open = async (key: string, fresh = false) => {
    if (current.current?.key === key) return;
    if ((await closer.current?.()) === false) return;
    setWriting({ instance: ++count.current, key, fresh });
  };

  /** One at a time: a second press does not make a second draft. */
  const begin = async (start: () => Promise<string>) => {
    if (busy.current) return;
    busy.current = true;
    setFailed('');
    try {
      await open(await start(), true);
    } catch (error) {
      setFailed(why(error));
    } finally {
      busy.current = false;
    }
  };

  const undo = async (outboxId: string, draftId: string) => {
    setFailed('');
    const over = () => setPending((now) => (now?.outboxId === outboxId ? null : now));
    try {
      await actOnSend(outboxId, 'cancel');
    } catch (error) {
      // Unheard, the button stays for another try while there is time.
      if (!(error instanceof ApiError)) return setFailed(`Not undone yet. ${why(error)}`);
      // "Not now" can also answer a second press, when the first one's answer was lost.
      const draft = await fetchDraft(draftId).catch(() => null);
      if (!draft || draft.send) {
        over();
        return setFailed('Too late to undo: it is on its way.');
      }
    }
    over();
    await open(draftId);
    lists();
  };

  const compose: Compose = {
    write: () => void begin(startDraft),
    sent: (queued) => {
      setPending(queued);
      lists();
    },
    reply: (messageId, mode) => void begin(async () => (await startReply(messageId, mode)).id),
    open: (key) => void open(key),
    undo: (outboxId, draftId) => void undo(outboxId, draftId),
    hold: (key) => {
      held.current = key;
    },
    writing: writing?.key ?? null,
  };

  return (
    <Context value={compose}>
      {children}
      {writing && (
        <Composer
          key={writing.instance}
          draftKey={writing.key}
          fresh={writing.fresh}
          closer={closer}
          onKey={(key) => setWriting((now) => now && { ...now, key })}
          onClose={() => {
            setWriting(null);
            lists();
          }}
          onSent={(sent) => {
            setPending(sent);
            setWriting(null);
            lists();
          }}
        />
      )}
      {pending && (
        <UndoToast
          key={pending.outboxId}
          pending={pending}
          onUndo={() => void undo(pending.outboxId, pending.draftId)}
          onGone={() => setPending(null)}
        />
      )}
      <Failures />
      {failed && (
        <div className="fixed inset-x-3 top-3 z-40 mx-auto max-w-sm rounded-lg bg-text p-3 text-small text-bg shadow-lg">
          <p role="alert" className="flex items-center gap-3">
            <span className="min-w-0 flex-1">{failed}</span>
            <button type="button" onClick={() => setFailed('')} className="font-semibold underline">
              Close
            </button>
          </p>
        </div>
      )}
    </Context>
  );
}
