/** Says what was just done, with the way back, for a while. */

import { useEffect } from 'react';
import { NeedsServer } from '../../components/NeedsServer.tsx';

const SHOWN_MS = 8000;

export type Undoable = { said: string; undo(): Promise<unknown> };

export function Undo({ done, onUndo, onDone }: { done: Undoable; onUndo(): void; onDone(): void }) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new thing done gets its full time
  useEffect(() => {
    const timer = setTimeout(onDone, SHOWN_MS);
    return () => clearTimeout(timer);
  }, [done, onDone]);
  return (
    <div
      role="status"
      className="fixed bottom-20 left-1/2 z-20 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-4 rounded-lg bg-text px-4 py-2 text-bg shadow-lg md:bottom-6"
    >
      <span>{done.said}</span>
      <NeedsServer>
        <button
          type="button"
          onClick={onUndo}
          className="h-9 font-semibold underline pointer-coarse:h-11"
        >
          Undo
        </button>
      </NeedsServer>
    </div>
  );
}
