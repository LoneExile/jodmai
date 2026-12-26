/** A few at once: the rest wait, and past `mostWaiting` of them no more are taken. */
export function inTurn(most: number, mostWaiting: number) {
  let free = most;
  const waiting: (() => void)[] = [];
  /** A turn, given back by calling it; null when too many already wait. */
  return async (signal?: AbortSignal): Promise<(() => void) | null> => {
    if (free > 0) free--;
    else if (waiting.length >= mostWaiting) return null;
    else {
      // One that is given up while it waits leaves its place to another.
      const got = await new Promise<boolean>((turn) => {
        const mine = () => {
          signal?.removeEventListener('abort', gone);
          turn(true);
        };
        const gone = () => {
          waiting.splice(waiting.indexOf(mine), 1);
          turn(false);
        };
        waiting.push(mine);
        signal?.addEventListener('abort', gone, { once: true });
      });
      if (!got) return null;
    }
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const next = waiting.shift();
      if (next) next();
      else free++;
    };
  };
}

/** Each run begins when the one before has ended. One that failed does not stop the next. */
export function oneAfterAnother(work: () => Promise<void>, failed: (error: Error) => void) {
  let last = Promise.resolve();
  const run = (): Promise<void> => {
    const next = last.then(work);
    last = next.catch(failed);
    return next;
  };
  /** Resolves when every run asked for so far has ended. */
  run.idle = () => last;
  return run;
}
