/** The seconds in which a send can still be taken back. */

import { Send } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { NeedsServer } from './NeedsServer.tsx';

export type Pending = {
  outboxId: string;
  draftId: string;
  /** Who it goes to, in words. */
  to: string;
  /** When the time is over, by this device's clock. */
  until: number;
};

export const TOAST =
  'fixed inset-x-3 z-40 flex items-center gap-3 rounded-lg bg-text px-4 py-3 text-small text-bg shadow-lg md:right-auto md:left-58 md:w-[360px]';

type Props = { pending: Pending; onUndo(): void; onGone(): void };

export function UndoToast({ pending, onUndo, onGone }: Props) {
  const left = () => Math.ceil((pending.until - Date.now()) / 1000);
  const [seconds, setSeconds] = useState(left);
  const gone = useRef(onGone);
  gone.current = onGone;
  useEffect(() => {
    const tick = () => {
      const now = Math.ceil((pending.until - Date.now()) / 1000);
      setSeconds(now);
      if (now <= 0) gone.current();
    };
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [pending.until]);
  if (seconds <= 0) return null;
  return (
    <div role="status" className={`${TOAST} bottom-32 md:bottom-4`}>
      <Send className="size-4 shrink-0" aria-hidden="true" />
      {/* Never cut short: an address shown in part may be another one's. */}
      <span className="min-w-0 flex-1 break-words">
        Sending to {pending.to} in {seconds} s
      </span>
      <NeedsServer>
        <button type="button" onClick={onUndo} className="h-9 font-semibold underline">
          Undo
        </button>
      </NeedsServer>
    </div>
  );
}
