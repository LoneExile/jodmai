/** A sender's HTML, shut in a frame of its own. */
import anuphan400 from '@fontsource/anuphan/400.css?inline';
import anuphan600 from '@fontsource/anuphan/600.css?inline';
import looped400 from '@fontsource/ibm-plex-sans-thai-looped/thai-400.css?inline';
import looped700 from '@fontsource/ibm-plex-sans-thai-looped/thai-700.css?inline';
import { useEffect, useRef, useState } from 'react';

/** Nothing but what our own server holds, and no script at all. */
const POLICY =
  "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self'";

/** Never `allow-scripts`: with it, `allow-same-origin` would hand the mail the app. */
const SANDBOX = 'allow-same-origin allow-popups allow-popups-to-escape-sandbox';

// The mail's own styles come after these and win.
const BASE = `
  html, body { margin: 0; padding: 0; height: auto !important; background: #fff; color: #14171f; }
  body { font: 15px/26px "IBM Plex Sans Thai Looped", "Anuphan", system-ui, sans-serif;
    overflow-wrap: anywhere; }
  img { max-width: 100%; height: auto; }
  a { color: #2347b8; }
  .jm-goes-to { color: #8f3d0a; font-size: 12px; }
`;

const head = `<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${POLICY}">
<meta name="referrer" content="no-referrer">
<style>${anuphan400}${anuphan600}${looped400}${looped700}${BASE}</style>`;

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
    <iframe
      ref={frame}
      title="Message"
      sandbox={SANDBOX}
      referrerPolicy="no-referrer"
      srcDoc={`<!doctype html><html><head>${head}</head>${html}</html>`}
      onLoad={() => setLoaded((count) => count + 1)}
      className="block w-full rounded-sm border-0 bg-white"
    />
  );
}
