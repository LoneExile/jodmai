import { useEffect, useRef } from 'react';

/** Where typing is meant for the field, or for a window over the app, not for the app. */
export const TYPING = 'input, textarea, select, [contenteditable], [data-composer], dialog';
/**
 * What takes the keys while it is there, wherever the focus is, on nothing at all included: a
 * mail being written, a window, a menu, a line that holds words. Only its own keys work then.
 */
const HELD = '[role="dialog"], dialog[open], [role="menu"], [popover]:popover-open, [data-writing]';
export const held = () => document.querySelector(HELD) !== null;
/** What Enter presses by itself. */
const PRESSED = 'a, button, summary, [role="option"]';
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
      const target = event.target as Element;
      if (target.closest?.(TYPING) || held()) return;
      if (event.key === 'Enter' && target.closest?.(PRESSED)) return;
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
