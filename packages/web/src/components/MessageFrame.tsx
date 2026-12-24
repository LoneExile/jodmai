/** A sender's HTML, shut in a frame of its own, with an edge nothing inside can cross. */
import { useEffect, useRef, useState } from 'react';
import { frameDocument, SANDBOX } from './frame.ts';

/** Content that grows with its frame would otherwise do so for ever. */
const MOST_FITS = 40;
const TALLEST = 100_000;

export function MessageFrame({ html }: { html: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(0);

  useEffect(() => {
    const element = frame.current;
    const document = element?.contentDocument;
    if (!loaded || !element || !document?.body) return;
    let fits = 0;
    const fit = () => {
      const { documentElement: page } = document;
      // Room for the bar that scrolls a wide layout sideways.
      const bar = page.scrollWidth > page.clientWidth ? 16 : 0;
      const height = Math.min(Math.ceil(page.getBoundingClientRect().height) + bar, TALLEST);
      if (element.clientHeight !== height && fits++ < MOST_FITS) {
        element.style.height = `${height}px`;
      }
    };
    const watch = new ResizeObserver(fit);
    watch.observe(document.body);
    fit();
    return () => watch.disconnect();
  }, [loaded]);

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
