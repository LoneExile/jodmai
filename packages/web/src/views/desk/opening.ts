/**
 * Which mail is being laid out. A mark that is still there later means the tab never came
 * back from it: it crashed, or hung until it was closed. Such a mail is not laid out again
 * unless the reader asks for it, so that a conversation can never keep the app from opening.
 */
import { useCallback, useLayoutEffect, useState } from 'react';

export function useOpening(id: string) {
  const mark = `jodmai.opening.${id}`;
  const [state, setState] = useState<'asking' | 'open' | 'held'>('asking');
  const [attempt, setAttempt] = useState(0);

  // The mark is written in a commit of its own, before anything of the mail is built.
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again for each attempt
  useLayoutEffect(() => {
    if (localStorage.getItem(mark) !== null) {
      setState('held');
      return;
    }
    localStorage.setItem(mark, '');
    setState('open');
    // Left by the reader's own choice, so the tab is well.
    return () => localStorage.removeItem(mark);
  }, [mark, attempt]);

  return {
    state,
    /** It is on the screen and the tab still answers. */
    shown: useCallback(() => localStorage.removeItem(mark), [mark]),
    retry: () => {
      localStorage.removeItem(mark);
      setState('asking');
      setAttempt((count) => count + 1);
    },
  };
}
