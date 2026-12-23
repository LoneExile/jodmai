import type { MiddlewareHandler } from 'hono';

const APP_POLICY = "script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

/** A route that needs a stricter policy sets its own; this one fills what is missing. */
export function securityHeaders(appUrl: URL): MiddlewareHandler {
  const headers = {
    'Content-Security-Policy': APP_POLICY,
    'X-Content-Type-Options': 'nosniff',
    // Not `no-referrer`: that would make browsers send `Origin: null` on our own requests.
    'Referrer-Policy': 'same-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    ...(appUrl.protocol === 'https:' && { 'Strict-Transport-Security': 'max-age=31536000' }),
  };
  return async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(headers)) {
      if (!c.res.headers.has(name)) c.header(name, value);
    }
  };
}
