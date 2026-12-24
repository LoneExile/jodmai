/** Says what was just done, with the way back, for a while. */
import { useEffect } from 'react';

const SHOWN_MS = 8000;

export type Undoable = { said: string; undo(): void };

export function Undo({ done, onDone }: { done: Undoable; onDone(): void }) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new thing done gets its full time
  useEffect(() => {
    const timer = setTimeout(onDone, SHOWN_MS);
    return () => clearTimeout(timer);
  }, [done, onDone]);
  return (
    <div
      role="status"
      className="fixed bottom-20 left-1/2 z-20 flex -translate-x-1/2 items-center gap-4 rounded-lg bg-text px-4 py-2 text-bg shadow-lg md:bottom-6"
    >
      <span className="whitespace-nowrap">{done.said}</span>
      <button
        type="button"
        onClick={() => {
          done.undo();
          onDone();
        }}
        className="h-9 font-semibold underline pointer-coarse:h-11"
      >
        Undo
      </button>
    </div>
  );
}
