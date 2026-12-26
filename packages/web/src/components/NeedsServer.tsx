/** What only the server can do or has: unavailable while it does not answer. */
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { useOffline } from '../api/kept.ts';

export function NeedsServer({ children }: { children: ReactNode }) {
  return (
    <fieldset data-server disabled={useOffline()} className="contents">
      {children}
    </fieldset>
  );
}

/** A link to what is only on the server: not a link while it does not answer. */
export function ServerLink({ href, children, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  const offline = useOffline();
  return (
    <a {...rest} {...(offline ? { 'aria-disabled': true } : { href })}>
      {children}
    </a>
  );
}
