/** A sender's HTML, shut in a frame of its own, with an edge nothing inside can cross. */
import { useEffect, useRef, useState } from 'react';
import { frameDocument, SANDBOX } from './frame.ts';

/** Content that grows with its frame would otherwise do so for ever. */
const MOST_FITS = 40;
const TALLEST = 100_000;
const LET_GO = ['jm-fit', 'jm-wrap'];
/** Each step lays the whole mail out again: past this many elements it stays as it is. */
const MOST_REFITTED = 10_000;
/** A box lower than a line of text hides on purpose, as preview lines are hidden. */
const SHORTEST_BOX = 8;
/** A wide mail is not drawn smaller than this; past it, it scrolls sideways. */
const SMALLEST = 0.4;
/** How long after it is painted a mail that has not taken the tab down is taken to be well. */
const SETTLED_MS = 500;

export function MessageFrame({ html, onShown }: { html: string; onShown: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(0);

  useEffect(() => {
    const element = frame.current;
    const document = element?.contentDocument;
    if (!loaded || !element || !document?.body) return;
    const { documentElement: page, body } = document;
    const asSent = body.style.zoom;
    const refitted = document.getElementsByTagName('*').length <= MOST_REFITTED;
    const wide = () => page.scrollWidth > page.clientWidth + 1;
    /** The boxes that hide part of what they hold; one of no height hides it all on purpose. */
    const hidden = (box: HTMLElement) => box.scrollHeight - box.clientHeight;
    const cropped = () =>
      Array.from(body.querySelectorAll<HTMLElement>('*')).filter(
        (box) =>
          box.clientHeight >= SHORTEST_BOX &&
          hidden(box) > 1 &&
          /hidden|clip/.test(document.defaultView?.getComputedStyle(box).overflowY ?? ''),
      );
    let width = 0;
    let fits = 0;
    const fit = () => {
      if (page.clientWidth !== width) {
        // The screen was turned or resized: the mail is measured afresh.
        width = page.clientWidth;
        page.classList.remove(...LET_GO);
        body.style.zoom = asSent;
      }
      // A layout wider than the screen lets go of one thing after another (see `frame.ts`);
      // if that is not enough, the whole of it is drawn smaller.
      if (refitted && wide()) {
        const asMeant = new Map(cropped().map((box) => [box, hidden(box)]));
        for (const step of LET_GO) if (wide()) page.classList.add(step);
        if (wide()) {
          const zoom = Number(body.style.zoom) || 1;
          body.style.zoom = String(
            Math.max(SMALLEST, (zoom * page.clientWidth) / page.scrollWidth),
          );
        }
        // Narrower, a box of fixed height may have lost words it held: it grows instead.
        for (const box of cropped()) {
          if (hidden(box) <= (asMeant.get(box) ?? 0) + 1) continue;
          box.style.setProperty('height', 'auto', 'important');
          box.style.setProperty('max-height', 'none', 'important');
        }
      }
      // Room for the bar that scrolls what is still too wide.
      const bar = wide() ? 16 : 0;
      const height = Math.min(Math.ceil(page.getBoundingClientRect().height) + bar, TALLEST);
      if (element.clientHeight !== height && fits++ < MOST_FITS) {
        element.style.height = `${height}px`;
      }
    };
    const watch = new ResizeObserver(fit);
    watch.observe(page);
    watch.observe(body);
    fit();
    return () => watch.disconnect();
  }, [loaded]);

  useEffect(() => {
    if (!loaded) return;
    let timer = 0;
    // Layout comes after `load`: two frames on, it has been painted.
    let next = requestAnimationFrame(() => {
      next = requestAnimationFrame(() => {
        timer = window.setTimeout(onShown, SETTLED_MS);
      });
    });
    return () => {
      cancelAnimationFrame(next);
      window.clearTimeout(timer);
    };
  }, [loaded, onShown]);

  return (
    <div className="overflow-hidden rounded-md border border-line-strong bg-[#fff] p-3">
      <iframe
        ref={frame}
        title="Message"
        sandbox={SANDBOX}
        referrerPolicy="no-referrer"
        srcDoc={frameDocument(html, window.location.origin)}
        onLoad={() => setLoaded((count) => count + 1)}
        className="block w-full border-0"
      />
    </div>
  );
}
