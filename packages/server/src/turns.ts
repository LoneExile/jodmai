/** A few at once: the rest wait, and past `mostWaiting` of them no more are taken. */
export function inTurn(most: number, mostWaiting: number) {
  let free = most;
  const waiting: (() => void)[] = [];
  /** A turn, given back by calling it; null when too many already wait. */
  return async (): Promise<(() => void) | null> => {
    if (free > 0) free--;
    else if (waiting.length >= mostWaiting) return null;
    else await new Promise<void>((turn) => waiting.push(turn));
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
