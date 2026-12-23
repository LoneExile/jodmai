import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';

/** The request body as an object. Anything else is the client's mistake. */
export async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  const source = await c.req.text();
  let body: unknown;
  try {
    // PostgreSQL stores no NUL: refuse it as input rather than fail later.
    body = JSON.parse(source, (_key, value) => {
      if (typeof value === 'string' && value.includes('\0')) throw new Error('NUL');
      return value;
    });
  } catch {
    throw new HTTPException(400, { message: 'the body is not acceptable JSON' });
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new HTTPException(400, { message: 'the body is not an object' });
  }
  return body as Record<string, unknown>;
}
