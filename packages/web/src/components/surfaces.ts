/** What opens over the mail, or holds what is being written. */
import { type RefObject, useEffect, useRef } from 'react';

/** A menu or small window closes at Escape and at a press outside it, wherever the focus is. */
export function useDismiss(open: boolean, box: RefObject<Element | null>, close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!box.current?.contains(event.target as Node)) latest.current();
    };
    const pressed = (event: KeyboardEvent) => {
      if (event.key === 'Escape') latest.current();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', pressed);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', pressed);
    };
  }, [open, box]);
}

/**
 * The ref of what is written in. The focus stays there when a button goes with what it removes,
 * or is switched off while it works: else it falls to nowhere, and whoever uses a keyboard or
 * a screen reader has to find their way back from the top of the page.
 */
export function keepFocus(surface: HTMLElement | null) {
  if (!surface) return;
  let within = surface.contains(document.activeElement);
  const entered = (event: Event) => {
    within = surface.contains(event.target as Node);
  };
  const pressed = (event: Event) => {
    if (!surface.contains(event.target as Node)) within = false;
  };
  const left = (event: FocusEvent) => {
    const from = event.target as Element;
    if (event.relatedTarget) return;
    // What is still there and usable was left on purpose.
    queueMicrotask(() => {
      if (from.isConnected && !from.matches(':disabled')) within = false;
    });
  };
  const back = () => {
    const at = document.activeElement;
    const lost = !at || at === document.body || (surface.contains(at) && at.matches(':disabled'));
    if (within && lost) surface.focus({ preventScroll: true });
  };
  const seen = new MutationObserver(back);
  seen.observe(surface, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['disabled'],
  });
  document.addEventListener('focusin', entered);
  document.addEventListener('pointerdown', pressed, true);
  surface.addEventListener('focusout', left);
  return () => {
    seen.disconnect();
    document.removeEventListener('focusin', entered);
    document.removeEventListener('pointerdown', pressed, true);
    surface.removeEventListener('focusout', left);
  };
}
