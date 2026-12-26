/** What the steps of mail setup share. */
import { ArrowLeft, CircleCheck, Clock, ExternalLink } from 'lucide-react';
import type { ReactNode } from 'react';
import { ApiError } from '../../api/client.ts';
import { explain } from '../../api/errors.ts';
import { Button } from '../../components/Button.tsx';

/** The server says why in words; other failures are explained as anywhere. */
export const said = (error: unknown) =>
  error instanceof ApiError && typeof error.body.error === 'string'
    ? error.body.error
    : explain(error);

export const TOKENS_PAGE = 'https://dash.cloudflare.com/profile/api-tokens';
export const ROUTING_PAGE = 'https://dash.cloudflare.com/?to=/:account/email-service/routing';

export function Head({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <h1 className="text-display font-bold">{title}</h1>
      <p className="text-body text-text-muted">{children}</p>
    </>
  );
}

export function Actions({ children, onBack }: { children: ReactNode; onBack?: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-4">
      {children}
      {onBack && (
        <Button variant="link" onClick={onBack} className="ml-auto">
          <ArrowLeft className="size-4" aria-hidden="true" />
          Back
        </Button>
      )}
    </div>
  );
}

/** A page of Cloudflare's dashboard, opened beside this one. */
export function Outside({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 font-semibold text-accent underline"
    >
      {children}
      <ExternalLink className="size-4" aria-hidden="true" />
    </a>
  );
}

/** Lines of things checked: done, or still to come. */
export function Lines({ lines }: { lines: { name: string; done: boolean; detail: string }[] }) {
  return (
    <ul className="flex flex-col">
      {lines.map((line) => (
        <li key={line.name} className="flex gap-3 border-b border-line py-3">
          {line.done ? (
            <CircleCheck className="mt-0.5 size-5 shrink-0 text-ok" aria-label="done" />
          ) : (
            <Clock className="mt-0.5 size-5 shrink-0 text-text-muted" aria-label="not yet" />
          )}
          <div>
            <p className="text-ui font-semibold">{line.name}</p>
            <p className="text-small break-words text-text-muted">{line.detail}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function DeleteToken() {
  return (
    <p className="rounded-lg bg-warn-soft p-3 text-small">
      If you made a setup token, delete it now: <Outside href={TOKENS_PAGE}>API tokens</Outside>.
      The app has not kept it.
    </p>
  );
}
