import { useEffect, useRef } from 'react';

/** Where typing is meant for the field, not for the app. */
const TYPING = 'input, textarea, select, [contenteditable], [data-composer]';
/** How long after `g` the letter that says where to go may come. */
const CHORD_MS = 1500;

/** Runs `keys[pressed]`; two keys in a row after `g` are named together, as `g i`. */
export function useKeys(keys: Record<string, () => void>) {
  const bound = useRef(keys);
  bound.current = keys;
  useEffect(() => {
    let go = 0;
    const pressed = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      if ((event.target as Element).closest?.(TYPING)) return;
      const key = go && Date.now() - go < CHORD_MS ? `g ${event.key}` : event.key;
      go = event.key === 'g' && !go ? Date.now() : 0;
      const run = bound.current[key];
      if (!run) return;
      event.preventDefault();
      run();
    };
    window.addEventListener('keydown', pressed);
    return () => window.removeEventListener('keydown', pressed);
  }, []);
}
