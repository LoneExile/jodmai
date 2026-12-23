import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';

/** The request body as an object. Anything else is the client's mistake. */
export async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  const body: unknown = await c.req.json().catch(() => {
    throw new HTTPException(400, { message: 'the body is not JSON' });
  });
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new HTTPException(400, { message: 'the body is not an object' });
  }
  return body as Record<string, unknown>;
}
